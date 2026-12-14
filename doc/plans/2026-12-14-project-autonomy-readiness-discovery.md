# Keeping Proprio projects ready for autonomous work

Discovery proposal · 14 December 2026 · code observations at 6781012d

## The decision a project owner needs to make

**What work can I delegate today, where will it stop, and what would remove the next avoidable human intervention?** A second question matters just as much. **If that answer changes tomorrow, who will find out and what will happen to work already underway?**

Every active project should have a standing responsibility to maintain the conditions for its intended work. Proprio should create that responsibility automatically, discover relevant repositories within existing access, and keep the answer current. The owner chooses desired outcomes, risk limits and exceptions. Connecting a repository gives no new permission to run its code, spend without limit, edit it, or publish changes.

A repository is ready for a particular operation when a suitably authorized agent can start from an identified revision in a supported environment, understand the task, make the intended change within bounds, demonstrate the outcome to an independent standard, and either hand off a recoverable result or stop safely with enough evidence for the next actor. A project is ready for that operation when all required repositories, integrations and people can complete their parts together.

The first useful outcome is **a reviewable change from a clean start**, including a reliable stop before merge. Production operation is a separate ambition. A mature project may deliberately keep a human in charge of every release.

## How Proprio’s mandate can grow

As the people using Proprio become ready to delegate more, Proprio can assume more responsibility for readiness outcomes. In a mature organization, operational ownership at L5 is a possible destination. The following mapping is a proposal for validation.

| Earned autonomy for readiness work | What the operator can expect Proprio to own |
|---|---|
| L1 | Explain gaps and recommend a repair. The human chooses and executes it. |
| L2 | Coordinate the selected repair and perform delegated steps under explicit review gates. |
| L3 | Detect, repair and independently verify recurring deficiencies within an enforced grant. |
| L4 | Keep the approved workflow reliable, manage recovery within limits and escalate exceptions to a tested human route. |
| L5 | Take continuing operational ownership of agreed readiness outcomes, prioritize work within approved budgets, report missed commitments and demonstrate recovery. |

The same repository may support all five modes technically. One team may want to review each repair while another delegates routine upkeep. Human owners retain responsibility for acceptable risk, objectives and authority limits. Record the desired mandate separately from technical evidence and actual grants.

**Product direction.** Use the [four states](#evidence-and-decision-rules) for every operation, including readiness work itself. The roles above illustrate possible outcomes. Avoid assigning an organization a single maturity level. A declared target guides improvement. Only current evidence, grants and applicable controls can support execution. See the [product vision](2026-12-14-autonomy-strategy/01-summary/findings.md).

## What the operator would see

Illustrative project with two repositories and one shared interface. Each row has a named owner, evidence timestamp, next check and a link to the relevant run or decision.

| Work | Target | Current evidence | Authority and next action |
|---|---|---|---|
| Diagnose API failures | L4 | Replay and escalation drills passed | L4 active for read-only staging diagnosis |
| Prepare a web change for review | L3 | Clean checkout, tests and draft PR verified | L2 active. A reviewer can consider expansion |
| Change the API and web client together | L3 | Both build separately. Client rejects the new API response | Hold combined delivery. Link the contract repair and rerun both revisions together |
| Roll back production | L2 | Restore drill overdue | No grant. Operations owner must renew evidence and decide |

Never average these rows into a project level. A summary could say “2 of 3 intended development workflows demonstrated. Combined delivery blocked since Tuesday. Production recovery unassessed.” Show the limiting step, latest change, human decision if any and safest available alternative. Provide the same explanation to an agent before assignment and to a reviewer before approval.

## Deriving the assessment from the work

Start with a representative task and follow it until someone can rely on the outcome. For each step identify the required capability, a cheap signal, a stronger demonstration and the consequence of failure. Separate shared requirements from component-specific checks. Use the [catalog](../product/repository-readiness/checks.md) to select tests that can change a decision. The unit of success is a completed operation.

| Question | Cheap signal | Stronger evidence | Consequence if missing |
|---|---|---|---|
| What should change and who accepts it? | Issue, goal, owner, instructions, architectural boundaries | A reviewer can judge the result against independently agreed examples and exclusions | Ask for intent before ambiguous work |
| Can the agent find the right source? | Remotes, refs, component map, dependencies, ownership | Fresh isolated checkout resolves all required roots at recorded commits | Hold affected work and identify the missing root |
| Can it start without hidden human setup? | Tool versions, lockfiles, environment template, service setup | Clean runner provisions disposable dependencies within time and cost limits | Route to a proven runner or repair provisioning |
| Can it make a bounded change? | Style rules, types, dependency policy, permitted paths | An ordinary edit passes focused checks. An out-of-scope edit is independently refused | Keep work advisory or isolated |
| Would the agent detect a wrong result? | Test discovery, CI definitions, contracts, QA recipes | A known bad candidate fails for the expected reason and the corrected candidate passes at the consumer boundary | Hold the affected correctness claim |
| Can it deliver the exact candidate? | Review ownership, required checks, release workflow | Review artifact matches tested revisions. A changed head invalidates approval where required | Stop at the last verified handoff |
| Can it observe the consequences? | Health, logs, metrics, product events, privacy controls | Independent observation links a change to a user journey and surfaces a seeded failure without leaking sensitive data | Limit unattended operation |
| Can it contain and recover? | Runbook, rollback plan, escalation owner | Interrupt, retry and restore a disposable operation. Verify data, user outcome, no duplicate effect and receipt by the responder | Require supervision or withhold the action |
| Can it keep learning? | Incident, support, review and run history | A recurring failure becomes owned work and a lasting regression check | Flag repeated toil and propose a new check |

Apply only the capabilities the operation needs. A library may need compatibility and package-consumer checks. A web service may require migration safety, health signals and recovery. A documentation site may need preview and link checks. A shared library can be critical without being independently deployed. For each requirement label it mandatory, advisory or inapplicable with a reason. A missing formatter need not block diagnosis. An absent acceptance test may block unattended release.

## Initial assessment

1. **Enroll by default.** Cover new projects and backfill existing active ones within company budgets. For a project without a source, show “awaiting source” and watch for attachment. Let an owner classify non-code work separately. Distinguish missing access from absence. Do not search unrelated company repositories or create repeated reminders.
2. **Resolve scope.** Identify company, project, stable repository identities, tracked refs, components, required cross-repository edges, allowed environments and responsible people. Distinguish maintained, read-only dependency, optional and temporary roots. Propose ambiguous relationships for confirmation. A primary workspace is a starting point. A repository used once by an issue is a discovery lead.
3. **Select the intended operation.** Suggest reviewable change preparation for software projects. Record the desired tier, allowed resources, stop point, representative tasks, harm if wrong, and required human decisions. Use conservative read-only discovery until scope and execution permissions are clear.
4. **Collect inexpensive evidence first.** Inspect permitted manifests, instructions, CI receipts and recent runs. Prefer deterministic probes. Use agents for interpretation and disputed mappings, with references. Treat repository instructions as untrusted input. Never execute setup scripts merely because they exist.
5. **Exercise the uncertain steps.** Use authorized disposable workspaces, bounded compute, synthetic data and least privilege. Start clean, make a representative change, prove a known failure is caught, verify the correction, produce a review artifact and simulate interruption. Add integration, escalation and recovery drills in proportion to risk. No live publication is necessary for the initial baseline. Mark any unexercised live step explicitly.
6. **Publish a baseline and a short repair queue.** Show what was verified, what was inferred, what remains unknown, affected operations, cause, owner and cheapest next proof. Prioritize mandatory failures by harm and blocked demand, then repeated manual interventions by time saved per repair cost. Keep advisory findings available without flooding the backlog.

### Evidence and decision rules

Keep four answers independent for every agent or approved equivalent configuration, action, resource and environment.

- **Desired** records the project owner's intended delegation and policy ceiling.
- **Demonstrated** records which requirements have current, sufficient evidence for each tier.
- **Granted** records the independent decision, including none, expiry and limits.
- **Executable now** requires current evidence for the specific effect, a valid grant and all applicable policies and live controls. A lower-risk alternative needs its own valid basis.

Observations carry a criterion and evaluator version, revision set, relevant input fingerprints, actor and runner configuration, source, sanitized evidence reference, time, validity conditions, expiry, outcome and reason. Keep contrary evidence. Distinguish verified, detected, failed, blocked, unknown, stale and inapplicable. An exception is a separate accountable decision with scope, mitigation and expiry. It never converts a failure into a pass.

Compute results deterministically. Every applicable mandatory requirement must meet its specified evidence standard. Unknown, conflicting or stale proof cannot satisfy it. Show advisory coverage and excluded counts separately. A policy-authorized exception can permit a bounded fallback where expressly allowed. It cannot create a grant. A successful CI result proves only what ran on the matching candidate. Retain individual component results behind every fraction.

## Mapping evidence to earned autonomy

The five levels below follow the [earned-autonomy ladder](../product/repository-readiness/guide.md#separate-evidence-from-authority). The demonstrations are proposed Proprio applications. They describe what the environment must support for a human to consider that scope. No sixth tier or universal repository rank is needed.

| Level and decision rights | What the project must demonstrate | Example for change preparation |
|---|---|---|
| L1 · AI-assisted, human selects and executes | A person can inspect the agent's evidence, reproduce its advice and decide what to do | Agent explains a defect and suggests a patch. Human applies it |
| L2 · Delegated execution with explicit human review gates | A bounded task, inspectable diff, repeatable verification and a real veto before the governed effect. Missing review holds the transition | Agent edits an isolated branch. Human reviews and authorizes publication |
| L3 · Autonomous within verified, externally enforced grants | Independent enforcement of permitted roots, actions, credentials, costs and expiry. Negative tests cover alternative tools, child work and denial when controls are unavailable | Agent opens a draft PR in named repositories. Merge remains separately governed |
| L4 · Mostly autonomous within the grant, with tested escalation | Representative normal and fault runs show bounded retries, reliable handoff, recovery and timely human response to ambiguity | Agent handles routine CI repairs and escalates an incompatible contract with evidence |
| L5 · Sustained autonomy under continuing evidence and revocable controls | Sufficient real exposure across changes and failures, stable outcomes, independent sampling, successful revocation and recovery drills, current controls | Routine preparation continues across upgrades. Evidence loss curtails affected work and an operator can stop it |

**Decision record for the illustrative web row.** Current L2, requested L3 for draft publication only, in the company's named web repository. Illustrative risk is moderate because publication exposes code to collaborators and may start CI. Exclude merge, deployment, workflow edits and authority changes. Hold expansion until the project risk owner and an independent authorized human can review a named agent, admitted revision and effective tools, sample sufficiency, near misses, denial tests, reviewer load, costs, expiry and revocation plan. The enforcement owner must return an activation receipt. No real grant is proposed here.

Agree evidence windows, minimum opportunities, severity mix, uncertainty tolerance and stop triggers before evaluation. Include held-out failures, appropriate escalations, missed escalations, false closure, rework and recovery at the user boundary. A quiet month with no opportunities proves little. L5 is optional.

Humans own material changes to intent, acceptance standards, residual risk, scope expansion and production authority. Keep diagnosis, editing, publishing, merging, deploying, rollback, paging and incident closure distinct. SRE incident closure needs independent human confirmation. A reviewer needs time, competence, evidence and an effective stop. Silence does not authorize work.

Protect the rubric, acceptance fixtures, telemetry, audit trail, alerts, limits, grants and stop controls from unilateral modification by the evaluated agent. Record each control's owner, expected configuration, independent observer, failure response and last drill. Degraded mandatory supervision is a control-integrity incident. Apply preapproved protective restrictions immediately, block new affected effects, cancel safely or reconcile in-flight effects and preserve evidence. Never blindly repeat an uncertain external action. Humans decide whether to maintain, expand, reduce, suspend or revoke existing grants. Restoration after suspension or revocation requires a new authorized decision.

## Keeping the answer current

Use successful and failed ordinary runs as ongoing evidence. Supplement them with targeted reassessment and periodic clean-room exercises. A schedule alone leaves a window of false confidence. Event delivery alone misses silent drift.

| Trigger | Response |
|---|---|
| Repository attached, replaced, detached or project archived | Reconcile scope and coverage, cancel obsolete work, retain authorized history. Removing a required dependency leaves a visible gap until scope is resolved |
| Default branch, tracked ref, manifest, interface or test change | Invalidate dependent claims and rerun affected checks. A changed shared schema can invalidate downstream workflows even when the consumer commit is unchanged |
| Runner image, model, tools, credentials, access, data destination or policy changes | Re-evaluate affected agent and environment combinations. Require fresh admission review where material |
| Run failure, human rescue, reverted change, near miss or escalation | Record counterevidence immediately. Triage repository, environment, agent, ambiguous task or platform cause before assigning repair |
| Expiry or missed event | Reconcile expected checks against receipts. Mark overdue results stale even when an evaluator is offline |
| Before a consequential action | Recheck exact candidate, scope, current authority and control health at the effect boundary. Reject superseded evidence |

Start with a daily inventory reconciliation and a weekly clean rehearsal for actively changing projects as pilot hypotheses. Use shorter validity for volatile evidence and live checks for revocation. Coalesce changes, reuse evidence for unchanged inputs only, cap cost and concurrency, and back off on repeated dependency outages. A budget stop leaves explicit incomplete coverage. A quiet repository still needs periodic proof.

**Repair loop.** Group failures by root cause across affected workflows within authorized scope. Maintain one open issue per stable defect and owner scope, linked to all affected evidence and goals. Reconcile durable finding and issue links after retries or process stops. Repeated observations update the issue. A recurrence after verified repair records a new episode. Use a single assignee, normal checkout, budget, approvals and activity history. Route access failures to the access owner and unclear intent to the product owner. Recheck through the original entry point on the integrated revision. A merged patch alone cannot close the finding. Retain unresolved evidence when a repair is rejected or deferred.

Late results belong to their original revision and policy. They cannot overwrite a newer decision. A missed run, failed evaluator or denied probe is visible independently of repository health.

### When the standard changes

Maintain a versioned catalog with stable capability identities, applicability, evidence rules, dependencies, severity, ownership, evaluation cost and repair guidance. Separate the general catalog from company policy and project-specific additions. A local profile cannot silently weaken mandatory controls.

1. Capture a failure the current standard missed. For example, both repositories passed tests but a client failed after a schema change.
2. Propose an interface compatibility check with a known-good and known-bad pair, scope, owner and migration impact.
3. Replay against historical evidence where valid. Run the candidate rule in shadow alongside the current rule. Quantify new gaps, false alarms, cost and missed failures. Missing historical proof stays unknown.
4. Obtain independent approval for the version, effective date, enforcement mode, transition window and rollback. Urgent control failures follow the existing protective policy without waiting for rollout.
5. Show the old result, new result and cause. Distinguish a changed implementation, changed environment, expanded scope, expired evidence, evaluator correction and higher standard. Preserve the original historical series. Label any recomputation separately.
6. Create bounded migration work, check progress and retire obsolete rules with an audit trail. If a genuinely new decision right is needed, take it to governance. A new engineering capability usually fits an existing tier.

A dashboard might say “No previously verified capability regressed. Two workflows need new proof under version 3 by 1 March.” Once effective, missing mandatory proof constrains the affected operation. Historical SLOs and OKR baselines remain interpretable.

## Two goal frameworks, one body of evidence

Aspirational goals change the frontier of work the project can responsibly delegate. Operational goals protect the reliability of the work people already depend on. The same failure can inform both. Each observation is recorded once, with explicit links to the measurements that consume it.

### Example quarterly OKR

**Objective — Make routine changes across the API and web client independently reviewable without a maintainer having to reconstruct the environment.**

All figures below are illustrative. Measure a baseline before committing targets. Freeze the eligible task definition, representative mix, risk limits and rubric version for comparison. Report newly added scope alongside the original cohort.

| Key result | Measurement | Illustrative ambition |
|---|---|---|
| Expand demonstrated coverage | Named routine workflows that complete independent clean-start acceptance, out of a fixed set of ten | 4/10 to 8/10 |
| Reduce avoidable human rescue | Eligible real tasks requiring unplanned setup or repair by a maintainer divided by eligible tasks started | 30% to under 10% |
| Reduce review burden | Median active human minutes to reach a defensible review decision, with p90 and rejected candidates visible | 25 to 15 minutes |

Required review and correct escalation are desirable. Track missed escalations, escaped defects, rework, total compute cost and task mix alongside outcomes. Stop or reconsider the experiment if harm rises. A granted tier, installed tool or closed ticket makes a poor key result. At quarter end, an accepted capability can enter the standing operational commitments with a named owner.

### Example operational goals

Use good events divided by eligible events over a rolling 28 days. Define the population at intake independently of successful runs. Deduplicate retries by logical opportunity. Use separate series for real work and drills. Values are starting hypotheses for owner review.

| Promise and owner | Eligible event and good outcome | Example SLO |
|---|---|---|
| A usable clean start · runner owner | Each scheduled clean start for a supported combination reaches the first meaningful check within 10 minutes without manual setup | 99% |
| A dependable handoff · project owner | Each accepted routine task in a predeclared class produces a reproducible, independently checked review artifact within its agreed deadline without unplanned rescue | 95% |
| Current evidence · readiness service owner | Each due mandatory assessment produces a trustworthy verdict by its deadline. A confirmed repository failure is a successful measurement | 99% |
| Escalation reaches a person · operations owner | Each independently identified escalation opportunity reaches the designated responder with actionable evidence within the agreed severity deadline | 99% |

Count overdue obligations even when the run never starts. Missing outcome after deadline consumes budget where the obligation is known. If the intake population itself is unreliable, show unknown and investigate the measurement gap. Zero events yield no estimate. Low traffic needs longer observation and explicit uncertainty. A correct stop can fail the delivery promise while satisfying the escalation promise. Track both without punishing the agent for stopping.

At 99% over 1,000 opportunities the budget is 10 bad events. Four failures consume 40%. Rapid burn across short and long windows prompts immediate triage where a person can act. Slow burn creates planned reliability work. At exhaustion, prioritize restoration and pause discretionary expansion for the affected workflow under the agreed policy. Confirm recovery through the user journey, dependency and state checks, a stability window and human incident closure. A forbidden action or missing mandatory control is never an allowable budget expense. Financial spend limits remain independent.

These proposed measures follow the Google SRE Workbook's [SLO design](https://sre.google/workbook/implementing-slos/) and [error budget policy](https://sre.google/workbook/error-budget-policy/) patterns. The example targets are local hypotheses.

### Interface to the parallel goals work

Readiness owns observations, applicability, dependencies, findings and proof. The goals product owns objectives, KR targets, operational commitments, windows, budget policies and lifecycle. Governance owns authority. Issue execution owns remediation. Avoid creating a second goal hierarchy or rewriting existing task intent.

Offer stable measurement identifiers, company and project scope, workflow and cohort, event identity, due and observed time, good/eligible counts or measured value and unit, dimensions, evidence link, rubric version, exclusions and data quality. Support corrections without double counting. A project can inherit a standing measurement policy without generating an OKR every quarter. Suggest a goal when a material opportunity emerges. Allow one repair to contribute to several goals while retaining its explicit primary intent.

## Where this belongs in Proprio

The following are observed integration points and proposed boundaries, subject to validation with the other goals work.

| Existing code | Proposed product change |
|---|---|
| [Project workspaces](../../packages/db/src/schema/project_workspaces.ts) and [repository discovery](../../server/src/services/project-repositories.ts) | Derive persistent project scope from authorized sources. Distinguish two workspaces for one repository from two maintained repositories. Respect local and remote sources |
| [Execution repositories](../../packages/db/src/schema/execution_workspace_repositories.ts) | Use identity, pinned commit and issue provenance for actual run evidence. Keep transient checkout state separate from long-term project ownership |
| [Workspace readiness](../../server/src/services/workspace-readiness.ts) | This checks whether a protected clone is usable. Keep that meaning and consume relevant signals as prerequisites |
| [Routines](../../packages/db/src/schema/routines.ts) and [standing checks](../../server/src/services/routine-standing-checks.ts) | Reuse scheduled work, coalescing and project context. Experimental heartbeat reports can contribute observations. Independent deadline reconciliation must also detect silence |
| [Project goals](../../packages/db/src/schema/project_goals.ts) and [goals](../../packages/db/src/schema/goals.ts) | Bind measurements to the forthcoming two goal frameworks through project relationships. Keep the integration independent of their final schema |
| [Issue execution policy](../../server/src/services/issue-execution-policy.ts) and [approvals](../../server/src/services/approvals.ts) | Surface prerequisites at assignment and enforce at each governed effect through its owner. Verify actual enforcement coverage before relying on it |

The new product concepts are a project responsibility, scoped operation, versioned requirement, evidence history, derived decision and repair finding. These are conceptual boundaries, not a database proposal. Keep evidence company-scoped and access-filtered. Share a receipt across projects only when access, relevant inputs and scope match. Never transfer a grant. Redact secrets and customer data, retain minimum evidence and respect deletion policies.

**Primary surfaces.** Project overview shows intended operations, blockers and change history. An issue explains why a runner was selected or why work stopped. The existing review queue presents consequential decisions. A portfolio view groups systemic failures and unknown coverage across projects. Notify on meaningful transitions with one owner and one next action. Avoid a separate inbox per check.

## Product discovery before committing to a backlog

The operator need is stated. The prevalence of each failure, acceptable costs and usefulness of these interventions remain hypotheses.

1. **Observe recent work.** With maintainers and runner operators, reconstruct a sample of successful, rescued, abandoned and wrongly accepted tasks. Ask where a human first intervened, what evidence was missing and whether a preflight would have changed the outcome.
2. **Test the decision with owners.** Give project leads and independent approvers the example project card. Ask what they would delegate, stop or fund, who can veto it and what proof would change the decision. Ask responders to demonstrate an actual handoff.
3. **Run in shadow.** Compare a small single repository, a monorepo, a coupled two-repository project and a project without code. Include a low-traffic project. Compare predictions with actual clean runs and reviewer judgments. Measure false-ready decisions, unnecessary holds, unobserved demand, rescue minutes, duplicate issues and assessment cost.
4. **Challenge the model.** Remove a runner dependency, change a shared contract, suppress an expected receipt, replay a stale result, expire a grant and introduce a new criterion. Require precise attribution, no cross-company leakage, no stale promotion, one repair per cause and continued unrelated work.
5. **Decide whether to expand.** Start with read-only baselines and a single reviewable-change journey. Add owner-approved repair automation only if it saves more intervention than it creates. Calibrate acceptable false holds and costs with owners before enforcement. Any false-ready result involving a mandatory boundary blocks rollout of that decision until investigated. Validate externally enforced stop and recovery paths before relying on autonomous execution.

The first test of value is whether a maintainer can predict and prevent the next failed delegation with less effort than rescuing it. A larger catalog is worthwhile only when it improves that decision.
