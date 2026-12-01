import type { ToolAccessDecision } from "@groktopus/shared";

type DelegatedPrincipal = "caller" | "target";
type CaptureStatus = "recorded" | "missing" | "not_applicable";

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function snapshotsFor(
  decision: ToolAccessDecision | null,
  principalRole: DelegatedPrincipal,
): Array<Record<string, unknown>> | null {
  const snapshots = decision?.policyExplanation?.explicitMatchedPolicies;
  if (!Array.isArray(snapshots) || !snapshots.every(isRecord)) return null;
  return snapshots.map(snapshot => ({ ...snapshot, principalRole }));
}

export function mergeDelegatedPolicyEvidence(
  callerDecision: ToolAccessDecision | null,
  targetDecision: ToolAccessDecision,
  callerApplicable = callerDecision !== null,
) {
  const callerSnapshots = callerApplicable ? snapshotsFor(callerDecision, "caller") : null;
  const targetSnapshots = snapshotsFor(targetDecision, "target");
  const callerCapture: CaptureStatus = !callerApplicable ? "not_applicable" : callerSnapshots ? "recorded" : "missing";
  const targetCapture: CaptureStatus = targetSnapshots ? "recorded" : "missing";

  return {
    matchedPolicyIds: [...new Set([...(callerDecision?.matchedPolicyIds ?? []), ...targetDecision.matchedPolicyIds])],
    explicitMatchedPolicies: [...(callerSnapshots ?? []), ...(targetSnapshots ?? [])],
    policyProvenanceCapture: { caller: callerCapture, target: targetCapture },
  };
}
