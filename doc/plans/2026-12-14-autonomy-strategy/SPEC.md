# Project autonomy readiness · Product specification

Draft 1 · 14 December 2026 · [Vision](01-summary/findings.md) · [Release plans and stories](BACKLOG.md) · [Goals handoff](GOALS.md)

## Product decision

Give every project a standing responsibility to remain ready for its intended work. Start by helping a maintainer decide whether to delegate **preparation of a reviewable change from a clean workspace**. The first deliverable ends with an inspectable candidate and verification evidence. Network publication, merge, deployment and rollback are separate operations. Joining a project or connecting a repository confers no new execution authority.

The owner’s direction establishes continuous improvement, four distinct states, the five earned-autonomy levels and integration with both goal frameworks. The initial journey, default policy, check selection and release order below are product proposals. They require pilot evidence before general rollout.

## S1 · What a maintainer sees

A project owner opens Readiness from the project overview. The first view answers “What can I delegate now, why, and what would change the answer?” Show intended operations including unassessed ones. Each row has a named scope, four states, last reliable observation, reason, next action and responsible party. Expand to source revisions, component outcomes, rule versions, evidence and decisions. Expose the same permission-filtered explanation to agents in task context and API clients. A missing permission must never reveal the existence of another company's data.

Example for an authorized worker on a staging runner. The values are illustrative.

| Operation | Desired | Demonstrated | Granted | Executable now | Next action |
|---|---|---|---|---|---|
| Prepare client-only fix | L3 | L3 | L2 | L2 with review | Continue within L2. Offer the owner the evidence for L3 review |
| Prepare client and API change | L3 | L2 | L2 | Blocked | Contract fixture failed for client c17 and API s43. Maintainer repairs the pair |
| Publish draft | L2 | Unknown | None | Unavailable | Name the reviewer and establish hosting access before qualification |

A task shows a compact reason and permitted next step. In advisory mode, clearly label predictions and leave dispatch unchanged. In enforcement mode, show the actual controller decision and receipt separately. A portfolio view groups repeated problems by shared cause within the viewer’s access. It keeps unknown, stale and blocked counts visible alongside verified coverage. No averaged autonomy grade.

## S2 · How Proprio decides

Evaluate each company, project, operation, resource set, environment and principal or independently approved equivalent configuration separately. Bind evidence to exact relevant revisions. A repository can be used by several projects. Authority never follows a reused assessment.

| State | Authority of record | Change semantics |
|---|---|---|
| Desired | Versioned human intent, target tier, exclusions, review points and applicable ceiling | A proposed default is labeled unconfirmed. Raising a target creates a gap to investigate. Lowering it surfaces excess grants and initiates restriction review |
| Demonstrated | Current assessment and underlying evidence for each tier | Report the highest supported tier with limiting conditions, or undemonstrated. Keep counterevidence and missing proof visible. A new failure of a live prerequisite can still block a previously demonstrated workflow |
| Granted | Independently approved scoped decision and activation record | Distinguish none, pending, active, expired, suspended and revoked. Record allowed effects, limits, approver, expiry and revocation owner. Unknown authority cannot be treated as active |
| Executable now | Live decision by the controller owning the effect | Require adequate evidence, applicable grants, effective policies, resource and spend limits, access and controls. Return allowed scope, review required, blocked or unknown with reason and time. Re-evaluate at the effect boundary |

Never compute permission as the minimum of four numbers. A missing credential may preclude every tier for a particular effect. A lower-risk fallback must have its own valid basis. If the owner requests a lower ceiling, immediately stop new readiness automation outside that target, request controller reconciliation and show outstanding external authority until confirmed. Never display a revocation without its receipt.

| Tier | Responsibility for readiness work itself | Minimum demonstration to consider |
|---|---|---|
| L1 assisted | Propose a diagnosis. Human selects and executes | Another person reproduces the observation |
| L2 delegated | Perform authorized steps with explicit human gates | Reviewer can inspect the candidate and veto before the governed effect. Timeout holds |
| L3 bounded autonomy | Handle an approved class of repairs within externally enforced limits | Independent tests of resource, credential, cost, child-work and expiry boundaries |
| L4 mostly autonomous | Handle routine exceptions and escalate | Fault drills demonstrate bounded recovery, responder receipt and safe waiting |
| L5 sustained autonomy | Maintain agreed readiness outcomes within revocable limits | Representative observations across changes, independent review, tested revocation and continuing controls |

Human owners set intent, acceptance terms, risk tolerance and production authority. Require independent human incident closure. Before tier review, define exposure, severity mix, observation window, sufficient samples, counterevidence and expiry. L5 is optional. A reviewer sees the exact proposed change in authority, observed failures, human load, recovery, evidence gaps and cost. No self-promotion or automatic reinstatement.

### Shared decision boundaries

Apply the [four discovery plans](CROSSWALK.md). Temporary service restrictions change executability while preserving the grant. Expiry requires a fresh policy and evidence check. Revocation persists independently and stop confirmation can remain pending. A successful repair does not close an incident. Keep goal ownership with the accountable team. Prefer an existing routine for known checks and evaluate any ongoing advisory review against it.

## S3 · Enrollment and scope

1. On creation or backfill of an active project, establish one company-scoped responsibility. Repeated events converge on the same record. Honor rollout controls, permissions, spend caps and budget pauses. Enrollment alone performs no repository commands.
2. Inspect authorized project workspaces. Show awaiting source, access blocked, discovery incomplete or owner-confirmed non-code separately. A non-code project retains the responsibility without software requirements. A later attachment reopens discovery.
3. Resolve canonical repository identities and tracked refs to commits. Collapse duplicate checkouts while preserving distinct refs and execution contexts. Identify applications, shared libraries, required edges and optional dependencies. A temporary execution root is a suggested dependency pending confirmation. Unknown ownership or an unresolved required root prevents a positive claim.
4. On detach, invalidate affected claims and retain permitted history. Keep missing required links visible until an authorized scope revision removes them. Archiving stops future checks and reconciles active work. Reactivation checks freshness before reuse.

## S4 · Evidence contract and assessment

Use the [assessment catalog](../../product/repository-readiness/checks.md) as an input catalog. A versioned operation profile selects requirements by consequence. Never run all 75 indiscriminately. The following initial sample is for supervised preparation. Additional independent control evidence is required for higher tiers.

| Check IDs | Proposed application | Required demonstration |
|---|---|---|
| 01, 02, 04 | Task, acceptance and roots | A reviewer can distinguish a good result from a near miss. All required origins and commits resolve |
| 07, 10, 13 | Fresh environment | A supported worker follows the documented path without hidden setup. Missing configuration identifies the key safely |
| 22–25 | Changed behavior | Expected cases are found and run. An intentionally incorrect fixture fails for the expected reason through the normal wrapper. Its repair passes |
| 05, 28 | Required interface changes | Select and exercise affected consumers against the actual revision pair. Store results individually |
| 35, 57 | Review handoff | Reviewer receives scope, omissions, candidate identity and receipts. A changed candidate cannot reuse material prior approval |

Collect low-cost metadata and trustworthy CI receipts first. Treat repository text as untrusted. An authorized rehearsal uses an isolated workspace, synthetic data, bounded time and compute, reviewed commands and safe cleanup. The baseline can remain incomplete if these are unavailable. No implicit production contact. Agents can interpret ambiguous evidence and propose a mapping. A deterministic evaluator validates scope, freshness, required outcomes and conflicting observations.

Record rule and evaluator revisions, applicability, criticality, time, source, collector, environment fingerprint, input revisions, redacted artifact reference, outcome, rationale and expiry. Only current verified mandatory requirements satisfy a claim. Detected means presence alone. Failed means contradictory behavior. Blocked means the exercise could not run. Unknown includes unresolved conflicts. Stale means invalidated proof. Inapplicable requires an auditable scope reason. Show advisory failures separately. Exceptions retain the original result, mitigation, accountable approver, scope and expiry.

## S5 · Continuous operation and repair

- Collect authorized ordinary run outcomes, including interventions, failed attempts and interrupted tasks. Reassess affected dependencies on changes to code, refs, tools, credentials, models, policy, runtime or incidents. An independent deadline reconciliation catches missed events and missing receipts. Use configurable validity periods. Never mark an overdue result current because the evaluator is offline.
- Coalesce redundant work by scope, revision set, evaluator and profile. Prevent stale completions replacing newer results. On crash, recover the original obligation, reconcile completed effects and retry only known-safe steps within the shared budget. Stop and surface an uncertain external effect. Preserve workspace output and notify once per actionable transition.
- Group observations by stable cause within an authorized owner scope. Offer one linked repair with reproduction, consequence, evidence, verification and owner. In advisory mode this is a suggestion. Creating, assigning or executing work requires the corresponding authorization. Reuse issue checkout, a single assignee, approvals, activity history and budgets. Deduplicate concurrent requests and reconcile a lost issue creation response.
- Completion of the issue requests independent retesting of the integrated revision. A failed retest keeps the finding open with evidence. A later recurrence creates a linked episode. Suppression, deferral and accepted risk remain visible.
- Protect evaluator fixtures, authority, alerts and audit destinations. Lost mandatory controls trigger the approved protective response and an incident. Hold affected new effects, reconcile in-flight work and require independent recovery evidence. Preserve unrelated valid scope.

## S6 · History, changes and privacy

Separate recorded observation time from ingestion time. Retain linked assessments, findings, approvals, policy revisions and enforcement receipts. Append corrections by reference. A reviewer can reconstruct who decided what, when, why, under which rule and whether the effect occurred. Restrict access by company, project and source, including exports and agent queries. Store minimum necessary sanitized evidence, log sensitive access under applicable policy and enforce retention, deletion and holds. Expired evidence leaves a visible reproducibility limit where retention permits.

Compare the same revisions under two rules and two revisions under one rule. Label changed behavior, changed environment, changed scope, expired proof, evaluator correction and raised standard separately. Test proposed rules on positive and negative examples in shadow. Publish disagreement, cost, migration owner, effective date and rollback after independent approval. Keep original history distinct from replay. If proof is missing, show unknown. Migration windows cannot override mandatory controls.

## S7 · Compatibility and delivery limits

Reuse [project workspaces](../../../packages/db/src/schema/project_workspaces.ts), [execution repository identity](../../../packages/db/src/schema/execution_workspace_repositories.ts), [routines](../../../packages/db/src/schema/routines.ts), [issues and execution policy](../../../server/src/services/issue-execution-policy.ts) and [approvals](../../../server/src/services/approvals.ts) through their owning modules. Existing [workspace readiness](../../../server/src/services/workspace-readiness.ts) checks a protected clone. Keep that meaning intact. Verify actual controller capabilities per effect before enabling enforcement.

Ship observation, repair creation and enforcement as independently reversible stages. Disable new scheduling or mutations without deleting history, resending work or bypassing existing protections. An enforcement outage follows the approved safe fallback. Disabling the new feature must never expand authority. The [goal interface](GOALS.md) can be deferred without blocking evidence collection. The [backlog](BACKLOG.md) defines release evidence and stop decisions.
