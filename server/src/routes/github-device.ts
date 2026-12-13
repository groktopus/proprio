import { Router, type Request } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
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
  // Bound device authorization and catalog reads before permission checks or
  // GitHub calls. Share budgets by board user across company paths; anonymous
  // or malformed actors fall back to the socket address.
  const rateLimitOptions = {
    windowMs: 60_000,
    keyGenerator: (req: Request) => req.actor?.type === "board" && req.actor.userId
      ? `user:${req.actor.userId}`
      : `ip:${ipKeyGenerator(req.socket.remoteAddress ?? "0.0.0.0")}`,
    standardHeaders: "draft-7" as const,
    legacyHeaders: false,
    message: { error: "Too many GitHub connection requests. Try again shortly." },
  };
  const readRateLimit = rateLimit({ ...rateLimitOptions, limit: 60 });
  const mutationRateLimit = rateLimit({ ...rateLimitOptions, limit: 12 });

  const configuredApp = () => githubDeviceAppConfig(env);

  async function authorize(req: Request, requireManagement = true) {
    const companyId = String(req.params.companyId);
    if (!isUuidLike(companyId)) throw notFound("Company not found.");
    assertBoard(req);
    assertCompanyAccess(req, companyId);
    const userId = req.actor.userId ?? (req.actor.source === "local_implicit" ? "local-board" : null);
    if (!userId || (requireManagement && req.actor.source !== "local_implicit" && !req.actor.isInstanceAdmin
      && !await access.hasPermission(companyId, "user", userId, "tools:manage_connections"))) {
      throw forbidden(requireManagement
        ? "Managing GitHub connections requires connection management access."
        : "Company membership is required to view GitHub repositories.");
    }
    return { companyId, userId };
  }

  function attemptId(req: Request) {
    const id = String(req.params.attemptId);
    if (!isUuidLike(id)) throw notFound("GitHub authorization attempt not found.");
    return id;
  }

  router.get(path, readRateLimit, async (req, res) => {
    await authorize(req);
    res.json({ available: configuredApp() !== null });
  });

  router.get(`${path}/repositories`, readRateLimit, async (req, res) => {
    // Project editors need to see the company-approved repository catalog, but
    // only connection managers can authorize, select installations, or revoke.
    const owner = await authorize(req, false);
    const app = configuredApp();
    if (!app) throw notFound("GitHub device authorization is unavailable.");
    res.set("Cache-Control", "no-store");
    res.json(await service.listRepositories(owner.companyId, app));
  });

  router.get(`${path}/installations`, readRateLimit, async (req, res) => {
    const owner = await authorize(req);
    const app = configuredApp();
    if (!app) throw notFound("GitHub device authorization is unavailable.");
    res.set("Cache-Control", "no-store");
    res.json((await service.listInstallations(owner.companyId, String(app.appId))).map(installation => ({
      appId: installation.appId,
      installationId: installation.installationId,
      ownerLogin: installation.ownerLogin,
      ownerType: installation.ownerType,
      authorizedAt: installation.authorizedAt,
    })));
  });

  router.post(`${path}/attempts`, mutationRateLimit, async (req, res) => {
    const owner = await authorize(req);
    const app = configuredApp();
    if (!app) throw notFound("GitHub device authorization is unavailable.");
    res.set("Cache-Control", "no-store");
    startSchema.parse(req.body ?? {});
    res.status(201).json(await service.start(owner, app, async () => { await authorize(req); }));
  });

  router.post(`${path}/attempts/:attemptId/poll`, readRateLimit, async (req, res) => {
    const owner = await authorize(req);
    const app = configuredApp();
    if (!app) throw notFound("GitHub device authorization is unavailable.");
    const id = attemptId(req);
    res.set("Cache-Control", "no-store");
    let attempt = await service.pollDevice(owner, app, id, async () => { await authorize(req); });
    if (attempt.status === "awaiting_installation" || attempt.status === "awaiting_installation_selection") {
      const { eligible, awaitingOrgApproval } = await service.inspectAttemptInstallations(owner, app, id);
      const resolution = installationChoiceResolution(eligible);
      if (resolution.kind === "wait") {
        const approvedIds = new Set((await service.listInstallations(owner.companyId, String(app.appId)))
          .map(installation => installation.installationId));
        const previouslyApproved = awaitingOrgApproval.filter(candidate => approvedIds.has(String(candidate.installationId)));
        if (previouslyApproved.length === 1) {
          const reused = await service.completeUsingExistingApproval(
            owner, app, id, String(previouslyApproved[0]!.installationId), async () => { await authorize(req); },
          );
          if (reused.reused) {
            res.json(reused.attempt);
            return;
          }
        }
        if (attempt.status === "awaiting_installation_selection") attempt = await service.awaitInstallation(owner, id);
        res.json({
          ...attempt,
          status: awaitingOrgApproval.length ? "awaiting_org_approval" : attempt.status,
          ...(awaitingOrgApproval.length ? { pendingOrganizations: awaitingOrgApproval.map(({ accountLogin, ownerType }) => ({ accountLogin, ownerType })) } : {}),
          installationUrl: app.installationUrl,
        });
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

  router.get(`${path}/attempts/:attemptId/installations`, readRateLimit, async (req, res) => {
    const owner = await authorize(req);
    const app = configuredApp();
    if (!app) throw notFound("GitHub device authorization is unavailable.");
    res.set("Cache-Control", "no-store");
    const choices = await service.listAttemptInstallations(owner, app, attemptId(req));
    res.json(choices.map(choice => ({ installationId: String(choice.installationId), accountLogin: choice.ownerLogin })));
  });

  router.post(`${path}/attempts/:attemptId/installations`, mutationRateLimit, async (req, res) => {
    const owner = await authorize(req);
    const app = configuredApp();
    if (!app) throw notFound("GitHub device authorization is unavailable.");
    const { installationId } = z.object({ installationId: z.string().regex(/^[1-9][0-9]*$/).max(16) }).strict().parse(req.body);
    res.set("Cache-Control", "no-store");
    res.json(await service.authorizeInstallation(owner, app, attemptId(req), installationId, async () => { await authorize(req); }));
  });

  router.delete(`${path}/attempts/:attemptId`, mutationRateLimit, async (req, res) => {
    const owner = await authorize(req);
    res.set("Cache-Control", "no-store");
    res.json(await service.cancel(owner, attemptId(req)));
  });

  router.delete(`${path}/installations/:installationId`, mutationRateLimit, async (req, res) => {
    const owner = await authorize(req);
    const app = configuredApp();
    const installationId = z.string().regex(/^[1-9][0-9]*$/).max(16).parse(req.params.installationId);
    const appId = app ? String(app.appId) : z.string().regex(/^[1-9][0-9]*$/).parse(req.query.appId);
    res.json(await service.disconnect(owner, appId, installationId));
  });

  return router;
}
