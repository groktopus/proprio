# Readiness and goals · Proposed integration contract

Aligned with the discovery proposals in [#629](https://github.com/groktopus/proprio/issues/629) and [#635](https://github.com/groktopus/proprio/issues/635). See the [cross-initiative review](CROSSWALK.md). Data formats, activation and lifecycle decisions remain proposals.

A project can suggest a result. Activation requires planning authority and acceptance by the accountable leader. Preserve one owner and one result across contributions and project closure. Start with an attributable manual update and linked evidence. Automatic writes are conditional. Keep readiness rehearsal measures separate from customer traffic. Reserve SLO for an owned service promise with a population, indicator and window. Incident intake works without one.

## Ownership and compatibility

| Owner | Writes | Consumes |
|---|---|---|
| Readiness | Scope, observed evidence, findings, qualification results and measurement facts | References to goals and authorized project intent |
| Aspirational goals | Objective, KR definition, baseline, cohort, target and cycle | Comparable facts and explicit changes of scope |
| Operational goals | SLI definition, window, SLO, error budget, burn response and accountable owner | Eligible obligations, due times, outcomes and data quality |
| Governance and operations | Approvals, limits, protective responses and receipts | Evidence and policy-triggered review requests |
| Issue execution | Repair assignment, checkout and task lifecycle | Authorized creation request linked to the finding |

Use existing [project associations](../../../packages/db/src/schema/project_goals.ts) and [goal records](../../../packages/db/src/schema/goals.ts) where applicable. Preserve [explicit task intent](../../../server/src/services/issue-goal-fallback.ts) and the behavior addressed by [#199](https://github.com/groktopus/proprio/issues/199). Never infer the right KR from the first linked goal or replace an explicit goal while adding a contribution. An issue can provide evidence for multiple measures without acquiring multiple primary goals. Do not convert a runner session objective into a business goal.

## Facts each side needs

- Identity includes company, project, operation, logical opportunity, measurement definition and revision. One logical handoff can have multiple attempts. Preserve execution IDs without counting retries as new demand.
- At intake capture eligibility, task class, cohort, source scope, rubric version, event time and due time. Record exclusions with an accountable reason. Capture the opportunity before execution so a missed start is measurable.
- On observation capture event ID, observed and received times, outcome, value and unit where relevant, evidence reference, intervention type, environment, data quality and any superseded fact. Record eligibility separately from success. Keep rehearsals separate from real work.
- Corrections reference a prior revision of the same logical fact. Replay is idempotent. Out-of-order updates cannot restore superseded facts. Show source data freshness and gaps. Enforce authorization again on drill-down.
- An unlinked project keeps collecting authorized observations. A retired or inaccessible goal stops routing future contributions. Preserve permitted historical references and flag unresolved bindings. Do not recreate a goal or block task completion when the goals service is unavailable.

## Worked acceptance fixture

Illustrative cohort of four accepted routine tasks due this week, each counted once by due date. Eligibility is fixed at intake.

| ID | Outcome | Timely accepted handoff without rescue | Separate observation |
|---|---|---|---|
| A | Two attempts, accepted on time | Good | One retry |
| B | Accepted on time after planned review | Good | Required review |
| C | Setup repaired manually, then accepted | Bad | Avoidable rescue |
| D | Never started by deadline, on-call notified on time | Bad | Correct escalation |

**Aspirational example.** Reduce the share of eligible tasks needing avoidable manual setup rescue from 1/4 to below 10% over a comparable future cohort. Retain D in the population and show missed starts alongside rescue rates to expose gaming. Report harm, reviewer load and costs. A missing intervention record is unknown. Do not infer zero rescues from missing telemetry.

**Operational example.** Two of four handoffs meet the promise. Correct escalation can satisfy a different indicator. Low volume precludes a strong reliability conclusion. Separately, a 99% target across 1,000 due events allows 10 misses. Four misses consume 40% of the budget. A forbidden effect is never an allowed miss. No eligible events yield no estimate. Unknown intake coverage prevents a green verdict.

**Correction test.** Replay A twice and process D before C. Results remain 2/4. Independent evidence later shows C was a planned review. Append a correction, preserve the original period view and show the corrected 3/4 with zero avoidable rescues. A changed rubric starts a separately labeled comparison. Goal closure, budget exhaustion and improved KR performance cannot issue a grant.

## Joint review before building the binding

1. Use the linked discovery plans to confirm project cardinality, goal kinds, contribution links and explicit task precedence. Reuse its identifiers and relationship policy.
2. Agree which service records intake, computes overdue obligations, owns corrections and decides whether closed periods are restated. Require one writer per fact.
3. Agree retirement, access revocation, late observations, policy revisions and data-quality semantics. Run the four-task fixture against the chosen interface.
4. Record accepted mappings and conflicts with both plan references. Until then, permit local fixture work and defer external writes. See [G1 and G2](BACKLOG.md#plan-g--connect-improvement-and-reliability-goals).
