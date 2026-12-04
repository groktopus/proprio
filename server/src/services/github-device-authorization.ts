import { z } from "zod";
import { unprocessable } from "../errors.js";
import { requestGitHubApp } from "./github-app-client.js";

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
const installationListSchema = z.object({ installations: z.array(z.unknown()) });
const installationRepositorySchema = z.object({
  repositories: z.array(z.object({
    id: githubId,
    full_name: z.string(),
    owner: z.object({ id: githubId }).optional(),
    permissions: z.object({ admin: z.boolean() }).optional(),
  })),
});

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

/** Discover an active installation of this App through the authorizing user's GitHub session. */
export async function findGitHubDeviceInstallation(fetchImpl: typeof fetch, input: {
  userAccessToken: string;
  appId: number;
  ownerLogin: string;
}) {
  if (!githubId.safeParse(input.appId).success) {
    throw unprocessable("Invalid GitHub App or account.");
  }
  for (let page = 1; page <= 100; page++) {
    const list = installationListSchema.safeParse(await requestGitHubApp<unknown>(
      fetchImpl, input.userAccessToken, `/user/installations?per_page=100&page=${page}`,
    ));
    if (!list.success) throw unprocessable("GitHub could not verify installation access.");
    for (const item of list.data.installations) {
      const installation = installationSchema.safeParse(item);
      if (!installation.success) continue;
      const data = installation.data;
      if (data.app_id === input.appId && data.account.login.toLowerCase() === input.ownerLogin && data.suspended_at === null) {
        return {
          installationId: data.id,
          ownerId: data.account.id,
          ownerLogin: data.account.login,
          ownerType: data.account.type,
          repositorySelection: data.repository_selection,
        };
      }
    }
    if (list.data.installations.length < 100) return null;
  }
  throw unprocessable("GitHub installation verification exceeded the page limit.");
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
