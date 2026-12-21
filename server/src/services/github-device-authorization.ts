import { z } from "zod";
import { unprocessable } from "../errors.js";
import { githubAppJwt, requestGitHubApp, retireGitHubInstallationToken } from "./github-app-client.js";

const positiveSeconds = z.number().int().positive().max(86_400);
const opaqueCredential = z.string().min(1).max(4096).regex(/^[^\s\0]+$/);
const challengeSchema = z.object({
  device_code: opaqueCredential,
  user_code: z.string().regex(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/),
  verification_uri: z.literal("https://github.com/login/device"),
  expires_in: positiveSeconds,
  interval: positiveSeconds,
});
const tokenSchema = z.object({
  access_token: opaqueCredential.refine(value => value.startsWith("ghu_")),
  token_type: z.literal("bearer"),
  scope: z.literal(""),
});
const errorSchema = z.object({ error: z.string(), interval: positiveSeconds.optional() });
const githubId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const installationSchema = z.object({
  id: githubId,
  app_id: githubId,
  repository_selection: z.enum(["all", "selected"]),
  suspended_at: z.string().nullable(),
  account: z.object({
    id: githubId,
    login: z.string().min(1),
    type: z.enum(["User", "Organization"]),
  }),
});
const userIdentitySchema = z.object({ id: githubId, login: z.string().min(1) });
const organizationMembershipSchema = z.object({ state: z.enum(["active", "pending"]), role: z.enum(["admin", "member"]) });
const installationListSchema = z.object({ installations: z.array(z.unknown()) });
const installationRepositorySchema = z.object({
  repositories: z.array(z.object({
    id: githubId,
    full_name: z.string(),
    owner: z.object({ id: githubId }).optional(),
    permissions: z.object({ admin: z.boolean() }).optional(),
  })),
});
const permissionLevelSchema = z.enum(["read", "write", "admin", "none"]);
const mintedInstallationTokenSchema = z.object({
  token: opaqueCredential,
  expires_at: z.string().datetime({ offset: true }),
  permissions: z.record(z.string(), permissionLevelSchema).optional(),
});
const appRepositoryPageSchema = z.object({ repositories: z.array(z.object({
  id: githubId, full_name: z.string().min(3), private: z.boolean(), owner: z.object({ type: z.enum(["User", "Organization"]) }).optional(),
})) });
const githubAppIdentitySchema = z.object({ id: githubId, slug: z.string().min(1), client_id: z.string().min(1) });

async function exchange(fetchImpl: typeof fetch, path: "/login/device/code" | "/login/oauth/access_token", body: URLSearchParams): Promise<unknown> {
  try {
    const response = await fetchImpl(new URL(path, "https://github.com"), {
      method: "POST",
      headers: { accept: "application/json" },
      body,
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error();
    }
    return await response.json();
  } catch {
    throw unprocessable("GitHub device authorization is temporarily unavailable.");
  }
}

/** A visible installation alone does not prove the user can delegate it to Proprio. */
async function installationDelegationStatus(fetchImpl: typeof fetch, userAccessToken: string, installation: {
  ownerId: number; ownerLogin: string; ownerType: "User" | "Organization";
}): Promise<"eligible" | "awaiting_org_admin" | "members_permission" | "unavailable"> {
  const path = installation.ownerType === "User"
    ? "/user"
    : `/user/memberships/orgs/${encodeURIComponent(installation.ownerLogin)}`;
  let response: Response;
  try {
    response = await fetchImpl(`https://api.github.com${path}`, {
      redirect: "error", signal: AbortSignal.timeout(10_000),
      headers: {
        accept: "application/vnd.github+json", authorization: `Bearer ${userAccessToken}`,
        "x-github-api-version": "2022-11-28",
      },
    });
  } catch {
    throw unprocessable("GitHub could not verify installation administration authority.");
  }
  if (response.status === 403 || response.status === 404) {
    await response.body?.cancel();
    if (response.status === 403 && installation.ownerType === "Organization"
      && response.headers.get("x-accepted-github-permissions")?.split(",").some(value => value.trim() === "members=read")) {
      return "members_permission";
    }
    return "unavailable";
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw unprocessable("GitHub could not verify installation administration authority.");
  }
  let payload: unknown;
  try { payload = await response.json(); } catch { throw unprocessable("GitHub returned invalid installation authority data."); }
  if (installation.ownerType === "User") {
    const user = userIdentitySchema.safeParse(payload);
    return user.success && user.data.id === installation.ownerId
      && user.data.login.toLowerCase() === installation.ownerLogin.toLowerCase()
      ? "eligible" : "unavailable";
  }
  const membership = organizationMembershipSchema.safeParse(payload);
  if (!membership.success) return "unavailable";
  if (membership.data.state === "active" && membership.data.role === "admin") return "eligible";
  if (membership.data.state === "active" && membership.data.role === "member") return "awaiting_org_admin";
  return "unavailable";
}

/** Keep deviceCode server-side. Only the user code and verification URL go to the board. */
export async function startGitHubDeviceAuthorization(fetchImpl: typeof fetch, clientId: string) {
  const response = challengeSchema.safeParse(await exchange(fetchImpl, "/login/device/code", new URLSearchParams({ client_id: clientId })));
  if (!response.success) throw unprocessable("GitHub did not start device authorization.");
  const data = response.data;
  return {
    deviceCode: data.device_code,
    userCode: data.user_code,
    verificationUrl: data.verification_uri,
    expiresInSeconds: data.expires_in,
    intervalSeconds: data.interval,
  };
}

/** Check that server signing material and configured client identity belong to the same App. */
export async function verifyGitHubDeviceAppConfiguration(fetchImpl: typeof fetch, input: {
  appId: number; appSlug: string; clientId: string; privateKey: string;
}) {
  let response: unknown;
  try {
    response = await requestGitHubApp<unknown>(fetchImpl, githubAppJwt(String(input.appId), input.privateKey), "/app");
  } catch {
    throw unprocessable("GitHub could not verify the configured App. Check its ID, slug, client ID, and private key.");
  }
  const identity = githubAppIdentitySchema.safeParse(response);
  if (!identity.success || identity.data.id !== input.appId || identity.data.slug !== input.appSlug
    || identity.data.client_id !== input.clientId) {
    throw unprocessable("GitHub App configuration does not match its signing key, slug, and client ID. Check the server App settings and try again.");
  }
}

/** The caller persists and enforces the polling deadline across requests. */
export async function pollGitHubDeviceAuthorization(fetchImpl: typeof fetch, input: {
  clientId: string;
  deviceCode: string;
  intervalSeconds: number;
}) {
  const response = await exchange(fetchImpl, "/login/oauth/access_token", new URLSearchParams({
    client_id: input.clientId,
    device_code: input.deviceCode,
    grant_type: "urn:ietf:params:oauth:grant-type:device_code",
  }));
  const error = errorSchema.safeParse(response);
  if (error.success) {
    switch (error.data.error) {
      case "authorization_pending":
        return { status: "pending", intervalSeconds: input.intervalSeconds } as const;
      case "slow_down":
        return { status: "pending", intervalSeconds: Math.max(input.intervalSeconds + 5, error.data.interval ?? 0) } as const;
      case "access_denied":
        return { status: "denied" } as const;
      case "expired_token":
      case "token_expired":
      case "incorrect_device_code":
      case "bad_verification_code":
        return { status: "expired" } as const;
      default:
        throw unprocessable("GitHub could not complete device authorization.");
    }
  }
  const token = tokenSchema.safeParse(response);
  if (!token.success) throw unprocessable("GitHub did not return a GitHub App user credential.");
  return { status: "authorized", userAccessToken: token.data.access_token } as const;
}

/** Discover active installations of this App through the authorizing user's GitHub session. */
export async function inspectGitHubDeviceInstallations(fetchImpl: typeof fetch, input: {
  userAccessToken: string;
  appId: number;
}) {
  if (!githubId.safeParse(input.appId).success) {
    throw unprocessable("Invalid GitHub App or account.");
  }
  const found: Array<{ installationId: number; ownerId: number; ownerLogin: string; ownerType: "User" | "Organization"; repositorySelection: "all" | "selected" }> = [];
  const awaitingOrgApproval: Array<{
    installationId: number; ownerId: number; accountLogin: string; ownerType: "Organization";
  }> = [];
  const authority = new Map<string, ReturnType<typeof installationDelegationStatus>>();
  let needsMembersPermission = false;
  for (let page = 1; page <= 100; page++) {
    const list = installationListSchema.safeParse(await requestGitHubApp<unknown>(
      fetchImpl, input.userAccessToken, `/user/installations?per_page=100&page=${page}`,
    ));
    if (!list.success) throw unprocessable("GitHub could not verify installation access.");
    for (const item of list.data.installations) {
      const installation = installationSchema.safeParse(item);
      if (!installation.success) continue;
      const data = installation.data;
      if (data.app_id === input.appId && data.suspended_at === null) {
        const candidate = {
          installationId: data.id,
          ownerId: data.account.id,
          ownerLogin: data.account.login,
          ownerType: data.account.type,
          repositorySelection: data.repository_selection,
        };
        const key = `${candidate.ownerType}:${candidate.ownerLogin.toLowerCase()}`;
        let status = authority.get(key);
        if (!status) {
          status = installationDelegationStatus(fetchImpl, input.userAccessToken, candidate);
          authority.set(key, status);
        }
        const eligibility = await status;
        if (eligibility === "members_permission") needsMembersPermission = true;
        else if (eligibility === "eligible") found.push(candidate);
        else if (eligibility === "awaiting_org_admin") {
          awaitingOrgApproval.push({
            installationId: candidate.installationId,
            ownerId: candidate.ownerId,
            accountLogin: candidate.ownerLogin,
            ownerType: "Organization",
          });
        }
      }
    }
    if (list.data.installations.length < 100) {
      if (needsMembersPermission && !found.length && !awaitingOrgApproval.length) {
        throw unprocessable("GitHub could not verify your organization role. Check the GitHub App's Members read permission, approve the installation update in GitHub, then retry.");
      }
      return { eligible: found, awaitingOrgApproval };
    }
  }
  throw unprocessable("GitHub installation verification exceeded the page limit.");
}

/** Return only installations this user can authorize; keep org-admin requirements actionable. */
export async function listGitHubDeviceInstallations(fetchImpl: typeof fetch, input: {
  userAccessToken: string;
  appId: number;
}) {
  return (await inspectGitHubDeviceInstallations(fetchImpl, input)).eligible;
}

/** Discover one active installation of this App by identity. */
export async function findGitHubDeviceInstallation(fetchImpl: typeof fetch, input: {
  userAccessToken: string;
  appId: number;
  installationId: number;
}) {
  const installations = await listGitHubDeviceInstallations(fetchImpl, input);
  return installations.find(installation => installation.installationId === input.installationId) ?? null;
}

function classifyCatalogError(response: Response, secondaryRateLimit: boolean) {
  const { status, headers } = response;
  if (status >= 500 || status === 429 || (status === 403 && (secondaryRateLimit
    || headers.get("x-ratelimit-remaining") === "0" || headers.has("retry-after")))) {
    throw unprocessable("GitHub is temporarily unavailable. Try again later.",
      { code: "github_bot_temporarily_unavailable", retryable: true });
  }
  if (status === 404) {
    throw unprocessable("GitHub could not find this installation. Check the installation and reconnect GitHub.",
      { code: "github_installation_unavailable", retryable: false });
  }
  if (status === 403) {
    throw unprocessable("GitHub denied repository access. Review the App installation and its permissions.",
      { code: "github_installation_denied", retryable: false });
  }
  return { code: "github_catalog_request_failed", retryable: false };
}

/** List repositories available to a persisted company-approved installation using a short-lived App token. */
export async function listGitHubAppInstallationRepositories(fetchImpl: typeof fetch, input: {
  appId: string; privateKey: string; installationId: string;
}) {
  const jwt = githubAppJwt(input.appId, input.privateKey);
  const result = await requestGitHubApp<unknown>(
    fetchImpl, jwt, `/app/installations/${encodeURIComponent(input.installationId)}/access_tokens`,
    { method: "POST", body: {} }, { classifyError: classifyCatalogError },
  );
  const credential = z.object({ token: opaqueCredential }).safeParse(result);
  if (!credential.success) throw unprocessable("GitHub could not refresh the approved installation catalog.");
  const token = credential.data.token;
  try {
    const tokenResult = mintedInstallationTokenSchema.safeParse(result);
    if (!tokenResult.success || Date.parse(tokenResult.data.expires_at) <= Date.now()) {
      throw unprocessable("GitHub could not refresh the approved installation catalog.");
    }
    const permissions = tokenResult.data.permissions;
    const repositories: Array<{ repositoryId: string; fullName: string; private: boolean; ownerType?: "personal" | "organization" }> = [];
    for (let page = 1; page <= 100; page++) {
      const parsed = appRepositoryPageSchema.safeParse(await requestGitHubApp<unknown>(
        fetchImpl, token, `/installation/repositories?per_page=100&page=${page}`, {}, { classifyError: classifyCatalogError },
      ));
      if (!parsed.success) throw unprocessable("GitHub returned an invalid approved repository catalog.");
      repositories.push(...parsed.data.repositories.map(repo => ({
        repositoryId: String(repo.id), fullName: repo.full_name,
        private: repo.private,
        ...(repo.owner ? { ownerType: repo.owner.type === "Organization" ? "organization" as const : "personal" as const } : {}),
      })));
      if (parsed.data.repositories.length < 100) return {
        repositories,
        capabilities: permissions ? {
          contents: permissions.contents ?? "none",
          pullRequests: permissions.pull_requests ?? "none",
        } : null,
      };
    }
    throw unprocessable("GitHub repository catalog exceeded the page limit.");
  } finally {
    // Catalog tokens are never persisted or returned; revoke as soon as the
    // bounded catalog read finishes to stop further use of a broad installation
    // credential. A provider outage remains a failure for catalog refresh.
    await retireGitHubInstallationToken(fetchImpl, token).catch(() => undefined);
  }
}

/** Check that the GitHub user has authority to grant Proprio access to this repository. */
export async function verifyGitHubDeviceRepository(fetchImpl: typeof fetch, input: {
  userAccessToken: string;
  installationId: number;
  ownerId: number;
  repository: string;
}) {
  if (![input.installationId, input.ownerId].every(id => githubId.safeParse(id).success)) {
    throw unprocessable("Invalid GitHub installation or repository.");
  }
  for (let page = 1; page <= 100; page++) {
    const result = installationRepositorySchema.safeParse(await requestGitHubApp<unknown>(
      fetchImpl, input.userAccessToken,
      `/user/installations/${input.installationId}/repositories?per_page=100&page=${page}`,
    ));
    if (!result.success) throw unprocessable("GitHub could not verify repository access.");
    const repository = result.data.repositories.find(candidate => candidate.full_name.toLowerCase() === input.repository);
    if (repository) {
      return repository.owner?.id === input.ownerId && repository.permissions?.admin === true
        ? { status: "authorized", repositoryId: repository.id } as const : { status: "denied" } as const;
    }
    if (result.data.repositories.length < 100) return { status: "unavailable" } as const;
  }
  throw unprocessable("GitHub repository verification exceeded the page limit.");
}
