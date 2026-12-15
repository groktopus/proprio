import express from "express";
import request from "supertest";
import { beforeEach, expect, it, vi } from "vitest";
import { errorHandler } from "../middleware/error-handler.js";
import { githubDeviceRoutes } from "../routes/github-device.js";
import { githubNativeGitRoutes } from "../routes/github-native-git.js";

const fixture = vi.hoisted(() => ({
  hasPermission: vi.fn(),
  listRepositories: vi.fn(),
  listInstallations: vi.fn(),
  start: vi.fn(),
  pollDevice: vi.fn(),
  disconnect: vi.fn(),
}));
vi.mock("../services/access.js", () => ({ accessService: () => fixture }));
vi.mock("../services/github-device-attempts.js", () => ({ githubDeviceAttempts: () => fixture }));

const companyId = "11111111-1111-4111-8111-111111111111";
const path = `/companies/${companyId}/github-device`;
function board(companyIds = [companyId]) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.actor = { type: "board", source: "session", userId: req.get("x-test-user") ?? "member", companyIds };
    next();
  });
  app.use(githubDeviceRoutes({} as never, {
    PROPRIO_GITHUB_DEVICE_ENABLED: "true",
    PROPRIO_GITHUB_DEVICE_CLIENT_ID: "fixtureClient",
    PROPRIO_GITHUB_DEVICE_APP_ID: "123",
    PROPRIO_GITHUB_DEVICE_APP_SLUG: "fixture",
    PROPRIO_GITHUB_DEVICE_PRIVATE_KEY: "test-only",
  }));
  app.use(githubNativeGitRoutes({} as never));
  app.use(errorHandler);
  return request(app);
}

beforeEach(() => {
  vi.resetAllMocks();
  fixture.hasPermission.mockResolvedValue(false);
  fixture.listRepositories.mockResolvedValue([{ fullName: "fixture/private" }]);
});

it("lets members read the project catalog without granting connection management", async () => {
  const client = board();
  await client.get(path + "/repositories").expect("Cache-Control", "no-store")
    .expect(200, [{ fullName: "fixture/private" }]);
  expect(fixture.listRepositories).toHaveBeenCalledWith(companyId, expect.objectContaining({ appId: 123 }));
  await client.post(path + "/attempts").send({}).expect(403);
  await client.delete(path + "/installations/42").expect(403);
  expect(fixture.start).not.toHaveBeenCalled();
  expect(fixture.disconnect).not.toHaveBeenCalled();
});

it("rejects other companies before requesting private repository names", async () => {
  fixture.hasPermission.mockResolvedValue(true);
  await board([]).get(path + "/repositories").expect(403);
  expect(fixture.listRepositories).not.toHaveBeenCalled();
});

it("returns only the approved installation identity fields to managers", async () => {
  fixture.hasPermission.mockResolvedValue(true);
  const account = { appId: "123", installationId: "42", ownerLogin: "fixture", ownerType: "Organization",
    authorizedAt: "2026-12-01T00:00:00.000Z" };
  fixture.listInstallations.mockResolvedValue([{ ...account, authorizedByUserId: "private-id", ownerId: "44" }]);
  await board().get(path + "/installations").expect(200, [account]);
  expect(fixture.listInstallations).toHaveBeenCalledWith(companyId, "123");
});

it("limits attempts per manager without blocking status polling or other managers", async () => {
  fixture.hasPermission.mockResolvedValue(true);
  fixture.start.mockResolvedValue({ status: "pending" });
  fixture.pollDevice.mockResolvedValue({ status: "pending" });
  const client = board();
  for (let index = 0; index < 12; index++) await client.post(path + "/attempts").send({}).expect(201);
  await client.post(path + "/attempts").send({}).expect("Retry-After", /^\d+$/).expect(429);
  expect(fixture.start).toHaveBeenCalledTimes(12);
  await client.post(path + "/attempts").set("x-test-user", "another-manager").send({}).expect(201);
  await client.post(path + "/attempts/" + companyId + "/poll").expect(200);
});

it("shares grant mutation capacity across installations before permission lookups", async () => {
  const client = board();
  const grants = `/companies/${companyId}/github-native-git/managed`;
  for (let index = 0; index < 12; index++) await client.delete(grants + "/" + index).expect(403);
  await client.delete(grants + "/other").expect("Retry-After", /^\d+$/).expect(429);
  expect(fixture.hasPermission).toHaveBeenCalledTimes(12);
  await client.get(grants).expect(403);
  await client.delete(grants + "/other").set("x-test-user", "another-member").expect(403);
});
