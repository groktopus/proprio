import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildTaskCohortManifest, projectTaskCohortCostAttribution, serializeTaskCohortRows, taskCohortPage } from "./task-cohort-export-format.js";

describe("task cohort export format", () => {
  it("canonicalizes rows and hashes the exact LF-terminated UTF-8 bytes", () => {
    const rows = [{ z: 2, a: { y: 1, x: 0 } }, { id: "second" }];
    const first = serializeTaskCohortRows(rows);
    const second = serializeTaskCohortRows([{ a: { x: 0, y: 1 }, z: 2 }, { id: "second" }]);

    expect(first).toEqual(second);
    expect(first.content).toBe('{"a":{"x":0,"y":1},"z":2}\n{"id":"second"}\n');
    expect(first.sha256).toBe(createHash("sha256").update(first.content, "utf8").digest("hex"));
    expect(taskCohortPage(first.content, 1, 1)).toEqual({ rows: [{ id: "second" }], nextOffset: null });
  });

  it("builds a stable manifest with every named dataset", () => {
    const file = serializeTaskCohortRows([]);
    const manifest = buildTaskCohortManifest({
      exportId: "00000000-0000-4000-8000-000000000001",
      revision: 1,
      companyId: "00000000-0000-4000-8000-000000000002",
      from: new Date("2026-01-01T00:00:00.000Z"),
      to: new Date("2026-02-01T00:00:00.000Z"),
      cutoff: new Date("2026-02-01T00:00:00.000Z"),
      expiresAt: new Date("2026-02-02T00:00:00.000Z"),
      supersedesExportId: null,
      selection: { rule: "issue-created-in-window" },
      files: Object.fromEntries(["tasks.ndjson", "attempts.ndjson", "costs.ndjson", "dispositions.ndjson", "approvals.ndjson", "artifacts.ndjson", "assessments.ndjson"].map(name => [name, file])) as never,
    });
    expect(manifest.files.map(entry => entry.name)).toEqual([
      "tasks.ndjson", "attempts.ndjson", "costs.ndjson", "dispositions.ndjson", "approvals.ndjson", "artifacts.ndjson", "assessments.ndjson",
    ]);
  });

  it("redacts hidden run usage when only its task is visible and maps a private issue to the visible run's task", () => {
    expect(projectTaskCohortCostAttribution({
      issueId: "visible-task", heartbeatRunId: "private-run",
      visibleIssueIds: new Set(["visible-task"]), visibleRunIssueIds: new Map(),
    })).toEqual({ issueId: "visible-task", heartbeatRunId: null, attributionStatus: "task_only", usageRedacted: true });

    expect(projectTaskCohortCostAttribution({
      issueId: "private-task", heartbeatRunId: "visible-run",
      visibleIssueIds: new Set(["visible-task"]), visibleRunIssueIds: new Map([["visible-run", "visible-task"]]),
    })).toEqual({ issueId: "visible-task", heartbeatRunId: "visible-run", attributionStatus: "run_only", usageRedacted: false });
  });
});
