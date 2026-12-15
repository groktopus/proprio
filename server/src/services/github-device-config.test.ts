import { execFileSync } from "node:child_process";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

const settings = {
  PROPRIO_GITHUB_DEVICE_ENABLED: "true",
  PROPRIO_GITHUB_DEVICE_APP_ID: "42",
  PROPRIO_GITHUB_DEVICE_CLIENT_ID: "IvFixture",
  PROPRIO_GITHUB_DEVICE_APP_SLUG: "fixture",
};

it("keeps the signing key in the controller when children inherit the environment", async () => {
  const config = await import("./github-device-config.js");
  for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
  vi.stubEnv("PROPRIO_GITHUB_DEVICE_PRIVATE_KEY", "fixture-key");
  config.captureGitHubDeviceSigningKey();
  config.captureGitHubDeviceSigningKey();
  expect(config.githubDeviceAppConfig()?.privateKey).toBe("fixture-key");
  expect(config.githubDeviceAppConfig(settings)).toBeNull();
  const inherited = execFileSync(process.execPath, ["-e",
    "process.stdout.write(String('PROPRIO_GITHUB_DEVICE_PRIVATE_KEY' in process.env))"], { encoding: "utf8" });
  expect(inherited).toBe("false");
  vi.stubEnv("PROPRIO_GITHUB_DEVICE_APP_ID", "43");
  expect(config.githubDeviceAppConfig()).toBeNull();
});

it("discards a disabled deployment's key instead of retaining it for later use", async () => {
  const config = await import("./github-device-config.js");
  for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
  vi.stubEnv("PROPRIO_GITHUB_DEVICE_ENABLED", "false");
  vi.stubEnv("PROPRIO_GITHUB_DEVICE_PRIVATE_KEY", "unused");
  config.captureGitHubDeviceSigningKey();
  expect(process.env.PROPRIO_GITHUB_DEVICE_PRIVATE_KEY).toBeUndefined();
  vi.stubEnv("PROPRIO_GITHUB_DEVICE_ENABLED", "true");
  expect(config.githubDeviceAppConfig()).toBeNull();
});
