import { execFileSync, fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { authAccounts, authUsers, companies, createDb, heartbeatRuns, principalPermissionGrants, toolActionRequests } from "@groktopus/db";
import { hashPassword } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import type { ToolActionRequestListItem, ToolRunDecision } from "@groktopus/shared";
import { accessService } from "../services/access.js";
import { recoveryPostgresSupport, startRecoveryPostgres } from "./helpers/recovery-postgres.js";
import { createIsolatedTestHome } from "./helpers/isolated-test-home.js";

const markers = ["approved", "denied", "interrupted"] as const;
const activeMarker = "active" as const;

const runner = `
const [connectionId, marker] = process.argv.slice(1);
const base = process.env.PROPRIO_API_URL.replace(/\\/api\\/?$/, "");
const api = (path, init) => fetch(base + "/api" + path, init);
const stage = (name, phase, status) => console.log(JSON.stringify({ fixture: "managed-audit-reconstruction", stage: name, phase, ...(status === undefined ? {} : { status }) }));
stage("gateway_session", "request");
const session = await api("/tool-gateway/sessions", {
  method: "POST",
  headers: { authorization: "Bearer " + process.env.PROPRIO_API_KEY, "content-type": "application/json" },
  body: JSON.stringify({ ttlMs: 60000 }),
});
stage("gateway_session", "response", session.status);
if (!session.ok) throw new Error("Gateway session failed: " + session.status);
const headers = { "x-proprio-tool-gateway-token": (await session.json()).token, "content-type": "application/json" };
stage("catalog", "request");
const listed = await api("/tool-gateway/tools", { headers });
stage("catalog", "response", listed.status);
if (!listed.ok) throw new Error("Gateway catalog failed: " + listed.status);
const tool = (await listed.json()).find(item => item.connectionId === connectionId);
if (!tool) { stage("tool_lookup", "missing"); throw new Error("Managed fixture tool unavailable"); }
stage("tool_lookup", "found");
stage("tool_call", "request");
const call = await api("/tool-gateway/tools/call", {
  method: "POST", headers, body: JSON.stringify({ tool: tool.name, parameters: { marker }, idempotencyKey: marker }),
});
const result = await call.json();
stage("tool_call", "response", call.status);
console.log(JSON.stringify({ fixture: "managed-audit-reconstruction", stage: "tool_call_result", reason: result.reasonCode === "approval_required" ? result.reasonCode : null }));
if (call.status !== 200 && (call.status !== 409 || result.reasonCode !== "approval_required")) throw new Error("Expected a governed action");
`;
const activeRunner = `${runner}
setInterval(() => {}, 1_000);
await new Promise(() => {});
`;

type ProcessIdentity = { pid: number; ps: string };
type AuditController = { pid: string | number; close(): Promise<void>; crash(): Promise<void>; restart?(): Promise<void> };

type ManagedAuditRunnerStage = {
  stage: "gateway_session" | "catalog" | "tool_lookup" | "tool_call" | "tool_call_result";
  phase: "request" | "response" | "found" | "missing";
  status: number | null;
  reason?: "approval_required" | null;
};

function safeManagedAuditRunnerStages(content: string): ManagedAuditRunnerStage[] {
  const stages: ManagedAuditRunnerStage[] = [];
  const stdoutChunks: string[] = [];
  for (const line of content.split(/\r?\n/)) {
    try {
      const record = JSON.parse(line);
      if (record?.stream === "stdout" && typeof record.chunk === "string") stdoutChunks.push(record.chunk);
    } catch { /* Ignore non-fixture output and malformed lines. */ }
  }
  for (const outputLine of stdoutChunks.join("").split(/\r?\n/)) {
    try {
      const entry = JSON.parse(outputLine);
      if (entry?.fixture !== "managed-audit-reconstruction") continue;
      if (!["gateway_session", "catalog", "tool_lookup", "tool_call", "tool_call_result"].includes(entry.stage)) continue;
      const phase = entry.phase ?? (entry.stage === "tool_call_result" ? "response" : "");
      if (!["request", "response", "found", "missing"].includes(phase)) continue;
      stages.push({
        stage: entry.stage,
        phase,
        status: Number.isInteger(entry.status) && entry.status >= 100 && entry.status <= 599 ? entry.status : null,
        ...(entry.stage === "tool_call_result" ? { reason: entry.reason === "approval_required" ? entry.reason : null } : {}),
      });
    } catch { /* Ignore non-fixture output and malformed lines. */ }
  }
  return stages;
}

it("extracts only allowlisted managed audit runner stage markers from run logs", () => {
  const marker = JSON.stringify({ fixture: "managed-audit-reconstruction", stage: "gateway_session", phase: "response", status: 401 });
  const rawLog = [
    JSON.stringify({ stream: "stdout", chunk: marker.slice(0, 14) }),
    JSON.stringify({ stream: "stderr", chunk: "ignored stderr" }),
    JSON.stringify({ stream: "stdout", chunk: `${marker.slice(14)}\nsecret-value-not-retained\n` }),
  ].join("\n");
  const stages = safeManagedAuditRunnerStages(rawLog);
  expect(stages).toEqual([{ stage: "gateway_session", phase: "response", status: 401 }]);
  expect(JSON.stringify(stages)).not.toContain("secret-value-not-retained");
});

const deployedUrl = process.env.PROPRIO_AUDIT_DEPLOYED_URL;
const deployedContainer = process.env.PROPRIO_AUDIT_DEPLOYED_CONTAINER;
const deployedMode = Boolean(deployedUrl && deployedContainer);

function readProcessIdentity(pid: number): ProcessIdentity | undefined {
  try {
    const ps = execFileSync("ps", ["-ww", "-p", String(pid), "-o", "lstart=", "-o", "command="], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return ps ? { pid, ps } : undefined;
  } catch {
    return undefined;
  }
}

function signalProcessIfIdentityMatches(identity: ProcessIdentity, signal: NodeJS.Signals) {
  if (readProcessIdentity(identity.pid)?.ps !== identity.ps) return false;
  try {
    process.kill(identity.pid, signal);
    return true;
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ESRCH") return false;
    throw error;
  }
}

async function stopProcessIfIdentityMatches(identity: ProcessIdentity) {
  const current = readProcessIdentity(identity.pid);
  if (!current || current.ps !== identity.ps) return;

  if (!signalProcessIfIdentityMatches(identity, "SIGTERM")) return;
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (readProcessIdentity(identity.pid)?.ps !== identity.ps) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  if (readProcessIdentity(identity.pid)?.ps !== identity.ps) return;
  if (!signalProcessIfIdentityMatches(identity, "SIGKILL")) return;
  const killDeadline = Date.now() + 5_000;
  while (Date.now() < killDeadline && readProcessIdentity(identity.pid)?.ps === identity.ps) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  if (readProcessIdentity(identity.pid)?.ps === identity.ps) {
    throw new Error(`Timed out waiting for adapter process ${identity.pid} to exit after SIGKILL`);
  }
}

async function reserveLoopbackPort() {
  const listener = createServer();
  await new Promise<void>((resolve, reject) =>
    listener.once("error", reject).listen(0, "127.0.0.1", resolve));
  const address = listener.address();
  await new Promise<void>((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  if (!address || typeof address === "string") throw new Error("Missing controller port");
  return address.port;
}

async function startController(home: string, config: string, databaseUrl: string, port: number) {
  const child = fork(fileURLToPath(new URL("./helpers/maintenance/server-child.ts", import.meta.url)), [], {
    execArgv: ["--import", fileURLToPath(new URL("../../node_modules/tsx/dist/loader.mjs", import.meta.url))],
    env: {
      PATH: process.env.PATH,
      TMPDIR: process.env.TMPDIR,
      NODE_ENV: "test",
      PROPRIO_HOME: home,
      PROPRIO_CONFIG: config,
      DATABASE_URL: databaseUrl,
      DATABASE_POOL_MAX: process.env.DATABASE_POOL_MAX ?? "4",
      PROPRIO_AGENT_JWT_SECRET: process.env.PROPRIO_AGENT_JWT_SECRET,
      PROPRIO_TOOL_ACTION_SIGNING_SECRET: process.env.PROPRIO_TOOL_ACTION_SIGNING_SECRET,
      PROPRIO_DECISION_SIGNING_SECRET: process.env.PROPRIO_DECISION_SIGNING_SECRET,
      BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET,
      PROPRIO_MANAGED_AUDIT_SOURCE_EPOCH: process.env.PROPRIO_MANAGED_AUDIT_SOURCE_EPOCH,
      PROPRIO_MANAGED_AUDIT_CAPTURE_FROM: process.env.PROPRIO_MANAGED_AUDIT_CAPTURE_FROM,
      PROPRIO_AUTH_RATE_LIMIT_ENABLED: "false",
      PROPRIO_ANNOUNCEMENTS_ENABLED: "false",
      PROPRIO_IN_WORKTREE: "false",
      PROPRIO_UI_DEV_MIDDLEWARE: "false",
    },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) {
    stream?.on("data", chunk => { output = (output + chunk).slice(-8000); });
  }
  const exited = new Promise<number | null>(resolve => child.once("close", resolve));
  try {
    const readyPort = await new Promise<number>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Timed out starting audit controller")), 45_000);
      child.on("message", (message: { kind?: string; port?: number; error?: string }) => {
        if (message.kind === "ready" && message.port) { clearTimeout(timeout); resolve(message.port); }
        else if (message.kind === "error") { clearTimeout(timeout); reject(new Error(message.error)); }
      });
      child.once("error", error => { clearTimeout(timeout); reject(error); });
      void exited.then(code => { clearTimeout(timeout); reject(new Error(`Audit controller exited with code ${code}`)); });
    });
    expect(readyPort).toBe(port);
  } catch (error) {
    child.kill("SIGKILL");
    await exited;
    throw new Error(`Unable to start audit controller:
${output}`, { cause: error });
  }
  return {
    pid: child.pid!,
    async close() {
      if (child.connected) child.send({ id: 1, command: "shutdown" });
      const timeout = setTimeout(() => child.kill("SIGKILL"), 15_000);
      try { expect(await exited, output).toBe(0); }
      finally { clearTimeout(timeout); }
    },
    async crash() {
      child.kill("SIGKILL");
      expect(await exited, output).toBeNull();
    },
  };
}

it.skipIf(!recoveryPostgresSupport.supported)("reconstructs managed effects after an authenticated controller restart", async () => {
  const isolatedHome = createIsolatedTestHome();
  const home = isolatedHome.home;
  const ledger = join(home, "target-effects.jsonl");
  const targetRequestAttempts = new Map<string, number>([...markers, activeMarker].map(marker => [marker, 0]));
  let controller: AuditController | undefined;
  let db: ReturnType<typeof createDb> | undefined;
  let database: Awaited<ReturnType<typeof startRecoveryPostgres>> | undefined;
  let cleanupRuns: (() => Promise<void>) | undefined;
  let activeAdapterIdentity: ProcessIdentity | undefined;
  let hasPrimaryError = false;
  let primaryError: unknown;
  const target = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const part of req) chunks.push(Buffer.from(part));
    const input = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    let result: unknown;
    switch (input.method) {
      case "initialize":
        result = { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "Audit fixture", version: "1" } };
        break;
      case "tools/list":
        result = { tools: [{
          name: "write_fixture_marker",
          description: "Write the synthetic marker to the fixture ledger",
          inputSchema: { type: "object", properties: { marker: { type: "string" } }, required: ["marker"], additionalProperties: false },
        }] };
        break;
      case "tools/call": {
        const marker = input.params?.arguments?.marker;
        if (typeof marker !== "string" || !([...markers, activeMarker] as readonly string[]).includes(marker)) {
          res.writeHead(400).end();
          return;
        }
        targetRequestAttempts.set(marker, (targetRequestAttempts.get(marker) ?? 0) + 1);
        await appendFile(ledger, JSON.stringify({ marker }) + "\n");
        if (marker === "interrupted") {
          // The target effect is durable, but the gateway receives no success response.
          res.destroy();
          return;
        }
        result = { content: [{ type: "text", text: "Fixture marker written" }] };
        break;
      }
      default:
        res.writeHead(req.method === "DELETE" ? 204 : 202).end();
        return;
    }
    res.writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", id: input.id, result }));
  });

  const effects = async () => (await readFile(ledger, "utf8").catch(error => {
    if (error.code === "ENOENT") return "";
    throw error;
  })).trim().split("\n").filter(Boolean).map(line => JSON.parse(line).marker);
  const persistedProcessPid = async (runId: string) => {
    if (!db) throw new Error("The controller database fixture is unavailable");
    const [run] = await db.select({ processPid: heartbeatRuns.processPid }).from(heartbeatRuns)
      .where(eq(heartbeatRuns.id, runId)).limit(1);
    return run?.processPid ?? null;
  };

  try {
    vi.stubEnv("PROPRIO_HOME", home);
    const exportFrom = new Date().toISOString();
    const managedAuditSourceEpoch = deployedMode ? process.env.PROPRIO_MANAGED_AUDIT_SOURCE_EPOCH : randomUUID();
    const managedAuditCaptureFrom = deployedMode ? process.env.PROPRIO_MANAGED_AUDIT_CAPTURE_FROM : exportFrom;
    if (deployedMode && (!managedAuditSourceEpoch || !managedAuditCaptureFrom)) {
      throw new Error("The deployed audit export window must be configured before the candidate starts");
    }
    expect(Date.parse(managedAuditCaptureFrom!)).toBeLessThanOrEqual(Date.parse(exportFrom));
    vi.stubEnv("PROPRIO_MANAGED_AUDIT_SOURCE_EPOCH", managedAuditSourceEpoch);
    vi.stubEnv("PROPRIO_MANAGED_AUDIT_CAPTURE_FROM", managedAuditCaptureFrom);
    vi.stubEnv("PROPRIO_MANAGED_AUDIT_RETAIN_AFTER", undefined);
    const assertDeployedAuditConfig = () => {
      const observed = JSON.parse(execFileSync("docker", ["exec", deployedContainer!, "node", "-e",
        "process.stdout.write(JSON.stringify({sourceEpoch:process.env.PROPRIO_MANAGED_AUDIT_SOURCE_EPOCH??null,captureFrom:process.env.PROPRIO_MANAGED_AUDIT_CAPTURE_FROM??null}))"], { encoding: "utf8" }));
      expect(observed).toEqual({ sourceEpoch: managedAuditSourceEpoch, captureFrom: managedAuditCaptureFrom });
    };
    const workspace = deployedMode ? "/tmp/proprio-audit-runner" : join(home, "runner");
    if (deployedMode) execFileSync("docker", ["exec", deployedContainer!, "mkdir", "-p", workspace]);
    else {
      await mkdir(workspace);
      execFileSync("git", ["init", "-q", workspace]);
    }
    vi.stubEnv("PROPRIO_AGENT_JWT_SECRET", randomUUID());
    vi.stubEnv("PROPRIO_TOOL_ACTION_SIGNING_SECRET", randomUUID());
    vi.stubEnv("PROPRIO_DECISION_SIGNING_SECRET", randomUUID());
    vi.stubEnv("BETTER_AUTH_SECRET", randomUUID() + randomUUID());
    vi.stubEnv("PROPRIO_AUTH_RATE_LIMIT_ENABLED", "false");
    const auditDatabaseUrl = process.env.PROPRIO_AUDIT_DATABASE_URL;
    if (deployedMode && !auditDatabaseUrl) throw new Error("A dedicated PostgreSQL URL is required for deployed audit acceptance");
    database = await startRecoveryPostgres("proprio-audit-reconstruction-db-", deployedMode
      ? { dedicatedDatabaseUrl: auditDatabaseUrl! }
      : {});
    const port = await reserveLoopbackPort();
    const origin = deployedMode ? deployedUrl! : `http://127.0.0.1:${port}`;
    const config = join(home, "config.json");
    await writeFile(config, JSON.stringify({
      $meta: { version: 1, updatedAt: exportFrom, source: "onboard" },
      database: { mode: "postgres", connectionString: database.connectionString, backup: { enabled: false, intervalMinutes: 60, dir: join(home, "backups") } },
      logging: { mode: "file", logDir: join(home, "logs") },
      server: { deploymentMode: "authenticated", exposure: "private", bind: "loopback", host: "127.0.0.1", port, serveUi: false },
      auth: { baseUrlMode: "explicit", publicBaseUrl: origin, disableSignUp: true },
      storage: { provider: "local_disk", localDisk: { baseDir: join(home, "storage") } },
      secrets: { provider: "local_encrypted", strictMode: false, localEncrypted: { keyFilePath: join(home, "master.key") } },
      telemetry: { enabled: false }, updates: { checkEnabled: false },
    }), { mode: 0o600 });
    db = createDb(database.connectionString);
    const companyId = randomUUID();
    const ownerId = randomUUID();
    const reviewerId = randomUUID();
    await db.insert(companies).values({
      id: companyId, name: "Audit reconstruction", issuePrefix: "AUD",
      requireBoardApprovalForNewAgents: false,
    });
    const access = accessService(db);
    const credentials = [];
    for (const [userId, name, role] of [[ownerId, "Fixture owner", "owner"], [reviewerId, "Independent reviewer", "operator"]] as const) {
      const email = `${userId}@fixture.invalid`;
      const password = `fixture-${randomUUID()}`;
      await db.insert(authUsers).values({ id: userId, name, email, emailVerified: true, createdAt: new Date(), updatedAt: new Date() });
      await db.insert(authAccounts).values({ id: randomUUID(), issuer: "local:credential", accountId: userId,
        providerId: "credential", userId, password: await hashPassword(password), createdAt: new Date(), updatedAt: new Date() });
      await access.ensureMembership(companyId, "user", userId, role, "active");
      await access.ensureRoleDefaultGrants(companyId, userId, role, ownerId);
      credentials.push({ email, password });
    }
    await db.insert(principalPermissionGrants).values({
      companyId, principalType: "user", principalId: reviewerId, permissionKey: "audit:view_agent_actions",
    }).onConflictDoNothing();
    if (deployedMode) {
      const healthUrl = `${origin.replace(/\/$/, "")}/api/health`;
      const inspectStartedAt = () => execFileSync("docker", ["inspect", "-f", "{{.State.StartedAt}}", deployedContainer!], { encoding: "utf8" }).trim();
      const waitForDeployment = async () => vi.waitFor(async () => {
        const response = await fetch(healthUrl);
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ status: "ok" });
      }, { timeout: 60_000, interval: 500 });
      await waitForDeployment();
      assertDeployedAuditConfig();
      controller = {
        pid: inspectStartedAt(),
        async close() {},
        async crash() { throw new Error("Use restart() for a deployed controller"); },
        async restart() {
          execFileSync("docker", ["restart", "--time", "90", deployedContainer!], { stdio: "pipe" });
          await waitForDeployment();
          this.pid = inspectStartedAt();
        },
      };
    } else controller = await startController(home, config, database.connectionString, port);
    const [ownerCookie, reviewerCookie] = await Promise.all(credentials.map(async credential => {
      const response = await fetch(`${origin}/api/auth/sign-in/email`, {
        method: "POST", headers: { "Content-Type": "application/json", origin }, body: JSON.stringify(credential),
      });
      expect(response.status, await response.text()).toBe(200);
      const cookie = response.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
      expect(cookie).not.toBe("");
      return cookie;
    }));
    let cookie = ownerCookie;
    const fixtureIssueIds: string[] = [];
    const api = async (method: string, path: string, data?: unknown, session = cookie) => {
      const response = await fetch(origin + "/api" + path, {
        method, headers: { cookie: session, origin, "Content-Type": "application/json" },
        ...(data === undefined ? {} : { body: JSON.stringify(data) }),
      });
      return { status: response.status, body: await response.json() };
    };
    cleanupRuns = async () => {
      for (const issueId of fixtureIssueIds) {
        const runs = await api("GET", `/issues/${issueId}/runs`, undefined, ownerCookie);
        if (runs.status !== 200) continue;
        for (const run of runs.body as Array<{ runId: string; status: string }>) {
          if (run.status === "queued" || run.status === "running") await api("POST", `/heartbeat-runs/${run.runId}/cancel`, {}, ownerCookie);
        }
      }
    };
    const waitForAgentReady = async (agentId: string) => {
      let readyAgent: Record<string, unknown> | undefined;
      await vi.waitFor(async () => {
        const state = await api("GET", `/agents/${agentId}`);
        expect(state, JSON.stringify(state)).toMatchObject({ status: 200, body: { lifecycleState: "ready" } });
        readyAgent = state.body;
      }, { timeout: 15_000, interval: 250 });
      if (!readyAgent) throw new Error(`Agent ${agentId} did not return to ready state`);
      return readyAgent;
    };
    const agentIds: string[] = [];
    const agentLifecycleVersions = new Map<string, number>();
    for (const marker of [...markers, activeMarker]) {
      const agent = await api("POST", `/companies/${companyId}/agents`, {
        name: `Audit fixture runner ${marker}`, role: "engineer", adapterType: "process",
        adapterConfig: { command: deployedMode ? "node" : process.execPath, args: ["-e", "process.exit(0)"], cwd: workspace },
        runtimeConfig: { heartbeat: { enabled: false, wakeOnDemand: true } },
        permissions: {},
      });
      expect(agent, JSON.stringify(agent)).toMatchObject({ status: 201 });
      const readyAgent = await waitForAgentReady(agent.body.id);
      expect(readyAgent.lifecycleVersion).toEqual(expect.any(Number));
      agentLifecycleVersions.set(agent.body.id, readyAgent.lifecycleVersion as number);
      agentIds.push(agent.body.id);
    }

    const targetBindHost = deployedMode
      ? execFileSync("docker", ["network", "inspect", "-f", "{{(index .IPAM.Config 0).Gateway}}", "bridge"], { encoding: "utf8" }).trim()
      : "127.0.0.1";
    if (!targetBindHost) throw new Error("The disposable Docker bridge gateway could not be identified");
    await new Promise<void>(resolve => target.listen(0, targetBindHost, resolve));
    const address = target.address();
    if (!address || typeof address === "string") throw new Error("Fixture listener unavailable");
    const companyPath = `/companies/${companyId}`;
    const connection = await api("POST", `${companyPath}/tools/apps/connect`, {
      name: "Independent synthetic target", link: `http://${deployedMode ? "host.docker.internal" : "127.0.0.1"}:${address.port}/mcp`,
    });
    expect(connection, JSON.stringify(connection)).toMatchObject({ status: 201 });
    const entryId = connection.body.catalog[0].id;
    const connectionId = connection.body.connectionId;
    const finished = await api("POST", `${companyPath}/tools/apps/${connectionId}/finish`, {
      enabledCatalogEntryIds: [entryId], access: { agentIds },
    });
    expect(finished, JSON.stringify(finished)).toMatchObject({ status: 200 });
    const createdPolicy = await api("POST", `${companyPath}/tools/policies`, {
      name: "Require review of synthetic writes",
      policyType: "require_approval",
      selectors: { connectionId, agentIds, catalogEntryId: entryId },
      priority: 1,
    });
    expect(createdPolicy).toMatchObject({ status: 201 });
    const policyId = createdPolicy.body.id;

    const cases = new Map<string, { issueId: string; runId: string; invocationId: string; requestId: string; fingerprint: string; priority: number }>();
    for (const [index, marker] of markers.entries()) {
      const agentId = agentIds[index];
      const configured = await api("PATCH", `/agents/${agentId}`, {
        adapterConfig: { command: deployedMode ? "node" : process.execPath, args: ["--input-type=module", "-e", runner, connectionId, marker], cwd: workspace },
        replaceAdapterConfig: true,
      });
      expect(configured, JSON.stringify(configured)).toMatchObject({
        status: 200,
        body: { status: "paused", lifecycleState: "pausing" },
      });
      expect(configured.body.lifecycleVersion).toBeGreaterThan(agentLifecycleVersions.get(agentId)!);
      await waitForAgentReady(agentId);
      const issue = await api("POST", `${companyPath}/issues`, {
        title: `Audit action ${marker}`, assigneeAgentId: agentId, status: "in_progress",
      });
      expect(issue, JSON.stringify(issue)).toMatchObject({ status: 201 });
      fixtureIssueIds.push(issue.body.id);

      let pending: ToolActionRequestListItem | undefined;
      try {
        await vi.waitFor(async () => {
          const response = await api("GET", `${companyPath}/tools/action-requests?status=pending`);
          expect(response.status).toBe(200);
          pending = response.body.actionRequests.find((entry: ToolActionRequestListItem) => entry.request.issueId === issue.body.id);
          expect(pending).toBeTruthy();
        }, { timeout: 15_000, interval: 250 });
      } catch (error) {
        try {
          const runsResponse = await api("GET", `/issues/${issue.body.id}/runs`);
          const runRecords = Array.isArray(runsResponse.body) ? runsResponse.body as Array<Record<string, unknown>> : [];
          const runnerRuns = await Promise.all(runRecords.map(async run => {
            const runId = typeof run.runId === "string" ? run.runId : null;
            const safeRunnerStages: ManagedAuditRunnerStage[] = [];
            let logStatus: number | null = null;
            if (runId && run.adapterType === "process" && run.status === "failed") {
              try {
                const logResponse = await api("GET", `/heartbeat-runs/${runId}/log?limitBytes=16384`);
                logStatus = logResponse.status;
                const content = logResponse.status === 200 && typeof logResponse.body.content === "string"
                  ? logResponse.body.content as string
                  : "";
                safeRunnerStages.push(...safeManagedAuditRunnerStages(content));
              } catch { /* Keep the original assertion and basic run evidence. */ }
            }
            return {
              runId,
              adapterType: typeof run.adapterType === "string" ? run.adapterType : null,
              status: typeof run.status === "string" ? run.status : null,
              errorCode: typeof run.errorCode === "string" ? run.errorCode : null,
              failureCause: typeof run.failureCause === "string" ? run.failureCause : null,
              logBytes: Number.isInteger(run.logBytes) ? run.logBytes as number : null,
              logStatus,
              runnerStages: safeRunnerStages,
            };
          }));
          const failureEvidence = {
            schemaVersion: 1,
            testedRevision: process.env.PROPRIO_AUDIT_TESTED_REVISION ?? null,
            failure: "pending managed action request did not persist before the deployed acceptance timeout",
            issueId: issue.body.id,
            agentId,
            issueStatus: issue.body.status,
            runsStatus: runsResponse.status,
            runs: runnerRuns,
          };
          const evidencePath = process.env.PROPRIO_AUDIT_RECONSTRUCTION_EVIDENCE_PATH;
          if (evidencePath) {
            await mkdir(join(evidencePath, ".."), { recursive: true });
            await writeFile(evidencePath, JSON.stringify(failureEvidence, null, 2) + "\n", { mode: 0o600 });
          }
          throw new Error(`Managed action request failed to persist; runner evidence: ${JSON.stringify(failureEvidence)}`, { cause: error });
        } catch (diagnosticError) {
          if (diagnosticError instanceof Error && diagnosticError.cause === error) throw diagnosticError;
          throw error;
        }
      }
      expect(await effects()).toEqual(index === 0 ? [] : ["approved"]);
      if (!pending) throw new Error("The managed action request did not persist");
      const { id: requestId, invocationId } = pending.request;
      const taskRuns = await api("GET", `/issues/${issue.body.id}/runs`);
      expect(taskRuns.status).toBe(200);
      const candidates = await Promise.all(taskRuns.body
        .filter((run: { adapterType: string }) => run.adapterType === "process")
        .map(async (run: { runId: string }) => {
          const timeline = await api("GET", `${companyPath}/tools/runs/${run.runId}/decisions`, undefined, reviewerCookie);
          expect(timeline.status, JSON.stringify(timeline.body)).toBe(200);
          return timeline.body.decisions.some((row: { invocation: { id: string } }) =>
            row.invocation.id === invocationId) ? run.runId : null;
        }));
      const runId = candidates.find((candidate): candidate is string => candidate !== null);
      if (!runId) throw new Error("The request did not correlate with a visible task run");
      const beforeDecision = await api("GET", `${companyPath}/tools/runs/${runId}/decisions`, undefined, reviewerCookie);
      expect(beforeDecision.status).toBe(200);
      const beforeRecord = (beforeDecision.body.decisions as ToolRunDecision[]).find(item => item.invocation.id === invocationId);
      const beforePolicy = beforeRecord?.policyProvenance.policies.find(policy => policy.policyId === policyId);
      expect(beforePolicy).toMatchObject({ priority: index === 0 ? 1 : 2 });
      if (!beforePolicy) throw new Error("The evaluated policy snapshot was not available before decision");
      const decision = await api("POST", `/tool-gateway/action-requests/${requestId}/${marker === "denied" ? "decline" : "approve"}`, { companyId: companyId });
      expect(decision, JSON.stringify(decision)).toMatchObject({ status: 200 });
      cases.set(marker, { issueId: issue.body.id, runId, invocationId, requestId, fingerprint: beforePolicy.revisionFingerprint, priority: beforePolicy.priority });
      if (marker !== "denied") await vi.waitFor(async () => expect(await effects()).toContain(marker), { timeout: 5_000 });
      if (index === 0) {
        expect(await api("PATCH", `${companyPath}/tools/policies/${policyId}`, { priority: 2 })).toMatchObject({ status: 200 });
      }
    }

    const activeAgentId = agentIds[markers.length]!;
    const activeConfigured = await api("PATCH", `/agents/${activeAgentId}`, {
      adapterConfig: { command: deployedMode ? "node" : process.execPath, args: ["--input-type=module", "-e", activeRunner, connectionId, activeMarker], cwd: workspace },
      replaceAdapterConfig: true,
    });
    expect(activeConfigured, JSON.stringify(activeConfigured)).toMatchObject({
      status: 200,
      body: { status: "paused", lifecycleState: "pausing" },
    });
    expect(activeConfigured.body.lifecycleVersion).toBeGreaterThan(agentLifecycleVersions.get(activeAgentId)!);
    await waitForAgentReady(activeAgentId);
    const activeIssue = await api("POST", `${companyPath}/issues`, {
      title: "Audit action active across controller restart", assigneeAgentId: activeAgentId, status: "in_progress",
    });
    expect(activeIssue, JSON.stringify(activeIssue)).toMatchObject({ status: 201 });
    fixtureIssueIds.push(activeIssue.body.id);
    let activePending: ToolActionRequestListItem | undefined;
    await vi.waitFor(async () => {
      const response = await api("GET", `${companyPath}/tools/action-requests?status=pending`);
      expect(response.status).toBe(200);
      activePending = response.body.actionRequests.find((entry: ToolActionRequestListItem) => entry.request.issueId === activeIssue.body.id);
      expect(activePending).toBeTruthy();
    }, { timeout: 15_000, interval: 250 });
    if (!activePending) throw new Error("The active managed action request did not persist");
    const { id: activeRequestId, invocationId: activeInvocationId } = activePending.request;
    let activeRunCandidate: { runId: string; adapterType: string; status: string } | undefined;
    await vi.waitFor(async () => {
      const activeTaskRuns = await api("GET", `/issues/${activeIssue.body.id}/runs`);
      expect(activeTaskRuns.status).toBe(200);
      activeRunCandidate = (activeTaskRuns.body as Array<{ runId: string; adapterType: string; status: string }>)
        .find(run => run.adapterType === "process" && run.status === "running");
      expect(activeRunCandidate, JSON.stringify(activeTaskRuns.body)).toBeTruthy();
    }, { timeout: 10_000, interval: 250 });
    if (!activeRunCandidate) throw new Error("The active fixture run did not persist");
    const activeRunId = activeRunCandidate.runId;
    const activeProcessPid = await persistedProcessPid(activeRunId);
    if (!activeProcessPid) throw new Error("The active fixture run did not persist a child PID");
    activeAdapterIdentity = deployedMode ? undefined : readProcessIdentity(activeProcessPid);
    if (!deployedMode && !activeAdapterIdentity?.ps.includes(activeMarker)) {
      throw new Error("The active adapter process identity could not be verified");
    }
    const activeBeforeDecision = await api("GET", `${companyPath}/tools/runs/${activeRunId}/decisions`, undefined, reviewerCookie);
    expect(activeBeforeDecision.status).toBe(200);
    const activeBeforeRecord = (activeBeforeDecision.body.decisions as ToolRunDecision[]).find(item => item.invocation.id === activeInvocationId);
    const activeBeforePolicy = activeBeforeRecord?.policyProvenance.policies.find(policy => policy.policyId === policyId);
    expect(activeBeforePolicy).toMatchObject({ priority: 2 });
    if (!activeBeforePolicy) throw new Error("The active policy snapshot was not available before decision");
    expect(await api("POST", `/tool-gateway/action-requests/${activeRequestId}/approve`, { companyId })).toMatchObject({ status: 200 });
    await vi.waitFor(async () => expect(await effects()).toContain(activeMarker), { timeout: 5_000 });
    await vi.waitFor(async () => {
      const runs = await api("GET", `/issues/${activeIssue.body.id}/runs`);
      const activeRun = (runs.body as Array<{ runId: string; status: string }>).find(run => run.runId === activeRunId);
      expect(activeRun).toMatchObject({ runId: activeRunId, status: "running" });
      expect(await persistedProcessPid(activeRunId)).toBe(activeProcessPid);
    }, { timeout: 10_000, interval: 250 });

    // Stop completed-case continuations before closing the controller. The
    // active case must remain running across the controller crash/restart.
    for (const { issueId } of cases.values()) {
      const runs = await api("GET", `/issues/${issueId}/runs`);
      expect(runs.status).toBe(200);
      for (const run of runs.body as Array<{ runId: string; status: string }>) {
        if (run.status === "queued" || run.status === "running") {
          expect((await api("POST", `/heartbeat-runs/${run.runId}/cancel`, {})).status).toBe(200);
        }
      }
    }
    const firstControllerPid = controller.pid;
    if (deployedMode) {
      await controller.restart?.();
      expect(controller.pid).not.toBe(firstControllerPid);
      assertDeployedAuditConfig();
    }
    else {
      await controller.crash();
      controller = await startController(home, config, database.connectionString, port);
      expect(controller.pid).not.toBe(firstControllerPid);
    }
    cookie = reviewerCookie;
    const interruptedCase = cases.get("interrupted");
    if (!interruptedCase) throw new Error("The ambiguous target action fixture is missing");
    const interruptedTargetReceipts = (await effects()).filter(effect => effect === "interrupted");
    expect(interruptedTargetReceipts).toEqual(["interrupted"]);
    const interruptedAttemptsBeforeRetryDecision = targetRequestAttempts.get("interrupted") ?? 0;
    expect(interruptedAttemptsBeforeRetryDecision).toBe(1);
    const interruptedRetryDecision = interruptedTargetReceipts.length === 1 ? "withhold_retry" : "reconcile_target_before_retry";
    const targetReconciliation = {
      ambiguousMarker: "interrupted",
      invocationId: interruptedCase.invocationId,
      observedEffectCount: interruptedTargetReceipts.length,
      attemptsBeforeDecision: interruptedAttemptsBeforeRetryDecision,
      retryDecision: interruptedRetryDecision,
      retrySubmitted: false,
      attemptsAfterDecision: null as number | null,
      disposition: "the independent target ledger confirms the effect; withhold retry to avoid duplicating it",
    };
    expect(targetReconciliation.retryDecision).toBe("withhold_retry");
    if (!deployedMode) await vi.waitFor(async () => {
      const runs = await api("GET", `/issues/${activeIssue.body.id}/runs`);
      const recovered = (runs.body as Array<{ runId: string; status: string }>).find(run => run.runId === activeRunId);
      expect(recovered).toMatchObject({ runId: activeRunId, status: "running" });
      expect(await persistedProcessPid(activeRunId)).toBe(activeProcessPid);
    }, { timeout: 15_000, interval: 250 });
    const activeAfterRestart = await api("GET", `${companyPath}/tools/runs/${activeRunId}/decisions`, undefined, reviewerCookie);
    expect(activeAfterRestart.status, JSON.stringify(activeAfterRestart.body)).toBe(200);
    const reviewerCompanyIssues = await api("GET", `${companyPath}/issues`, undefined, reviewerCookie);
    expect(reviewerCompanyIssues.status, JSON.stringify(reviewerCompanyIssues.body)).toBe(200);
    const activeAfterRecord = (activeAfterRestart.body.decisions as ToolRunDecision[]).find(item => item.invocation.id === activeInvocationId);
    expect(activeAfterRecord).toMatchObject({
      invocation: { id: activeInvocationId, runId: activeRunId, issueId: activeIssue.body.id, matchedPolicyIds: [policyId] },
      actionRequest: { id: activeRequestId },
      policyProvenance: { captureStatus: "recorded" },
    });
    if (!deployedMode && activeAdapterIdentity) expect(signalProcessIfIdentityMatches(activeAdapterIdentity, "SIGKILL")).toBe(true);
    const expectedActiveRecovery = deployedMode
      ? { runId: activeRunId, status: "interrupted", errorCode: "server_shutdown_interrupted" }
      : { runId: activeRunId, status: "failed", errorCode: "process_lost" };
    await vi.waitFor(async () => {
      const runs = await api("GET", `/issues/${activeIssue.body.id}/runs`);
      const recovered = (runs.body as Array<{ runId: string; status: string; errorCode?: string | null }>).find(run => run.runId === activeRunId);
      expect(recovered).toMatchObject(expectedActiveRecovery);
      expect((runs.body as Array<{ status: string }>).every(run => run.status !== "queued" && run.status !== "running")).toBe(true);
    }, { timeout: 30_000, interval: 500 });
    const exportPath = `${companyPath}/audit/managed-exports`;
    const exportTo = new Date().toISOString();
    const snapshot = await api("POST", exportPath, { from: exportFrom, to: exportTo });
    expect(snapshot.status, JSON.stringify(snapshot.body)).toBe(201);
    expect(snapshot.body.sourceEpoch).toBe(managedAuditSourceEpoch);
    const page = await api("GET", `${exportPath}/${snapshot.body.exportId}`);
    expect(page.status, JSON.stringify(page.body)).toBe(200);
    expect(page.body).toMatchObject({
      complete: true,
      eventCount: snapshot.body.eventCount,
      watermark: snapshot.body.watermark,
    });
    const events = page.body.events as Array<{
      invocationId: string;
      phase: string;
      status: string;
      taskId: string;
      runId: string;
      requestId: string;
      actorType: string;
      actorId: string | null;
    }>;
    expect(events, "completed audit export should contain its advertised event count").toHaveLength(snapshot.body.eventCount);
    const recoveredIssue = await api("GET", `/issues/${activeIssue.body.id}`);
    expect(recoveredIssue, JSON.stringify(recoveredIssue.body)).toMatchObject({
      status: 200,
      body: { id: activeIssue.body.id, status: "in_progress" },
    });
    const recoveredRuns = await api("GET", `/issues/${activeIssue.body.id}/runs`);
    expect(recoveredRuns, JSON.stringify(recoveredRuns.body)).toMatchObject({ status: 200 });
    const recoveredRun = (recoveredRuns.body as Array<{ runId: string; status: string; errorCode?: string | null }>)
      .find(run => run.runId === activeRunId);
    expect(recoveredRun).toMatchObject(expectedActiveRecovery);
    const executedRequests = await api("GET", `${companyPath}/tools/action-requests?status=executed`);
    expect(executedRequests, JSON.stringify(executedRequests.body)).toMatchObject({ status: 200 });
    const recoveredRequest = (executedRequests.body.actionRequests as ToolActionRequestListItem[])
      .find(item => item.request.id === activeRequestId);
    expect(recoveredRequest?.request).toMatchObject({
      id: activeRequestId,
      invocationId: activeInvocationId,
      issueId: activeIssue.body.id,
      status: "executed",
    });
    const activeAfterRecovery = await api("GET", `${companyPath}/tools/runs/${activeRunId}/decisions`, undefined, reviewerCookie);
    expect(activeAfterRecovery.status, JSON.stringify(activeAfterRecovery.body)).toBe(200);
    const activeAfterRecoveryRecord = (activeAfterRecovery.body.decisions as ToolRunDecision[])
      .find(item => item.invocation.id === activeInvocationId);
    expect(activeAfterRecoveryRecord).toMatchObject({
      invocation: { id: activeInvocationId, runId: activeRunId, issueId: activeIssue.body.id, status: "succeeded" },
      actionRequest: { id: activeRequestId },
    });
    const activeEvents = events.filter(event => event.invocationId === activeInvocationId);
    expect(activeEvents.map(event => event.phase).sort()).toEqual([
      "approval_resolution", "dispatch_intent", "policy_decision", "terminal_outcome",
    ].sort());
    for (const event of activeEvents) {
      expect(event).toMatchObject({
        invocationId: activeInvocationId,
        taskId: activeIssue.body.id,
        runId: activeRunId,
        requestId: activeRequestId,
      });
    }
    const activeTerminalEvent = activeEvents.find(event => event.phase === "terminal_outcome");
    expect(activeTerminalEvent).toMatchObject({ status: "succeeded" });
    const fingerprints = new Map<string, string>();
    let interruptedInvocationStatus: string | null = null;
    let interruptedAuditPhases: string[] = [];
    for (const [marker, ids] of cases) {
      const reviewerRuns = await api("GET", `/issues/${ids.issueId}/runs`);
      expect(reviewerRuns.status, JSON.stringify(reviewerRuns.body)).toBe(200);
      const reviewerRunIds = (reviewerRuns.body as Array<{ runId: string; adapterType: string }>)
        .filter(run => run.adapterType === "process").map(run => run.runId);
      expect(reviewerRunIds).toContain(ids.runId);
      const matchingRunIds: string[] = [];
      for (const runId of reviewerRunIds) {
        const timeline = await api("GET", `${companyPath}/tools/runs/${runId}/decisions`);
        expect(timeline.status, JSON.stringify(timeline.body)).toBe(200);
        if ((timeline.body.decisions as ToolRunDecision[]).some(row => row.invocation.id === ids.invocationId)) matchingRunIds.push(runId);
      }
      expect(matchingRunIds).toEqual([ids.runId]);
      const response = await api("GET", `${companyPath}/tools/runs/${ids.runId}/decisions`);
      expect(response, JSON.stringify(response)).toMatchObject({ status: 200 });
      const record = (response.body.decisions as ToolRunDecision[]).find(item => item.invocation.id === ids.invocationId);
      expect(record).toMatchObject({
        invocation: { runId: ids.runId, issueId: ids.issueId, matchedPolicyIds: [policyId] },
        actionRequest: { id: ids.requestId, decidedByUserId: ownerId },
        policyProvenance: { captureStatus: "recorded" },
      });
      const fingerprint = record?.policyProvenance.policies.find(policy => policy.policyId === policyId)?.revisionFingerprint;
      if (!record || !fingerprint) throw new Error("The historical policy revision did not survive restart");
      expect(record.policyProvenance.policies.find(policy => policy.policyId === policyId)).toMatchObject({
        revisionFingerprint: ids.fingerprint, priority: ids.priority,
      });
      const invocationEvents = events.filter(event => event.invocationId === ids.invocationId);
      const phases = invocationEvents.map(event => event.phase).sort();
      const expectedPhases = ["approval_resolution", "policy_decision"];
      if (marker !== "denied") expectedPhases.push("dispatch_intent");
      if (marker === "approved") expectedPhases.push("terminal_outcome");
      expect(phases).toEqual(expectedPhases.sort());
      for (const event of invocationEvents) {
        expect(event).toMatchObject({ taskId: ids.issueId, runId: ids.runId, requestId: ids.requestId });
        if (event.phase !== "policy_decision") expect(event).toMatchObject({ actorType: "user", actorId: ownerId });
      }
      fingerprints.set(marker, fingerprint);
      if (marker === "denied") expect(record.invocation.status).toBe("denied");
      if (marker === "approved") {
        expect(record.invocation.status).toBe("succeeded");
        expect(invocationEvents.find(event => event.phase === "terminal_outcome")?.status).toBe("succeeded");
        expect(record.auditEvents.some(event => event.invocationId === ids.invocationId && event.actionRequestId === ids.requestId && event.eventType === "call_completed" && event.outcome === "success")).toBe(true);
      }
      if (marker === "interrupted") {
        expect(record.invocation.status).toBe("executing");
        expect(record.auditEvents.some(event => event.eventType === "call_failed" || event.eventType === "call_completed")).toBe(false);
        interruptedInvocationStatus = record.invocation.status;
        interruptedAuditPhases = invocationEvents.map(event => event.phase).sort();
        expect(interruptedAuditPhases).not.toContain("terminal_outcome");
      }
    }
    expect(fingerprints.get("approved")).not.toBe(fingerprints.get("denied"));
    expect(fingerprints.get("denied")).toBe(fingerprints.get("interrupted"));
    const observedTargetEffects = await effects();
    targetReconciliation.attemptsAfterDecision = targetRequestAttempts.get("interrupted") ?? 0;
    expect(targetReconciliation.attemptsAfterDecision).toBe(1);
    expect(observedTargetEffects).toEqual(["approved", "interrupted", activeMarker]);
    expect(Object.fromEntries(targetRequestAttempts)).toEqual({ approved: 1, denied: 0, interrupted: 1, active: 1 });
    const pending = await api("GET", `${companyPath}/tools/action-requests?status=pending`);
    expect(pending.status).toBe(200);
    expect((pending.body.actionRequests as ToolActionRequestListItem[]).filter(item => [...cases.values()].some(ids => ids.issueId === item.request.issueId))).toHaveLength(0);
    const durableRequests = await db.select({ issueId: toolActionRequests.issueId })
      .from(toolActionRequests).where(eq(toolActionRequests.companyId, companyId));
    for (const issueId of fixtureIssueIds) {
      expect(durableRequests.filter(request => request.issueId === issueId)).toHaveLength(1);
    }
    const evidencePath = process.env.PROPRIO_AUDIT_RECONSTRUCTION_EVIDENCE_PATH;
    if (evidencePath) {
      await mkdir(join(evidencePath, ".."), { recursive: true });
      await writeFile(evidencePath, JSON.stringify({
        schemaVersion: 1,
        testedRevision: process.env.PROPRIO_AUDIT_TESTED_REVISION ?? execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
        qualificationHarnessRevision: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
        node: process.version,
        platform: `${process.platform}/${process.arch}`,
        runnerProfile: deployedMode ? "process adapter inside production container; deterministic Node runner" : "local process adapter; no model account",
        modelProfile: "not applicable; deterministic process runner uses no model or provider credential",
        controllerRestart: {
          identityKind: deployedMode ? "Docker container StartedAt" : "controller process PID",
          beforeIdentity: firstControllerPid,
          afterIdentity: controller.pid,
          termination: deployedMode ? "Docker graceful restart" : "controller process SIGKILL",
        },
        activeRunRecovery: {
          issueId: activeIssue.body.id,
          runId: activeRunId,
          invocationId: activeInvocationId,
          actionRequestId: activeRequestId,
          processPid: activeProcessPid,
          terminalStatus: expectedActiveRecovery.status,
          errorCode: expectedActiveRecovery.errorCode,
          invocationStatus: activeAfterRecoveryRecord?.invocation.status ?? null,
          actionRequestStatus: recoveredRequest?.request.status ?? null,
          auditPhases: activeEvents.map(event => event.phase).sort(),
          terminalOutcome: {
            phase: activeTerminalEvent?.phase ?? null,
            status: activeTerminalEvent?.status ?? null,
          },
          targetRequestAttempts: targetRequestAttempts.get(activeMarker) ?? 0,
          targetLedgerEffects: observedTargetEffects.filter(effect => effect === activeMarker),
        },
        connectorProfile: deployedMode ? "synthetic MCP target on the isolated Docker bridge gateway" : "synthetic localhost HTTP MCP target",
        deploymentProfile: deployedMode ? {
          boundary: "authenticated production Docker image",
          container: deployedContainer,
          baseUrl: deployedUrl,
          image: process.env.PROPRIO_AUDIT_IMAGE ?? null,
          mode: "authenticated",
          exposure: "private",
          restart: "Docker graceful restart on disposable GitHub-hosted runner",
        } : null,
        qualificationGaps: deployedMode ? [
          "SIGKILL across Docker's default private PID namespace remains unqualified because child ownership is unprovable across namespace replacement.",
        ] : [],
        reviewer: "separate company operator with default audit role grants",
        companyId: companyId,
        auditExport: {
          exportId: snapshot.body.exportId,
          sourceEpoch: snapshot.body.sourceEpoch,
          configuredSourceEpoch: managedAuditSourceEpoch,
          configuredCaptureFrom: managedAuditCaptureFrom,
          configPersistedAfterRestart: deployedMode,
          eventCount: page.body.eventCount,
          watermark: page.body.watermark,
          evidenceWindow: { from: exportFrom, to: exportTo },
        },
        cases: Object.fromEntries([...cases].map(([marker, ids]) => [marker, {
          issueId: ids.issueId, runId: ids.runId, invocationId: ids.invocationId,
          actionRequestId: ids.requestId, policyFingerprint: ids.fingerprint, policyPriority: ids.priority,
          auditPhases: events.filter(event => event.invocationId === ids.invocationId).map(event => event.phase).sort(),
          targetEffects: observedTargetEffects.filter(effect => effect === marker),
        }])),
        targetLedger: observedTargetEffects,
        missingLateEvidence: {
          invocationId: cases.get("interrupted")?.invocationId ?? null,
          status: interruptedInvocationStatus,
          expectedTerminalPhase: "terminal_outcome",
          observedAuditPhases: interruptedAuditPhases,
          terminalOutcomeRecorded: interruptedAuditPhases.includes("terminal_outcome"),
          disposition: "the managed audit export does not claim completion; the reviewer holds retries until the target receipt is reconciled",
        },
        targetReconciliation: {
          ...targetReconciliation,
          invocationStatus: interruptedInvocationStatus,
        },
        outcomes: { approved: "success receipt and one target effect", denied: "denied with zero target effects", interrupted: "target effect durable; response lost; no retry submitted" },
        scope: deployedMode
          ? "authenticated production Docker image gracefully restarted on a disposable GitHub-hosted runner against the same disposable PostgreSQL database"
          : "authenticated controller process restart against the same disposable PostgreSQL database",
      }, null, 2) + "\n", { mode: 0o600 });
    }
  } catch (error) {
    hasPrimaryError = true;
    primaryError = error;
    throw error;
  } finally {
    const cleanupErrors: unknown[] = [];
    const attemptCleanup = async (cleanup: () => void | Promise<void>) => {
      try { await cleanup(); } catch (error) { cleanupErrors.push(error); }
    };
    if (activeAdapterIdentity) await attemptCleanup(() => stopProcessIfIdentityMatches(activeAdapterIdentity!));
    await attemptCleanup(async () => cleanupRuns?.());
    await attemptCleanup(async () => controller?.close());
    await attemptCleanup(async () => db?.$client.end());
    await attemptCleanup(async () => database?.cleanup());
    if (target.listening) await attemptCleanup(() => new Promise<void>((resolve, reject) =>
      target.close(error => error ? reject(error) : resolve())));
    await attemptCleanup(() => isolatedHome.cleanup());
    vi.unstubAllEnvs();
    if (cleanupErrors.length > 0) {
      const cause = hasPrimaryError ? primaryError : undefined;
      throw new AggregateError(cleanupErrors, "Audit reconstruction fixture cleanup failed", { cause });
    }
  }
}, 150_000);
