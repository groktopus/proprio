import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, realpath, readFile, readdir, rm, stat, symlink } from "node:fs/promises";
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
    tempRoot = await mkdtemp(path.join(await realpath(tmpdir()), "proprio-task-export-cli-"));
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
    expect(await readdir(output)).not.toContain(".manifest.pending");
    expect((await stat(path.join(output, "manifest.json"))).nlink).toBe(1);
    expect((await stat(output)).mode & 0o077).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(9);
    const pageRequest = fetchMock.mock.calls.find(([url, init]) => init?.method === "GET" && String(url).includes("tasks.ndjson"));
    expect(String(pageRequest?.[0])).toContain("?offset=0&limit=500");
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("attempts.ndjson?offset=1&limit=500"))).toBe(true);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("rejects a well-formed manifest for another requested window before requesting pages", async () => {
    tempRoot = await mkdtemp(path.join(await realpath(tmpdir()), "proprio-task-export-cli-"));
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
    expect((await stat(output)).isDirectory()).toBe(true);
    expect(await readdir(output)).toEqual([]);
    expect(errorSpy).toHaveBeenCalled();
  });

  it("reserves the output path before creating a freeze", async () => {
    tempRoot = await mkdtemp(path.join(await realpath(tmpdir()), "proprio-task-export-cli-"));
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

  it.each(["--project-id", "--resume-export-id", "--supersedes-export-id", "--status"])("rejects explicit empty %s before freezing", async (option) => {
    tempRoot = await mkdtemp(path.join(await realpath(tmpdir()), "proprio-task-export-cli-"));
    const output = path.join(tempRoot, "existing");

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
      option, "", "--out", output, "--api-base", "http://proprio.test", "--api-key", "fixture-key", "--json",
    ], { from: "user" });

    expect(fetchMock).not.toHaveBeenCalled();
    await expect(lstat(output)).rejects.toMatchObject({ code: "ENOENT" });
    expect(errorSpy).toHaveBeenCalled();
  });

  it("rejects a symlink parent before creating a freeze", async () => {
    tempRoot = await mkdtemp(path.join(await realpath(tmpdir()), "proprio-task-export-cli-"));
    const alias = path.join(tempRoot, "alias");
    await symlink(tempRoot, alias);
    const output = path.join(alias, "redirected");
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
    await expect(lstat(output)).rejects.toMatchObject({ code: "ENOENT" });
    expect(errorSpy).toHaveBeenCalled();
  });

  it("rejects a nonfinal page that reaches the manifest row count", async () => {
    tempRoot = await mkdtemp(path.join(await realpath(tmpdir()), "proprio-task-export-cli-"));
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
    expect((await stat(output)).isDirectory()).toBe(true);
    await expect(readFile(path.join(output, "manifest.json"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    expect(errorSpy).toHaveBeenCalled();
  });

  it("resumes an existing export by ID without creating another freeze", async () => {
    tempRoot = await mkdtemp(path.join(await realpath(tmpdir()), "proprio-task-export-cli-"));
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

  it("prints the validated export ID and resume hint after a page failure", async () => {
    tempRoot = await mkdtemp(path.join(await realpath(tmpdir()), "proprio-task-export-cli-"));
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
    fetchMock.mockImplementation(async (_input: string | URL | Request, init?: RequestInit) =>
      init?.method === "POST" ? jsonResponse(manifest, 201) : jsonResponse({ error: "page unavailable" }, 500));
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

    expect(errorSpy.mock.calls.flat().join(" ")).toContain(`Export ${exportId} remains available`);
    expect(errorSpy.mock.calls.flat().join(" ")).toContain("new --out");
    expect(errorSpy.mock.calls.flat().join(" ")).toContain(`--resume-export-id ${exportId}`);
    expect((await stat(output)).isDirectory()).toBe(true);
  });

  it("does not write through or recursively remove a replaced output directory", async () => {
    tempRoot = await mkdtemp(path.join(await realpath(tmpdir()), "proprio-task-export-cli-"));
    const output = path.join(tempRoot, "bundle");
    const outside = path.join(tempRoot, "outside");
    await mkdir(outside);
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
    fetchMock.mockImplementation(async (_input: string | URL | Request, init?: RequestInit) => {
      if (init?.method === "POST") {
        await rm(output, { recursive: true });
        await symlink(outside, output);
        return jsonResponse(manifest, 201);
      }
      return jsonResponse({ error: "unexpected page request" }, 500);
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

    expect(errorSpy.mock.calls.flat().join(" ")).toContain("output directory changed");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((await lstat(output)).isSymbolicLink()).toBe(true);
    expect(await readdir(outside)).toEqual([]);
  });

  it("normalizes mixed-case UUIDs before sending and matching the manifest", async () => {
    tempRoot = await mkdtemp(path.join(await realpath(tmpdir()), "proprio-task-export-cli-"));
    const output = path.join(tempRoot, "bundle");
    const mixedCaseCompanyId = "abcdefab-cdef-4abc-8def-abcdefabcdef";
    const predecessorId = "abcdefab-cdef-4def-8abc-abcdefabcdef";
    const projectId = "fedcba98-7654-4321-8abc-fedcba987654";
    const manifest = {
      schemaVersion: 1,
      revision: 2,
      exportId,
      companyId: mixedCaseCompanyId,
      window: { from: "2026-01-01T00:00:00.000Z", to: "2026-02-01T00:00:00.000Z" },
      cutoff: "2026-02-01T00:00:00.000Z",
      audience: "company-analysis-permission-and-current-source-readable",
      expiresAt: "2026-02-02T00:00:00.000Z",
      supersedesExportId: predecessorId,
      selection: { rule: "issue-created-in-window", statuses: null, projectId, order: "issueId-ascending" },
      files: fileNames.map(name => ({ name, rowCount: 0, sha256: emptyHash })),
    };
    fetchMock.mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      if (init?.method === "POST") {
        expect(String(input)).toContain(`/api/companies/${mixedCaseCompanyId}/task-exports`);
        const body = JSON.parse(String(init.body));
        expect(body).toMatchObject({ projectId, supersedesExportId: predecessorId });
        return jsonResponse(manifest, 201);
      }
      const url = new URL(String(input));
      const fileName = url.pathname.split("/").at(-1);
      const file = manifest.files.find(entry => entry.name === fileName)!;
      return jsonResponse({ exportId, fileName, rows: [], offset: 0, nextOffset: null, rowCount: 0, sha256: file.sha256 });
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
      "company", "task-export", mixedCaseCompanyId.toUpperCase(),
      "--from", manifest.window.from, "--to", manifest.window.to,
      "--project-id", projectId.toUpperCase(), "--supersedes-export-id", predecessorId.toUpperCase(),
      "--out", output, "--api-base", "http://proprio.test", "--api-key", "fixture-key", "--json",
    ], { from: "user" });

    expect(errorSpy).not.toHaveBeenCalled();
    expect(await readFile(path.join(output, "manifest.json"), "utf8")).toContain(exportId);
  });
});
