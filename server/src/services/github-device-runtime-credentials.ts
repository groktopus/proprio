import { githubDeviceRepositoryBindings as bindings, type Db } from "@groktopus/db";
import { and, eq } from "drizzle-orm";
import { conflict, forbidden, unprocessable } from "../errors.js";
import { githubAppJwt, mintGitHubRepositoryToken, requestGitHubApp, retireGitHubInstallationToken } from "./github-app-client.js";

export function githubDeviceAppConfig(env: NodeJS.ProcessEnv = process.env) {
  if (env.PROPRIO_GITHUB_DEVICE_ENABLED !== "true") return null;
  const privateKey = env.PROPRIO_GITHUB_DEVICE_PRIVATE_KEY?.trim();
  const clientId = env.PROPRIO_GITHUB_DEVICE_CLIENT_ID?.trim();
  const rawAppId = env.PROPRIO_GITHUB_DEVICE_APP_ID?.trim();
  const appId = Number(rawAppId);
  if (!privateKey || !clientId || !/^[A-Za-z0-9]+$/.test(clientId)
    || !rawAppId || !/^[1-9][0-9]*$/.test(rawAppId) || !Number.isSafeInteger(appId)) return null;
  return { privateKey, clientId, appId };
}

type AppConfig = NonNullable<ReturnType<typeof githubDeviceAppConfig>>;
type GitHubCredentialMode = "checkout" | "verify_pull_request" | "terminal";

export async function verifyGitHubDeviceAppConfiguration(app: AppConfig, slug: string, fetchImpl: typeof fetch = fetch) {
  let jwt: string;
  try {
    jwt = githubAppJwt(String(app.appId), app.privateKey);
  } catch {
    throw unprocessable("GitHub App signing configuration is invalid.");
  }
  const identity = await requestGitHubApp<{ id?: number; slug?: string; permissions?: Record<string, string> }>(
    fetchImpl, jwt, "/app",
  );
  if (identity?.id !== app.appId || identity.slug !== slug) {
    throw unprocessable("GitHub App configuration does not match the installation link.");
  }
  if (!["contents", "issues", "pull_requests"].every(permission => identity.permissions?.[permission] === "write")) {
    throw unprocessable("The GitHub App must have write access to contents, issues and pull requests.");
  }
}

export function githubDeviceRuntimeCredentials(db: Db, app: AppConfig, fetchImpl: typeof fetch = fetch) {
  async function find(companyId: string, repository: string) {
    // A name can be reused after a rename or transfer. Refuse ambiguous proofs.
    const rows = await db.select().from(bindings).where(and(
      eq(bindings.companyId, companyId), eq(bindings.appId, String(app.appId)), eq(bindings.repository, repository),
    )).limit(2);
    if (rows.length > 1) throw conflict("GitHub repository authorization is ambiguous. Reconnect the repository.");
    return rows[0];
  }

  return {
    find,
    async hasCompanyBinding(companyId: string) {
      const [binding] = await db.select({ appId: bindings.appId }).from(bindings).where(and(
        eq(bindings.companyId, companyId), eq(bindings.appId, String(app.appId)),
      )).limit(1);
      return Boolean(binding);
    },
    async issue(input: {
      companyId: string;
      repository: string;
      mode: GitHubCredentialMode;
      reauthorize: () => Promise<void>;
    }) {
      const { companyId, repository } = input;
      const binding = await find(companyId, repository);
      if (!binding || binding.revokedAt) throw forbidden("No active GitHub authorization covers this repository.");

      const permissions: Record<string, "read" | "write"> = input.mode === "terminal"
        ? { contents: "write", issues: "write", pull_requests: "write" }
        : input.mode === "verify_pull_request" ? { contents: "read", pull_requests: "read" } : { contents: "read" };
      const jwt = githubAppJwt(String(app.appId), app.privateKey);
      const { token } = await mintGitHubRepositoryToken(fetchImpl, jwt, {
        installationId: binding.installationId, repository, repositoryId: binding.repositoryId, permissions,
      });
      try {
        await input.reauthorize();
        const current = await find(companyId, repository);
        if (!current || current.revokedAt || current.repositoryId !== binding.repositoryId
          || current.installationId !== binding.installationId
          || current.authorizedAt.getTime() !== binding.authorizedAt.getTime()) {
          throw conflict("GitHub repository authorization changed during credential issuance.");
        }
        return { token, repository };
      } catch (error) {
        await retireGitHubInstallationToken(fetchImpl, token).catch(() => undefined);
        throw error;
      }
    },
  };
}
