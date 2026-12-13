import type { Db } from "@groktopus/db";
import { conflict, forbidden } from "../errors.js";
import { githubAppJwt, mintGitHubRepositoryToken, retireGitHubInstallationToken } from "./github-app-client.js";
import { githubDeviceAppConfig, type GitHubDeviceAppConfig } from "./github-device-config.js";
import { getApprovedGitHubAppInstallation } from "./github-device-installations.js";
import { githubPermissionCovers, type GitHubRepositoryCapabilities } from "./github-shell-adapters.js";

export { githubDeviceAppConfig };

type AppConfig = GitHubDeviceAppConfig;
type GitHubCredentialMode = "checkout" | "verify_pull_request" | "terminal";

function assertCredentialPermissions(mode: GitHubCredentialMode, permissions: Record<string, "read" | "write">,
  capabilities: GitHubRepositoryCapabilities) {
  const contents = permissions.contents;
  const pullRequests = permissions.pull_requests;
  const keys = Object.keys(permissions);
  const valid = mode === "checkout"
    ? keys.length === 1 && contents === "read"
    : mode === "verify_pull_request"
      ? keys.length === 2 && contents === "read" && pullRequests === "read"
      : keys.length >= 1 && keys.length <= 2 && contents !== undefined
        && (!keys.includes("pull_requests") || pullRequests === "read" || pullRequests === "write")
        && keys.every(key => key === "contents" || key === "pull_requests");
  if (!valid) throw forbidden("GitHub credential permissions exceed the granted operation scope.");
  if (!contents || !capabilities || !githubPermissionCovers(capabilities.contents, contents)) {
    throw forbidden("GitHub has not confirmed the repository contents permission required for this operation.");
  }
  if (pullRequests && !githubPermissionCovers(capabilities.pullRequests, pullRequests)) {
    throw forbidden("GitHub has not confirmed the pull request permission required for this operation.");
  }
}

export function githubDeviceRuntimeCredentials(db: Db, app: AppConfig, fetchImpl: typeof fetch = fetch) {
  return {
    async issue(input: {
      companyId: string;
      repository: string;
      repositoryId: string;
      installationId: string;
      mode: GitHubCredentialMode;
      permissions: Record<string, "read" | "write">;
      capabilities: GitHubRepositoryCapabilities;
      reauthorize: () => Promise<void>;
    }) {
      const { companyId, repository, repositoryId, installationId } = input;
      assertCredentialPermissions(input.mode, input.permissions, input.capabilities);
      const installation = await getApprovedGitHubAppInstallation(db, {
        companyId, appId: String(app.appId), installationId,
      });
      if (!installation || installation.revokedAt) throw forbidden("No active GitHub App installation covers this repository.");
      const jwt = githubAppJwt(String(app.appId), app.privateKey);
      const { token, expiresAt } = await mintGitHubRepositoryToken(fetchImpl, jwt, {
        installationId, repository, repositoryId, permissions: input.permissions,
      });
      try {
        await input.reauthorize();
        const current = await getApprovedGitHubAppInstallation(db, {
          companyId, appId: String(app.appId), installationId,
        });
        if (!current || current.revokedAt || current.ownerId !== installation.ownerId
          || current.authorizedAt.getTime() !== installation.authorizedAt.getTime()) {
          throw conflict("GitHub repository authorization changed during credential issuance.");
        }
        return { token, repository, repositoryId, permissions: input.permissions, expiresAt: expiresAt.toISOString() };
      } catch (error) {
        await retireGitHubInstallationToken(fetchImpl, token).catch(() => undefined);
        throw error;
      }
    },
  };
}
