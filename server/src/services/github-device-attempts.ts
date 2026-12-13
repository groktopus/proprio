import { randomUUID } from "node:crypto";
import { githubDeviceAuthorizations as attempts, githubDeviceInstallations as installations, type Db, type DbTransaction } from "@groktopus/db";
import { and, eq, gt, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import { notFound, unprocessable } from "../errors.js";
import { createLocalEncryptedCipher } from "../secrets/local-encrypted-provider.js";
import { logActivity, publishActivity, type ActivityPublication } from "./activity-log.js";
import { findGitHubDeviceInstallation, inspectGitHubDeviceInstallations, listGitHubAppInstallationRepositories, listGitHubDeviceInstallations, pollGitHubDeviceAuthorization, startGitHubDeviceAuthorization, verifyGitHubDeviceAppConfiguration } from "./github-device-authorization.js";
import { getApprovedGitHubAppInstallation, listApprovedGitHubAppInstallations, listApprovedGitHubAppRepositories } from "./github-device-installations.js";

type Attempt = typeof attempts.$inferSelect;
type AttemptOwner = { companyId: string; userId: string };
type AppIdentity = { clientId: string; appId: number; appSlug: string; privateKey: string };
type TerminalStatus = "completed" | "denied" | "expired" | "cancelled";
const pollLeaseMs = 60_000;

export function installationChoiceResolution<T>(choices: readonly T[]) {
  if (choices.length === 0) return { kind: "wait" } as const;
  if (choices.length === 1) return { kind: "approve", installation: choices[0]! } as const;
  return { kind: "select" } as const;
}

function lockCompanyApp(tx: DbTransaction, companyId: string, appId: string) {
  const resource = `github-device:${companyId}:${appId}`;
  return tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${resource}, 0))`);
}

async function auditAttempt(db: Db, owner: AttemptOwner, id: string, action: "started" | "cancelled", publications: ActivityPublication[]) {
  await logActivity(db, {
    companyId: owner.companyId, actorType: "user", actorId: owner.userId,
    action: `github_device.authorization_${action}`, entityType: "github_device_authorization", entityId: id,
  }, publications);
}

function ownedAttempt(owner: AttemptOwner, id: string) {
  return and(eq(attempts.id, id), eq(attempts.companyId, owner.companyId), eq(attempts.initiatedByUserId, owner.userId));
}

function finish(status: TerminalStatus, now: Date) {
  return {
    status, finishedAt: now, userCode: null, credentialMaterial: null,
    pollLeaseId: null, pollLeaseExpiresAt: null,
  };
}

function publicAttempt(row: Attempt) {
  return {
    id: row.id,
    status: row.status,
    expiresAt: row.expiresAt,
    nextPollAt: row.pollLeaseExpiresAt ?? row.nextPollAt,
    ...(row.status === "pending" ? {
      userCode: row.userCode,
      verificationUrl: "https://github.com/login/device",
    } : {}),
  };
}

function encryptCredential(row: { id: string; companyId: string }, kind: "device" | "user", value: string) {
  return createLocalEncryptedCipher("write").encrypt(JSON.stringify([row.companyId, row.id, kind, value]));
}

function readCredential(row: Attempt, kind: "device" | "user"): string {
  const material = row.credentialMaterial;
  if (!material) throw unprocessable("GitHub device authorization needs to be restarted.");
  const decoded: unknown = JSON.parse(createLocalEncryptedCipher("read").decrypt(material));
  if (!Array.isArray(decoded) || decoded.length !== 4 || decoded[0] !== row.companyId
    || decoded[1] !== row.id || decoded[2] !== kind || typeof decoded[3] !== "string") {
    throw unprocessable("GitHub device authorization needs to be restarted.");
  }
  return decoded[3];
}

export function githubDeviceAttempts(db: Db, fetchImpl: typeof fetch = fetch, now = () => new Date()) {
  async function get(owner: AttemptOwner, id: string) {
    const scope = ownedAttempt(owner, id);
    const time = now();
    // Earlier drafts bound device consent to one repository. Never upgrade
    // those pending attempts into a company-wide installation approval.
    await db.update(attempts).set(finish("expired", time)).where(and(
      scope, isNull(attempts.finishedAt), isNotNull(attempts.repository),
    ));
    await db.update(attempts).set(finish("expired", time)).where(and(scope, isNull(attempts.finishedAt), lte(attempts.expiresAt, time)));
    const [row] = await db.select().from(attempts).where(scope);
    if (!row) throw notFound("GitHub authorization attempt not found.");
    return publicAttempt(row);
  }

  return {
    get,
    async listInstallations(companyId: string, appId: string) {
      return (await listApprovedGitHubAppInstallations(db, companyId)).filter(row => row.appId === appId);
    },

    async listRepositories(companyId: string, app: { appId: number; privateKey: string }) {
      return listApprovedGitHubAppRepositories(db, companyId, { app, fetchImpl });
    },

    async start(owner: AttemptOwner, app: AppIdentity, reauthorize: () => Promise<void> = async () => {}) {
      if (!Number.isSafeInteger(app.appId) || app.appId <= 0) {
        throw unprocessable("Invalid GitHub App.");
      }
      await verifyGitHubDeviceAppConfiguration(fetchImpl, app);
      const time = now();
      const challenge = await startGitHubDeviceAuthorization(fetchImpl, app.clientId);
      await reauthorize();
      const id = randomUUID();
      const seed = {
        id, companyId: owner.companyId, initiatedByUserId: owner.userId,
        appClientId: app.clientId, appId: String(app.appId), userCode: challenge.userCode,
        credentialMaterial: encryptCredential({ id, companyId: owner.companyId }, "device", challenge.deviceCode),
        pollIntervalSeconds: challenge.intervalSeconds,
        nextPollAt: new Date(now().getTime() + challenge.intervalSeconds * 1000),
        expiresAt: new Date(time.getTime() + challenge.expiresInSeconds * 1000),
      };
      const publications: ActivityPublication[] = [];
      const row = await db.transaction(async tx => {
        await lockCompanyApp(tx, owner.companyId, seed.appId);
        const [created] = await tx.insert(attempts).values(seed).returning();
        await auditAttempt(tx as unknown as Db, owner, id, "started", publications);
        return created!;
      });
      publications.forEach(publishActivity);
      return publicAttempt(row);
    },

    async cancel(owner: AttemptOwner, id: string) {
      const time = now();
      const publications: ActivityPublication[] = [];
      await db.transaction(async tx => {
        const [cancelled] = await tx.update(attempts).set(finish("cancelled", time)).where(and(
          ownedAttempt(owner, id), isNull(attempts.finishedAt), gt(attempts.expiresAt, time),
        )).returning({ id: attempts.id });
        if (cancelled) await auditAttempt(tx as unknown as Db, owner, id, "cancelled", publications);
      });
      publications.forEach(publishActivity);
      return get(owner, id);
    },

    async disconnect(owner: AttemptOwner, appId: string, installationId: string) {
      const publications: ActivityPublication[] = [];
      const result = await db.transaction(async tx => {
        await lockCompanyApp(tx, owner.companyId, appId);
        const time = now();
        const cancelled = await tx.update(attempts).set(finish("cancelled", time)).where(and(
          eq(attempts.companyId, owner.companyId), eq(attempts.appId, appId),
          isNull(attempts.finishedAt),
        )).returning({ id: attempts.id });
        const revoked = await tx.update(installations).set({ revokedAt: time }).where(and(
          eq(installations.companyId, owner.companyId), eq(installations.appId, appId),
          eq(installations.installationId, installationId), isNull(installations.revokedAt),
        )).returning({ installationId: installations.installationId });
        if (cancelled.length || revoked.length) {
          await logActivity(tx as unknown as Db, {
            companyId: owner.companyId, actorType: "user", actorId: owner.userId,
            action: "github_device.installation_disconnected", entityType: "github_device_installation",
            entityId: installationId, details: { appId, cancelledAttempts: cancelled.length, revokedInstallations: revoked.length },
          }, publications);
        }
        return { disconnected: true };
      });
      publications.forEach(publishActivity);
      return result;
    },

    async pollDevice(owner: AttemptOwner, app: AppIdentity, id: string, reauthorize: () => Promise<void> = async () => {}) {
      const time = now();
      const leaseId = randomUUID();
      const scope = ownedAttempt(owner, id);
      const pending = and(scope, eq(attempts.status, "pending"), eq(attempts.appClientId, app.clientId), eq(attempts.appId, String(app.appId)));
      const [row] = await db.update(attempts).set({
        pollLeaseId: leaseId,
        pollLeaseExpiresAt: new Date(time.getTime() + pollLeaseMs),
      }).where(and(pending, gt(attempts.expiresAt, time), lte(attempts.nextPollAt, time),
        or(isNull(attempts.pollLeaseId), lte(attempts.pollLeaseExpiresAt, time)),
      )).returning();
      if (!row) return get(owner, id);

      const lease = and(pending, eq(attempts.pollLeaseId, leaseId));
      let interval = row.pollIntervalSeconds;
      try {
        if (row.repository !== null) {
          await db.update(attempts).set(finish("expired", now())).where(lease);
          return get(owner, id);
        }
        const result = await pollGitHubDeviceAuthorization(fetchImpl, {
          clientId: app.clientId, deviceCode: readCredential(row, "device"), intervalSeconds: interval,
        });
        await reauthorize();
        const completedAt = now();
        if (result.status === "pending") {
          interval = result.intervalSeconds;
        } else {
          const update = result.status === "authorized" ? {
            status: "awaiting_installation" as const,
            credentialMaterial: encryptCredential(row, "user", result.userAccessToken),
            userCode: null,
            nextPollAt: completedAt,
          } : finish(result.status, completedAt);
          await db.update(attempts).set({ ...update, pollLeaseId: null, pollLeaseExpiresAt: null })
            .where(and(lease, gt(attempts.expiresAt, completedAt)));
        }
      } finally {
        await db.update(attempts).set({
          pollIntervalSeconds: interval,
          nextPollAt: new Date(now().getTime() + interval * 1000),
          pollLeaseId: null,
          pollLeaseExpiresAt: null,
        }).where(lease);
      }
      return get(owner, id);
    },

    async listAttemptInstallations(owner: AttemptOwner, app: AppIdentity, id: string) {
      const [row] = await db.select().from(attempts).where(and(ownedAttempt(owner, id),
        inArray(attempts.status, ["awaiting_installation", "awaiting_installation_selection"]), eq(attempts.appClientId, app.clientId),
        eq(attempts.appId, String(app.appId)), gt(attempts.expiresAt, now())));
      if (!row) return [];
      return listGitHubDeviceInstallations(fetchImpl, { userAccessToken: readCredential(row, "user"), appId: app.appId });
    },

    async inspectAttemptInstallations(owner: AttemptOwner, app: AppIdentity, id: string) {
      const [row] = await db.select().from(attempts).where(and(ownedAttempt(owner, id),
        inArray(attempts.status, ["awaiting_installation", "awaiting_installation_selection"]), eq(attempts.appClientId, app.clientId),
        eq(attempts.appId, String(app.appId)), gt(attempts.expiresAt, now())));
      if (!row) return { eligible: [], awaitingOrgApproval: [] };
      return inspectGitHubDeviceInstallations(fetchImpl, { userAccessToken: readCredential(row, "user"), appId: app.appId });
    },

    /** Reuse a prior company approval only when this attempt independently sees the exact live installation. */
    async completeUsingExistingApproval(owner: AttemptOwner, app: AppIdentity, id: string, installationId: string,
      reauthorize: () => Promise<void>) {
      const time = now();
      const leaseId = randomUUID();
      const awaiting = and(ownedAttempt(owner, id),
        inArray(attempts.status, ["awaiting_installation", "awaiting_installation_selection"]),
        eq(attempts.appClientId, app.clientId), eq(attempts.appId, String(app.appId)));
      const [row] = await db.update(attempts).set({
        pollLeaseId: leaseId,
        pollLeaseExpiresAt: new Date(time.getTime() + pollLeaseMs),
      }).where(and(awaiting, gt(attempts.expiresAt, time),
        or(isNull(attempts.pollLeaseId), lte(attempts.pollLeaseExpiresAt, time)),
      )).returning();
      if (!row) return { reused: false as const, attempt: await get(owner, id) };

      const lease = and(awaiting, eq(attempts.pollLeaseId, leaseId));
      try {
        const inspection = await inspectGitHubDeviceInstallations(fetchImpl, {
          userAccessToken: readCredential(row, "user"), appId: app.appId,
        });
        const visible = [...inspection.eligible, ...inspection.awaitingOrgApproval]
          .find(candidate => String(candidate.installationId) === installationId);
        if (!visible) return { reused: false as const, attempt: await get(owner, id) };
        const approved = await getApprovedGitHubAppInstallation(db, {
          companyId: owner.companyId, appId: String(app.appId), installationId,
        });
        if (!approved || String(visible.ownerId) !== approved.ownerId) {
          return { reused: false as const, attempt: await get(owner, id) };
        }

        // Confirm the App can still mint against this installation, then retire
        // the short-lived verification token inside the catalog helper.
        await listGitHubAppInstallationRepositories(fetchImpl, {
          appId: String(app.appId), privateKey: app.privateKey, installationId,
        });
        await reauthorize();
        const finishedAt = now();
        const publications: ActivityPublication[] = [];
        const completed = await db.transaction(async tx => {
          await lockCompanyApp(tx, owner.companyId, row.appId);
          const [stillApproved] = await tx.select({
            installationId: installations.installationId,
            ownerId: installations.ownerId,
            authorizedByUserId: installations.authorizedByUserId,
            authorizedAt: installations.authorizedAt,
          })
            .from(installations).where(and(
              eq(installations.companyId, owner.companyId), eq(installations.appId, row.appId),
              eq(installations.installationId, installationId), isNull(installations.revokedAt),
              eq(installations.ownerId, approved.ownerId),
              eq(installations.authorizedByUserId, approved.authorizedByUserId),
              eq(installations.authorizedAt, approved.authorizedAt),
            ));
          if (!stillApproved) return false;
          const [finished] = await tx.update(attempts).set(finish("completed", finishedAt))
            .where(and(lease, gt(attempts.expiresAt, finishedAt), gt(attempts.pollLeaseExpiresAt, finishedAt)))
            .returning({ id: attempts.id });
          if (!finished) return false;
          await logActivity(tx as unknown as Db, {
            companyId: owner.companyId, actorType: "user", actorId: owner.userId,
            action: "github_device.authorization_reused_approved_installation",
            entityType: "github_device_authorization", entityId: row.id,
            details: { appId: row.appId, installationId },
          }, publications);
          return true;
        });
        publications.forEach(publishActivity);
        return { reused: completed, attempt: await get(owner, id) };
      } finally {
        await db.update(attempts).set({ pollLeaseId: null, pollLeaseExpiresAt: null })
          .where(lease);
      }
    },

    async requireInstallationSelection(owner: AttemptOwner, id: string) {
      await db.update(attempts).set({ status: "awaiting_installation_selection" }).where(and(
        ownedAttempt(owner, id), eq(attempts.status, "awaiting_installation"), isNull(attempts.finishedAt), gt(attempts.expiresAt, now()),
      ));
      return get(owner, id);
    },

    async awaitInstallation(owner: AttemptOwner, id: string) {
      await db.update(attempts).set({ status: "awaiting_installation" }).where(and(
        ownedAttempt(owner, id), eq(attempts.status, "awaiting_installation_selection"), isNull(attempts.finishedAt), gt(attempts.expiresAt, now()),
      ));
      return get(owner, id);
    },

    async authorizeInstallation(owner: AttemptOwner, app: AppIdentity, id: string, installationId: string, reauthorize: () => Promise<void>) {
      const time = now();
      const leaseId = randomUUID();
      const awaiting = and(ownedAttempt(owner, id), inArray(attempts.status, ["awaiting_installation", "awaiting_installation_selection"]),
        eq(attempts.appClientId, app.clientId), eq(attempts.appId, String(app.appId)));
      const [row] = await db.update(attempts).set({
        pollLeaseId: leaseId,
        pollLeaseExpiresAt: new Date(time.getTime() + pollLeaseMs),
      }).where(and(awaiting, gt(attempts.expiresAt, time),
        or(isNull(attempts.pollLeaseId), lte(attempts.pollLeaseExpiresAt, time)),
      )).returning();
      if (!row) return get(owner, id);

      const lease = and(awaiting, eq(attempts.pollLeaseId, leaseId));
      try {
        const deadline = AbortSignal.timeout(pollLeaseMs - 5_000);
        const boundedFetch: typeof fetch = (url, init) => fetchImpl(url, {
          ...init, signal: init?.signal ? AbortSignal.any([deadline, init.signal]) : deadline,
        });
        const userAccessToken = readCredential(row, "user");
        const installation = await findGitHubDeviceInstallation(boundedFetch, {
          userAccessToken, appId: app.appId, installationId: Number(installationId),
        });
        if (!installation) throw unprocessable("GitHub did not verify that you administer this App installation.");
        if (installation) {
          await reauthorize();
          const finishedAt = now();
          const publications: ActivityPublication[] = [];
          await db.transaction(async tx => {
            await lockCompanyApp(tx, owner.companyId, row.appId);
            const [finished] = await tx.update(attempts).set(finish("completed", finishedAt))
              .where(and(lease, gt(attempts.expiresAt, finishedAt), gt(attempts.pollLeaseExpiresAt, finishedAt))).returning();
            if (!finished) return;
            const proof = {
              ownerId: String(installation.ownerId), ownerLogin: installation.ownerLogin, ownerType: installation.ownerType,
              repositorySelection: installation.repositorySelection, authorizedByUserId: owner.userId,
              authorizedAt: finishedAt, revokedAt: null,
            };
            await tx.insert(installations).values({
              companyId: owner.companyId, appId: row.appId, installationId: String(installation.installationId), ...proof,
            }).onConflictDoUpdate({ target: [installations.companyId, installations.appId, installations.installationId], set: proof });
            await logActivity(tx as unknown as Db, {
              companyId: owner.companyId, actorType: "user", actorId: owner.userId,
              action: "github_device.installation_authorized", entityType: "github_device_authorization",
              entityId: row.id, details: { installationId: String(installation.installationId), ownerLogin: installation.ownerLogin },
            }, publications);
          });
          publications.forEach(publishActivity);
        }
      } finally {
        await db.update(attempts).set({
          nextPollAt: new Date(now().getTime() + row.pollIntervalSeconds * 1000),
          pollLeaseId: null, pollLeaseExpiresAt: null,
        }).where(lease);
      }
      return get(owner, id);
    },
  };
}
