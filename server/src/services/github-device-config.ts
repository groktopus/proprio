export interface GitHubDeviceAppConfig {
  clientId: string;
  appId: number;
  privateKey: string;
  appSlug: string;
  installationUrl: string;
}

export function githubDeviceAppConfig(env: NodeJS.ProcessEnv = process.env): GitHubDeviceAppConfig | null {
  const privateKey = env.PROPRIO_GITHUB_DEVICE_PRIVATE_KEY?.trim();
  if (env.PROPRIO_GITHUB_DEVICE_ENABLED !== "true" || !privateKey) return null;
  const clientId = env.PROPRIO_GITHUB_DEVICE_CLIENT_ID?.trim();
  const rawAppId = env.PROPRIO_GITHUB_DEVICE_APP_ID?.trim();
  const slug = env.PROPRIO_GITHUB_DEVICE_APP_SLUG?.trim();
  const appId = Number(rawAppId);
  if (!clientId || !/^[A-Za-z0-9]+$/.test(clientId) || !rawAppId || !/^[1-9][0-9]*$/.test(rawAppId)
    || !Number.isSafeInteger(appId) || !slug || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return null;
  return {
    clientId, appId, privateKey, appSlug: slug,
    installationUrl: `https://github.com/apps/${slug}/installations/new`,
  };
}
