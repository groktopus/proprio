import { OPENROUTER_ATTRIBUTION_HEADERS } from "@groktopus/shared/openrouter-attribution";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { experimental_decide as decide, type Experimental_DecisionModel } from "ai";
import { DECISION_MODELS, centsToUnits, exactCentsSchema, matchesDecisionModelIdentity, unitsToCents, type DecisionAnswer, type DecisionProvider, type DecisionRequest } from "@groktopus/shared";
import { hasOnlyKeys, readObject } from "../lib/objects.js";
import { providerRetryAfterSeconds } from "./provider-retry-after.js";

export interface DecisionProviderReceipt {
  inputTokens: number | null; outputTokens: number | null; providerRequestId: string | null;
  costCents: string | null; costStatus: "reported" | "estimated" | "unpriced";
  pricingProvenance: { source: "provider_reported" | "rate_card" | "unknown"; version?: string; evidence?: string; inputCentsPerMillion?: string };
}
export interface DecisionProviderOutcome {
  reportedModel?: string; noProviderWork?: boolean; answers?: Record<string, DecisionAnswer>; errorCode?: string; retryAfterSeconds?: number; receipt: DecisionProviderReceipt;
}
const record = (value: unknown): Record<string, unknown> => readObject(value) ?? {};
const tokenCount = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= 2_147_483_647 ? v : null;
function providerRequestId(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value.slice(0, 250) : null;
}
function reportedModelIdentity(body: unknown): string | undefined {
  const model = record(body).model;
  return typeof model === "string" && model.length <= 200 && /^[a-zA-Z0-9]/.test(model) && !/[^a-zA-Z0-9_.:/-]/.test(model) ? model : undefined;
}

function hasProviderReportedCost(receipt: DecisionProviderReceipt): boolean {
  return receipt.pricingProvenance.source === "provider_reported";
}
function documentedOpenRouterRejection(data: unknown, status: number): "in_flight_budget" | "other" | null {
  const envelope = readObject(data);
  if (!envelope || !hasOnlyKeys(envelope, ["error"])) return null;
  const error = readObject(envelope.error);
  if (!error) return null;
  if (!hasOnlyKeys(error, ["code", "message", "type", "param", "metadata"])
    || error.code !== status || typeof error.message !== "string" || error.message.trim().length === 0
    || (error.type !== undefined && error.type !== null) || (error.param !== undefined && error.param !== null)) return null;
  if (error.metadata === undefined) return "other";
  const metadata = readObject(error.metadata);
  if (!metadata) return null;
  if (Object.keys(metadata).length === 0) return "other";
  if (status !== 402 || !hasOnlyKeys(metadata, ["limit_source", "reason", "remedy_hint"])) return null;
  const source = metadata.limit_source;
  const reason = metadata.reason;
  if (source !== "openrouter_in_flight_budget" && source !== "openrouter_credits" && source !== "openrouter_key_limit") return null;
  if (typeof metadata.remedy_hint !== "string" || metadata.remedy_hint.trim().length === 0 || metadata.remedy_hint.length > 1_000) return null;
  if (reason !== undefined && !((source === "openrouter_in_flight_budget" && reason === "in_flight_budget_exhausted")
    || (source === "openrouter_credits" && reason === "weight_exceeds_budget"))) return null;
  return source === "openrouter_in_flight_budget" ? "in_flight_budget" : "other";
}
function retryAfterSeconds(error: unknown): number | undefined {
  const headers = readObject(record(error).responseHeaders);
  const retryAfter = Object.entries(headers ?? {}).find(([key]) => key.toLowerCase() === "retry-after")?.[1];
  return typeof retryAfter === "string" ? providerRetryAfterSeconds(retryAfter) : undefined;
}
function rejectedResponseData(error: unknown) {
  const value = record(error);
  if (value.data) return record(value.data);
  if (record(value.cause).value) return record(record(value.cause).value);
  // SDK schema rejection may retain only responseBody. Read a bounded body in
  // memory for accounting; never forward it to the ledger, logger, or caller.
  if (typeof value.responseBody === "string" && value.responseBody.length <= 1_000_000) {
    try { return record(JSON.parse(value.responseBody)); } catch { /* Not valid JSON. */ }
  }
  return {};
}
export function decisionReceipt(provider: DecisionProvider, result: unknown, requestedModel?: string): DecisionProviderReceipt {
  const value = record(result), usage = record(value.usage), metadata = record(value.providerMetadata);
  const response = record(value.response);
  const headers = record(response.headers);
  const inputTokens = tokenCount(usage.inputTokens), outputTokens = tokenCount(usage.outputTokens);
  const providerUsage = record(record(metadata.openrouter).usage);
  const reported = providerUsage.cost;
  const reportedCostPresent = provider === "openrouter" && Object.hasOwn(providerUsage, "cost") && reported !== null && reported !== undefined;
  const base = { inputTokens, outputTokens, providerRequestId: providerRequestId(response.id) ?? providerRequestId(headers["x-request-id"]) };
  if (reportedCostPresent) {
    const parsedCost = typeof reported === "number" && Number.isFinite(reported) && reported >= 0
      ? exactCentsSchema.safeParse(reported * 100) : null;
    if (parsedCost?.success) return { ...base, costCents: parsedCost.data, costStatus: "reported", pricingProvenance: { source: "provider_reported" } };
    return { ...base, costCents: null, costStatus: "unpriced", pricingProvenance: {
      source: "provider_reported", evidence: "Provider-reported cost was not representable as ledger cents",
    } };
  }
  // V1 uses the official default endpoint and bounded short text requests. Decisions has its own rate, not the chat model's rate.
  if (provider === "openai" && requestedModel === DECISION_MODELS.openai.id
    && reportedModelIdentity(response.body) === requestedModel && inputTokens !== null && inputTokens <= 32_000) {
    return { ...base, costCents: unitsToCents(centsToUnits("10") * BigInt(inputTokens) / 1_000_000n), costStatus: "estimated",
      pricingProvenance: { source: "rate_card", version: "openai-decisions-2026-10-07", inputCentsPerMillion: "10.0000000" } };
  }
  return { ...base, costCents: null, costStatus: "unpriced", pricingProvenance: { source: "unknown" } };
}
function mergeReceipts(captured: DecisionProviderReceipt, candidate: DecisionProviderReceipt): DecisionProviderReceipt {
  const candidateHasBetterCost = !hasProviderReportedCost(captured)
    && (hasProviderReportedCost(candidate) || (captured.costStatus === "unpriced" && candidate.costStatus !== "unpriced"));
  const billing = candidateHasBetterCost ? candidate : captured;
  return {
    ...billing,
    inputTokens: captured.inputTokens ?? candidate.inputTokens,
    outputTokens: captured.outputTokens ?? candidate.outputTokens,
    providerRequestId: captured.providerRequestId ?? candidate.providerRequestId,
  };
}
export async function runDecisionProvider(input: {
  provider: DecisionProvider; model: string; apiKey: string; request: DecisionRequest; signal: AbortSignal;
}, options: { fetch?: typeof fetch } = {}): Promise<DecisionProviderOutcome> {
  const native = input.provider === "openai"
    ? createOpenAI({ apiKey: input.apiKey, fetch: options.fetch }).decisionModel(input.model)
    : createOpenRouter({ apiKey: input.apiKey, fetch: options.fetch, headers: OPENROUTER_ATTRIBUTION_HEADERS }).evaluationModel(input.model);
  let receipt = decisionReceipt(input.provider, null), receiptCaptured = false;
  let reportedModel: string | undefined;
  // Capture bounded metadata before SDK answer validation and refusal handling.
  const model: Exclude<Experimental_DecisionModel, string> = {
    specificationVersion: "v4", provider: native.provider, modelId: native.modelId, supportedQuestionTypes: native.supportedQuestionTypes,
    async doDecide(args) {
      const response = await ("doDecide" in native ? native.doDecide(args) : native.doEvaluate(args));
      receipt = decisionReceipt(input.provider, response, input.model);
      // OpenAI can fill response.modelId with the requested alias. Only the
      // model in the original provider body establishes a reported identity.
      reportedModel = reportedModelIdentity(response.response?.body);
      receiptCaptured = true;
      return { ...response, warnings: [] };
    },
  };
  try {
    const result = await decide({ model, ...input.request, maxRetries: 0, abortSignal: input.signal,
      telemetry: { isEnabled: false, recordInputs: false, recordOutputs: false } });
    if (!reportedModel) return { errorCode: "provider_model_identity_missing", receipt };
    if (!matchesDecisionModelIdentity(input.provider, input.model, reportedModel)) {
      return { errorCode: "provider_model_mismatch", reportedModel, receipt };
    }
    const metadata = record(result.providerMetadata);
    const answers = Object.fromEntries(Object.entries(result.answers).map(([id, answer]) => {
      const confidence = input.provider === "openai" ? record(record(metadata.openai).confidence)[id]
        : record(record(record(metadata.openrouter).answers)[id]).confidence;
      return [id, { ...answer, ...(typeof confidence === "number" && confidence >= 0 && confidence <= 1 ? { confidence } : {}) }];
    }));
    return { answers, reportedModel, receipt };
  } catch (error) {
    // Never expose provider error messages/bodies; they may contain inputs or credentials.
    const name = error instanceof Error ? error.name : "";
    // An abort reason may be an SDK error from a different invocation.
    const errorIsAbortReason = input.signal.aborted && error === input.signal.reason;
    const status = errorIsAbortReason ? undefined : record(error).statusCode;
    // SDKs can reject refusals or malformed answers before normalized usage.
    // Keep only validated accounting fields, even in this failure path.
    const data = errorIsAbortReason ? {} : rejectedResponseData(error);
    const responseBody = status === undefined || status === 200 ? data : undefined;
    reportedModel ??= reportedModelIdentity(responseBody);
    const rawUsage = record(data.usage);
    if (!errorIsAbortReason) {
      const errorReceipt = decisionReceipt(input.provider, { usage: { inputTokens: rawUsage.input_tokens, outputTokens: rawUsage.output_tokens },
        providerMetadata: { openrouter: { usage: { cost: rawUsage.cost } } },
        response: { id: data.id, headers: record(error).responseHeaders, body: responseBody } }, input.model);
      receipt = receiptCaptured ? mergeReceipts(receipt, errorReceipt) : errorReceipt;
    }
    const rawAnswers = Array.isArray(data.answers) ? data.answers : Object.values(record(data.answers));
    const providerError = record(data.error);
    const refused = name.includes("Refusal") || providerError.type === "refusal" || rawAnswers.some(answer => record(answer).type === "refusal");
    const openRouterRejection = input.provider !== "openrouter" ? undefined
      : status === 402 ? "provider_insufficient_credits" : status === 413 ? "provider_payload_too_large" : undefined;
    // The pinned SDK preserves arbitrary response fields. Only the documented
    // error envelope and its verified defaults establish a pre-inference rejection.
    const documentedRejection = openRouterRejection !== undefined ? documentedOpenRouterRejection(data, Number(status)) : null;
    const confirmedOpenRouterRejection = documentedRejection !== null && !refused
      && !hasProviderReportedCost(receipt) && receipt.costStatus === "unpriced";
    const openRouterErrorCode = openRouterRejection === undefined ? undefined : confirmedOpenRouterRejection
      ? documentedRejection === "in_flight_budget" ? "provider_in_flight_budget" : openRouterRejection
      : receipt.costStatus === "unpriced" ? "provider_billing_unresolved" : "provider_failed";
    const errorCode = input.signal.aborted ? "timeout" : openRouterErrorCode
      ?? (refused ? "refused" : status === 401 || status === 403 ? "provider_auth_failed" : status === 429 ? "provider_rate_limited" : "provider_failed");
    const hasUsage = receipt.inputTokens !== null || receipt.outputTokens !== null;
    const noProviderWork = !hasProviderReportedCost(receipt) && !hasUsage && receipt.costStatus === "unpriced"
      && (confirmedOpenRouterRejection || (!input.signal.aborted && [400, 401, 403, 404, 422, 429].includes(Number(status))));
    if (noProviderWork) receipt = { ...receipt, inputTokens: 0, outputTokens: 0, costCents: "0.0000000", costStatus: "estimated",
      pricingProvenance: { source: "unknown", evidence: `Provider rejected request before model work (HTTP ${status})` } };
    const retryAfter = errorCode === "provider_in_flight_budget" ? retryAfterSeconds(error) : undefined;
    return {
      errorCode, receipt, noProviderWork,
      ...(reportedModel !== undefined ? { reportedModel } : {}),
      ...(retryAfter !== undefined ? { retryAfterSeconds: retryAfter } : {}),
    };
  }
}
