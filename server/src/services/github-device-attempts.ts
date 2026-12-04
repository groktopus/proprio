import { randomUUID } from "node:crypto";
import { githubDeviceAuthorizations as attempts, githubDeviceRepositoryBindings as bindings, type Db, type DbTransaction } from "@groktopus/db";
import { and, eq, gt, isNull, lte, or, sql } from "drizzle-orm";
import { notFound, unprocessable } from "../errors.js";
import { createLocalEncryptedCipher } from "../secrets/local-encrypted-provider.js";
import { logActivity, publishActivity, type ActivityPublication } from "./activity-log.js";
import {
  findGitHubDeviceInstallation, pollGitHubDeviceAuthorization, startGitHubDeviceAuthorization, verifyGitHubDeviceRepository,
} from "./github-device-authorization.js";

type Attempt = typeof attempts.$inferSelect;
type AttemptOwner = { companyId: string; userId: string };
type AppIdentity = { clientId: string; appId: number };
type TerminalStatus = "completed" | "denied" | "expired" | "cancelled";
const pollLeaseMs = 60_000;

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
  async function expireCompanyAttempts(companyId: string) {
    const time = now();
    await db.update(attempts).set(finish("expired", time)).where(and(
      eq(attempts.companyId, companyId), isNull(attempts.finishedAt), lte(attempts.expiresAt, time),
    ));
  }

  async function get(owner: AttemptOwner, id: string) {
    const scope = ownedAttempt(owner, id);
    const time = now();
    await db.update(attempts).set(finish("expired", time)).where(and(scope, isNull(attempts.finishedAt), lte(attempts.expiresAt, time)));
    const [row] = await db.select().from(attempts).where(scope);
    if (!row) throw notFound("GitHub authorization attempt not found.");
    return publicAttempt(row);
  }

  return {
    get,
    async listRepositories(companyId: string) {
      return db.select({
        appId: bindings.appId, repository: bindings.repository, authorizedAt: bindings.authorizedAt,
      }).from(bindings).where(and(eq(bindings.companyId, companyId), isNull(bindings.revokedAt)))
        .orderBy(bindings.repository, bindings.appId);
    },

    async start(owner: AttemptOwner, app: AppIdentity, input: { repository: string }) {
      if (!Number.isSafeInteger(app.appId) || app.appId <= 0) {
        throw unprocessable("Invalid GitHub App.");
      }
      await expireCompanyAttempts(owner.companyId);
      const time = now();
      const challenge = await startGitHubDeviceAuthorization(fetchImpl, app.clientId);
      const id = randomUUID();
      const seed = {
        id, companyId: owner.companyId, initiatedByUserId: owner.userId,
        appClientId: app.clientId, appId: String(app.appId), repository: input.repository, userCode: challenge.userCode,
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

    async disconnect(owner: AttemptOwner, appId: string, repository: string) {
      const publications: ActivityPublication[] = [];
      const result = await db.transaction(async tx => {
        await lockCompanyApp(tx, owner.companyId, appId);
        const time = now();
        const cancelled = await tx.update(attempts).set(finish("cancelled", time)).where(and(
          eq(attempts.companyId, owner.companyId), eq(attempts.appId, appId),
          eq(attempts.repository, repository), isNull(attempts.finishedAt),
        )).returning({ id: attempts.id });
        const revoked = await tx.update(bindings).set({ revokedAt: time }).where(and(
          eq(bindings.companyId, owner.companyId), eq(bindings.appId, appId),
          eq(bindings.repository, repository), isNull(bindings.revokedAt),
        )).returning({ repositoryId: bindings.repositoryId });
        if (cancelled.length || revoked.length) {
          await logActivity(tx as unknown as Db, {
            companyId: owner.companyId, actorType: "user", actorId: owner.userId,
            action: "github_device.repository_disconnected", entityType: "github_device_repository_binding",
            entityId: repository, details: { appId, cancelledAttempts: cancelled.length, revokedBindings: revoked.length },
          }, publications);
        }
        return { disconnected: true };
      });
      publications.forEach(publishActivity);
      return result;
    },

    async pollDevice(owner: AttemptOwner, app: AppIdentity, id: string) {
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
        const result = await pollGitHubDeviceAuthorization(fetchImpl, {
          clientId: app.clientId, deviceCode: readCredential(row, "device"), intervalSeconds: interval,
        });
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

    async verifyInstallation(owner: AttemptOwner, app: AppIdentity, id: string, reauthorize: () => Promise<void>) {
      const time = now();
      const leaseId = randomUUID();
      const awaiting = and(ownedAttempt(owner, id), eq(attempts.status, "awaiting_installation"),
        eq(attempts.appClientId, app.clientId), eq(attempts.appId, String(app.appId)));
      const [row] = await db.update(attempts).set({
        pollLeaseId: leaseId,
        pollLeaseExpiresAt: new Date(time.getTime() + pollLeaseMs),
      }).where(and(awaiting, gt(attempts.expiresAt, time), lte(attempts.nextPollAt, time),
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
          userAccessToken, appId: app.appId, ownerLogin: row.repository.split("/")[0]!,
        });
        const access = installation && await verifyGitHubDeviceRepository(boundedFetch, {
          userAccessToken, installationId: installation.installationId,
          ownerId: installation.ownerId, repository: row.repository,
        });
        if (installation && access && access.status !== "unavailable") {
          await reauthorize();
          const finishedAt = now();
          const publications: ActivityPublication[] = [];
          await db.transaction(async tx => {
            await lockCompanyApp(tx, owner.companyId, row.appId);
            const [finished] = await tx.update(attempts).set(finish(
              access.status === "authorized" ? "completed" : "denied", finishedAt,
            )).where(and(lease, gt(attempts.expiresAt, finishedAt), gt(attempts.pollLeaseExpiresAt, finishedAt))).returning();
            if (!finished || access.status !== "authorized") return;
            const proof = {
              installationId: String(installation.installationId), ownerId: String(installation.ownerId), repository: row.repository,
              authorizedByUserId: owner.userId, authorizedAt: finishedAt, revokedAt: null,
            };
            await tx.insert(bindings).values({
              companyId: owner.companyId, appId: row.appId, repositoryId: String(access.repositoryId), ...proof,
            }).onConflictDoUpdate({ target: [bindings.companyId, bindings.appId, bindings.repositoryId], set: proof });
            await logActivity(tx as unknown as Db, {
              companyId: owner.companyId, actorType: "user", actorId: owner.userId,
              action: "github_device.repository_authorized", entityType: "github_device_authorization",
              entityId: row.id, details: { repositoryId: String(access.repositoryId), installationId: proof.installationId },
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
