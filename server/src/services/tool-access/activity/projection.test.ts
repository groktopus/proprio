import { describe, expect, it } from "vitest";
import { toToolPolicyRunProvenance } from "./projection.js";
import { mergeDelegatedPolicyEvidence } from "../delegated-policy-evidence.js";
import type { ToolAccessDecision } from "@groktopus/shared";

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

  it("retains a non-chosen caller policy id when the chosen target capture is missing", () => {
    const callerPolicyId = "caller-policy-id";
    const caller: ToolAccessDecision = {
      decision: "allow",
      allowed: true,
      reasonCode: "allow_policy",
      explanation: "Allowed by policy.",
      effectiveProfileIds: [],
      matchedPolicyIds: [callerPolicyId],
      policyExplanation: {
        explicitMatchedPolicies: [{
          policyId: callerPolicyId,
          policyType: "allow",
          priority: 1,
          revisionUpdatedAt: "2026-11-29T00:00:00.000Z",
          revisionFingerprint: "a".repeat(64),
          decisionReason: "allow_policy",
          evaluatedAt: "2026-11-29T00:00:01.000Z",
          principalRole: "actor",
          selected: true,
        }],
      },
    };
    const chosenTarget: ToolAccessDecision = {
      decision: "deny",
      allowed: false,
      reasonCode: "deny_connection_not_installed",
      explanation: "Connection is not installed.",
      effectiveProfileIds: [],
      matchedPolicyIds: [],
    };
    const merged = mergeDelegatedPolicyEvidence(caller, chosenTarget);
    const projected = toToolPolicyRunProvenance(invocationRow({
      explicitMatchedPolicies: merged.explicitMatchedPolicies,
      policyProvenanceCapture: merged.policyProvenanceCapture,
    }, merged.matchedPolicyIds));

    expect(merged.matchedPolicyIds).toEqual([callerPolicyId]);
    expect(projected).toEqual({
      captureStatus: "unknown",
      matchedPolicyIds: [callerPolicyId],
      policies: [],
    });
  });
});
