import { z } from "zod";

export const qualityDispositionSchema = z.enum(["accepted", "rejected", "inconclusive"]);
export const qualityCriterionSchema = z.object({
  key: z.string().trim().min(1).max(80),
  basis: z.enum(["requirement", "policy", "preference"]),
  requirement: z.string().trim().min(1).max(500),
  verdict: z.enum(["met", "unmet", "inconclusive"]),
  reason: z.string().trim().min(1).max(2_000),
}).strict();

const evidenceReference = z.string().trim().min(1).max(500);
export const qualityEvidenceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("document"), revisionId: z.string().uuid() }).strict(),
  z.object({
    kind: z.literal("artifact"),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
    reference: evidenceReference,
  }).strict(),
  z.object({
    kind: z.literal("state"),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
    reference: evidenceReference,
    verification: z.string().trim().min(1).max(2_000),
  }).strict(),
]);

export const createQualityAssessmentSchema = z.object({
  submissionKey: z.string().uuid(),
  runId: z.string().uuid().nullable().default(null),
  evidence: qualityEvidenceSchema,
  rubricKey: z.string().trim().min(1).max(80),
  rubricVersion: z.string().trim().min(1).max(80),
  disposition: qualityDispositionSchema,
  criteria: z.array(qualityCriterionSchema).min(1).max(30),
  supersedesId: z.string().uuid().nullable().default(null),
}).strict().superRefine((value, ctx) => {
  const blocking = value.criteria.filter(criterion => criterion.basis !== "preference");
  if (!blocking.length || new Set(value.criteria.map(criterion => criterion.key)).size !== value.criteria.length) {
    ctx.addIssue({ code: "custom", path: ["criteria"], message: "Use unique criterion keys and include a requirement or policy." });
  }
  if ((value.disposition === "rejected" && !blocking.some(criterion => criterion.verdict === "unmet"))
      || (value.disposition === "accepted" && blocking.some(criterion => criterion.verdict !== "met"))) {
    ctx.addIssue({ code: "custom", path: ["disposition"], message: "A rejection needs an unmet requirement or policy. Acceptance requires every requirement and policy to be met." });
  }
});

export type QualityCriterion = z.infer<typeof qualityCriterionSchema>;
export type QualityEvidence = z.infer<typeof qualityEvidenceSchema>;
export type QualityDisposition = z.infer<typeof qualityDispositionSchema>;
export type CreateQualityAssessment = z.input<typeof createQualityAssessmentSchema>;

export const qualityAssessmentSchema = z.object({
  id: z.string().uuid(),
  companyId: z.string().uuid(),
  issueId: z.string().uuid(),
  runId: z.string().uuid().nullable(),
  evidenceKey: z.string(),
  evidence: qualityEvidenceSchema,
  rubricKey: z.string(),
  rubricVersion: z.string(),
  reviewerId: z.string(),
  reviewerType: z.enum(["user", "agent"]),
  disposition: qualityDispositionSchema,
  criteria: z.array(qualityCriterionSchema),
  supersedesId: z.string().uuid().nullable(),
  createdAt: z.string().datetime(),
}).strict();

export type QualityAssessment = z.infer<typeof qualityAssessmentSchema>;
