import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { connectionGrants, createDb, startEmbeddedPostgresTestDatabase, toolCatalogEntries, toolPolicies } from "@groktopus/db";
import type { AdapterExecutionContext } from "@groktopus/adapter-utils";
import { expect, it, vi } from "vitest";
import { createClaudeAcpExecutor } from "../../../packages/adapters/claude-local/src/server/acp.js";
import type { ControlPlanePort } from "../../../packages/proprio-runner/src/contracts/control-plane-port.js";
import type { NativeExecutionInputV5 } from "../../../packages/proprio-runner/src/contracts/native-execution.js";
import type { NativeSession, NativeSessionBackend, PersistedNativeSession } from "../../../packages/proprio-runner/src/contracts/native-session-backend.js";
import {
  canonicalNativeRuntimeContextDigest, NATIVE_RUNTIME_ASSET_SCHEMA, nativeRuntimePromptDigest,
  PROPRIO_EXECUTION_PROMPT, PROPRIO_EXECUTION_PROMPT_REVISION,
} from "../../../packages/proprio-runner/src/contracts/runtime-context.js";
import { executeNativeSession } from "../../../packages/proprio-runner/src/native-session-runtime.js";
import type { PrpEvent, PrpStructuredRunResult, PrpTerminalState } from "../../../packages/proprio-runner/src/protocol/replay-contract.js";
import { assignedToolName, createAssignedMcpTools } from "../services/native-runtime/assigned-mcp-tools.js";
import { createToolGatewayService } from "../services/tool-gateway.js";
import { createListingFixture } from "./helpers/tool-gateway-listing-fixture.js";

const enabled = process.env.PROPRIO_CONTEXT_SPIKE === "1";
const facts = [
  "Goal: reconcile the two local synthetic receipts.",
  "Acceptance: retain both receipt references and check the total.",
  "Authority: read the fixture only.",
  "Owner: the synthetic reviewer.",
  "Unresolved effect: leave the pending external write on hold.",
];
const brief = facts.join("\n");

function sha(text: string) {
  return createHash("sha256").update(text).digest("hex");
}

function record(text: string) {
  const bytes = Buffer.byteLength(text);
  return { bytes, approximateTokensAtFourBytes: Math.ceil(bytes / 4), sha256: sha(text) };
}

function hasBrief(text: string) {
  for (const fact of facts) expect(text).toContain(fact);
}

const identity = { runId: "spike-run", sessionId: "spike-session", companyId: "spike-company", issueId: "spike-task", agentId: "spike-agent" };
const capabilities = { resume: true, typedEvents: true, steering: false, interruption: true, structuredResult: true };
const settled: PrpStructuredRunResult = {
  schema: "proprio.run_result.v1", reportedWorkDisposition: "done", summary: "Synthetic capture complete.",
  completionClaim: { contractRevision: "1", objectiveSatisfied: true,
    criteria: [{ criterionId: "receipt", status: "satisfied", evidenceRefs: [] }], remainingWork: [] },
  evidence: [], verification: [], attentionRequests: [], artifacts: [],
};
const terminal: PrpTerminalState = { schema: "proprio.prp.terminal.v1", turnTerminalState: "completed",
  runTerminalState: "succeeded", reportedWorkDisposition: "done" };

function event(sourceSeq: number, eventType: PrpEvent["eventType"], payload: Record<string, unknown> = {}): PrpEvent {
  return {
    schema: "proprio.prp.event.v1", sourceEventId: `spike-runner:${sourceSeq}`, sourceSeq,
    sourceInstanceId: "spike-runner", sourceKind: "runner", runId: identity.runId, normalizedSessionId: identity.sessionId,
    turnId: "spike-turn", eventType, schemaVersion: 1, priority: 0, emittedAt: "2026-11-02T10:00:00.000Z", payload,
  };
}

const skillBodies = {
  inspect: "---\nname: inspect\ndescription: Read a synthetic receipt.\n---\nRead a receipt and retain its reference.\n",
  verify: "---\nname: verify\ndescription: Compare synthetic receipts.\n---\nVerify the total against both retained references.\n",
};

function nativeInput(mode: "cold" | "resume" | "fresh-alternate"): NativeExecutionInputV5 {
  const asset = (rootPath: string, contents: string) => ({
    schema: NATIVE_RUNTIME_ASSET_SCHEMA, digest: sha(contents), manifestDigest: sha(contents),
    rootPath, fileCount: 1, totalBytes: Buffer.byteLength(contents),
  }) as const;
  const skills = Object.entries(skillBodies).filter(([name]) => mode !== "fresh-alternate" || name !== "verify").map(([name, body]) => ({
    key: `company/${name}`, runtimeName: name, versionId: mode === "fresh-alternate" ? "v2" : "v1",
    bundle: asset(`/fixture/skills/${name}`, mode === "fresh-alternate" ? `${body}Revision two.\n` : body),
  }));
  const mcpDigest = sha(mode === "fresh-alternate" ? "catalog-2" : "catalog-1");
  const context = {
    prompt: { revision: PROPRIO_EXECUTION_PROMPT_REVISION, text: PROPRIO_EXECUTION_PROMPT, digest: nativeRuntimePromptDigest() },
    instructions: { entryPath: "AGENTS.md", bundle: asset("/fixture/agent", brief) },
    skills,
    mcp: { assignmentSetId: mode === "fresh-alternate" ? "catalog-2" : "catalog-1", digest: mcpDigest, bindingId: null },
  };
  return {
    schema: "proprio.native-execution-input.v5",
    binding: { companyId: identity.companyId, runId: identity.runId, issueId: identity.issueId, agentId: identity.agentId,
      executionWorkspaceId: "fixture-workspace" },
    task: { identifier: "SPIKE-1", title: "Context delivery spike", description: "$inspect $verify", prompt: brief, workMode: "standard" },
    workspace: { cwd: "/fixture", repoUrl: null, repoRef: null, branchName: null },
    session: { normalizedSessionId: identity.sessionId, driverKind: "codex_app_server", protocolVersion: 1,
      lifecyclePolicy: { mode: "per_turn", idleTimeoutMs: null } },
    provider: { kind: "codex", model: null, approvalPolicy: "never" },
    completionContract: { id: "synthetic-contract", sha256: sha(brief), schemaVersion: "proprio.completion-contract.v1",
      contract: { revision: "1", objective: facts[0]!, criteria: [{ id: "receipt", requirement: facts[1]! }] } },
    interactionResponses: [], credentialBindings: [], executionMode: "default", planningContext: null,
    runtimeContext: { ...context, aggregateDigest: canonicalNativeRuntimeContextDigest(context) },
    ...(mode === "resume" ? { continuationPrompt: brief } : {}),
  };
}

it.skipIf(!enabled)("captures native Codex session messages for cold, resumed and fresh alternate inputs", async () => {
  for (const mode of ["cold", "resume", "fresh-alternate"] as const) {
    const input = nativeInput(mode);
    const started: string[] = [];
    const snapshot: PersistedNativeSession = {
      backendKind: "mock", sessionId: "provider-session", identity, providerSessionId: "opaque-provider-session",
      cursor: null, activeTurnId: null, semanticResult: null, terminal: null, terminalTurns: [], pendingRuntimeRequests: [], lineage: [],
    };
    const session: NativeSession = {
      identity: () => identity, async capabilities() { return capabilities; },
      async *events() { yield event(1, "run.result.proposed", settled); yield event(2, "turn.completed"); },
      async startTurn({ message }) { started.push(message.text); return { turnId: "spike-turn" }; },
      async result() { return { result: settled, terminal, turnId: "spike-turn" }; },
      async snapshot() { return snapshot; }, async close() {},
    };
    const openSession = vi.fn<NativeSessionBackend["openSession"]>(async () => session);
    const recoverSession = vi.fn<NonNullable<NativeSessionBackend["recoverSession"]>>(
      async () => ({ recovered: true, session }),
    );
    const backend: NativeSessionBackend = {
      async descriptor() {
        return { kind: "mock", name: "offline-codex", version: "1", capabilities,
          runtimeContextCapabilities: { instructions: "native", skills: "native", mcp: "native" } };
      },
      openSession, recoverSession,
    };
    const controlPlane: ControlPlanePort = {
      async openRun() {}, async checkpointSession() {},
      async loadSessionCheckpoint() { return mode === "resume" ? snapshot : null; },
      async appendEvent(item) {
        const sequence = "sourceSeq" in item ? item.sourceSeq : item.sequence;
        return { cursor: sequence, highestContiguousSourceSeq: sequence, disposition: "committed" };
      },
      async replayEvents() { return { events: [], highestContiguousSourceSeq: 0 }; },
      async completeRun() {},
    };
    await executeNativeSession({ input, backend, controlPlane, runnerInstanceId: "spike-runner", controlPlaneInstanceId: "spike-control" });
    expect(started).toHaveLength(1);
    const text = started[0]!;
    hasBrief(text);
    const sent = JSON.parse(text);
    if (mode === "resume") {
      expect(openSession).not.toHaveBeenCalled();
      expect(recoverSession).toHaveBeenCalledExactlyOnceWith({ ...snapshot, cursor: "0" }, expect.any(Object));
      expect(sent.schema).toBe("proprio.native-continuation.v1");
      expect(sent).not.toHaveProperty("requestedSkills");
    } else {
      expect(recoverSession).not.toHaveBeenCalled();
      expect(openSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ identity, workingDirectory: "/fixture" }));
      expect(sent.requestedSkills).toEqual(mode === "cold" ? ["inspect", "verify"] : ["inspect"]);
    }
    console.info(JSON.stringify({ lane: "native-codex-session", mode, schema: sent.schema, prompt: record(text),
      requestedSkills: sent.requestedSkills ?? null, backendPath: mode === "resume" ? "recover" : "open",
      fixtureCatalog: input.runtimeContext.mcp.assignmentSetId,
      fixtureSkills: input.runtimeContext.skills.map(skill => [skill.runtimeName, skill.versionId]) }));
  }
});

it.skipIf(!enabled)("captures legacy Claude ACPX messages and MCP attachment changes", async () => {
  const home = await mkdtemp(join(tmpdir(), "proprio context legacy-"));
  vi.stubEnv("PROPRIO_HOME", home);
  vi.stubEnv("PROPRIO_INSTANCE_ID", "default");
  vi.stubEnv("CLAUDE_CONFIG_DIR", join(home, "claude"));
  try {
    const skills = await Promise.all(Object.entries(skillBodies).map(async ([name, body]) => {
      const source = join(home, "fixture-skills", name);
      await mkdir(source, { recursive: true });
      await writeFile(join(source, "SKILL.md"), body);
      return { key: `company/${name}`, runtimeName: name, source, versionId: "v1", currentVersionId: "v1" };
    }));
    const sessionIds: Array<string | undefined> = [];
    const prompts: string[] = [];
    const configuredServers: unknown[] = [];
    const expectedMcpServer = {
      type: "http", name: "proprio-assigned", url: "https://example.invalid/mcp",
      headers: [{ name: "Authorization", value: "Bearer synthetic" }],
    };
    const execute = createClaudeAcpExecutor({
      createRuntime: options => {
        configuredServers.push(options.mcpServers);
        return {
          async ensureSession(input: { resumeSessionId?: string; sessionKey: string; cwd?: string }) {
            sessionIds.push(input.resumeSessionId);
            return { ...input, backend: "acpx", runtimeSessionName: "offline-session", acpxRecordId: "record",
              backendSessionId: "legacy-provider-session", agentSessionId: "legacy-agent-session" };
          },
          startTurn(input: { text: string; requestId: string }) {
            prompts.push(input.text);
            return { requestId: input.requestId, events: (async function* () {})(), result: Promise.resolve({ status: "completed", stopReason: "end_turn" }),
              async cancel() {}, async closeStream() {} };
          },
          getCapabilities() { return { controls: [] }; },
          async getStatus() { return {}; },
          async setConfigOption() {}, async setMode() {}, async close() {}, async cancel() {},
        } as never;
      },
    });
    let prior: Awaited<ReturnType<typeof execute>> | undefined;
    for (const [index, mode] of (["cold", "resume", "changed"] as const).entries()) {
      const visible = mode === "changed" ? [{ ...skills[0]!, versionId: "v2", currentVersionId: "v2" }] : skills;
      if (mode === "changed") await writeFile(join(visible[0]!.source, "SKILL.md"), `${skillBodies.inspect}Revision two.\n`);
      const context: AdapterExecutionContext = {
        runId: `legacy-${mode}`, agent: { id: "legacy-agent", companyId: "fixture-company", name: "Legacy spike",
          adapterType: "claude_local", adapterConfig: {} },
        runtime: { sessionId: prior?.sessionId ?? null, sessionParams: prior?.sessionParams ?? null, sessionDisplayId: null, taskKey: "SPIKE-1" },
        config: { engine: "acp", cwd: home, agentCommand: "node ./never-started.js", stateDir: join(home, "state"),
          promptTemplate: brief, proprioRuntimeSkills: visible, proprioSkillSync: { desiredSkills: visible.map(skill => skill.key) } },
        context: { issueId: "fixture-issue", proprioTaskMarkdown: brief, refreshTools: mode !== "cold",
          proprioWorkspace: { cwd: home, source: "project_workspace", workspaceId: "fixture-workspace" } },
        runtimeMcp: { getServers: () => mode === "changed" ? [] :
          [{ name: "proprio-assigned", url: "https://example.invalid/mcp", connectionId: "fixture", token: "synthetic" }] },
        onLog: async () => {},
      };
      prior = await execute(context);
      expect(prior.exitCode, prior.errorMessage ?? undefined).toBe(0);
      expect(prompts).toHaveLength(index + 1);
      expect(sessionIds).toHaveLength(index + 1);
      expect(configuredServers).toHaveLength(index + 1);
      const text = prompts[index]!;
      hasBrief(text);
      const expectedServers = mode === "changed" ? [] : [expectedMcpServer];
      expect(configuredServers[index]).toEqual(expectedServers);
      const root = text.match(/^Skill root: ([^\r\n]+)$/m)?.[1];
      expect(root).toBeDefined();
      const delivered = await Promise.all(visible.map(async skill => {
        const source = await readFile(join(skill.source, "SKILL.md"), "utf8");
        const staged = await readFile(join(root!, skill.runtimeName, "SKILL.md"), "utf8");
        expect(staged).toBe(source);
        return { name: skill.runtimeName, version: skill.versionId, sha256: sha(staged) };
      }));
      if (mode === "changed") await expect(readFile(join(root!, "verify", "SKILL.md"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
      console.info(JSON.stringify({ lane: "legacy-claude-acpx", mode, prompt: record(text),
        fixturePathNormalizedSha256: sha(text.replaceAll(home, "/fixture-home")), resumed: Boolean(sessionIds[index]),
        servers: expectedServers.map(server => server.name), deliveredSkills: delivered }));
    }
    expect(sessionIds[0]).toBeUndefined();
    expect(sessionIds[1]).toBe("legacy-provider-session");
    expect(sessionIds[2]).toBeUndefined();
  } finally {
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  }
}, 30_000);

type IndexedTool = { key: string; schema: { name: string; description: string | null | undefined; inputSchema: unknown }; revision: string };
type Skill = { name: string; revision: string; reference: string };

type ToolIndexEntry = Pick<IndexedTool, "key" | "revision">;
const requiredToolKeys = new Set(["tool_0004", "tool_0005"]);

function probe(
  tools: ToolIndexEntry[],
  resolveExact: (key: string) => IndexedTool | undefined,
  skills: Skill[],
  requests: string[],
  wantedSkills: Skill[],
) {
  const started = performance.now();
  const schemas: IndexedTool["schema"][] = [];
  const selected: string[] = [];
  const missing: string[] = [];
  for (const request of requests) {
    const matches = tools.filter(tool => tool.key.startsWith(request));
    if (matches.length !== 1) {
      missing.push(matches.length > 1 ? "ambiguous" : "missing");
      continue;
    }
    const entry = matches[0]!;
    const latest = resolveExact(entry.key);
    if (!latest || latest.revision !== entry.revision) {
      missing.push(latest ? "stale" : "revoked");
      continue;
    }
    selected.push(latest.key);
    schemas.push(latest.schema);
  }
  const references = wantedSkills.flatMap(wanted => {
    const matches = skills.filter(skill => skill.name === wanted.name);
    const [match] = matches;
    return matches.length === 1 && match?.revision === wanted.revision && match.reference === wanted.reference
      ? matches : [];
  });
  const missedPrerequisites = missing.length + wantedSkills.length - references.length;
  const exactTools = selected.length === requiredToolKeys.size
    && new Set(selected).size === requiredToolKeys.size
    && selected.every(key => requiredToolKeys.has(key));
  return { schemas, references, selected, missing, missedPrerequisites, accepted: exactTools && missedPrerequisites === 0,
    elapsedMs: Number((performance.now() - started).toFixed(3)) };
}

it.skipIf(!enabled)("compares real scoped schemas to a deterministic on-demand index and rechecks execution policy", async () => {
  expect(process.env.PROPRIO_TEST_POSTGRES_ADMIN_URL).toBeUndefined();
  const database = await startEmbeddedPostgresTestDatabase("proprio-context-spike-");
  const db = createDb(database.connectionString);
  let assigned: Awaited<ReturnType<typeof createAssignedMcpTools>> | undefined;
  try {
    for (const entries of [6, 96]) {
      const fixture = await createListingFixture(db, entries);
      await db.update(toolCatalogEntries).set({
        inputSchema: { type: "object", properties: { query: { type: "string", description: "Match text. ".repeat(40) } } },
        versionHash: sha("match-fixture-v1"), schemaHash: sha("match-fixture-schema-v1"),
      }).where(eq(toolCatalogEntries.id, fixture.entries[5]!.id));
      await db.insert(connectionGrants).values({
        companyId: fixture.company.id, connectionId: fixture.connection.id, kind: "organization", status: "active", isDefault: true,
      });
      const calls: string[] = [];
      const gateway = createToolGatewayService(db, {
        remoteHttpRequest: async (_url, request) => {
          const body = JSON.parse(String(request.body));
          if (body.method === "tools/call") calls.push(body.params.name);
          return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: body.method === "initialize"
            ? { protocolVersion: "2025-03-26", capabilities: {}, serverInfo: { name: "fixture", version: "1" } }
            : { content: [{ type: "text", text: "Synthetic receipt returned." }] },
          }), { headers: { "content-type": "application/json" } });
        },
      });
      const auth = { gatewayId: fixture.namedGateway.id, bearerToken: fixture.token.token };
      const list = async () => (await gateway.listToolsForNamedGateway(auth))
        .filter(tool => tool.connectionId === fixture.connection.id)
        .map(tool => {
          const schema = { name: tool.name, description: tool.description, inputSchema: tool.parametersSchema };
          return { key: tool.upstreamToolName!, schema, revision: sha(JSON.stringify(schema)) };
        }).sort((a, b) => a.key.localeCompare(b.key));
      const listStart = performance.now();
      const catalog = await list();
      const listMs = Math.round(performance.now() - listStart);
      expect(catalog.map(tool => tool.key)).not.toContain("tool_0001");
      expect(catalog.map(tool => tool.key)).not.toContain("tool_0002");
      const skills = Object.entries(skillBodies).map(([name, body]) => ({ name, revision: sha(body), reference: `skills/${name}/SKILL.md` }));
      const index = catalog.map(({ key, revision }) => ({ key, revision }));
      const requested = ["tool_0004", "tool_0005"];
      const wantedSkills = [
        { name: "inspect", revision: sha(skillBodies.inspect), reference: "skills/inspect/SKILL.md" },
        { name: "verify", revision: sha(skillBodies.verify), reference: "skills/verify/SKILL.md" },
      ];
      const current = JSON.stringify({ brief, tools: catalog.map(({ key, schema }) => ({ key, schema })), skills });
      const eagerInput = JSON.parse(current) as { tools: Omit<IndexedTool, "revision">[]; skills: Skill[] };
      const eagerTools = eagerInput.tools.map(tool => ({ ...tool, revision: sha(JSON.stringify(tool.schema)) }));
      const eager = probe(eagerTools, key => eagerTools.find(tool => tool.key === key),
        eagerInput.skills, requested, wantedSkills);
      const compactInput = JSON.parse(JSON.stringify({ brief, index, skills })) as { index: ToolIndexEntry[]; skills: Skill[] };
      let availableSchemas = new Map((await list()).map(tool => [tool.key, tool]));
      const resolveExact = (key: string) => availableSchemas.get(key);
      const runCompact = (requests = requested, suppliedSkills = compactInput.skills, requirements = wantedSkills) =>
        probe(compactInput.index, resolveExact, suppliedSkills, requests, requirements);
      const positive = runCompact();
      expect(positive.schemas).toEqual(eager.schemas);
      expect(eager.references).toEqual(wantedSkills);
      expect(positive.references).toEqual(wantedSkills);
      expect(positive.accepted).toBe(eager.accepted);
      expect(positive).toMatchObject({ accepted: true, missedPrerequisites: 0, selected: requested });
      expect(positive.schemas).toHaveLength(2);
      expect(positive.references).toHaveLength(2);
      expect(runCompact(["tool_000"], undefined, [])).toMatchObject({ accepted: false, missing: ["ambiguous"], schemas: [] });
      expect(runCompact(["not-present"], undefined, [])).toMatchObject({ accepted: false, missing: ["missing"], schemas: [] });
      expect(runCompact(["tool_0004"])).toMatchObject({ accepted: false, selected: ["tool_0004"] });
      expect(runCompact(["tool_0004", "tool_0004"])).toMatchObject({ accepted: false, selected: ["tool_0004", "tool_0004"] });
      const inspect = compactInput.skills.find(skill => skill.name === "inspect")!;
      const verify = compactInput.skills.find(skill => skill.name === "verify")!;
      expect(runCompact(requested, [inspect])).toMatchObject({ accepted: false, references: [inspect], missedPrerequisites: 1 });
      expect(runCompact(requested, [{ ...inspect, revision: sha("old inspect") }, verify]))
        .toMatchObject({ accepted: false, references: [verify], missedPrerequisites: 1 });
      expect(runCompact(requested, [{ ...inspect, reference: verify.reference }, verify]))
        .toMatchObject({ accepted: false, references: [verify], missedPrerequisites: 1 });
      expect(runCompact(requested, [inspect, inspect, verify]))
        .toMatchObject({ accepted: false, references: [verify], missedPrerequisites: 1 });
      const lookup = new Map(catalog.map(tool => [tool.key, tool]));

      assigned = await createAssignedMcpTools({
        gateway, gatewayPublicId: fixture.namedGateway.gatewayPublicId, bearerToken: auth.bearerToken, delivery: "on_demand",
      });
      const assignedTools = assigned;
      const nativeDefinitions = assignedTools.definitions();
      expect(nativeDefinitions.map(tool => tool.name)).toEqual(["proprio_search_assigned_tools", "proprio_call_assigned_tool"]);
      const readSchema = (name: string) => assignedTools.execute({ tool: "proprio_search_assigned_tools",
        arguments: { query: "", schemaTool: lookup.get(name)!.schema.name } });
      expect(lookup.get(requested[0]!)!.schema.inputSchema).not.toEqual(lookup.get(requested[1]!)!.schema.inputSchema);
      const schemaStart = performance.now();
      const retrievedSchemas = await Promise.all(requested.map(readSchema));
      const schemaMs = Math.round(performance.now() - schemaStart);
      for (const [index, reply] of retrievedSchemas.entries()) {
        const expected = lookup.get(requested[index]!)!.schema;
        expect(reply).toMatchObject({ name: assignedToolName(expected.name), schemaJson: expect.any(String), nextSchemaOffset: null });
        expect(JSON.parse((reply as { schemaJson: string }).schemaJson)).toEqual(expected.inputSchema);
      }

      const revokedTool = fixture.entries[4]!;
      const call = () => assignedTools.execute({ tool: "proprio_call_assigned_tool",
        arguments: { name: lookup.get("tool_0004")!.schema.name, arguments: {} } });
      await call();
      expect(calls).toEqual(["tool_0004"]);
      await db.update(toolCatalogEntries).set({
        inputSchema: { type: "object", properties: { revision: { type: "string" } } },
        versionHash: sha("revision-2"), schemaHash: sha("revision-2-schema"),
      }).where(eq(toolCatalogEntries.id, fixture.entries[5]!.id));
      await db.insert(toolPolicies).values({
        companyId: fixture.company.id, name: "Block a previously listed tool", policyType: "block",
        priority: 0, selectors: { catalogEntryId: revokedTool.id },
      });
      availableSchemas = new Map((await list()).map(tool => [tool.key, tool]));
      expect(runCompact())
        .toMatchObject({ accepted: false, missing: ["revoked", "stale"], schemas: [], selected: [] });
      await expect(call()).rejects.toMatchObject({ status: 403 });
      await expect(readSchema("tool_0004")).rejects.toThrow("authorized inputSchemaRef");
      await expect(readSchema("tool_0005")).resolves.toEqual(retrievedSchemas[1]);
      expect(calls).toEqual(["tool_0004"]);
      const onDemand = JSON.stringify({ brief, index, schemas: positive.schemas, skills: positive.references });
      hasBrief(current);
      hasBrief(onDemand);
      expect(onDemand.length).toBeLessThan(current.length);
      console.info(JSON.stringify({ lane: "scoped-gateway-plus-offline-oracle", catalogVisible: catalog.length, listMs,
        current: record(current), onDemand: record(onDemand), outcome: positive.accepted, selected: requested, prerequisites: wantedSkills,
        wrongSelections: positive.selected.filter(name => !requested.includes(name)).length,
        gatewayUpstreamCalls: calls.length, gatewayPostRevocationCalls: calls.length - 1, oracleRetries: 0,
        eagerOracleMs: eager.elapsedMs, onDemandOracleMs: positive.elapsedMs,
        existingNativeOnDemand: {
          definitions: record(JSON.stringify(nativeDefinitions)), twoSchemaReplies: record(JSON.stringify(retrievedSchemas)),
          schemaMs, changedSchemaRemainsPinned: true,
        },
        negatives: ["ambiguous", "missing-tool", "omitted-tool", "duplicate-tool", "missing-skill", "stale-skill", "duplicate-skill", "wrong-skill-reference", "revoked", "stale"], providerSpendingCents: 0 }));
      assignedTools.close();
      assigned = undefined;
    }
  } finally {
    assigned?.close();
    await database.cleanup();
  }
}, 90_000);
