import { Router, type Request } from "express";
import type { Db } from "@groktopus/db";
import { githubNativeRepositorySchema, isUuidLike } from "@groktopus/shared";
import { z } from "zod";
import { forbidden, notFound } from "../errors.js";
import { accessService } from "../services/access.js";
import { githubDeviceAppConfig, verifyGitHubDeviceAppConfiguration } from "../services/github-device-runtime-credentials.js";
import { githubDeviceAttempts } from "../services/github-device-attempts.js";
import { assertBoard, assertCompanyAccess } from "./authz.js";

const startSchema = z.object({ repository: githubNativeRepositorySchema }).strict();
const appSlugSchema = z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{0,99}$/);

export function githubDeviceRoutes(db: Db, env = process.env) {
  const router = Router();
  const service = githubDeviceAttempts(db);
  const access = accessService(db);
  const path = "/companies/:companyId/github-device";
  const appSlug = appSlugSchema.safeParse(env.PROPRIO_GITHUB_DEVICE_APP_SLUG).data;
  const installationUrl = appSlug ? `https://github.com/apps/${appSlug}/installations/new` : null;

  async function authorize(req: Request) {
    const companyId = String(req.params.companyId);
    if (!isUuidLike(companyId)) throw notFound("Company not found.");
    assertBoard(req);
    assertCompanyAccess(req, companyId);
    const userId = req.actor.userId ?? (req.actor.source === "local_implicit" ? "local-board" : null);
    if (!userId || (req.actor.source !== "local_implicit" && !req.actor.isInstanceAdmin
      && !await access.hasPermission(companyId, "user", userId, "tools:manage_connections"))) {
      throw forbidden("Managing GitHub connections requires connection management access.");
    }
    return { companyId, userId };
  }

  function attemptId(req: Request) {
    const id = String(req.params.attemptId);
    if (!isUuidLike(id)) throw notFound("GitHub authorization attempt not found.");
    return id;
  }

  router.get(path, async (req, res) => {
    await authorize(req);
    res.json({ available: githubDeviceAppConfig(env) !== null && installationUrl !== null });
  });

  router.get(`${path}/repositories`, async (req, res) => {
    const owner = await authorize(req);
    const app = githubDeviceAppConfig(env);
    const repositories = await service.listRepositories(owner.companyId);
    res.json(repositories.map(binding => ({
      ...binding,
      ready: app !== null && binding.appId === String(app.appId),
    })));
  });

  router.post(`${path}/attempts`, async (req, res) => {
    const owner = await authorize(req);
    const app = githubDeviceAppConfig(env);
    if (!app || !appSlug) throw notFound("GitHub device authorization is unavailable.");
    const input = startSchema.parse(req.body);
    await verifyGitHubDeviceAppConfiguration(app, appSlug);
    res.set("Cache-Control", "no-store");
    res.status(201).json(await service.start(owner, app, input));
  });

  router.post(`${path}/attempts/:attemptId/poll`, async (req, res) => {
    const owner = await authorize(req);
    const app = githubDeviceAppConfig(env);
    if (!app) throw notFound("GitHub device authorization is unavailable.");
    const id = attemptId(req);
    res.set("Cache-Control", "no-store");
    const attempt = await service.pollDevice(owner, app, id);
    const result = attempt.status === "awaiting_installation"
      ? await service.verifyInstallation(owner, app, id, async () => { await authorize(req); })
      : attempt;
    res.json(result.status === "awaiting_installation" ? { ...result, installationUrl } : result);
  });

  router.delete(`${path}/attempts/:attemptId`, async (req, res) => {
    const owner = await authorize(req);
    res.set("Cache-Control", "no-store");
    res.json(await service.cancel(owner, attemptId(req)));
  });

  router.delete(`${path}/repositories/:owner/:repository`, async (req, res) => {
    const owner = await authorize(req);
    const repository = githubNativeRepositorySchema.parse(`${req.params.owner}/${req.params.repository}`);
    const appId = z.string().regex(/^[1-9][0-9]*$/).parse(req.query.appId);
    res.json(await service.disconnect(owner, appId, repository));
  });

  return router;
}
