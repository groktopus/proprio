import { and, eq, isNull, sql } from "drizzle-orm";
import { agents, githubDeviceAgentGrants as grants, githubDeviceInstallations, githubNativeGrants, type Db } from "@groktopus/db";
import type { GitHubNativeManagedSetupInput } from "@groktopus/shared";
import { conflict, notFound, unprocessable } from "../errors.js";
import { logActivity, publishActivity, type ActivityPublication } from "./activity-log.js";
import { githubDeviceAppConfig } from "./github-device-config.js";
import { getApprovedGitHubAppInstallation } from "./github-device-installations.js";
import { listApprovedGitHubAppRepositories } from "./github-device-installations.js";
import { instanceSettingsService } from "./instance-settings.js";
import { githubPermissionCovers, supportsGitHubShellAgent, type GitHubRepositoryCapabilities } from "./github-shell-adapters.js";

export type GitHubDeviceAgentGrantStatus = "active" | "revoked" | "installation_revoked" | "installation_changed";
export interface GitHubDeviceAgentGrantSummary {
  id: string;
  agentId: string;
  appId: string;
  installationId: string;
  ownerLogin: string;
  ownerType: "User" | "Organization";
  push: boolean;
  pullRequests: boolean;
  status: GitHubDeviceAgentGrantStatus;
  authorizedAt: string;
  revokedAt: string | null;
}

export type GitHubDeviceRepositoryAccess = {
  status: "available";
  app: NonNullable<ReturnType<typeof githubDeviceAppConfig>>;
  repository: string;
  repositoryId: string;
  installationId: string;
  ownerLogin: string;
  grantId: string;
  push: boolean;
  pullRequests: boolean;
  installationAuthorizedAt: Date;
  capabilities: GitHubRepositoryCapabilities;
  repositoryGrantSnapshot?: { appId: string; installationId: string; push: boolean; pullRequests: boolean; revokedAt: Date | null };
} | { status: "denied"; reason: string };

function grantIdentity(input: Pick<GitHubNativeManagedSetupInput, "agentId" | "appId" | "installationId">) {
  return and(eq(grants.agentId, input.agentId), eq(grants.appId, input.appId), eq(grants.installationId, input.installationId));
}

function summarize(row: {
  grant: typeof grants.$inferSelect;
  installation: typeof githubDeviceInstallations.$inferSelect | null;
}): GitHubDeviceAgentGrantSummary {
  const { grant, installation } = row;
  const status: GitHubDeviceAgentGrantStatus = grant.revokedAt ? "revoked"
    : !installation || installation.revokedAt ? "installation_revoked"
      : installation.authorizedAt.getTime() !== grant.installationAuthorizedAt.getTime() ? "installation_changed" : "active";
  return {
    id: grant.id, agentId: grant.agentId, appId: grant.appId, installationId: grant.installationId,
    ownerLogin: installation?.ownerLogin ?? "Unknown account", ownerType: installation?.ownerType ?? "User",
    push: grant.push, pullRequests: grant.pullRequests, status,
    authorizedAt: grant.authorizedAt.toISOString(), revokedAt: grant.revokedAt?.toISOString() ?? null,
  };
}

export function githubDeviceAgentGrantService(db: Db) {
  async function eligibleAgentIds(companyId: string) {
    const { enableNativeRunner } = await instanceSettingsService(db).getExperimental();
    const candidates = await db.select().from(agents).where(eq(agents.companyId, companyId));
    return candidates.filter(agent => supportsGitHubShellAgent(agent, enableNativeRunner)).map(agent => agent.id);
  }

  async function active(companyId: string, agentId: string, appId: string, installationId: string) {
    const [row] = await db.select({ grant: grants, installation: githubDeviceInstallations }).from(grants)
      .innerJoin(githubDeviceInstallations, and(
        eq(githubDeviceInstallations.companyId, grants.companyId),
        eq(githubDeviceInstallations.appId, grants.appId),
        eq(githubDeviceInstallations.installationId, grants.installationId),
      )).where(and(eq(grants.companyId, companyId), eq(grants.agentId, agentId), eq(grants.appId, appId),
        eq(grants.installationId, installationId), isNull(grants.revokedAt),
        isNull(githubDeviceInstallations.revokedAt),
        eq(grants.installationAuthorizedAt, githubDeviceInstallations.authorizedAt)));
    return row?.grant ?? null;
  }

  async function hasAgentGrant(companyId: string, agentId: string) {
    const app = githubDeviceAppConfig();
    if (!app) return false;
    const [row] = await db.select({ id: grants.id }).from(grants).where(and(
      eq(grants.companyId, companyId), eq(grants.agentId, agentId), eq(grants.appId, String(app.appId)),
    )).limit(1);
    return Boolean(row);
  }

  async function resolveRepositoryAccess(companyId: string, agentId: string, repository: string): Promise<GitHubDeviceRepositoryAccess | null> {
    const app = githubDeviceAppConfig();
    if (!app) return null;
    // Enrollment is the opt-in boundary. An agent with no device-grant record
    // keeps working through an independent managed identity or legacy App grant.
    if (!await hasAgentGrant(companyId, agentId)) return null;
    const rows = await listApprovedGitHubAppRepositories(db, companyId, { app });
    const candidates = rows.filter(row => row.appId === String(app.appId) && row.repository === repository);
    if (candidates.length > 1) return { status: "denied", reason: "GitHub repository authorization is ambiguous." };
    const selected = candidates[0];
    if (!selected) return { status: "denied", reason: "This repository is not included in the approved company GitHub installation." };
    const capabilities = selected.capabilities ?? null;
    if (!capabilities || !githubPermissionCovers(capabilities.contents, "read")) {
      return { status: "denied", reason: "GitHub has not confirmed read access for this repository. Review installation permissions." };
    }
    const installationPush = githubPermissionCovers(capabilities.contents, "write");
    const installationPullRequests = githubPermissionCovers(capabilities.pullRequests, "write");
    const grant = await active(companyId, agentId, selected.appId, selected.installationId);
    if (!grant) {
      const [previous] = await db.select({ id: grants.id, revokedAt: grants.revokedAt })
        .from(grants).where(and(eq(grants.companyId, companyId), eq(grants.agentId, agentId),
          eq(grants.appId, selected.appId), eq(grants.installationId, selected.installationId)));
      if (previous) return { status: "denied", reason: previous.revokedAt
        ? "The company GitHub installation grant for this agent was revoked."
        : "The approved company GitHub installation changed after this agent was granted access." };
      return { status: "denied", reason: "This agent has not been granted access to the approved company GitHub installation." };
    }
    const [repositoryGrant] = await db.select({ appId: githubNativeGrants.appId,
      installationId: githubNativeGrants.installationId, push: githubNativeGrants.push,
      pullRequests: githubNativeGrants.pullRequests, revokedAt: githubNativeGrants.revokedAt,
    }).from(githubNativeGrants).where(and(eq(githubNativeGrants.companyId, companyId),
      eq(githubNativeGrants.agentId, agentId), eq(githubNativeGrants.repository, repository)));
    if (repositoryGrant && repositoryGrant.appId === selected.appId && repositoryGrant.installationId === selected.installationId) {
      if (repositoryGrant.revokedAt) return { status: "denied", reason: "The repository-specific GitHub grant was revoked." };
      return {
        status: "available", app, repository, repositoryId: selected.repositoryId,
        installationId: selected.installationId, ownerLogin: selected.fullName.split("/")[0]!, grantId: grant.id,
        push: grant.push && installationPush && repositoryGrant.push,
        pullRequests: grant.pullRequests && installationPullRequests && repositoryGrant.pullRequests,
        installationAuthorizedAt: grant.installationAuthorizedAt, capabilities,
        repositoryGrantSnapshot: repositoryGrant,
      };
    }
    if (repositoryGrant) return { status: "denied", reason: "The repository-specific GitHub grant is bound to a different installation." };
    return {
      status: "available", app, repository, repositoryId: selected.repositoryId,
      installationId: selected.installationId, ownerLogin: selected.fullName.split("/")[0]!, grantId: grant.id, push: grant.push,
      pullRequests: grant.pullRequests, installationAuthorizedAt: grant.installationAuthorizedAt, capabilities,
    };
  }

  return {
    active,
    hasAgentGrant,
    async hasActiveAgentGrant(companyId: string, agentId: string) {
      const app = githubDeviceAppConfig();
      if (!app) return false;
      const [row] = await db.select({ id: grants.id }).from(grants)
        .innerJoin(githubDeviceInstallations, and(
          eq(githubDeviceInstallations.companyId, grants.companyId),
          eq(githubDeviceInstallations.appId, grants.appId),
          eq(githubDeviceInstallations.installationId, grants.installationId),
          eq(githubDeviceInstallations.authorizedAt, grants.installationAuthorizedAt),
        )).where(and(eq(grants.companyId, companyId), eq(grants.agentId, agentId), eq(grants.appId, String(app.appId)),
          isNull(grants.revokedAt), isNull(githubDeviceInstallations.revokedAt))).limit(1);
      return Boolean(row);
    },
    resolveRepositoryAccess,
    eligibleAgentIds,
    async list(companyId: string) {
      const rows = await db.select({ grant: grants, installation: githubDeviceInstallations }).from(grants)
        .leftJoin(githubDeviceInstallations, and(
          eq(githubDeviceInstallations.companyId, grants.companyId),
          eq(githubDeviceInstallations.appId, grants.appId),
          eq(githubDeviceInstallations.installationId, grants.installationId),
        )).where(eq(grants.companyId, companyId));
      return rows.map(summarize);
    },
    async configure(companyId: string, userId: string, input: GitHubNativeManagedSetupInput, reauthorize?: () => Promise<void>) {
      const app = githubDeviceAppConfig();
      if (!app || String(app.appId) !== input.appId) throw unprocessable("The company GitHub App installation is unavailable.");
      const installation = await getApprovedGitHubAppInstallation(db, {
        companyId, appId: input.appId, installationId: input.installationId,
      });
      if (!installation || installation.revokedAt) throw unprocessable("Select an active company-approved GitHub App installation.");
      const { enableNativeRunner } = await instanceSettingsService(db).getExperimental();
      const [agent] = await db.select().from(agents).where(and(eq(agents.companyId, companyId), eq(agents.id, input.agentId)));
      if (!supportsGitHubShellAgent(agent, enableNativeRunner)) {
        throw unprocessable("Choose an active supported shell agent.");
      }
      const publications: ActivityPublication[] = [];
      const saved = await db.transaction(async transaction => {
        const tx = transaction as unknown as Db;
        const key = `github-device-agent:${companyId}:${input.agentId}:${input.appId}:${input.installationId}`;
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
        const [current] = await tx.select().from(grants).where(and(eq(grants.companyId, companyId), grantIdentity(input))).for("update");
        await reauthorize?.();
        const [agent] = await tx.select().from(agents).where(and(eq(agents.companyId, companyId), eq(agents.id, input.agentId))).for("update");
        const { enableNativeRunner } = await instanceSettingsService(tx).getExperimental();
        const [currentInstallation] = await tx.select().from(githubDeviceInstallations).where(and(
          eq(githubDeviceInstallations.companyId, companyId), eq(githubDeviceInstallations.appId, input.appId),
          eq(githubDeviceInstallations.installationId, input.installationId), isNull(githubDeviceInstallations.revokedAt),
        )).for("share");
        if (!supportsGitHubShellAgent(agent, enableNativeRunner)
          || !currentInstallation || currentInstallation.authorizedAt.getTime() !== installation.authorizedAt.getTime()) {
          throw conflict("The agent or approved GitHub installation changed during grant setup. Review access and retry.");
        }
        const now = new Date();
        const values = {
          installationAuthorizedAt: currentInstallation.authorizedAt, push: input.push, pullRequests: input.pullRequests,
          authorizedByUserId: userId, authorizedAt: now, revokedAt: null,
        };
        const [row] = current
          ? await tx.update(grants).set(values).where(eq(grants.id, current.id)).returning()
          : await tx.insert(grants).values({ companyId, agentId: input.agentId, appId: input.appId,
              installationId: input.installationId, ...values }).returning();
        await logActivity(tx, {
          companyId, agentId: input.agentId, actorType: "user", actorId: userId,
          action: "github_device.agent_grant_configured", entityType: "github_device_agent_grant", entityId: row!.id,
          details: { appId: input.appId, installationId: input.installationId, push: input.push, pullRequests: input.pullRequests },
        }, publications);
        return row!;
      });
      publications.forEach(publishActivity);
      const [currentInstallation] = await db.select().from(githubDeviceInstallations).where(and(
        eq(githubDeviceInstallations.companyId, companyId), eq(githubDeviceInstallations.appId, saved.appId),
        eq(githubDeviceInstallations.installationId, saved.installationId),
      ));
      return summarize({ grant: saved, installation: currentInstallation ?? null });
    },
    async revoke(companyId: string, id: string, userId: string, reauthorize?: () => Promise<void>) {
      const [current] = await db.select().from(grants).where(and(eq(grants.companyId, companyId), eq(grants.id, id)));
      if (!current) throw notFound("GitHub installation grant not found.");
      const publications: ActivityPublication[] = [];
      const [revoked] = await db.transaction(async transaction => {
        const tx = transaction as unknown as Db;
        const key = `github-device-agent:${companyId}:${current.agentId}:${current.appId}:${current.installationId}`;
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
        await reauthorize?.();
        const [locked] = await tx.select().from(grants).where(and(eq(grants.companyId, companyId), eq(grants.id, id))).for("update");
        if (!locked) throw notFound("GitHub installation grant not found.");
        if (locked.revokedAt) return [locked];
        const [updated] = await tx.update(grants).set({ revokedAt: new Date() }).where(eq(grants.id, id)).returning();
        await logActivity(tx, {
          companyId, agentId: current.agentId, actorType: "user", actorId: userId,
          action: "github_device.agent_grant_revoked", entityType: "github_device_agent_grant", entityId: current.id,
          details: { appId: current.appId, installationId: current.installationId },
        }, publications);
        return [updated!];
      });
      publications.forEach(publishActivity);
      const [installation] = await db.select().from(githubDeviceInstallations).where(and(
        eq(githubDeviceInstallations.companyId, companyId), eq(githubDeviceInstallations.appId, revoked!.appId),
        eq(githubDeviceInstallations.installationId, revoked!.installationId),
      ));
      return summarize({ grant: revoked!, installation: installation ?? null });
    },
  };
}
