import { describe, expect, it } from "vitest";
import { toToolPolicyRunProvenance } from "./projection.js";

function invocationRow(policyExplanation: unknown, matchedPolicyIds: string[] = []) {
  return {
    policyExplanation,
    matchedPolicyIds,
  } as Parameters<typeof toToolPolicyRunProvenance>[0];
}

describe("tool policy run provenance projection", () => {
  it("reports unknown when one delegated principal was not captured with no matched policy ids", () => {
    expect(toToolPolicyRunProvenance(invocationRow({
      explicitMatchedPolicies: [],
      policyProvenanceCapture: { caller: "missing", target: "recorded" },
    }))).toEqual({
      captureStatus: "unknown",
      matchedPolicyIds: [],
      policies: [],
    });
  });

  it("accepts empty policy lists when both delegated principals were captured", () => {
    expect(toToolPolicyRunProvenance(invocationRow({
      explicitMatchedPolicies: [],
      policyProvenanceCapture: { caller: "recorded", target: "recorded" },
    }))).toEqual({
      captureStatus: "recorded",
      matchedPolicyIds: [],
      policies: [],
    });
  });
});
