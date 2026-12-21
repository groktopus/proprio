import { Router, type Request } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import type { Db } from "@groktopus/db";
import { githubNativeManagedSetupSchema, githubNativeSetupSchema, isUuidLike } from "@groktopus/shared";
import { forbidden, notFound } from "../errors.js";
import { accessService } from "../services/access.js";
import { assertAgentConnectionInstallAccess } from "../services/connection-management.js";
import { githubNativeGitService } from "../services/github-native-git.js";
import { githubDeviceAgentGrantService } from "../services/github-device-agent-grants.js";
import { assertBoard, assertCompanyAccess } from "./authz.js";

export function githubNativeGitRoutes(db: Db) {
  const router = Router();
  const service = githubNativeGitService(db);
  const managedService = githubDeviceAgentGrantService(db);
  const access = accessService(db);
  const path = "/companies/:companyId/github-native-git";
  const rateLimitOptions = {
    windowMs: 60_000,
    keyGenerator: (req: Request) => req.actor?.type === "board" && req.actor.userId
      ? `user:${req.actor.userId}`
      : `ip:${ipKeyGenerator(req.socket.remoteAddress ?? "0.0.0.0")}`,
    standardHeaders: "draft-7" as const,
    legacyHeaders: false,
  };
  const readRateLimit = rateLimit({
    ...rateLimitOptions,
    limit: 60,
    message: { error: "Too many GitHub App grant read requests. Try again shortly." },
  });
  const mutationRateLimit = rateLimit({
    ...rateLimitOptions,
    limit: 12,
    message: { error: "Too many GitHub App grant changes. Try again shortly." },
  });

  async function authorize(req: Request, companyId: string, agentId?: string) {
    assertBoard(req);
    assertCompanyAccess(req, companyId);
    const userId = req.actor.userId ?? "local-board";
    if (req.actor.source !== "local_implicit" && !req.actor.isInstanceAdmin
      && !await access.hasPermission(companyId, "user", userId, "tools:manage_connections")) {
      throw forbidden("Managing GitHub App grants requires connection management access.");
    }
    if (agentId) await assertAgentConnectionInstallAccess(db, req.actor, companyId, [agentId]);
    return userId;
  }

  router.get(path, readRateLimit, async (req, res) => {
    const companyId = req.params.companyId as string;
    await authorize(req, companyId);
    res.json(await service.list(companyId));
  });

  router.get(`${path}/eligible-agents`, readRateLimit, async (req, res) => {
    const companyId = req.params.companyId as string;
    await authorize(req, companyId);
    res.json(await service.eligibleAgentIds(companyId));
  });

  router.post(path, mutationRateLimit, async (req, res) => {
    const companyId = req.params.companyId as string;
    const input = githubNativeSetupSchema.parse(req.body);
    const userId = await authorize(req, companyId, input.agentId);
    res.json(await service.configure(companyId, userId, input, async () => {
      await authorize(req, companyId, input.agentId);
    }));
  });

  router.get(`${path}/managed`, readRateLimit, async (req, res) => {
    const companyId = req.params.companyId as string;
    await authorize(req, companyId);
    res.json(await managedService.list(companyId));
  });

  router.get(`${path}/managed/eligible-agents`, readRateLimit, async (req, res) => {
    const companyId = req.params.companyId as string;
    await authorize(req, companyId);
    res.json(await managedService.eligibleAgentIds(companyId));
  });

  router.post(`${path}/managed`, mutationRateLimit, async (req, res) => {
    const companyId = req.params.companyId as string;
    const input = githubNativeManagedSetupSchema.parse(req.body);
    const userId = await authorize(req, companyId, input.agentId);
    res.json(await managedService.configure(companyId, userId, input, async () => {
      await authorize(req, companyId, input.agentId);
    }));
  });

  router.delete(`${path}/managed/:grantId`, mutationRateLimit, async (req, res) => {
    const companyId = req.params.companyId as string;
    const id = req.params.grantId as string;
    await authorize(req, companyId);
    const grant = (await managedService.list(companyId)).find(row => row.id === id);
    if (!grant) throw notFound("GitHub installation grant not found.");
    const userId = await authorize(req, companyId, grant.agentId);
    res.json(await managedService.revoke(companyId, id, userId, async () => {
      await authorize(req, companyId, grant.agentId);
    }));
  });

  router.delete(`${path}/:grantId`, mutationRateLimit, async (req, res) => {
    const companyId = req.params.companyId as string;
    const id = req.params.grantId as string;
    await authorize(req, companyId);
    const grant = isUuidLike(id) && await service.get(companyId, id);
    if (!grant) throw notFound("GitHub App grant not found.");
    const userId = await authorize(req, companyId, grant.agentId);
    res.json(await service.revoke(companyId, id, userId, async () => {
      await authorize(req, companyId, grant.agentId);
    }));
  });

  return router;
}
