import { githubDeviceInstallations, type Db } from "@groktopus/db";
import { and, eq, isNull } from "drizzle-orm";
import { listGitHubAppInstallationRepositories } from "./github-device-authorization.js";
import { githubDeviceAppConfig, type GitHubDeviceAppConfig } from "./github-device-config.js";

export type ApprovedGitHubAppInstallation = typeof githubDeviceInstallations.$inferSelect;

export function listApprovedGitHubAppInstallations(db: Db, companyId: string) {
  return db.select().from(githubDeviceInstallations).where(and(
    eq(githubDeviceInstallations.companyId, companyId), isNull(githubDeviceInstallations.revokedAt),
  )).orderBy(githubDeviceInstallations.ownerLogin, githubDeviceInstallations.appId);
}

export async function getApprovedGitHubAppInstallation(db: Db, input: {
  companyId: string; appId: string; installationId: string;
}): Promise<ApprovedGitHubAppInstallation | null> {
  const [row] = await db.select().from(githubDeviceInstallations).where(and(
    eq(githubDeviceInstallations.companyId, input.companyId),
    eq(githubDeviceInstallations.appId, input.appId),
    eq(githubDeviceInstallations.installationId, input.installationId),
    isNull(githubDeviceInstallations.revokedAt),
  ));
  return row ?? null;
}

export async function listApprovedGitHubAppRepositories(db: Db, companyId: string, options: {
  app?: Pick<GitHubDeviceAppConfig, "appId" | "privateKey"> | null; fetchImpl?: typeof fetch;
} = {}) {
  const app = options.app === undefined ? githubDeviceAppConfig() : options.app;
  if (!app) return [];
  const appId = String(app.appId);
  const fetchImpl = options.fetchImpl ?? fetch;
  const rows = (await listApprovedGitHubAppInstallations(db, companyId)).filter(row => row.appId === appId);
  const catalogs = await Promise.all(rows.map(row => listGitHubAppInstallationRepositories(fetchImpl, {
    appId, privateKey: app.privateKey, installationId: row.installationId,
  })));
  const repositories = new Map<string, {
    id: string; appId: string; installationId: string; repository: string; repositoryId: string;
    fullName: string; ownerType?: "personal" | "organization"; url: string; private: boolean; connections: string[];
    capabilities: { contents: "read" | "write" | "admin" | "none"; pullRequests: "read" | "write" | "admin" | "none" } | null;
  }>();
  for (let index = 0; index < rows.length; index++) {
    const catalog = catalogs[index]!;
    for (const repository of catalog.repositories) {
      const previous = repositories.get(repository.repositoryId);
      repositories.set(repository.repositoryId, {
        id: repository.repositoryId, appId, installationId: previous?.installationId ?? rows[index]!.installationId,
        repository: repository.fullName.toLowerCase(), repositoryId: repository.repositoryId, fullName: repository.fullName,
        ...(repository.ownerType ? { ownerType: repository.ownerType } : {}),
        url: `https://github.com/${repository.fullName}`, private: repository.private,
        connections: ["GitHub App"],
        capabilities: previous?.capabilities ?? catalog.capabilities,
      });
    }
  }
  return [...repositories.values()].sort((left, right) => left.fullName.localeCompare(right.fullName));
}
