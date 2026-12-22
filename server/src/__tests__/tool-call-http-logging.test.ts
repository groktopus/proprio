import { ok } from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activityLog, agentApiKeys, boardApiKeys, createDb } from "@groktopus/db";
import { and, eq, sql } from "drizzle-orm";
import express, { Router } from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createLocalAgentJwt } from "../agent-auth-jwt.js";
import { createApp } from "../app.js";
import { httpLogger } from "../middleware/logger.js";
import { publicMcpIngressRoutes } from "../routes/public-mcp.js";
import * as sentry from "../sentry.js";
import { createMcpApiDispatch, publicMcpCapabilities, type createPublicMcpExecutor } from "../services/public-mcp/capabilities.js";
import { object } from "../services/public-mcp/contracts.js";
import type { McpPrincipal, PublicMcpOAuth } from "../services/public-mcp/oauth.js";
import { ToolGatewayHttpError, type ToolGatewayService } from "../services/tool-gateway.js";
import { createLocalDiskStorageProvider } from "../storage/local-disk-provider.js";
import { createStorageService } from "../storage/service.js";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";
import { startRunnerApiTestServer } from "./helpers/runner-api-server.js";

const chunks = vi.hoisted(() => [] as string[]);
beforeEach(() => { chunks.length = 0; });
vi.mock("../middleware/logger.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../middleware/logger.js")>();
  const { Writable } = await import("node:stream");
  const { default: pino } = await import("pino");
  const { HTTP_LOG_REDACT_PATHS } = await import("../middleware/http-log-redaction.js");
  const stream = new Writable({ write(chunk, _encoding, callback) { chunks.push(chunk.toString()); callback(); } });
  return { ...actual, httpLogger: actual.createHttpLogger(pino({ redact: [...HTTP_LOG_REDACT_PATHS] }, stream)) };
});

const support = await getEmbeddedPostgresTestSupport();

describe.skipIf(!support.supported)("assembled app tool-call HTTP logging", () => {
  it("logs both an HTTP 200 tool failure and a parser rejection once, without content", async () => {
    const database = await startEmbeddedPostgresTestDatabase("tool-call-http-logging-");
    const db = createDb(database.connectionString);
    const directory = await mkdtemp(join(tmpdir(), "tool-call-http-storage-"));
    let app: Awaited<ReturnType<typeof createApp>> | undefined;
    try {
      app = await createApp(db, {
        uiMode: "none", serverPort: 0, bindHost: "127.0.0.1", allowedHostnames: ["127.0.0.1"],
        deploymentMode: "authenticated", deploymentExposure: "private", authReady: true, companyDeletionEnabled: false,
        managedPluginAutoInstall: [], storageService: createStorageService(createLocalDiskStorageProvider(directory)),
        decisionServiceOptions: { wakeOriginAgent: async () => null }, serverMetricsEnabled: false,
      });
      await app.locals.bundledPluginsStartup;
      const execute = vi.spyOn(app.locals.toolGateway as ToolGatewayService, "executeTool")
        .mockRejectedValueOnce(new ToolGatewayHttpError(502, "fixture-error-canary", "tool_error"));
      const failure = await request(app).post(`/mcp/gateways/gw_${"a".repeat(32)}`)
        .set("Authorization", "Bearer fixture-header-canary")
        .send({ jsonrpc: "2.0", id: "fixture-rpc-id-canary", method: "tools/call",
          params: { name: "fixture.tool", arguments: { text: "fixture-body-canary" } } }).expect(200);
      expect(failure.body.result).toEqual({
        isError: true, content: [{ type: "text", text: "fixture-error-canary" }],
      });
      await request(app).post("/api/tool-gateway/tools/call").type("json").send('{"field":"fixture-parser-canary",}').expect(400);
      expect(execute).toHaveBeenCalledOnce();

      const output = chunks.join("");
      expect(output).not.toMatch(/fixture-\S+-canary/);
      const records = output.trim().split("\n").map(line => JSON.parse(line));
      expect(records).toHaveLength(2);
      expect(records[0]).toMatchObject({
        level: 40,
        req: { id: expect.any(Number), url: "/mcp/gateways/:gatewayPublicId" },
        res: { statusCode: 200 },
        errorCode: "tool_call_failed",
      });
      expect(records[1]).toMatchObject({
        req: { id: expect.any(Number), url: "/api/tool-gateway/tools/call" },
        res: { statusCode: 400 },
        errorCode: "tool_call_rejected",
      });
    } finally {
      await app?.locals.proprioShutdown?.();
      await db.$client.end();
      await database.cleanup();
      await rm(directory, { recursive: true, force: true });
    }
  }, 120_000);

  it("keeps denied and crashed project-tool writes private without changing authority or audit", async () => {
    const secret = process.env.PROPRIO_AGENT_JWT_SECRET;
    const apiUrl = process.env.PROPRIO_API_URL;
    process.env.PROPRIO_AGENT_JWT_SECRET = randomUUID();
    const capture = vi.spyOn(sentry, "captureException").mockImplementation(() => {});
    let server: Awaited<ReturnType<typeof startRunnerApiTestServer>> | undefined;
    try {
      server = await startRunnerApiTestServer();
      process.env.PROPRIO_API_URL = server.apiUrl;
      const f = await server.fixture({ conversation: true, disableWakeOnDemand: true });
      const token = createLocalAgentJwt(f.agentId, f.companyId, "proprio_runner", f.runId, f.responsibleUserId)!;
      const boardToken = `pcp_board_${randomUUID()}`;
      const agentKey = `pcp_agent_${randomUUID()}`;
      const digest = (value: string) => createHash("sha256").update(value).digest("hex");
      await server.db.insert(boardApiKeys).values({
        userId: f.responsibleUserId!, name: "Fixture board key",
        keyHash: digest(boardToken),
      });
      await server.db.insert(agentApiKeys).values({
        companyId: f.companyId, agentId: f.agentId, responsibleUserId: f.responsibleUserId,
        name: "Fixture agent key", keyHash: digest(agentKey),
      });
      const client = request(server.apiUrl);
      const flags = { projectId: f.foreignProjectId, idempotencyKey: "project-logging-test", status: "backlog" };
      const invoke = (credential: string, arguments_: Record<string, unknown>) => client.post("/api/mcp/project-tools")
        .set("Authorization", `Bearer ${credential}`).set("X-Proprio-Run-Id", f.runId)
        .send({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "create_task", arguments: arguments_ } });

      const response = await invoke(token, {
        ...flags, title: "project-title-canary", description: "project-description-canary",
      }).expect(200);
      expect(response.body.result).toMatchObject({ isError: true, content: [{ type: "text", text: expect.stringMatching(/project.*not found/i) }] });
      for (const credential of [boardToken, agentKey]) {
        await invoke(credential, { ...flags, title: "project-denied-canary" }).expect(403);
      }
      const issuePath = `/api/companies/${f.companyId}/issues`;
      for (const [credential, diagnostic] of [[boardToken, "board"], [agentKey, "agent key"]]) {
        await client.post(issuePath).set("Authorization", `Bearer ${credential}`)
          .send({ ...flags, title: `${diagnostic} task diagnostic` }).expect(404);
      }

      await server.db.execute(sql`CREATE FUNCTION fixture_tool_write_failure() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'Synthetic parameter: %', NEW.description; END; $$`);
      await server.db.execute(sql`CREATE TRIGGER fixture_tool_write_failure BEFORE INSERT ON issues
        FOR EACH ROW WHEN (NEW.title = 'project-crash-title-canary') EXECUTE FUNCTION fixture_tool_write_failure()`);
      const crashed = await invoke(token, {
        ...flags, projectId: f.projectId, idempotencyKey: "crash", title: "project-crash-title-canary",
        description: "project-crash-description-canary",
      }).expect(200);
      expect(crashed.body.result).toEqual({ isError: true, content: [{ type: "text", text: "Internal server error" }] });
      expect(capture).toHaveBeenCalledOnce();
      const [exception] = capture.mock.calls[0]!;
      ok(exception instanceof Error);
      expect(`${exception.stack}\n${JSON.stringify(exception)}`).not.toMatch(/project-crash-\S+-canary/);
      expect(exception).toMatchObject({
        diagnostics: { routeFamily: "run_content_write", status: 500, originFrames: [] },
      });

      const accepted = await invoke(token, {
        ...flags, projectId: f.projectId, idempotencyKey: "success", title: "Synthetic accepted task",
      }).expect(200);
      const created = accepted.body.result.structuredContent;
      expect(created).toMatchObject({ companyId: f.companyId, projectId: f.projectId, createdByAgentId: f.agentId });
      const [audit] = await server.db.select().from(activityLog)
        .where(and(eq(activityLog.entityId, created.id), eq(activityLog.action, "issue.created")));
      expect(audit).toMatchObject({ companyId: f.companyId, actorType: "agent", actorId: f.agentId, runId: f.runId });

      const output = chunks.join("");
      expect(output).not.toMatch(/project-\S+-canary/);
      const records = output.trim().split("\n").map(line => JSON.parse(line));
      expect(records.filter(log => log.req.url === "/api/mcp/project-tools" && log.res.statusCode === 200)).toEqual([
        expect.objectContaining({ errorCode: "tool_call_failed", res: { statusCode: 200 } }),
        expect.objectContaining({ errorCode: "tool_call_failed", res: { statusCode: 200 } }),
        expect.not.objectContaining({ errorCode: expect.anything() }),
      ]);
      expect(records.filter(log => log.req.url === issuePath && log.res.statusCode >= 400)).toEqual([
        expect.objectContaining({ errorCode: "request_rejected", res: { statusCode: 404 } }),
        expect.objectContaining({ reqBody: expect.objectContaining({ title: "board task diagnostic" }) }),
        expect.objectContaining({ reqBody: expect.objectContaining({ title: "agent key task diagnostic" }) }),
        expect.objectContaining({ errorCode: "request_server_error", res: { statusCode: 500 } }),
      ]);
      chunks.length = 0;
      for (const [method, path] of [
        ["post", `/api/companies/${f.companyId}/projects`],
        ["put", `/api/issues/${f.issueId}/title`],
      ] as const) {
        for (const [caller, credential] of [["run", token], ["board", boardToken], ["agent-key", agentKey]] as const) {
          const reply = await client[method](path).set("Authorization", `Bearer ${credential}`)
            .send({ name: null, title: null, fixture: `${caller} validation diagnostic` });
          expect(reply.status).toBeGreaterThanOrEqual(400);
          expect(reply.status).toBeLessThan(500);
        }
      }
      const validationLogs = chunks.join("").trim().split("\n").map(line => JSON.parse(line));
      expect(validationLogs).toHaveLength(6);
      for (const index of [0, 3]) {
        expect(validationLogs[index]).toMatchObject({ errorCode: "request_rejected" });
        expect(validationLogs[index]).not.toHaveProperty("reqBody");
        expect(validationLogs[index]).not.toHaveProperty("errorContext");
        expect(validationLogs[index + 1].reqBody).toMatchObject({ fixture: "board validation diagnostic" });
        expect(validationLogs[index + 2].reqBody).toMatchObject({ fixture: "agent-key validation diagnostic" });
      }
    } finally {
      capture.mockRestore();
      await server?.close();
      if (secret === undefined) delete process.env.PROPRIO_AGENT_JWT_SECRET; else process.env.PROPRIO_AGENT_JWT_SECRET = secret;
      if (apiUrl === undefined) delete process.env.PROPRIO_API_URL; else process.env.PROPRIO_API_URL = apiUrl;
    }
  }, 120_000);
});

it.each([false, true])("keeps assistant comment crash details out of logs (modern MCP = %s)", async (modern) => {
  const capture = vi.spyOn(sentry, "captureException").mockImplementation(() => {});
  try {
    const api = Router();
    const body = "assistant-comment-canary";
    api.post("/issues/:id/comments", (req, _res, next) => {
      expect(req.body.body).toBe(body);
      next(new TypeError(`Synthetic query failure with parameter: ${req.body.body}`));
    });
    const name = "proprio_add_comment";
    const origin = "https://fixture.invalid";
    const addComment = publicMcpCapabilities.find(tool => tool.name === name)!;
    const principal = { actor: { type: "board", source: "mcp_oauth" } } as McpPrincipal;
    const oauth = {
      config: { origin, resource: `${origin}/mcp/proprio` },
      assertEnabled: async () => {},
      authenticate: async () => principal,
    } satisfies Pick<PublicMcpOAuth, "config" | "assertEnabled" | "authenticate">;
    const execute: ReturnType<typeof createPublicMcpExecutor> = (_token, _name, args) =>
      addComment.run(principal, object(args), createMcpApiDispatch(api), origin);
    const app = express().use(httpLogger).use(express.json()).use(publicMcpIngressRoutes(oauth as unknown as PublicMcpOAuth, execute));
    const call = request(app).post("/mcp/proprio").set("Authorization", "Bearer assistant-header-canary")
      .set("Accept", "application/json, text/event-stream");
    const version = "2026-07-28";
    if (modern) call.set("Mcp-Protocol-Version", version).set("Mcp-Method", "tools/call").set("Mcp-Name", name);
    const response = await call.send({
      jsonrpc: "2.0", id: "assistant-request-canary", method: "tools/call", params: {
        name, arguments: { taskId: randomUUID(), requestId: randomUUID(), body },
        ...(modern ? { _meta: {
          "io.modelcontextprotocol/protocolVersion": version,
          "io.modelcontextprotocol/clientCapabilities": {},
        } } : {}),
      },
    }).expect(200);
    expect(response.body.result.isError).toBe(true);
    expect(response.text).not.toContain(body);
    expect(capture).toHaveBeenCalledOnce();
    const [error] = capture.mock.calls[0]!;
    ok(error instanceof Error);
    expect(`${error.stack}\n${JSON.stringify(error)}`).not.toContain(body);
    expect(error).toMatchObject({ diagnostics: {
      routeFamily: "tool_call", routePattern: "/mcp/proprio", errorKind: "type_error", originFrames: [],
    } });
    const output = chunks.join("");
    expect(output).not.toMatch(/assistant-\S+-canary/);
    expect(JSON.parse(output.trim())).toMatchObject({
      level: 40, errorCode: "tool_call_failed",
      req: { id: expect.any(Number), url: "/mcp/proprio" }, res: { statusCode: 200 },
    });
  } finally {
    capture.mockRestore();
  }
});
