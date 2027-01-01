import { z } from "zod";
import { COST_STATUSES, PROVIDER_RETRY_AFTER_MAX_SECONDS } from "./constants.js";
import type { AiManagedConnectionSummary } from "./ai-connections.js";

export const DECISION_MODELS = {
  openai: { id: "gpt-6-luna", name: "GPT-6 Luna" },
  openrouter: { id: "typesafe/jev-1.13", name: "Jev 1.13" },
} as const;
export type DecisionProvider = keyof typeof DECISION_MODELS;
/** Match provider evidence against the configured model and known alias resolutions. */
export function matchesDecisionModelIdentity(provider: DecisionProvider, requested: string, reported: string | null): boolean {
  return reported !== null && (requested === reported || (provider === "openrouter"
    && requested === DECISION_MODELS.openrouter.id
    && reported === "typesafe/jev-1.13-20260917"));
}
export const updateDecisionModelSchema = z.object({
  enabled: z.boolean(),
  connectionId: z.string().uuid().nullable(),
  grantId: z.string().uuid().nullable(),
  allowBackground: z.boolean().optional(),
}).refine(v => Boolean(v.connectionId) === Boolean(v.grantId) && (!v.enabled || Boolean(v.connectionId)), {
  message: "Select a connection before enabling decisions",
});
export type UpdateDecisionModel = z.infer<typeof updateDecisionModelSchema>;
export interface DecisionModelSettings extends UpdateDecisionModel {
  allowBackground: boolean;
  companyId: string;
  provider: DecisionProvider | null;
  model: string | null;
}
export type DecisionConnectionChoice = AiManagedConnectionSummary & { decisionModel: string };
export const decisionUnavailableReasonSchema = z.enum([
  "not_configured", "disabled", "connection_unavailable", "incompatible_connection", "access_denied",
  "responsible_user_missing", "background_disabled", "budget_blocked",
]);
export type DecisionUnavailableReason = z.infer<typeof decisionUnavailableReasonSchema>;
export type DecisionAvailability = { available: true } | { available: false; reason: DecisionUnavailableReason };
const instructions = z.string().trim().min(1).max(8000);
export const decisionQuestionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("boolean"), instructions }),
  z.object({ type: z.literal("choice"), instructions, criteria: z.record(z.string().min(1).max(100), z.string().min(1).max(2000)).refine(v => Object.keys(v).length >= 2 && Object.keys(v).length <= 20) }),
  z.object({ type: z.literal("score"), instructions, criteria: z.array(z.string().min(1).max(2000)).min(2).max(20) }),
]);
export const decisionRequestSchema = z.object({
  state: z.union([z.string().min(1), z.record(z.string(), z.json()), z.array(z.json())]),
  questions: z.record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/), decisionQuestionSchema)
    .refine(v => Object.keys(v).length > 0 && Object.keys(v).length <= 20),
});
export type DecisionRequest = z.infer<typeof decisionRequestSchema>;
export const decisionAnswerSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("boolean"), probability: z.number(), confidence: z.number().optional() }).strict(),
  z.object({ type: z.literal("choice"), choice: z.string(), probabilities: z.record(z.string(), z.number()).optional(), confidence: z.number().optional() }).strict(),
  z.object({ type: z.literal("score"), score: z.number(), probabilities: z.record(z.string(), z.number()).optional(), confidence: z.number().optional() }).strict(),
]);
export type DecisionAnswer = z.infer<typeof decisionAnswerSchema>;
export const decisionUsageSchema = z.object({
  inputTokens: z.number().int().nullable(),
  outputTokens: z.number().int().nullable(),
  costCents: z.string().nullable(),
  costStatus: z.enum(COST_STATUSES),
}).strict();
export type DecisionUsage = z.infer<typeof decisionUsageSchema>;
export const decisionResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("succeeded"),
    invocationId: z.string(),
    reportedModel: z.string().nullable(),
    answers: z.record(z.string(), decisionAnswerSchema),
    usage: decisionUsageSchema,
  }).strict(),
  z.object({
    status: z.literal("unavailable"),
    reason: decisionUnavailableReasonSchema,
    invocationId: z.string().optional(),
  }).strict(),
  z.object({
    status: z.literal("failed"),
    invocationId: z.string(),
    reportedModel: z.string().nullable(),
    errorCode: z.string(),
    retryAfterSeconds: z.number().int().min(1).max(PROVIDER_RETRY_AFTER_MAX_SECONDS).optional(),
    usage: decisionUsageSchema,
  }).strict(),
]);
export type DecisionResult = z.infer<typeof decisionResultSchema>;
export interface DecisionHistoryEntry {
  id: string; feature: string; actorType: string; responsibleUserId: string | null; userName: string | null;
  issueId: string | null; issueIdentifier: string | null; agentId: string | null; runId: string | null;
  connectionId: string; provider: string; model: string; reportedModel: string | null; status: string; errorCode: string | null;
  startedAt: string; finishedAt: string | null; durationMs: number | null;
  inputTokens: number | null; outputTokens: number | null; costCents: string | null; costStatus: string | null;
}
export const DECISION_TEST_REQUEST: DecisionRequest = {
  state: "A customer reports being charged twice for an order. The product still works.",
  questions: {
    billing: { type: "boolean", instructions: "Is this a billing problem?" },
    team: { type: "choice", instructions: "Which team should handle the request?", criteria: { billing: "Charges and payments", technical: "Product failures" } },
    severity: { type: "score", instructions: "How severe is the product disruption?", criteria: ["Product works", "Some functionality is unavailable", "Product cannot be used"] },
  },
};

/** Native endpoints only; OpenRouter's official routing metadata is compatible. */
export function decisionProviderForConnection(metadata: { provider: string; method: string; routing?: { kind: string; baseUrl?: string } }): DecisionProvider | null {
  if (metadata.method !== "api_key") return null;
  if (metadata.provider === "openai" && !metadata.routing) return "openai";
  if (metadata.provider === "openrouter" && (!metadata.routing || (metadata.routing.kind === "openrouter" && !metadata.routing.baseUrl))) return "openrouter";
  return null;
}
