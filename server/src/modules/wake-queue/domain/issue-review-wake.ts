import { parseObject } from "./values.js";

export function isIssueReviewWake(context: Record<string, unknown>): boolean {
  return context.source === "issue.execution_stage" && context.wakeReason === "execution_review_requested" &&
    typeof context.issueReviewWakeVersion === "number";
}

export function isCurrentIssueReviewWake(
  issue: { status: string; statusVersion: number; assigneeAgentId: string | null; executionState: unknown },
  agentId: string,
  context: Record<string, unknown>,
): boolean {
  const stage = parseObject(context.executionStage);
  const state = parseObject(issue.executionState);
  const participant = parseObject(state.currentParticipant);
  return issue.status === "in_review" && issue.statusVersion === context.issueReviewWakeVersion &&
    issue.assigneeAgentId === agentId && state.status === "pending" && state.currentStageType === "review" &&
    typeof stage.stageId === "string" && state.currentStageId === stage.stageId &&
    (context.issueReviewWakeDecisionId === undefined ||
      (state.lastDecisionId ?? null) === context.issueReviewWakeDecisionId) &&
    participant.type === "agent" && participant.agentId === agentId;
}
