import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { verifyGitHubDeviceAppConfiguration } from "./github-device-runtime-credentials.js";

const privateKey = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey
  .export({ format: "pem", type: "pkcs8" }).toString();
const app = { privateKey, clientId: "testClient", appId: 41 };
const identity = { id: 41, slug: "proprio-test", permissions: { contents: "write", issues: "write", pull_requests: "write" } };

describe("GitHub device App registration checks", () => {
  it("verifies signing identity and required write permissions through GitHub", async () => {
    const provider = vi.fn<typeof fetch>().mockResolvedValue(Response.json(identity));
    await verifyGitHubDeviceAppConfiguration(app, identity.slug, provider);
    expect(provider.mock.calls[0]).toEqual([
      "https://api.github.com/app",
      expect.objectContaining({ headers: expect.objectContaining({ authorization: expect.stringMatching(/^Bearer ey/) }) }),
    ]);
  });

  it.each([
    { ...identity, id: 42 },
    { ...identity, slug: "other-app" },
    { ...identity, permissions: { ...identity.permissions, contents: "read" } },
  ])("rejects mismatched or insufficient App registration %#", async (response) => {
    const provider = vi.fn<typeof fetch>().mockResolvedValue(Response.json(response));
    await expect(verifyGitHubDeviceAppConfiguration(app, identity.slug, provider)).rejects.toMatchObject({ status: 422 });
  });
});
