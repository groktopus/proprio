import { describe, expect, it, vi } from "vitest";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { experimental_decide } from "ai";
import { DECISION_MODELS, DECISION_TEST_REQUEST, decisionProviderForConnection } from "@groktopus/shared";
import { decisionReceipt, runDecisionProvider } from "../services/decision-model-provider.js";

function openaiResponse() {
  return { model: "gpt-6-luna", usage: { input_tokens: 123, output_tokens: 0 }, answers: [
    { type: "predicate", name: "billing", probability: 0.99 },
    { type: "choice", name: "team", choice: "billing", confidence: 0.9, probabilities: [{ value: "billing", probability: 0.9 }, { value: "technical", probability: 0.1 }] },
    { type: "score", name: "severity", score: 0.1, probabilities: [{ value: 0, probability: 0.9 }, { value: 1, probability: 0.1 }, { value: 2, probability: 0 }] },
  ] };
}
function openrouterResponse() {
  return { id: "decision-fixture", model: "typesafe/jev-1.13", usage: { input_tokens: 123, output_tokens: 0, cost: 0.000005166 }, answers: {
    billing: { type: "noul", noul: 0.99 }, team: { type: "choice", choice: "billing", confidence: 0.85, probabilities: { billing: 0.9, technical: 0.1 } },
    severity: { type: "score", score: 0.1, probabilities: { "0": 0.9, "1": 0.1, "2": 0 } },
  } };
}
describe("decision provider contract", () => {
  it.each(["openai", "openrouter"] as const)("uses native %s decisions with the selected credential and preserves answers and fractional costs", async provider => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json(provider === "openai" ? openaiResponse() : openrouterResponse()));
    const result = await runDecisionProvider({ provider, model: DECISION_MODELS[provider].id, apiKey: "selected-credential", request: DECISION_TEST_REQUEST, signal: new AbortController().signal }, { fetch: transport });
    expect(transport).toHaveBeenCalledTimes(1);
    const [url, options] = transport.mock.calls[0];
    expect(String(url)).toBe(provider === "openai" ? "https://api.openai.com/v1/decisions" : "https://openrouter.ai/api/alpha/decisions");
    expect(new Headers(options?.headers).get("authorization")).toBe("Bearer selected-credential");
    expect(new Headers(options?.headers).get("http-referer")).toBe(provider === "openrouter" ? "https://github.com/groktopus/proprio" : null);
    expect(new Headers(options?.headers).get("x-openrouter-title")).toBe(provider === "openrouter" ? "Proprio" : null);
    expect(result.answers).toMatchObject({ billing: { type: "boolean", probability: 0.99 }, team: { type: "choice", choice: "billing", confidence: provider === "openai" ? 0.9 : 0.85 }, severity: { type: "score", score: 0.1 } });
    expect(result.receipt.costCents).toBe(provider === "openai" ? "0.0012300" : "0.0005166");
    expect(JSON.stringify(result.receipt)).not.toContain("customer");
    expect(JSON.parse(String(options?.body)).model).toBe(DECISION_MODELS[provider].id);
  });
  it.each([
    ["typesafe/jev-1.13-20260917", undefined],
    ["typesafe/jev-1.13-20260918", "provider_model_mismatch"],
    [undefined, "provider_model_identity_missing"],
  ])("validates OpenRouter identity %s separately from billing", async (model, errorCode) => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ...openrouterResponse(), model }));
    const result = await runDecisionProvider({ provider: "openrouter", model: DECISION_MODELS.openrouter.id,
      apiKey: "fixture-key", request: DECISION_TEST_REQUEST, signal: new AbortController().signal }, { fetch: transport });
    expect(result.reportedModel).toBe(model);
    expect(result.errorCode).toBe(errorCode);
    if (errorCode) expect(result.answers).toBeUndefined();
    else expect(result.answers?.billing).toMatchObject({ type: "boolean", probability: 0.99 });
    expect(result.receipt).toMatchObject({ costStatus: "reported", costCents: "0.0005166", providerRequestId: "decision-fixture" });
  });
  it.each([
    [undefined, "provider_model_identity_missing"],
    ["gpt-unexpected", "provider_model_mismatch"],
  ])("keeps OpenAI usage unpriced when the wire model is %s", async (model, errorCode) => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ...openaiResponse(), model },
      { headers: { "x-request-id": "openai-fixture" } }));
    const result = await runDecisionProvider({ provider: "openai", model: DECISION_MODELS.openai.id,
      apiKey: "fixture-key", request: DECISION_TEST_REQUEST, signal: new AbortController().signal }, { fetch: transport });
    expect(result).toMatchObject({ errorCode, receipt: { inputTokens: 123, outputTokens: 0,
      providerRequestId: "openai-fixture", costStatus: "unpriced", costCents: null, pricingProvenance: { source: "unknown" },
    } });
    expect(result.reportedModel).toBe(model);
    expect(result.answers).toBeUndefined();
  });
  it("keeps usage for a charged refusal and never treats it as an answer", async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ...openaiResponse(), answers: [{ type: "refusal", name: null }] }));
    const result = await runDecisionProvider({ provider: "openai", model: "gpt-6-luna", apiKey: "key", request: DECISION_TEST_REQUEST, signal: new AbortController().signal }, { fetch: transport });
    expect(result.answers).toBeUndefined(); expect(result.errorCode).toBe("refused"); expect(result.receipt.inputTokens).toBe(123);
  });
  it.each([401, 429, 500])("does not retry HTTP %i or retain its response body", async status => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ error: { message: "PRIVATE STATE AND KEY", type: "server_error" } }, { status }));
    const result = await runDecisionProvider({ provider: "openai", model: "gpt-6-luna", apiKey: "key", request: DECISION_TEST_REQUEST, signal: new AbortController().signal }, { fetch: transport });
    expect(transport).toHaveBeenCalledTimes(1); expect(result.receipt.costStatus).toBe(status === 500 ? "unpriced" : "estimated"); expect(result.noProviderWork).toBe(status !== 500); expect(JSON.stringify(result)).not.toContain("PRIVATE");
  });
  it.each([
    [402, "Insufficient credits", "provider_insufficient_credits"],
    [413, "Request payload too large", "provider_payload_too_large"],
  ] as const)("classifies an uncharged OpenRouter HTTP %i rejection", async (status, message, errorCode) => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ error: { code: status, message, type: null, param: null } },
      { status, headers: { "x-request-id": "fixture-transport-id" } }));
    const result = await runDecisionProvider({ provider: "openrouter", model: DECISION_MODELS.openrouter.id, apiKey: "fixture-key",
      request: DECISION_TEST_REQUEST, signal: new AbortController().signal }, { fetch: transport });
    expect(transport).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ errorCode, noProviderWork: true, receipt: {
      costCents: "0.0000000", costStatus: "estimated", inputTokens: 0, outputTokens: 0, providerRequestId: "fixture-transport-id",
      pricingProvenance: { source: "unknown", evidence: `Provider rejected request before model work (HTTP ${status})` },
    } });
    expect(result.answers).toBeUndefined();
  });
  it("accepts only documented direct 402 limit metadata", async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      error: { code: 402, message: "Insufficient credits", type: null, param: null,
        metadata: { limit_source: "openrouter_credits", reason: "weight_exceeds_budget", remedy_hint: "Reduce the request or add credits." } },
    }, { status: 402 }));
    const result = await runDecisionProvider({ provider: "openrouter", model: DECISION_MODELS.openrouter.id, apiKey: "fixture-key",
      request: DECISION_TEST_REQUEST, signal: new AbortController().signal }, { fetch: transport });
    expect(transport).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ errorCode: "provider_insufficient_credits", noProviderWork: true,
      receipt: { costStatus: "estimated", costCents: "0.0000000" } });
  });
  it.each([
    ["60", 60],
    [undefined, undefined],
    ["0", undefined],
    ["-3", undefined],
    ["86401", undefined],
    ["9007199254740991", undefined],
    ["9007199254740992", undefined],
    ["2099-01-01T00:00:00Z", undefined],
    ["not a date", undefined],
    ["\u00a060\u00a0", undefined],
    [new Date(Date.now() - 60_000).toUTCString(), undefined],
  ] as const)("classifies the OpenRouter in-flight budget and parses Retry-After %s", async (retryAfter, expectedSeconds) => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      error: { code: 402, message: "In-flight budget exhausted", type: null, param: null,
        metadata: { limit_source: "openrouter_in_flight_budget", reason: "in_flight_budget_exhausted", remedy_hint: "Wait for in-flight requests to settle." } },
    }, { status: 402, headers: retryAfter ? { "retry-after": retryAfter } : undefined }));
    const result = await runDecisionProvider({ provider: "openrouter", model: DECISION_MODELS.openrouter.id, apiKey: "fixture-key",
      request: DECISION_TEST_REQUEST, signal: new AbortController().signal }, { fetch: transport });
    expect(transport).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ errorCode: "provider_in_flight_budget", noProviderWork: true,
      receipt: { costStatus: "estimated", costCents: "0.0000000" } });
    expect(result.retryAfterSeconds).toBe(expectedSeconds);
  });
  it.each([
    { status: 402, signal: "upstream provider code", errorFields: { metadata: { provider_code: "rate_limited" } } },
    { status: 413, signal: "upstream provider code", errorFields: { metadata: { provider_code: "payload_too_large" } } },
    { status: 402, signal: "provider citation", topLevelFields: { annotations: [{ type: "url_citation", url: "https://example.com/source", title: "Source", start_index: 0, end_index: 6 }] } },
    { status: 413, signal: "provider citation", topLevelFields: { annotations: [{ type: "url_citation", url: "https://example.com/source", title: "Source", start_index: 0, end_index: 6 }] } },
    { status: 402, signal: "unknown metadata", errorFields: { metadata: { future_field: "unknown" } } },
    { status: 413, signal: "malformed metadata", errorFields: { metadata: "PRIVATE UPSTREAM CONTENT" } },
    { status: 402, signal: "malformed direct metadata", errorFields: { metadata: { limit_source: 42, remedy_hint: "Try again" } } },
    { status: 413, signal: "non-null SDK type", errorFields: { type: "provider_error" } },
    { status: 413, signal: "unexpected provider output", topLevelFields: { provider: "Fixture provider" } },
  ] as const)("keeps OpenRouter HTTP $status with $signal unresolved", async ({ status, errorFields, topLevelFields }) => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      error: { code: status, message: "Rejected", type: null, param: null, ...errorFields },
      ...topLevelFields,
    }, { status }));
    const result = await runDecisionProvider({ provider: "openrouter", model: DECISION_MODELS.openrouter.id, apiKey: "fixture-key",
      request: DECISION_TEST_REQUEST, signal: new AbortController().signal }, { fetch: transport });
    expect(transport).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ errorCode: "provider_billing_unresolved", noProviderWork: false,
      receipt: { costStatus: "unpriced", costCents: null } });
  });
  it.each([
    [402, "gen-fixture"],
    [413, "opaque-fixture"],
  ] as const)("holds OpenRouter HTTP %i with an ID in the payload but no usage", async (status, id) => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id, error: { code: status, message: "Rejected" } },
      { status, headers: { "x-request-id": "fixture-transport-id" } }));
    const result = await runDecisionProvider({ provider: "openrouter", model: DECISION_MODELS.openrouter.id, apiKey: "fixture-key",
      request: DECISION_TEST_REQUEST, signal: new AbortController().signal }, { fetch: transport });
    expect(transport).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ errorCode: "provider_billing_unresolved", noProviderWork: false,
      receipt: { providerRequestId: id, costStatus: "unpriced", costCents: null } });
  });
  it.each([
    [402, 0.000005166, "0.0005166"], [413, 0.000005166, "0.0005166"],
    [402, 0, "0.0000000"], [413, 0, "0.0000000"],
  ] as const)("keeps an OpenRouter HTTP %i reported receipt of %s USD without confirming an uncharged rejection", async (status, cost, costCents) => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      id: "charged-fixture", error: { code: status, message: "PRIVATE DATA" },
      usage: { input_tokens: 123, output_tokens: 4, cost },
    }, { status }));
    const result = await runDecisionProvider({ provider: "openrouter", model: DECISION_MODELS.openrouter.id, apiKey: "fixture-key",
      request: DECISION_TEST_REQUEST, signal: new AbortController().signal }, { fetch: transport });
    expect(transport).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ errorCode: "provider_failed", noProviderWork: false, receipt: {
      providerRequestId: "charged-fixture", inputTokens: 123, outputTokens: 4, costStatus: "reported", costCents,
    } });
    expect(JSON.stringify(result)).not.toContain("PRIVATE DATA");
  });
  it("does not treat an unrepresentable reported 429 cost as proof of no provider work", async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      id: "rate-limited-charge", error: { code: 429, message: "Rate limited" },
      usage: { input_tokens: 123, output_tokens: 4, cost: Number.MAX_VALUE },
    }, { status: 429 }));
    const result = await runDecisionProvider({ provider: "openrouter", model: DECISION_MODELS.openrouter.id, apiKey: "fixture-key",
      request: DECISION_TEST_REQUEST, signal: new AbortController().signal }, { fetch: transport });
    expect(transport).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ errorCode: "provider_rate_limited", noProviderWork: false, receipt: {
      providerRequestId: "rate-limited-charge", inputTokens: 123, outputTokens: 4, costStatus: "unpriced", costCents: null,
      pricingProvenance: { source: "provider_reported" },
    } });
  });
  it("holds a usage-bearing OpenRouter 429 without a reported price", async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      id: "rate-limited-usage", error: { code: 429, message: "Rate limited" },
      usage: { input_tokens: 123, output_tokens: 4 },
    }, { status: 429 }));
    const result = await runDecisionProvider({ provider: "openrouter", model: DECISION_MODELS.openrouter.id, apiKey: "fixture-key",
      request: DECISION_TEST_REQUEST, signal: new AbortController().signal }, { fetch: transport });
    expect(transport).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ errorCode: "provider_rate_limited", noProviderWork: false, receipt: {
      providerRequestId: "rate-limited-usage", inputTokens: 123, outputTokens: 4, costStatus: "unpriced", costCents: null,
      pricingProvenance: { source: "unknown" },
    } });
  });
  it("keeps the unpriced OpenRouter 429 no-work fallback when no cost was reported", async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ error: { code: 429, message: "Rate limited" } }, { status: 429 }));
    const result = await runDecisionProvider({ provider: "openrouter", model: DECISION_MODELS.openrouter.id, apiKey: "fixture-key",
      request: DECISION_TEST_REQUEST, signal: new AbortController().signal }, { fetch: transport });
    expect(result).toMatchObject({ errorCode: "provider_rate_limited", noProviderWork: true, receipt: {
      inputTokens: 0, outputTokens: 0, costStatus: "estimated", costCents: "0.0000000",
      pricingProvenance: { source: "unknown" },
    } });
  });
  it.each([
    ["bare HTML", () => new Response("<html>Payment Required</html>", { status: 402 })],
    ["malformed JSON", () => new Response('{"error":', { status: 413, headers: { "content-type": "application/json" } })],
    ["a mismatched error code", () => Response.json({ error: { code: 500, message: "Unknown outcome" } }, { status: 402 })],
    ["an incomplete receipt", () => Response.json({
      error: { code: 413, message: "Request payload too large" }, usage: { input_tokens: 123, output_tokens: 4 },
    }, { status: 413 })],
  ] as const)("reports unresolved OpenRouter billing with %s", async (_scenario, response) => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(response());
    const result = await runDecisionProvider({ provider: "openrouter", model: DECISION_MODELS.openrouter.id, apiKey: "fixture-key",
      request: DECISION_TEST_REQUEST, signal: new AbortController().signal }, { fetch: transport });
    expect(transport).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ errorCode: "provider_billing_unresolved", noProviderWork: false,
      receipt: { costStatus: "unpriced", costCents: null } });
  });
  it.each([
    [402, "object", false],
    [413, "JSON string", false],
    [413, "JSON string with top-level charge", true],
  ] as const)("does not infer zero cost from a relayed OpenRouter HTTP %i (%s)", async (status, shape, hasReceipt) => {
    const raw = { usage: { input_tokens: 456, output_tokens: 7, cost: 0.27 }, detail: "PRIVATE UPSTREAM CONTENT" };
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      error: { code: status, message: "Provider returned error", metadata: {
        provider_name: "Fixture upstream", raw: shape === "object" ? raw : JSON.stringify(raw),
      } },
      ...(hasReceipt ? { id: "top-level-receipt", usage: { input_tokens: 123, output_tokens: 4, cost: 0.000005166 } } : {}),
    }, { status }));
    const result = await runDecisionProvider({ provider: "openrouter", model: DECISION_MODELS.openrouter.id, apiKey: "fixture-key",
      request: DECISION_TEST_REQUEST, signal: new AbortController().signal }, { fetch: transport });
    expect(transport).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ noProviderWork: false, errorCode: hasReceipt ? "provider_failed" : "provider_billing_unresolved",
      receipt: hasReceipt
        ? { costStatus: "reported", costCents: "0.0005166", inputTokens: 123, outputTokens: 4, providerRequestId: "top-level-receipt" }
        : { costStatus: "unpriced", costCents: null, inputTokens: null, outputTokens: null } });
    expect(JSON.stringify(result)).not.toMatch(/Fixture upstream|PRIVATE UPSTREAM CONTENT/);
  });
  it("keeps a timeout after dispatch unpriced rather than retrying", async () => {
    const controller = new AbortController();
    const transport = vi.fn<typeof fetch>().mockImplementation(async () => {
      controller.abort(new DOMException("Fixture timed out", "TimeoutError"));
      throw controller.signal.reason;
    });
    const result = await runDecisionProvider({ provider: "openrouter", model: DECISION_MODELS.openrouter.id, apiKey: "fixture-key",
      request: DECISION_TEST_REQUEST, signal: controller.signal }, { fetch: transport });
    expect(transport).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ errorCode: "timeout", noProviderWork: false, receipt: { costStatus: "unpriced", costCents: null } });
  });
  it.each([402, 413] as const)("keeps a foreign SDK HTTP %i abort reason unpriced and held", async status => {
    const foreignTransport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      error: { code: status, message: "Foreign fixture rejection" },
    }, { status, headers: { "x-request-id": "foreign-request-id" } }));
    let foreignError: unknown;
    try {
      await experimental_decide({
        model: createOpenRouter({ apiKey: "fixture-key", fetch: foreignTransport }).evaluationModel(DECISION_MODELS.openrouter.id),
        ...DECISION_TEST_REQUEST,
        maxRetries: 0,
        telemetry: { isEnabled: false, recordInputs: false, recordOutputs: false },
      });
    } catch (error) {
      foreignError = error;
    }
    expect(foreignTransport).toHaveBeenCalledOnce();
    expect(foreignError).toMatchObject({ statusCode: status, responseHeaders: { "x-request-id": "foreign-request-id" } });
    const controller = new AbortController();
    controller.abort(foreignError);
    const currentTransport = vi.fn<typeof fetch>();
    const result = await runDecisionProvider({ provider: "openrouter", model: DECISION_MODELS.openrouter.id, apiKey: "fixture-key",
      request: DECISION_TEST_REQUEST, signal: controller.signal }, { fetch: currentTransport });
    expect(currentTransport).not.toHaveBeenCalled();
    expect(result).toMatchObject({ errorCode: "timeout", noProviderWork: false,
      receipt: { providerRequestId: null, inputTokens: null, outputTokens: null, costStatus: "unpriced", costCents: null } });
  });
  it("preserves the current unpriced response when a foreign SDK abort reason arrives after the response", async () => {
    const foreignTransport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      error: { code: 402, message: "Foreign fixture rejection" },
    }, { status: 402, headers: { "x-request-id": "foreign-request-id" } }));
    let foreignError: unknown;
    try {
      await experimental_decide({
        model: createOpenRouter({ apiKey: "fixture-key", fetch: foreignTransport }).evaluationModel(DECISION_MODELS.openrouter.id),
        ...DECISION_TEST_REQUEST,
        maxRetries: 0,
        telemetry: { isEnabled: false, recordInputs: false, recordOutputs: false },
      });
    } catch (error) {
      foreignError = error;
    }
    expect(foreignError).toMatchObject({ statusCode: 402, responseHeaders: { "x-request-id": "foreign-request-id" } });
    const controller = new AbortController();
    let headerIterations = 0;
    const transport = vi.fn<typeof fetch>().mockImplementation(async () => {
      const response = Response.json({ ...openrouterResponse(), id: "",
        usage: { input_tokens: 123, output_tokens: 4 } }, { headers: { "x-request-id": "current-response-header" } });
      const headers = response.headers;
      Object.defineProperty(response, "headers", { configurable: true, value: new Proxy(headers, {
        get(target, property) {
          if (property === Symbol.iterator) return function* () {
            const iteration = ++headerIterations;
            yield* target.entries();
            if (iteration === 2) controller.abort(foreignError);
          };
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      }) });
      return response;
    });
    const result = await runDecisionProvider({ provider: "openrouter", model: DECISION_MODELS.openrouter.id, apiKey: "fixture-key",
      request: DECISION_TEST_REQUEST, signal: controller.signal }, { fetch: transport });
    expect(transport).toHaveBeenCalledOnce();
    expect(headerIterations).toBe(2);
    expect(controller.signal.reason).toBe(foreignError);
    expect(result).toMatchObject({ errorCode: "timeout", noProviderWork: false, receipt: {
      providerRequestId: "current-response-header", inputTokens: 123, outputTokens: 4, costStatus: "unpriced", costCents: null,
    } });
  });
  it.each([
    { abortKind: "deadline", reason: "TimeoutError", status: 402 },
    { abortKind: "deadline", reason: "TimeoutError", status: 413 },
    { abortKind: "caller abort", reason: "AbortError", status: 402 },
    { abortKind: "caller abort", reason: "AbortError", status: 413 },
  ] as const)("retains confirmed HTTP $status no-work proof after $abortKind", async ({ abortKind, reason, status }) => {
    const controller = new AbortController();
    const transport = vi.fn<typeof fetch>().mockImplementation(async () => {
      controller.abort(new DOMException(`Fixture ${abortKind}`, reason));
      return Response.json({ error: { code: status, message: "Rejected" } }, { status });
    });
    const result = await runDecisionProvider({ provider: "openrouter", model: DECISION_MODELS.openrouter.id, apiKey: "fixture-key",
      request: DECISION_TEST_REQUEST, signal: controller.signal }, { fetch: transport });
    expect(transport).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ errorCode: "timeout", noProviderWork: true, receipt: {
      inputTokens: 0, outputTokens: 0, costCents: "0.0000000", costStatus: "estimated",
    } });
  });
  it.each([
    { status: 402, signal: "payload ID", body: { id: "late-generation", error: { code: 402, message: "Rejected" } } },
    { status: 413, signal: "partial usage", body: { error: { code: 413, message: "Rejected" }, usage: { input_tokens: 123, output_tokens: 4 } } },
  ] as const)("keeps an ambiguous HTTP $status with $signal held after the deadline", async ({ status, body }) => {
    const controller = new AbortController();
    const transport = vi.fn<typeof fetch>().mockImplementation(async () => {
      controller.abort(new DOMException("Fixture timed out", "TimeoutError"));
      return Response.json(body, { status });
    });
    const result = await runDecisionProvider({ provider: "openrouter", model: DECISION_MODELS.openrouter.id, apiKey: "fixture-key",
      request: DECISION_TEST_REQUEST, signal: controller.signal }, { fetch: transport });
    expect(transport).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ errorCode: "timeout", noProviderWork: false, receipt: { costStatus: "unpriced", costCents: null } });
  });
  it.each([
    { abortKind: "deadline", reason: "TimeoutError", cost: 0.000005166, costCents: "0.0005166" },
    { abortKind: "deadline", reason: "TimeoutError", cost: 0, costCents: "0.0000000" },
    { abortKind: "caller abort", reason: "AbortError", cost: 0.000005166, costCents: "0.0005166" },
    { abortKind: "caller abort", reason: "AbortError", cost: 0, costCents: "0.0000000" },
  ] as const)("keeps the timeout reason and reported cost of $cost USD after $abortKind", async ({ abortKind, reason, cost, costCents }) => {
    const controller = new AbortController();
    const transport = vi.fn<typeof fetch>().mockImplementation(async () => {
      controller.abort(new DOMException(`Fixture ${abortKind}`, reason));
      return Response.json({ id: "fixture-late-receipt", usage: { cost }, error: { code: 402, message: "Rejected" } }, { status: 402 });
    });
    const result = await runDecisionProvider({ provider: "openrouter", model: DECISION_MODELS.openrouter.id, apiKey: "fixture-key",
      request: DECISION_TEST_REQUEST, signal: controller.signal }, { fetch: transport });
    expect(transport).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ errorCode: "timeout", noProviderWork: false,
      receipt: { providerRequestId: "fixture-late-receipt", costStatus: "reported", costCents } });
  });
  it("preserves usage when answer validation fails", async () => {
    const response = openrouterResponse(); response.answers.team.choice = "invented";
    const result = await runDecisionProvider({ provider: "openrouter", model: "typesafe/jev-1.13", apiKey: "key", request: DECISION_TEST_REQUEST, signal: new AbortController().signal }, { fetch: async () => Response.json(response) });
    expect(result.answers).toBeUndefined(); expect(result.receipt.costStatus).toBe("reported");
  });
  it("preserves a captured unpriced receipt when SDK answer validation fails", async () => {
    const wire = openrouterResponse();
    const response = { ...wire, usage: { input_tokens: 123, output_tokens: 4 },
      answers: { ...wire.answers, team: { ...wire.answers.team, choice: "invented" } } };
    const result = await runDecisionProvider({ provider: "openrouter", model: DECISION_MODELS.openrouter.id, apiKey: "key",
      request: DECISION_TEST_REQUEST, signal: new AbortController().signal }, { fetch: async () => Response.json(response) });
    expect(result.answers).toBeUndefined();
    expect(result).toMatchObject({ noProviderWork: false, receipt: {
      providerRequestId: "decision-fixture", inputTokens: 123, outputTokens: 4, costStatus: "unpriced", costCents: null,
      pricingProvenance: { source: "unknown" },
    } });
  });
  it.each(["openai", "openrouter"] as const)("retains the %s receipt when the SDK rejects malformed wire answers", async provider => {
    const wire = provider === "openai" ? { ...openaiResponse(), answers: [{ type: "predicate", name: "billing", probability: 2 }] }
      : { ...openrouterResponse(), answers: { billing: { type: "noul", noul: "not-a-probability" } } };
    const result = await runDecisionProvider({ provider, model: DECISION_MODELS[provider].id, apiKey: "key", request: DECISION_TEST_REQUEST, signal: new AbortController().signal }, { fetch: async () => Response.json(wire) });
    expect(result.answers).toBeUndefined(); expect(result.receipt.inputTokens).toBe(123);
    expect(result.receipt.costStatus).toBe(provider === "openai" ? "estimated" : "reported");
  });
  it("fails closed on an OpenRouter refusal while retaining any reported charge", async () => {
    const result = await runDecisionProvider({ provider: "openrouter", model: DECISION_MODELS.openrouter.id, apiKey: "key", request: DECISION_TEST_REQUEST, signal: new AbortController().signal },
      { fetch: async () => Response.json({ ...openrouterResponse(), answers: { billing: { type: "refusal" } } }) });
    expect(result.answers).toBeUndefined(); expect(result.errorCode).toBe("refused"); expect(result.receipt.costStatus).toBe("reported");
  });
  it("does not invent prices when usage or a supported rate is missing", () => {
    expect(decisionReceipt("openai", {}).costCents).toBeNull();
    expect(decisionReceipt("openai", {
      usage: { inputTokens: 100_000 }, response: { body: { model: DECISION_MODELS.openai.id } },
    }, DECISION_MODELS.openai.id).costStatus).toBe("unpriced");
    expect(decisionReceipt("openrouter", { usage: { inputTokens: 1 } }).costCents).toBeNull();
    expect(decisionReceipt("openrouter", { providerMetadata: { openrouter: { usage: { cost: 0 } } } }).costStatus).toBe("reported");
  });
  it.each([
    { scenario: "positive subprecision provider cost", cost: 0.0000000004 },
    { scenario: "explicit provider-reported zero", cost: 0 },
  ])("retains a $scenario as a reported zero at ledger precision", ({ cost }) => {
    expect(decisionReceipt("openrouter", {
      usage: { inputTokens: 123, outputTokens: 4 },
      providerMetadata: { openrouter: { usage: { cost } } },
    })).toMatchObject({ costCents: "0.0000000", costStatus: "reported", pricingProvenance: { source: "provider_reported" } });
  });
  it("falls back from an empty body request ID to a valid response header", () => {
    expect(decisionReceipt("openrouter", { response: { id: "", headers: { "x-request-id": "header-request-id" } } }).providerRequestId)
      .toBe("header-request-id");
    expect(decisionReceipt("openrouter", { response: { id: "", headers: { "x-request-id": "" } } }).providerRequestId).toBeNull();
  });
  it("keeps an unrepresentable OpenRouter charge unpriced with its receipt metadata", () => {
    expect(decisionReceipt("openrouter", {
      usage: { inputTokens: 123, outputTokens: 4 },
      providerMetadata: { openrouter: { usage: { cost: Number.MAX_VALUE } } },
      response: { id: "current-invocation-id" },
    })).toMatchObject({
      providerRequestId: "current-invocation-id", inputTokens: 123, outputTokens: 4, costStatus: "unpriced", costCents: null,
      pricingProvenance: { source: "provider_reported" },
    });
  });
  it("rejects subscription, personal endpoint routing and other provider capabilities", () => {
    expect(decisionProviderForConnection({ provider: "openai", method: "subscription" })).toBeNull();
    expect(decisionProviderForConnection({ provider: "openai", method: "api_key", routing: { kind: "gateway", baseUrl: "https://example.com" } })).toBeNull();
    expect(decisionProviderForConnection({ provider: "anthropic", method: "api_key" })).toBeNull();
    expect(decisionProviderForConnection({ provider: "openrouter", method: "api_key", routing: { kind: "openrouter" } })).toBe("openrouter");
  });
});
