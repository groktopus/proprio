export interface GitHubDeviceAppConfig {
  clientId: string;
  appId: number;
  privateKey: string;
  appSlug: string;
  installationUrl: string;
}

let controllerApp: GitHubDeviceAppConfig | null = null;

// Called once after environment loading, before startup spawns any tasks.
// Keep the key bound to the configured App, never to a different caller's env.
export function captureGitHubDeviceSigningKey() {
  if (process.env.PROPRIO_GITHUB_DEVICE_PRIVATE_KEY === undefined) return;
  controllerApp = githubDeviceAppConfig(process.env);
  delete process.env.PROPRIO_GITHUB_DEVICE_PRIVATE_KEY;
}

export function githubDeviceAppConfig(env: NodeJS.ProcessEnv = process.env): GitHubDeviceAppConfig | null {
  if (env.PROPRIO_GITHUB_DEVICE_ENABLED !== "true") return null;
  const clientId = env.PROPRIO_GITHUB_DEVICE_CLIENT_ID?.trim();
  const rawAppId = env.PROPRIO_GITHUB_DEVICE_APP_ID?.trim();
  const slug = env.PROPRIO_GITHUB_DEVICE_APP_SLUG?.trim();
  const appId = Number(rawAppId);
  if (!clientId || !/^[A-Za-z0-9]+$/.test(clientId) || !rawAppId || !/^[1-9][0-9]*$/.test(rawAppId)
    || !Number.isSafeInteger(appId) || !slug || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return null;
  const captured = env === process.env && controllerApp?.appId === appId
    && controllerApp.clientId === clientId && controllerApp.appSlug === slug ? controllerApp.privateKey : undefined;
  const privateKey = env.PROPRIO_GITHUB_DEVICE_PRIVATE_KEY?.trim() ?? captured;
  if (!privateKey) return null;
  return {
    clientId, appId, privateKey, appSlug: slug,
    installationUrl: `https://github.com/apps/${slug}/installations/new`,
  };
}
