# Earned autonomy that an operator can inspect and stop

[Product strategy](autonomous-organization.md) · Proposal for discovery. Examples are illustrative.

Consider the following five levels of earned autonomy. Apply the framework to one capability, environment, action and resource scope. It does not certify an agent as universally safe.

| Level | What the operator can expect |
|---|---|
| L1 | AI assists. A human selects and executes the action. |
| L2 | Execution is delegated under explicit human review gates. |
| L3 | Independent execution is bounded by verified external enforcement. |
| L4 | Mostly autonomous operation adds tested escalation within that grant. |
| L5 | Continuing evidence supports sustained, revocable operation. Optional. |

No grant is a distinct state. An installed capability, manager title, ambitious OKR or high-performing workstream conveys no permission. Retain independent human incident closure. Use the approved human path for production changes unless a valid and externally enforceable exception exists.

## The interface should answer three questions

**What can this agent do now?** In the agent profile, list actions by environment and resource. Show authorized scope, effective permission, limiting rule, expiry and responsible human. Give an executive a company-wide view of pending grants, stale evidence, revoked access and unverified paths. Mark unknown authority as unverified. Avoid assigning a single score or silently grading legacy permissions.

**Why did this action stop?** On the task, mission or release request, show the proposed effect, whose authority it uses, what is blocking it and available alternatives. Example — “Release is authorized for this service. Rollout is paused because the service exhausted its error budget. Staging tests may continue. The incident commander can review an emergency change.” Distinguish a one-time exception from permanent expansion. Show when ordinary operations may resume.

**Should we change the grant?** Put a review in the existing human decision queue. Show current and proposed rights side by side, examples of harm and abstention, evidence age, affected resources, maximum impact, rollback, escalation and expiry. Give the reviewer choices to hold or grant initially, then maintain, expand, reduce, suspend or revoke. Make the smallest safe scope easy to choose. A separate activity record should show approval, actual activation and effective revocation.

## Release sequence and internal guardrails

1. **Visibility and control.** Inventory actual permissions and delegated paths for one capability. Identify who can stop them. Show the difference between requested, approved, effective and unknown. Do not claim a stop succeeded until verified. Include work already running.
2. **Decision records and evidence.** Predefine acceptable risk and evaluation criteria. Compare representative opportunities, attempted actions, appropriate abstention, missed escalation, customer harm, unknown effects, human minutes, cost and rework. Show counts by severity, near misses and held-out tests. Never let a clean week or high merge rate automatically expand rights.
3. **Bounded delegation.** Require accountable independent approval and enforcement outside the acting agent. Check applicable policies when the action occurs, including company boundaries, financial holds and operational constraints. Test denied paths through alternate tools, child agents, stale approvals, conflicting policy, revoked access and controller failure. A child cannot acquire wider rights through delegation. Prevent new effects when proof is absent. Reconcile in-flight actions and unknown results before retrying.
4. **Ongoing review.** Material model, tool, credential, environment or scope changes reopen affected evidence. Preauthorized protective restrictions can apply immediately. Restoration of suspended authority requires a fresh authorized decision. A freeze expires on its own terms. Expiry never restores a grant. At execution, require valid authority and recheck all applicable policies.

## Test a stop during delegated work

Revoke access after a delegated write enters a queue and before it commits. Stop new work immediately. Where the system committing the change can enforce revocation, require it to reject stale authority at commit. Test the same race through a child agent and after restart.

For an external action that cannot be recalled or checked at commit, distinguish a revoked grant from a confirmed stop. Show the stop as pending until every outstanding action has a confirmed cancellation or a known outcome. Preserve unknowns across restarts, escalate to the owner and prohibit blind retries. If an effect occurred, show it and require separate authority for remediation. A timeout alone cannot confirm cancellation.

## Example decision record for discovery

Proposed scope — one company’s release assistant may classify failed installation checks in a test environment. It may read the approved evidence and propose a diagnosis. It may not change production, issue new credentials or close an incident. Current authority is unverified. Requested L3 for classification only. Proposed owner is the engineering service owner, with an independent company approver. Neither has been assigned.

**Disposition — hold.** No representative local evaluation, admission record, named approver, expiry or verified enforcement receipt is available. Before any grant, establish the baseline with human classifications, evaluate unseen failures and noisy benign events, demonstrate revocation during a run and agree how to handle evidence loss. Incorrectly declaring a customer-impacting failure harmless weighs more than a slower classification. No operational change is authorized by this example.

Start with this narrow decision even if the eventual ambition is autonomous remediation. A diagnostic evaluation cannot establish that a repair is safe.

## Further reading

[Google SRE on controlled AI operations](https://sre.google/resources/practices-and-processes/ai-engineering-reliable-operations/) provides related examples. The five levels here are a proposed Proprio convention.
