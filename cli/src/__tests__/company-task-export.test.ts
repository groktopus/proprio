import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerCompanyCommands } from "../commands/client/company.js";

const companyId = "11111111-1111-4111-8111-111111111111";
const exportId = "22222222-2222-4222-8222-222222222222";
const fileNames = ["tasks.ndjson", "attempts.ndjson", "costs.ndjson", "dispositions.ndjson", "approvals.ndjson", "artifacts.ndjson", "assessments.ndjson"];
const taskBytes = '{"companyId":"11111111-1111-4111-8111-111111111111","issueId":"33333333-3333-4333-8333-333333333333"}\n';
const firstAttempt = { companyId, heartbeatRunId: "44444444-4444-4444-8444-444444444444" };
const secondAttempt = { companyId, heartbeatRunId: "55555555-5555-4555-8555-555555555555" };
const attemptBytes = `${JSON.stringify(firstAttempt)}\n${JSON.stringify(secondAttempt)}\n`;
const emptyHash = createHash("sha256").update("").digest("hex");

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("company task-export CLI", () => {
  const originalEnv = { ...process.env };
  let logSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;
  const fetchMock = vi.fn();
  let tempRoot: string | null = null;

  beforeEach(() => {
    logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(async () => {
    process.env = { ...originalEnv };
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    fetchMock.mockReset();
    if (tempRoot) await rm(tempRoot, { recursive: true, force: true });
    tempRoot = null;
  });

  it("validates the manifest, paginates and verifies bytes, and writes a private exclusive bundle", async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), "proprio-task-export-cli-"));
    const output = path.join(tempRoot, "bundle");
    const manifest = {
      schemaVersion: 1,
      revision: 1,
      exportId,
      companyId,
      window: { from: "2026-01-01T00:00:00.000Z", to: "2026-02-01T00:00:00.000Z" },
      cutoff: "2026-02-01T00:00:00.000Z",
      audience: "company-analysis-permission-and-current-source-readable",
      expiresAt: "2026-02-02T00:00:00.000Z",
      supersedesExportId: null,
      selection: { rule: "issue-created-in-window", statuses: null, projectId: null, order: "issueId-ascending" },
      files: fileNames.map(name => ({
        name,
        rowCount: name === "tasks.ndjson" ? 1 : name === "attempts.ndjson" ? 2 : 0,
        sha256: name === "tasks.ndjson" ? createHash("sha256").update(taskBytes).digest("hex")
          : name === "attempts.ndjson" ? createHash("sha256").update(attemptBytes).digest("hex") : emptyHash,
      })),
    };
    fetchMock.mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      if (init?.method === "POST") return jsonResponse(manifest, 201);
      const fileName = url.pathname.split("/").at(-1);
      const file = manifest.files.find(entry => entry.name === fileName)!;
      const offset = Number(url.searchParams.get("offset"));
      const rows = fileName === "tasks.ndjson" ? [{ companyId, issueId: "33333333-3333-4333-8333-333333333333" }]
        : fileName === "attempts.ndjson" ? [firstAttempt, secondAttempt].slice(offset, offset + 1) : [];
      return jsonResponse({
        exportId, fileName, offset,
        rows,
        nextOffset: fileName === "attempts.ndjson" && offset === 0 ? 1 : null, rowCount: file.rowCount, sha256: file.sha256,
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    process.env = { ...originalEnv };
    delete process.env.PROPRIO_API_URL;
    delete process.env.PROPRIO_API_KEY;
    const program = new Command();
    program.exitOverride();
    program.configureOutput({ writeOut: () => undefined, writeErr: () => undefined });
    registerCompanyCommands(program);

    await program.parseAsync([
      "company", "task-export", companyId,
      "--from", manifest.window.from, "--to", manifest.window.to,
      "--out", output, "--api-base", "http://proprio.test", "--api-key", "fixture-key", "--json",
    ], { from: "user" });

    expect(await readFile(path.join(output, "tasks.ndjson"), "utf8")).toBe(taskBytes);
    expect(await readFile(path.join(output, "attempts.ndjson"), "utf8")).toBe(attemptBytes);
    expect(JSON.parse(await readFile(path.join(output, "manifest.json"), "utf8"))).toEqual(manifest);
    expect((await stat(output)).mode & 0o077).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(9);
    const pageRequest = fetchMock.mock.calls.find(([url, init]) => init?.method === "GET" && String(url).includes("tasks.ndjson"));
    expect(String(pageRequest?.[0])).toContain("?offset=0&limit=500");
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("attempts.ndjson?offset=1&limit=500"))).toBe(true);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("rejects a well-formed manifest for another requested window before requesting pages", async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), "proprio-task-export-cli-"));
    const output = path.join(tempRoot, "bundle");
    const manifest = {
      schemaVersion: 1,
      revision: 1,
      exportId,
      companyId,
      window: { from: "2026-01-02T00:00:00.000Z", to: "2026-02-01T00:00:00.000Z" },
      cutoff: "2026-02-01T00:00:00.000Z",
      audience: "company-analysis-permission-and-current-source-readable",
      expiresAt: "2026-02-02T00:00:00.000Z",
      supersedesExportId: null,
      selection: { rule: "issue-created-in-window", statuses: null, projectId: null, order: "issueId-ascending" },
      files: fileNames.map(name => ({ name, rowCount: 0, sha256: emptyHash })),
    };
    fetchMock.mockResolvedValue(jsonResponse(manifest, 201));
    vi.stubGlobal("fetch", fetchMock);
    process.env = { ...originalEnv };
    delete process.env.PROPRIO_API_URL;
    delete process.env.PROPRIO_API_KEY;
    const program = new Command();
    program.exitOverride();
    program.configureOutput({ writeOut: () => undefined, writeErr: () => undefined });
    registerCompanyCommands(program);
    vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);

    await program.parseAsync([
      "company", "task-export", companyId,
      "--from", "2026-01-01T00:00:00.000Z", "--to", "2026-02-01T00:00:00.000Z",
      "--out", output, "--api-base", "http://proprio.test", "--api-key", "fixture-key", "--json",
    ], { from: "user" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    await expect(stat(output)).rejects.toMatchObject({ code: "ENOENT" });
    expect(errorSpy).toHaveBeenCalled();
  });

  it("reserves the output path before creating a freeze", async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), "proprio-task-export-cli-"));
    const output = path.join(tempRoot, "existing");
    await mkdir(output);
    vi.stubGlobal("fetch", fetchMock);
    process.env = { ...originalEnv };
    delete process.env.PROPRIO_API_URL;
    delete process.env.PROPRIO_API_KEY;
    const program = new Command();
    program.exitOverride();
    program.configureOutput({ writeOut: () => undefined, writeErr: () => undefined });
    registerCompanyCommands(program);
    vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);

    await program.parseAsync([
      "company", "task-export", companyId,
      "--from", "2026-01-01T00:00:00.000Z", "--to", "2026-02-01T00:00:00.000Z",
      "--out", output, "--api-base", "http://proprio.test", "--api-key", "fixture-key", "--json",
    ], { from: "user" });

    expect(fetchMock).not.toHaveBeenCalled();
    expect((await stat(output)).isDirectory()).toBe(true);
    expect(errorSpy).toHaveBeenCalled();
  });

  it("rejects a nonfinal page that reaches the manifest row count", async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), "proprio-task-export-cli-"));
    const output = path.join(tempRoot, "bundle");
    const manifest = {
      schemaVersion: 1,
      revision: 1,
      exportId,
      companyId,
      window: { from: "2026-01-01T00:00:00.000Z", to: "2026-02-01T00:00:00.000Z" },
      cutoff: "2026-02-01T00:00:00.000Z",
      audience: "company-analysis-permission-and-current-source-readable",
      expiresAt: "2026-02-02T00:00:00.000Z",
      supersedesExportId: null,
      selection: { rule: "issue-created-in-window", statuses: null, projectId: null, order: "issueId-ascending" },
      files: fileNames.map(name => ({
        name,
        rowCount: name === "tasks.ndjson" ? 1 : 0,
        sha256: name === "tasks.ndjson" ? createHash("sha256").update(taskBytes).digest("hex") : emptyHash,
      })),
    };
    fetchMock.mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      if (init?.method === "POST") return jsonResponse(manifest, 201);
      const fileName = url.pathname.split("/").at(-1);
      const file = manifest.files.find(entry => entry.name === fileName)!;
      const rows = fileName === "tasks.ndjson" ? [{ companyId, issueId: "33333333-3333-4333-8333-333333333333" }] : [];
      return jsonResponse({ exportId, fileName, rows, offset: 0, nextOffset: file.rowCount ? 1 : null, rowCount: file.rowCount, sha256: file.sha256 });
    });
    vi.stubGlobal("fetch", fetchMock);
    process.env = { ...originalEnv };
    delete process.env.PROPRIO_API_URL;
    delete process.env.PROPRIO_API_KEY;
    const program = new Command();
    program.exitOverride();
    program.configureOutput({ writeOut: () => undefined, writeErr: () => undefined });
    registerCompanyCommands(program);
    vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);

    await program.parseAsync([
      "company", "task-export", companyId,
      "--from", manifest.window.from, "--to", manifest.window.to,
      "--out", output, "--api-base", "http://proprio.test", "--api-key", "fixture-key", "--json",
    ], { from: "user" });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.every(([url]) => !String(url).includes("tasks.ndjson?offset=1"))).toBe(true);
    await expect(stat(output)).rejects.toMatchObject({ code: "ENOENT" });
    expect(errorSpy).toHaveBeenCalled();
  });

  it("resumes an existing export by ID without creating another freeze", async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), "proprio-task-export-cli-"));
    const output = path.join(tempRoot, "bundle");
    const manifest = {
      schemaVersion: 1,
      revision: 1,
      exportId,
      companyId,
      window: { from: "2026-01-01T00:00:00.000Z", to: "2026-02-01T00:00:00.000Z" },
      cutoff: "2026-02-01T00:00:00.000Z",
      audience: "company-analysis-permission-and-current-source-readable",
      expiresAt: "2026-02-02T00:00:00.000Z",
      supersedesExportId: null,
      selection: { rule: "issue-created-in-window", statuses: null, projectId: null, order: "issueId-ascending" },
      files: fileNames.map(name => ({ name, rowCount: 0, sha256: emptyHash })),
    };
    fetchMock.mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      if (init?.method === "POST") return jsonResponse({ error: "must not create" }, 500);
      if (url.pathname.endsWith(`/task-exports/${exportId}`)) return jsonResponse(manifest);
      const fileName = url.pathname.split("/").at(-1);
      const file = manifest.files.find(entry => entry.name === fileName)!;
      return jsonResponse({ exportId, fileName, rows: [], offset: 0, nextOffset: null, rowCount: file.rowCount, sha256: file.sha256 });
    });
    vi.stubGlobal("fetch", fetchMock);
    process.env = { ...originalEnv };
    delete process.env.PROPRIO_API_URL;
    delete process.env.PROPRIO_API_KEY;
    const program = new Command();
    program.exitOverride();
    program.configureOutput({ writeOut: () => undefined, writeErr: () => undefined });
    registerCompanyCommands(program);

    await program.parseAsync([
      "company", "task-export", companyId,
      "--from", manifest.window.from, "--to", manifest.window.to,
      "--resume-export-id", exportId, "--out", output,
      "--api-base", "http://proprio.test", "--api-key", "fixture-key", "--json",
    ], { from: "user" });

    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe("GET");
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
    expect(await readFile(path.join(output, "manifest.json"), "utf8")).toContain(exportId);
    expect(errorSpy).not.toHaveBeenCalled();
  });
});
