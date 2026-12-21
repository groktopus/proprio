import { closeSync, fstatSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";

export interface GitHubDeviceAppConfig {
  clientId: string;
  appId: number;
  privateKey: string;
  appSlug: string;
  installationUrl: string;
}

let controllerApp: GitHubDeviceAppConfig | null = null;

const dockerSigningKeyFd = 3;

function captureDockerSigningKey() {
  let file;
  try {
    file = fstatSync(dockerSigningKeyFd);
  } catch {
    throw new Error("GitHub App setup requires the default Compose entrypoint and a protected key file.");
  }
  if (!file.isFile() || file.uid !== 0 || (file.mode & 0o7777) !== 0o400) {
    throw new Error("GitHub App setup requires a root-owned regular signing key file with mode 0400.");
  }
  try {
    if (file.size === 0 || file.size > 32_000) {
      throw new Error("GitHub App setup requires a signing key file of up to 32000 bytes.");
    }
    // The entrypoint disables SIGUSR1 inspector activation and limits core file size.
    // Yama blocks ptrace from sibling and descendant tasks with the same UID.
    const ptraceScope = readFileSync("/proc/sys/kernel/yama/ptrace_scope", "utf8").trim();
    const status = readFileSync("/proc/self/status", "utf8");
    const boundingCaps = /^CapBnd:\s*([0-9a-f]+)$/im.exec(status)?.[1];
    const canTrace = boundingCaps === undefined || (BigInt(`0x${boundingCaps}`) & (1n << 19n)) !== 0n;
    const inspectorDisabled = process.execArgv.includes("--disable-sigusr1")
      && !process.execArgv.some((arg) => arg.startsWith("--inspect"));
    if (!/^[123]$/.test(ptraceScope) || canTrace || !process.getuid || process.getuid() === 0
      || !process.getgid || process.getgid() === 0 || !/^NoNewPrivs:\s*1$/m.test(status) || !inspectorDisabled) {
      throw new Error("GitHub App setup requires Linux Yama ptrace restrictions, no SYS_PTRACE capability, no-new-privileges and the default Compose entrypoint.");
    }
    // Linux can ignore RLIMIT_CORE for piped crash handlers. The native module
    // marks this process nondumpable before any key bytes enter its address space.
    try {
      createRequire(import.meta.url)("/usr/local/lib/proprio/github-device-nondumpable.node");
    } catch (cause) {
      throw new Error("GitHub App setup could not disable controller memory dumps. Use the supported Compose image.", { cause });
    }
    const privateKey = readFileSync(dockerSigningKeyFd, "utf8");
    controllerApp = readGitHubDeviceAppConfig(process.env, privateKey);
    if (!controllerApp) throw new Error("GitHub App setup requires a key file and matching App ID, client ID and slug.");
  } finally {
    closeSync(dockerSigningKeyFd);
  }
}

// Called once after environment loading, before startup spawns any tasks.
// Keep the key bound to the configured App, never to a different caller's env.
export function captureGitHubDeviceSigningKey() {
  if (process.env.PROPRIO_GITHUB_DEVICE_CONTAINER === "true") {
    if (process.env.PROPRIO_GITHUB_DEVICE_PRIVATE_KEY?.trim()) {
      throw new Error("GitHub App setup requires a protected key file in Compose. Remove PROPRIO_GITHUB_DEVICE_PRIVATE_KEY and recreate the service.");
    }
    if (process.env.PROPRIO_GITHUB_DEVICE_ENABLED === "true" && !controllerApp) {
      if (process.env.PROPRIO_GITHUB_DEVICE_KEY_OVERLAY !== "true") {
        throw new Error("GitHub App setup requires the GitHub App Compose override for this layout. See doc/DOCKER.md.");
      }
      captureDockerSigningKey();
    }
    return;
  }
  if (process.env.PROPRIO_GITHUB_DEVICE_PRIVATE_KEY === undefined) return;
  controllerApp = githubDeviceAppConfig(process.env);
  delete process.env.PROPRIO_GITHUB_DEVICE_PRIVATE_KEY;
}

export function githubDeviceAppConfig(env: NodeJS.ProcessEnv = process.env): GitHubDeviceAppConfig | null {
  return readGitHubDeviceAppConfig(env, env.PROPRIO_GITHUB_DEVICE_CONTAINER === "true"
    ? undefined : env.PROPRIO_GITHUB_DEVICE_PRIVATE_KEY);
}

function readGitHubDeviceAppConfig(env: NodeJS.ProcessEnv, primaryKey: string | undefined): GitHubDeviceAppConfig | null {
  if (env.PROPRIO_GITHUB_DEVICE_ENABLED !== "true") return null;
  const clientId = env.PROPRIO_GITHUB_DEVICE_CLIENT_ID?.trim();
  const rawAppId = env.PROPRIO_GITHUB_DEVICE_APP_ID?.trim();
  const slug = env.PROPRIO_GITHUB_DEVICE_APP_SLUG?.trim();
  const appId = Number(rawAppId);
  if (!clientId || !/^[A-Za-z0-9]+$/.test(clientId) || !rawAppId || !/^[1-9][0-9]*$/.test(rawAppId)
    || !Number.isSafeInteger(appId) || !slug || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return null;
  const captured = env === process.env && controllerApp?.appId === appId
    && controllerApp.clientId === clientId && controllerApp.appSlug === slug ? controllerApp.privateKey : undefined;
  const privateKey = primaryKey?.trim() ?? captured;
  if (!privateKey) return null;
  return {
    clientId, appId, privateKey, appSlug: slug,
    installationUrl: `https://github.com/apps/${slug}/installations/new`,
  };
}
