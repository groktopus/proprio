import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerCompanyCommands } from "../commands/client/company.js";

const companyId = "11111111-1111-4111-8111-111111111111";
const exportId = "22222222-2222-4222-8222-222222222222";
const fileNames = ["tasks.ndjson", "attempts.ndjson", "costs.ndjson", "dispositions.ndjson", "approvals.ndjson", "artifacts.ndjson", "assessments.ndjson"];
const taskBytes = '{"companyId":"11111111-1111-4111-8111-111111111111","issueId":"33333333-3333-4333-8333-333333333333"}\n';
const emptyHash = createHash("sha256").update("").digest("hex");

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("company task-export CLI", () => {
  const originalEnv = { ...process.env };
  const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const fetchMock = vi.fn();
  let tempRoot: string | null = null;

  afterEach(async () => {
    process.env = { ...originalEnv };
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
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
      selection: { rule: "issue-created-in-window" },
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
      const offset = Number(url.searchParams.get("offset"));
      return jsonResponse({
        exportId, fileName, offset,
        rows: fileName === "tasks.ndjson" ? [{ companyId, issueId: "33333333-3333-4333-8333-333333333333" }] : [],
        nextOffset: null, rowCount: file.rowCount, sha256: file.sha256,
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
    expect(JSON.parse(await readFile(path.join(output, "manifest.json"), "utf8"))).toEqual(manifest);
    expect((await stat(output)).mode & 0o077).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(8);
    const pageRequest = fetchMock.mock.calls.find(([url, init]) => init?.method === "GET" && String(url).includes("tasks.ndjson"));
    expect(String(pageRequest?.[0])).toContain("?offset=0&limit=500");
    expect(errorSpy).not.toHaveBeenCalled();
  });
});
