import { setTimeout as delay } from "node:timers/promises";
import { HttpError, unprocessable } from "../src/errors.js";
import { githubNativeRepositorySchema } from "@groktopus/shared";
import {
  findGitHubDeviceInstallation, pollGitHubDeviceAuthorization, startGitHubDeviceAuthorization, verifyGitHubDeviceRepository,
} from "../src/services/github-device-authorization.js";
import { githubAppJwt, mintGitHubRepositoryToken, retireGitHubInstallationToken } from "../src/services/github-app-client.js";
import { githubDeviceAppConfig, verifyGitHubDeviceAppConfiguration } from "../src/services/github-device-runtime-credentials.js";

async function qualify() {
  const repository = githubNativeRepositorySchema.safeParse(process.argv[2]).data;
  const ownerType = process.argv[3];
  const app = githubDeviceAppConfig();
  const slug = process.env.PROPRIO_GITHUB_DEVICE_APP_SLUG;
  if (!repository || !["User", "Organization"].includes(ownerType ?? "") || !app || !slug) {
    throw unprocessable("Configure the qualification GitHub App and provide owner/repository and User or Organization.");
  }
  await verifyGitHubDeviceAppConfiguration(app, slug);
  const challenge = await startGitHubDeviceAuthorization(fetch, app.clientId);
  process.stderr.write(`Open ${challenge.verificationUrl} and enter ${challenge.userCode}.\n`);
  let intervalSeconds = challenge.intervalSeconds;
  const expiresAt = Date.now() + challenge.expiresInSeconds * 1_000;
  while (Date.now() + intervalSeconds * 1_000 < expiresAt) {
    await delay(intervalSeconds * 1_000);
    const result = await pollGitHubDeviceAuthorization(fetch, { clientId: app.clientId, deviceCode: challenge.deviceCode, intervalSeconds });
    if (result.status === "pending") {
      intervalSeconds = result.intervalSeconds;
      continue;
    }
    if (result.status !== "authorized") throw unprocessable(`GitHub returned ${result.status}.`);
    const installation = await findGitHubDeviceInstallation(fetch, {
      userAccessToken: result.userAccessToken, appId: app.appId, ownerLogin: repository.split("/")[0]!,
    });
    if (!installation || installation.ownerType !== ownerType) throw unprocessable("GitHub did not confirm the expected installation owner.");
    const access = await verifyGitHubDeviceRepository(fetch, {
      userAccessToken: result.userAccessToken, installationId: installation.installationId,
      ownerId: installation.ownerId, repository,
    });
    if (access.status !== "authorized") throw unprocessable("GitHub did not confirm repository administrator access.");
    const issued = await mintGitHubRepositoryToken(fetch, githubAppJwt(String(app.appId), app.privateKey), {
      installationId: String(installation.installationId), repository, repositoryId: String(access.repositoryId),
      permissions: { contents: "read" },
    });
    await retireGitHubInstallationToken(fetch, issued.token);
    process.stdout.write(JSON.stringify({ repository, ownerType, repositorySelection: installation.repositorySelection,
      repositoryId: access.repositoryId, installationId: installation.installationId, verified: true }) + "\n");
    return;
  }
  throw unprocessable("GitHub device authorization expired before verification completed.");
}

qualify().catch(error => {
  process.stderr.write(`${error instanceof HttpError ? error.message : "GitHub qualification failed."}\n`);
  process.exitCode = 1;
});
