import { z } from "zod";

export const TASK_COHORT_EXPORT_SCHEMA_VERSION = 1 as const;
export const TASK_COHORT_EXPORT_FILES = [
  "tasks.ndjson",
  "attempts.ndjson",
  "costs.ndjson",
  "dispositions.ndjson",
  "approvals.ndjson",
  "artifacts.ndjson",
  "assessments.ndjson",
] as const;

export const taskCohortExportFileSchema = z.object({
  name: z.enum(TASK_COHORT_EXPORT_FILES),
  rowCount: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();

export const taskCohortExportManifestSchema = z.object({
  schemaVersion: z.literal(TASK_COHORT_EXPORT_SCHEMA_VERSION),
  revision: z.number().int().positive(),
  exportId: z.string().uuid(),
  companyId: z.string().uuid(),
  window: z.object({ from: z.string().datetime(), to: z.string().datetime() }).strict(),
  cutoff: z.string().datetime(),
  audience: z.literal("company-analysis-permission-and-current-source-readable"),
  expiresAt: z.string().datetime(),
  supersedesExportId: z.string().uuid().nullable(),
  selection: z.record(z.string(), z.unknown()),
  files: z.array(taskCohortExportFileSchema).length(TASK_COHORT_EXPORT_FILES.length),
}).strict().superRefine((manifest, ctx) => {
  if (new Set(manifest.files.map(file => file.name)).size !== TASK_COHORT_EXPORT_FILES.length
    || TASK_COHORT_EXPORT_FILES.some(name => !manifest.files.some(file => file.name === name))) {
    ctx.addIssue({ code: "custom", path: ["files"], message: "Manifest must include each task export file exactly once." });
  }
  if (Date.parse(manifest.window.from) >= Date.parse(manifest.window.to)) {
    ctx.addIssue({ code: "custom", path: ["window"], message: "Export window must be increasing." });
  }
});

export type TaskCohortExportFileName = (typeof TASK_COHORT_EXPORT_FILES)[number];
export type TaskCohortExportManifest = z.infer<typeof taskCohortExportManifestSchema>;

export const taskCohortExportRequestSchema = z.object({
  from: z.string().datetime(),
  to: z.string().datetime(),
  statuses: z.array(z.string().min(1).max(40)).max(20).optional(),
  projectId: z.string().uuid().optional(),
  supersedesExportId: z.string().uuid().optional(),
}).strict().superRefine((request, ctx) => {
  if (Date.parse(request.from) >= Date.parse(request.to)) ctx.addIssue({ code: "custom", path: ["to"], message: "Export window must be increasing." });
});

export type TaskCohortExportRequest = z.infer<typeof taskCohortExportRequestSchema>;
