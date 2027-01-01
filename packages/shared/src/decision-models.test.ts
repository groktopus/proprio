import { describe, expect, it } from "vitest";
import { COST_STATUSES, PROVIDER_RETRY_AFTER_MAX_SECONDS } from "./constants.js";
import { decisionResultSchema } from "./decision-models.js";

describe("decision test response contract", () => {
  it("accepts shared decision result variants and cost statuses", () => {
    for (const costStatus of COST_STATUSES) {
      expect(decisionResultSchema.parse({
        status: "succeeded",
        invocationId: "decision-test", reportedModel: null,
        answers: { billing: { type: "boolean", probability: 0.9 } },
        usage: { inputTokens: 1, outputTokens: 2, costCents: "0.0001", costStatus },
      })).toMatchObject({ status: "succeeded", usage: { costStatus } });

      expect(decisionResultSchema.parse({
        status: "failed",
        invocationId: "decision-test", reportedModel: null,
        errorCode: "provider_failed",
        usage: { inputTokens: null, outputTokens: null, costCents: null, costStatus },
      })).toMatchObject({ status: "failed", usage: { costStatus } });
    }

    expect(decisionResultSchema.parse({ status: "unavailable", reason: "budget_blocked" }))
      .toEqual({ status: "unavailable", reason: "budget_blocked" });
  });

  it("bounds the optional failed-result retry delay to the shared 24-hour limit", () => {
    const result = {
      status: "failed",
      invocationId: "decision-test", reportedModel: null,
      errorCode: "provider_in_flight_budget",
      usage: { inputTokens: 0, outputTokens: 0, costCents: "0", costStatus: "estimated" },
    };
    expect(decisionResultSchema.parse({ ...result, retryAfterSeconds: 1 })).toMatchObject({ retryAfterSeconds: 1 });
    expect(decisionResultSchema.parse({ ...result, retryAfterSeconds: PROVIDER_RETRY_AFTER_MAX_SECONDS }))
      .toMatchObject({ retryAfterSeconds: PROVIDER_RETRY_AFTER_MAX_SECONDS });
    expect(decisionResultSchema.safeParse(result).success).toBe(true);
    expect(decisionResultSchema.safeParse({ ...result, retryAfterSeconds: 0 }).success).toBe(false);
    expect(decisionResultSchema.safeParse({ ...result, retryAfterSeconds: PROVIDER_RETRY_AFTER_MAX_SECONDS + 1 }).success)
      .toBe(false);
  });
});
