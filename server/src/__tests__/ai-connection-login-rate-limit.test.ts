import { randomUUID } from "node:crypto";
import type { Db } from "@groktopus/db";
import express from "express";
import request from "supertest";
import { expect, it } from "vitest";
import { aiConnectionRoutes } from "../routes/ai-connections.js";

it("limits subscription sign-in before authorization, with separate caller and poll budgets", async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.actor = { type: "board", source: "session", userId: String(req.headers["x-test-user"] ?? "alice"), companyIds: [] };
    next();
  });
  // Callers lack access to these companies, so authorization needs no database.
  app.use("/api", aiConnectionRoutes({} as Db, {
    deploymentMode: "authenticated", deploymentExposure: "public", trustedLocalStdioRuntimeHost: "",
  }));
  app.use((error: { status?: number; message: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(error.status ?? 500).json({ error: error.message });
  });
  const base = `/api/companies/${randomUUID()}/ai-connections/local`;
  const other = `/api/companies/${randomUUID()}/ai-connections/local`;
  for (let i = 0; i < 12; i++) {
    expect((await request(app).post(`${base}/attempts`).send({})).status).toBe(403);
  }
  for (const route of [`${other}/attempts`, base, `${base}/attempts/${randomUUID()}/code`]) {
    const blocked = await request(app).post(route).send({});
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);
  }
  expect((await request(app).post(base).set("x-test-user", "bob").send({})).status).toBe(403);
  for (let i = 0; i < 36; i++) {
    expect((await request(app).post(`${base}/check`).send({})).status).toBe(403);
  }
  expect((await request(app).post(`${base}/check`).send({})).status).toBe(429);
});
