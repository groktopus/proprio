import { createHash } from "node:crypto";
import {
  TASK_COHORT_EXPORT_FILES,
  TASK_COHORT_EXPORT_SCHEMA_VERSION,
  type TaskCohortExportFileName,
  type TaskCohortExportManifest,
} from "@groktopus/shared";

export interface SerializedTaskCohortFile {
  content: string;
  rowCount: number;
  sha256: string;
}

export function projectTaskCohortCostAttribution(input: {
  issueId: string | null;
  heartbeatRunId: string | null;
  visibleIssueIds: ReadonlySet<string>;
  visibleRunIssueIds: ReadonlyMap<string, string | null>;
}) {
  const issueVisible = input.issueId !== null && input.visibleIssueIds.has(input.issueId);
  const runVisible = input.heartbeatRunId !== null && input.visibleRunIssueIds.has(input.heartbeatRunId);
  const visibleRunIssueId = runVisible ? input.visibleRunIssueIds.get(input.heartbeatRunId!) ?? null : null;
  const issueId = issueVisible ? input.issueId : visibleRunIssueId;
  const heartbeatRunId = runVisible ? input.heartbeatRunId : null;
  const attributionStatus = issueVisible && runVisible
    ? visibleRunIssueId === input.issueId ? "task_and_run" : "conflict"
    : issueVisible ? "task_only"
      : runVisible ? "run_only" : "unmapped";
  return {
    issueId,
    heartbeatRunId,
    attributionStatus,
    usageRedacted: input.heartbeatRunId !== null && !runVisible,
  } as const;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
}

export function serializeTaskCohortRows(rows: readonly unknown[]): SerializedTaskCohortFile {
  const content = rows.length ? `${rows.map(canonicalJson).join("\n")}\n` : "";
  return { content, rowCount: rows.length, sha256: createHash("sha256").update(content, "utf8").digest("hex") };
}

export function buildTaskCohortManifest(input: {
  exportId: string;
  revision: number;
  companyId: string;
  from: Date;
  to: Date;
  cutoff: Date;
  expiresAt: Date;
  supersedesExportId: string | null;
  selection: Record<string, unknown>;
  files: Record<TaskCohortExportFileName, SerializedTaskCohortFile>;
}): TaskCohortExportManifest {
  return {
    schemaVersion: TASK_COHORT_EXPORT_SCHEMA_VERSION,
    revision: input.revision,
    exportId: input.exportId,
    companyId: input.companyId,
    window: { from: input.from.toISOString(), to: input.to.toISOString() },
    cutoff: input.cutoff.toISOString(),
    audience: "company-analysis-permission-and-current-source-readable",
    expiresAt: input.expiresAt.toISOString(),
    supersedesExportId: input.supersedesExportId,
    selection: input.selection,
    files: TASK_COHORT_EXPORT_FILES.map(name => ({ name, rowCount: input.files[name].rowCount, sha256: input.files[name].sha256 })),
  };
}

export function taskCohortPage(content: string, offset: number, limit: number) {
  const lines = content ? content.slice(0, -1).split("\n") : [];
  const end = Math.min(lines.length, offset + limit);
  return { rows: lines.slice(offset, end).map(line => JSON.parse(line) as unknown), nextOffset: end < lines.length ? end : null };
}
