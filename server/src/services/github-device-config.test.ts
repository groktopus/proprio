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

it("refuses a Compose process environment key", async () => {
  const config = await import("./github-device-config.js");
  for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
  vi.stubEnv("PROPRIO_GITHUB_DEVICE_CONTAINER", "true");
  vi.stubEnv("PROPRIO_GITHUB_DEVICE_PRIVATE_KEY", "fixture-key");
  expect(() => config.captureGitHubDeviceSigningKey()).toThrow(/protected key file/);
  expect(config.githubDeviceAppConfig()).toBeNull();
});

it.each([
  { uid: 1000, mode: 0o100400, regular: true },
  { uid: 0, mode: 0o100440, regular: true },
  { uid: 0, mode: 0o020400, regular: false },
])("refuses a signing descriptor without exclusive root ownership (%j)", async ({ uid, mode, regular }) => {
  for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
  vi.stubEnv("PROPRIO_GITHUB_DEVICE_CONTAINER", "true");
  vi.stubEnv("PROPRIO_GITHUB_DEVICE_KEY_OVERLAY", "true");
  vi.stubEnv("PROPRIO_GITHUB_DEVICE_PRIVATE_KEY", undefined);
  const closeSync = vi.fn();
  const readFileSync = vi.fn();
  vi.doMock("node:fs", () => ({
    closeSync,
    fstatSync: () => ({ uid, mode, isFile: () => regular }),
    readFileSync,
  }));
  try {
    const config = await import("./github-device-config.js");
    expect(() => config.captureGitHubDeviceSigningKey()).toThrow(/root-owned regular signing key file with mode 0400/);
    expect(readFileSync).not.toHaveBeenCalled();
    expect(closeSync).not.toHaveBeenCalled();
    expect(config.githubDeviceAppConfig()).toBeNull();
  } finally {
    vi.doUnmock("node:fs");
  }
});

it.skipIf(process.platform !== "linux").each([
  { ptraceScope: "1", dumpProtection: true, error: null },
  { ptraceScope: "0", dumpProtection: true, error: /Yama ptrace restrictions/ },
  { ptraceScope: "1", dumpProtection: false, error: /could not disable controller memory dumps/ },
])("checks Compose isolation before reading the key (ptrace=$ptraceScope, nondumpable=$dumpProtection)", async ({ ptraceScope, dumpProtection, error }) => {
  for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
  vi.stubEnv("PROPRIO_GITHUB_DEVICE_CONTAINER", "true");
  vi.stubEnv("PROPRIO_GITHUB_DEVICE_PRIVATE_KEY", undefined);
  vi.stubEnv("PROPRIO_GITHUB_DEVICE_KEY_OVERLAY", "true");
  const close = vi.fn();
  const loadBinding = vi.fn(() => {
    if (!dumpProtection) throw new Error("fixture: requested dump protection failed");
  });
  vi.doMock("node:module", async (importOriginal) => ({
    ...await importOriginal<typeof import("node:module")>(),
    createRequire: () => loadBinding,
  }));
  const read = vi.fn((source: number | string) => {
    if (source === "/proc/sys/kernel/yama/ptrace_scope") return ptraceScope;
    if (source === "/proc/self/status") return "CapBnd:\t0000000000000000\nNoNewPrivs:\t1\n";
    if (source === 3) {
      expect(loadBinding).toHaveBeenCalledExactlyOnceWith("/usr/local/lib/proprio/github-device-nondumpable.node");
      return "fixture-key";
    }
    throw new Error("Unexpected fixture file");
  });
  vi.doMock("node:fs", () => ({
    closeSync: close,
    fstatSync: () => ({ isFile: () => true, uid: 0, mode: 0o100400, size: 11 }),
    readFileSync: read,
  }));
  const uid = vi.spyOn(process, "getuid").mockReturnValue(1000);
  const gid = vi.spyOn(process, "getgid").mockReturnValue(1000);
  const previousArgs = process.execArgv;
  process.execArgv = ["--disable-sigusr1"];
  try {
    const config = await import("./github-device-config.js");
    if (!error) {
      config.captureGitHubDeviceSigningKey();
      expect(config.githubDeviceAppConfig()?.privateKey).toBe("fixture-key");
      expect(process.env.PROPRIO_GITHUB_DEVICE_PRIVATE_KEY).toBeUndefined();
      expect(read).toHaveBeenCalledWith(3, "utf8");
    } else {
      expect(() => config.captureGitHubDeviceSigningKey()).toThrow(error);
      expect(config.githubDeviceAppConfig()).toBeNull();
      expect(read).not.toHaveBeenCalledWith(3, "utf8");
    }
    expect(close).toHaveBeenCalledExactlyOnceWith(3);
  } finally {
    process.execArgv = previousArgs;
    uid.mockRestore();
    gid.mockRestore();
    vi.doUnmock("node:fs");
    vi.doUnmock("node:module");
  }
});
