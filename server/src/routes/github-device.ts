import { Router, type Request } from "express";
import type { Db } from "@groktopus/db";
import { isUuidLike } from "@groktopus/shared";
import { z } from "zod";
import { forbidden, notFound } from "../errors.js";
import { accessService } from "../services/access.js";
import { githubDeviceAppConfig } from "../services/github-device-config.js";
import { githubDeviceAttempts, installationChoiceResolution } from "../services/github-device-attempts.js";
import { assertBoard, assertCompanyAccess } from "./authz.js";

const startSchema = z.object({}).strict();

export function githubDeviceRoutes(db: Db, env = process.env) {
  const router = Router();
  const service = githubDeviceAttempts(db);
  const access = accessService(db);
  const path = "/companies/:companyId/github-device";

  const configuredApp = () => githubDeviceAppConfig(env);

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
    res.json({ available: configuredApp() !== null });
  });

  router.get(`${path}/repositories`, async (req, res) => {
    const owner = await authorize(req);
    const app = configuredApp();
    if (!app) throw notFound("GitHub device authorization is unavailable.");
    res.set("Cache-Control", "no-store");
    res.json(await service.listRepositories(owner.companyId, app));
  });

  router.get(`${path}/installations`, async (req, res) => {
    const owner = await authorize(req);
    const app = configuredApp();
    if (!app) throw notFound("GitHub device authorization is unavailable.");
    res.json(await service.listInstallations(owner.companyId, String(app.appId)));
  });

  router.post(`${path}/attempts`, async (req, res) => {
    const owner = await authorize(req);
    const app = configuredApp();
    if (!app) throw notFound("GitHub device authorization is unavailable.");
    res.set("Cache-Control", "no-store");
    startSchema.parse(req.body ?? {});
    res.status(201).json(await service.start(owner, app, async () => { await authorize(req); }));
  });

  router.post(`${path}/attempts/:attemptId/poll`, async (req, res) => {
    const owner = await authorize(req);
    const app = configuredApp();
    if (!app) throw notFound("GitHub device authorization is unavailable.");
    const id = attemptId(req);
    res.set("Cache-Control", "no-store");
    let attempt = await service.pollDevice(owner, app, id, async () => { await authorize(req); });
    if (attempt.status === "awaiting_installation" || attempt.status === "awaiting_installation_selection") {
      const choices = await service.listAttemptInstallations(owner, app, id);
      const resolution = installationChoiceResolution(choices);
      if (resolution.kind === "wait") {
        if (attempt.status === "awaiting_installation_selection") attempt = await service.awaitInstallation(owner, id);
        res.json({ ...attempt, installationUrl: app.installationUrl });
        return;
      }
      if (resolution.kind === "approve") {
        res.json(await service.authorizeInstallation(owner, app, id, String(resolution.installation.installationId), async () => { await authorize(req); }));
        return;
      }
      if (attempt.status !== "awaiting_installation_selection") attempt = await service.requireInstallationSelection(owner, id);
    }
    res.json(attempt);
  });

  router.get(`${path}/attempts/:attemptId/installations`, async (req, res) => {
    const owner = await authorize(req);
    const app = configuredApp();
    if (!app) throw notFound("GitHub device authorization is unavailable.");
    res.set("Cache-Control", "no-store");
    const choices = await service.listAttemptInstallations(owner, app, attemptId(req));
    res.json(choices.map(choice => ({ installationId: String(choice.installationId), accountLogin: choice.ownerLogin })));
  });

  router.post(`${path}/attempts/:attemptId/installations`, async (req, res) => {
    const owner = await authorize(req);
    const app = configuredApp();
    if (!app) throw notFound("GitHub device authorization is unavailable.");
    const { installationId } = z.object({ installationId: z.string().regex(/^[1-9][0-9]*$/).max(16) }).strict().parse(req.body);
    res.set("Cache-Control", "no-store");
    res.json(await service.authorizeInstallation(owner, app, attemptId(req), installationId, async () => { await authorize(req); }));
  });

  router.delete(`${path}/attempts/:attemptId`, async (req, res) => {
    const owner = await authorize(req);
    res.set("Cache-Control", "no-store");
    res.json(await service.cancel(owner, attemptId(req)));
  });

  router.delete(`${path}/installations/:installationId`, async (req, res) => {
    const owner = await authorize(req);
    const app = configuredApp();
    const installationId = z.string().regex(/^[1-9][0-9]*$/).max(16).parse(req.params.installationId);
    const appId = app ? String(app.appId) : z.string().regex(/^[1-9][0-9]*$/).parse(req.query.appId);
    res.json(await service.disconnect(owner, appId, installationId));
  });

  return router;
}
