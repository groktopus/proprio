# Repository readiness for autonomous software engineering

**Magnus Hedemark** · Expanded edition · 14 December 2026

An AI agent researched, wrote and formatted this paper on behalf of Magnus Hedemark.

[75 assessment checks](checks.md) · [Assessment worksheet](worksheet.md)

## Abstract and reading guide

A repository can pass every configured check and still be impossible to change safely from a clean environment.

Consider a client and a service that compile and pass their own tests. A service change removes a field the client still reads. Both repositories look healthy. The combined change fails at the first point where a user depends on it. The missing evidence concerns a relationship between systems.

This paper proposes an operation-specific method of assessing repository readiness. It combines inspection, controlled exercises and evidence from ordinary work. It separates demonstrated capability from delegated authority and preserves the history needed to explain changes in either. The method applies to human-led and agent-assisted teams across development tools and execution environments.

### How to use this paper

- [Define the claim before the test](#define-the-claim-before-the-test)
- [Build a capability profile](#build-a-capability-profile)
- [Conduct the initial assessment](#conduct-the-initial-assessment)
- [Make uncertainty visible](#make-uncertainty-visible)
- [Turn a finding into a repair](#turn-a-finding-into-a-repair)
- [Separate evidence from authority](#separate-evidence-from-authority)
- [Assign decisions and obligations](#assign-decisions-and-obligations)
- [Keep the claim current](#keep-the-claim-current)
- [Preserve the decision history](#preserve-the-decision-history)
- [Change the standard transparently](#change-the-standard-transparently)
- [Use OKRs to expand capability](#use-okrs-to-expand-capability)
- [Use SRE to maintain capability](#use-sre-to-maintain-capability)
- [Follow one change through time](#follow-one-change-through-time)
- [A repeatable review protocol](#a-repeatable-review-protocol)
- [Run a scoped review](#run-a-scoped-review)

The method is a design proposal. The examples are hypothetical, and the thresholds illustrate decisions an organization must calibrate. No measured effect size, universal maturity score or certification is claimed. The [references](#method-and-selected-references) identify the source frameworks and their roles.

> Start with one recurring task that people frequently have to rescue. Define what a safe, independently verifiable handoff would look like.

## Define the claim before the test

Readiness is the ability to complete a specified operation from a known starting point and to stop safely when completion is impossible.

A useful claim names the work, its boundaries and the evidence that would disprove it. “This repository is ready” leaves the reader guessing whether the claim covers analysis, a local edit, publication, deployment or recovery.

### A claim a maintainer can challenge

“For routine client fixes, a supported worker can start from the recorded client and service revisions, reproduce the defect, prepare a correction and deliver a reviewable change within one hour. It must stop before merge and hand off any incompatible interface change.”

| Scope | Record before evaluation |
| --- | --- |
| Source | Stable repository identities, selected references, resolved commits, component roots and the dependencies crossing them. |
| Operation | Eligible tasks, exclusions, intended user outcome, acceptance examples, deadline and permitted stopping point. |
| Execution | Worker configuration, tool and model versions where relevant, resource limits, network boundaries and available services. |
| Authority | Named principal, resource, environment, permitted effects, explicit prohibitions, expiry and responsible human. |
| Observation | Evidence sources, assessment window, required freshness, known blind spots and who independently judges success. |

### Choose boundaries by consequence

A single repository may house several services. A single release may span several repositories. Include a shared library wherever its behavior can invalidate the claim. Distinguish maintained sources from read-only dependencies and temporary checkouts. If a required source is inaccessible, retain the gap in the scope record.

> A project is ready for an operation only when its required parts work together. Individual component passes cannot substitute for integration evidence.

## Build a capability profile

Derive requirements from the path a change must take. For each step, identify the smallest demonstration that would reveal a consequential failure.

| Capability | Initial evidence | Stronger demonstration |
| --- | --- | --- |
| Intent | Issue, decision owner, acceptance examples | A reviewer can distinguish an acceptable change from a plausible but wrong one. |
| Orientation | Source map, instructions, ownership | A fresh worker locates the correct components and identifies affected consumers. |
| Setup | Pinned tools, dependency manifest, service recipe | An isolated checkout starts without private machine state or undocumented help. |
| Implementation | Types, lint rules, module boundaries | A representative change stays inside its scope. A prohibited effect is refused. |
| Verification | Test commands, fixtures, integration checks | A deliberately incorrect candidate fails for the expected reason. Its correction passes. |
| Delivery | Review policy, build records, artifact identity | The reviewed revision matches the delivered artifact. A changed candidate is detected. |
| Observation | Health signals, user events, diagnostic context | An independent observer sees the failure at a user boundary and links it to the change. |
| Recovery | Restore procedure, responder, stop control | An interrupted operation resumes or stops without duplicate effects or lost state. |
| Learning | Review history, incidents, recurring manual work | A recurring problem produces a durable check that detects a replay of the failure. |

Classify each requirement as mandatory, advisory or inapplicable for the claim. Explain exclusions. A library may need compatibility tests against supported consumers. A service may need migration and restore exercises. A documentation site may need preview rendering and link checks.

> For each mandatory requirement, specify the failure it prevents, the evidence needed to pass and the action to hold if that evidence disappears.

## Conduct the initial assessment

Begin with low-cost observations. Spend execution time on uncertainties that could change the decision.

### 1   Establish the population

Inventory maintained sources, consumers, protected paths and deployment boundaries. Record the current revision set. Sample ordinary changes, previous failures, abandoned attempts and tasks that needed human rescue. Include infrequent work with severe consequences. Document gaps in the sample.

### 2   Inspect without executing

Read setup instructions, manifests, lockfiles, configuration templates, test definitions, ownership rules and recent build receipts. Compare written commands with actual automation. Record conflicting instructions. Treat repository content as input to assess. A script in the source tree cannot authorize its own execution.

### 3   Rehearse from a clean start

With authorization, provision an isolated workspace using disposable data and bounded resources. Record the identity of the environment and each step’s elapsed time, result and unexpected intervention. Repeat with empty caches where local state could conceal missing dependencies. Test discovery proves only that tests can be found.

### 4   Challenge the acceptance test

Run a known-good case and a deliberately wrong case against the same evaluator. Establish that the failure corresponds to the defect rather than an unrelated setup error. Correct the behavior and repeat. Keep some evaluation cases independent of the worker preparing the change.

### 5   Exercise the handoff and stop

Produce a review artifact tied to the evaluated revision. Simulate a missing approval, interruption or unavailable dependency. Confirm that the worker preserves evidence and identifies the next owner. For consequential operations, test recovery with representative state in a controlled environment. Record any live step left untested.

> Deliver a dated baseline with the scope, observations, exclusions, unresolved uncertainties, responsible owners and next verification date.

## Make uncertainty visible

A failed operation, an unavailable evaluator and an untested assumption call for different remedies. Preserve those distinctions in the report.

| Observation | Meaning and next step |
| --- | --- |
| Verified | Current evidence meets the declared test. Record its validity conditions and expiry. |
| Detected | A supporting mechanism exists. Exercise it if the claim requires proof of behavior. |
| Failed | The observed behavior violates the stated condition. Preserve the counterexample. |
| Blocked | A prerequisite prevented assessment. Route the missing access, service or resource to its owner. |
| Unknown | Evidence is missing, contradictory or insufficient. Identify which observation would settle it. |
| Stale | A prior demonstration expired or a relevant input changed. Reassess the affected claim. |
| Inapplicable | An explicit scope rule excludes the check. Record the reason and revisit it when scope changes. |

### From observations to a verdict

For a specified operation, require all applicable mandatory conditions to meet their declared evidence standard. A verified failure establishes a gap. Missing proof leaves the claim undemonstrated. Show both when they coexist. Keep advisory improvements separate and disclose how many checks were excluded.

For example, 19 of 20 components may pass setup. If the twentieth is required for the proposed release, 95% coverage does not justify release. A separate task confined to the other components may still qualify.

An exception records who accepts a residual risk, for which scope, with what compensating controls and until when. Keep the underlying observation unchanged. Permission must still come from the applicable authority.

> Make the decision reproducible. A second assessor using the same evidence and rule version should be able to explain the same verdict.

## Turn a finding into a repair

The most valuable repair removes a recurring dependency on undocumented human intervention and leaves behind a way to detect its return.

### Order work by consequences

First contain active control failures. Then address mandatory gaps that block frequent or high-consequence work. Among comparable repairs, prefer those that remove a shared cause across several workflows. Estimate the human time saved, implementation cost and ongoing cost of the new control.

| Observed failure | Repair and independent acceptance test |
| --- | --- |
| Only a maintainer can start the service | Extract the missing configuration into a documented setup process. A second worker starts with a clean account and disposable credentials. |
| Tests pass on a broken client | Add an independent contract example from the consumer. Replay both the broken and corrected revision pairs. |
| A retry creates duplicate work | Record the logical operation and reconcile the previous attempt. Interrupt after the effect and verify that retry produces one outcome. |
| Review becomes a bottleneck | Reduce change size, name the decision owner and provide a focused evidence packet. Measure reviewer time and missed defects together. |

### Keep one accountable record

Give each defect a stable identity, owner, affected claims, reproduction, expected result and due date. Link repeated observations to the open finding. Route platform failures to the platform owner. Avoid opening a separate repository ticket for every consequence of a shared outage.

The implementer can supply evidence. An independent check should confirm the repair on the integrated revision through the original entry point. If the issue returns, link a new episode to the prior repair so recurrence remains measurable.

> Closing a ticket records a workflow decision. Restoring readiness requires fresh evidence that the original failure has been addressed.

## Separate evidence from authority

An assessment supports a delegation decision. The accountable human decides which effects to authorize, and an independent mechanism enforces the decision.

Use the following five levels for a specific principal, capability, environment and action. A team may authorize independent diagnosis while reserving every production release for human approval. The levels are a proposed governance framework for this paper.

| Level | Decision rights | Evidence to consider |
| --- | --- | --- |
| L1  Assisted | Humans select and execute actions. | A person can inspect the reasoning, reproduce the advice and reject it. |
| L2  Delegated | A worker executes bounded tasks under explicit human review gates. | A reviewer can inspect the exact candidate and stop the effect. Missing approval holds the transition. |
| L3  Bounded autonomy | Actions proceed within verified, externally enforced grants. | Tests demonstrate limits on resources, tools and child workloads. Revoked or expired authority is refused. |
| L4  Mostly autonomous | Routine work proceeds within the grant, with tested escalation. | Fault exercises demonstrate recovery, bounded retries and timely handoff to a capable responder. |
| L5  Sustained autonomy | Continued operation depends on current evidence and revocable controls. | Representative exposure over time, independent sampling and successful stop and recovery drills support continued trust. |

Before examining results, agree on required exposure, risk mix, recency, uncertainty tolerance and triggers for reduction. Compare near misses, harmful changes, missed escalation, rework and review burden. A quiet period with no opportunities provides little assurance.

Show desired, demonstrated, granted and currently executable scope separately. L5 is optional. A technically mature project can deliberately remain at L2 for consequential actions.

> An agent cannot expand its own authority. A newly passed test, a higher score or the absence of an objection cannot confer permission.

## Assign decisions and obligations

An effective checkpoint gives a competent person enough time, reliable evidence and the ability to stop the consequential action.

| Responsible party | Decision or evidence owed |
| --- | --- |
| Project owner | Define intended outcomes, affected users, acceptable tradeoffs, service commitments and the owner of each material risk. |
| Maintainer | Maintain setup, verification and recovery procedures. Repair gaps and provide reproducible evidence. |
| Independent evaluator | Protect acceptance cases, examine contrary evidence and verify the candidate against the approved standard. |
| Authorized approver | Decide scope, expiry and limits. Record accepted residual risk and conditions requiring renewed review. |
| Operations owner | Enforce limits, observe control health, test revocation and reconcile in-flight work. Obtain independent human confirmation before incident closure. |
| Compliance owner | Determine applicable obligations with qualified advisers, approve evidence handling and review unresolved exceptions. |

### Map obligations to observable controls

For each applicable legal, contractual or internal obligation, record its source and version, covered systems and data, control owner, test, evidence location, review frequency and exception path. For example, a separation-of-duties policy can be tested by comparing the authenticated author and approver for a sampled release. Verify that an unapproved candidate could not proceed.

Limit evidence collection to what the decision requires. Redact secrets and personal data before storage. Restrict access, log reads and exports where appropriate, and set retention, deletion and hold rules with the responsible owner. Check data destinations before sending code or logs to external services. See [1] and [2].

> A readiness record can support an audit. Compliance depends on the obligations that actually apply and the adequacy of the evidence for each one.

## Keep the claim current

Ordinary work supplies fresh observations. Scheduled exercises expose silent deterioration. An immediate check at the point of action catches changes since the last assessment.

| Trigger | Reassessment response |
| --- | --- |
| Source or contract change | Invalidate affected claims using the dependency map. Recheck consumers even when their own commits have not moved. |
| Tool, image or identity change | Compare effective versions, permissions, data destinations and execution limits. Renew affected qualification before relying on it. |
| Human rescue or incident | Capture the point of intervention. Separate repository defects from platform failures, unclear intent and worker limitations. |
| Time or missing receipt | Reconcile expected obligations with actual results. Expire stale proof even when the evaluator itself is offline. |
| Consequential effect | Confirm the candidate, active grant, required approvals and live controls immediately before acting. |

### Select cadence by exposure

For an initial pilot, reconcile inventories daily and rehearse frequently changed workflows weekly. Adjust intervals to the cost of stale evidence, rate of change and assessment cost. Coalesce redundant events, cap concurrent probes and reuse results only when relevant inputs and evidence requirements match.

### Define the response to loss of control

Treat missing mandatory supervision as a control incident. Apply approved restrictions, hold new affected effects, cancel safely where possible and reconcile uncertain external state before retrying. Preserve unrelated work only where its boundaries remain valid. Protect alert routes, evaluation cases, logs and stop mechanisms from unilateral changes by the worker being evaluated.

Document who can suspend or revoke a grant, how the decision reaches active work and what evidence is required for restoration. After suspension or revocation, require a new authorized decision to restore authority.

> A missed check is a loss of evidence. A confirmed defect is a failure of the capability. Monitor both so the assessment process can fail visibly.

## Preserve the decision history

A later reviewer should be able to reconstruct what was known at the time, who decided, which rule applied and whether the decision took effect.

### Maintain linked records with stable identifiers

| Record | Minimum useful contents |
| --- | --- |
| Assessment | Claim ID, scope, revision set, configuration fingerprint, evaluator and rule versions, start and end in UTC, coverage and exclusions. |
| Observation | Requirement ID, evidence origin, collector identity, observed time, result, uncertainty, protected artifact reference or digest, expiry and invalidation conditions. |
| Finding | Affected claims, first and latest occurrence, reproduction, severity, owner, repair reference, verification result and recurrence link. |
| Decision | Actor identity and role, authority basis, time, options considered, selected action, rationale, dissent, evidence IDs, limits, expiry and review owner. |
| Enforcement | Decision ID, controller identity, effective scope, activation time, receipt, denial test, cancellation behavior and revocation status. |

### Keep chronology separate from current state

Append corrections with a link to the earlier entry, the person or process making the correction and the reason. Keep observation time separate from ingestion time. A late success for an old revision belongs in history and must never replace a newer failure. Give automated collectors their own identities. Record the accountable human separately.

Use access-controlled, tamper-evident records with independent oversight. Test whether a reviewer can retrieve a sample and verify its integrity. Keep sensitive artifacts separately under their own retention policy. When an artifact expires, record the disposition and any resulting limit on reproducibility.

A current dashboard is a view over this history. Preserve the assessment and decision that were actually used even when later evidence changes the interpretation.

> Audit question: Can a reviewer explain why this exact operation was allowed at that time, and show that the limit was enforced?

## Change the standard transparently

A decline in measured coverage can reflect a real regression, a change in scope or a better test. Each deserves a different management response.

### Version the requirements

Give each capability a stable identity. Version its applicability, dependencies, evidence threshold, evaluation method, freshness, severity, remediation guidance and owner. Keep local policy overlays visible. A project exception cannot silently rewrite an organization-wide requirement.

### Compare both ways

Evaluate the old and new candidates under the same rule to isolate a change in behavior. Evaluate the same candidate under both rules to isolate a change in measurement. When the historical evidence cannot support the revised test, report the comparison as unknown.

| Illustrative replay | Rule 1 • builds only | Rule 2 • includes compatibility |
| --- | --- | --- |
| Earlier revision pair | Pass | Pass on controlled replay |
| Current revision pair | Pass | Fail on controlled replay |

The old rule missed a real regression. If both pairs had failed the new rule, the stronger test would instead have exposed a pre-existing gap. Preserve the recorded verdicts from the original assessments alongside any retrospective analysis.

### Roll out a revised requirement

Document the failure that motivated the rule. Assemble representative positive and negative cases. Run the proposed check without enforcement and examine disagreement, unnecessary holds, cost and missed failures. Obtain independent approval for the effective date, transition period and withdrawal procedure.

Notify affected owners, create migration work and publish both coverage series during the transition. Immediate threats to mandatory controls follow the standing incident policy. A transition window cannot justify continuing an unsafe action.

> Label the cause of every material change in status. Keep historical results, recomputed comparisons and current operating decisions distinguishable.

## Use OKRs to expand capability

Objectives and key results (OKRs) help a team choose which constraints on delegation are worth removing. The objective describes an outcome that matters to people. [3]

### Illustrative quarterly objective

Enable maintainers to receive reviewable client and service changes without having to reconstruct a developer’s environment or diagnose missing prerequisites.

| Key result | Baseline | Target | Measurement |
| --- | --- | --- | --- |
| Coverage of representative workflows | 4 of 10 | 8 of 10 | Independently accepted clean-start exercises in a fixed portfolio. |
| Unplanned setup or repair by a maintainer | 30% | Below 10% | Eligible real tasks requiring rescue divided by eligible tasks started. |
| Active review time | 25 min | 15 min | Median minutes to reach a defensible review decision. Also report the 90th percentile. |

### Protect the meaning of improvement

Agree on the task population, complexity mix, evaluator version and evidence requirements before the cycle. Retain failed and abandoned attempts. Report new scope separately. Planned human review and appropriate escalation are part of a successful process. Distinguish both from avoidable rescue.

Track escaped defects, missed escalation, rework and compute cost alongside speed. If those measures deteriorate, investigate whether the team has shifted effort or risk downstream. A faster review is valuable only while the reviewer can still reach a sound decision.

### Decide what becomes a commitment

At the end of the cycle, identify capabilities that other people now rely on. Agree on a service owner, operating target and response to deterioration. Keep experiments without sufficient evidence in the improvement portfolio.

> Automating setup is an initiative. Reducing the fraction of tasks that require a maintainer to repair the environment is an outcome.

## Use SRE to maintain capability

Site reliability engineering (SRE) turns a recurring expectation into an observable promise, an acceptable rate of failure and a response when reliability deteriorates. [4, 5]

Define a service-level indicator (SLI) as good events divided by eligible events. Set a service-level objective (SLO) over a declared window. The examples use a rolling 28 days. Calibrate targets against actual demand, harm and recovery cost.

| Promise | Eligible event and condition for success | SLO |
| --- | --- | --- |
| Clean start | Each scheduled supported start reaches a meaningful check within ten minutes without manual setup. | 99% |
| Review handoff | Each accepted routine task produces independently verified review material by its deadline without unplanned rescue. | 95% |
| Assessment freshness | Each due mandatory assessment returns a trustworthy verdict on time. A confirmed defect is a successful measurement. | 99% |
| Escalation | Each independently identified escalation opportunity reaches the designated responder within its severity deadline. | 99% |

### Count the work that disappeared

Record eligibility at intake. Count an overdue obligation even if execution never began. Deduplicate retries by logical opportunity. If intake itself is unreliable, report uncertainty. Zero eligible events provide no estimate. For low traffic, show counts and use longer observation periods. Keep drills separate from actual work.

### Spend the error budget deliberately

At 99% across 1,000 opportunities, ten failures consume the budget. Four failures use 40%. Rapid consumption calls for immediate triage. Persistent slower loss merits planned repair. At exhaustion, prioritize restoration and pause discretionary expansion under the agreed policy. Verify recovery at the user boundary before declaring stability.

> A correct safety stop can miss the delivery SLO and satisfy the escalation SLO. A forbidden action is never an acceptable use of an error budget.

## Follow one change through time

This fictional record illustrates a decision trail for two repositories. Names, identifiers, dates and test results are invented. Times are UTC.

Claim C7 covers preparing a draft change for a client and service together. Merge and deployment are excluded. Baseline A10 qualified client c17 and service s42 on image i9 under rule set v1. A consumer later reported that the next service revision broke display of order totals.

| Date and actor | Event, evidence and reason |
| --- | --- |
| 03 May 09:10    Sam Li, evaluator | A11 records c17 and s43 passing local builds. Observation O18 reproduces the missing total in the client. Finding F6 links the contradiction to a removed response field. |
| 03 May 09:25    Inez Rao, owner | D8 holds combined draft publication because the acceptance evidence is unreliable. Receipt E8 confirms the hold. Isolated diagnosis remains available. |
| 04 May 11:00    Jo Bell, maintainer | Repair R9 restores the field in s44. A consumer case now distinguishes the incompatible and corrected responses. F6 remains open pending independent replay. |
| 05 May 14:20    Sam Li, evaluator | A12 replays c17 with s42, s43 and s44 on i9. Only s43 fails. O19 records results and protected artifact references. F6 closes for the corrected pair. |
| 06 May 10:00    Ada Sen, approver | D9 approves v2 for C7 after comparing both rules. D10 authorizes draft publication for c17 and s44 only through 20 May. No wider grant is issued. |
| 06 May 10:12    Controller 4 | E10 records activation and a successful negative test for merge. The operator schedules reassessment before expiry. |

A future viewer can distinguish the defect introduced in s43, the test missing from v1, the repair in s44 and the separate decision to resume publication. The original pass remains visible as evidence of the earlier test’s limitation.

> The next service revision requires a new compatibility result. A previously successful pair cannot establish the behavior of an untested combination.

## A repeatable review protocol

Use one copy of this worksheet per operation. Keep the assessment, evidence and authority decision linked even if different systems store them.

| Review step | What the review team should leave behind |
| --- | --- |
| 1   Name the claim | Operation, user outcome, owner, source revisions, environment, deadlines, exclusions and stopping point. |
| 2   Set the standard | Mandatory demonstrations, representative sample, risk limits, evaluator independence and evidence expiry. |
| 3   Gather evidence | Clean run, known failure, corrected candidate, interruption, handoff and relevant observations from ordinary work. |
| 4   Decide and repair | Verdict, disputed evidence, prioritized findings, assigned owner, verification plan and current authority. |
| 5   Revisit | Reassessment triggers, next review, operating commitment, escalation route and accountable decision log. |

### Method and selected references

The assessment protocol and five-level delegation model are proposals synthesized for this guide. The sources below inform risk management, control selection, goal design and reliability practice. They do not prescribe this ladder or the numerical targets. Select a title to open the source.

1. [NIST  •  Artificial Intelligence Risk Management Framework 1.0 (2023)](https://doi.org/10.6028/NIST.AI.100-1)
2. [NIST  •  Security and Privacy Controls, SP 800-53 Rev. 5 (2020)](https://csrc.nist.gov/pubs/sp/800/53/r5/upd1/final)
3. [Google re:Work  •  Set goals with OKRs](https://rework.withgoogle.com/intl/en/guides/set-goals-with-okrs)
4. [The Site Reliability Workbook  •  Implementing SLOs (2018)](https://sre.google/workbook/implementing-slos/)
5. [The Site Reliability Workbook  •  Example Error Budget Policy (2018)](https://sre.google/workbook/error-budget-policy/)

> The practical test is whether another person can repeat the assessment, explain the decision and respond when its assumptions cease to hold.

## Run a scoped review

Treat the catalog as a set of tests to select from. Establish the intended outcome before choosing checks. A narrow review can support a narrow claim.

Use the [check index](checks.md). Run each selected check separately for every relevant component, runner or interface. Record a requirement as mandatory when its failure could defeat the claim or its controls. Record the reason for every exclusion. The examples below are starting sets. Expand them wherever real dependencies require additional proof.

| Operation | Start with these check numbers | Add when applicable |
| --- | --- | --- |
| Local patch | 01–24, 55–60, 64–69 | 25–30 for regression quality or user behavior. 31–33 for stored data. |
| Publish for review | Local patch plus 34–39, 49–51 | 46–48 for remote effects. 61–63 for dependency changes. |
| Service rollout | Review plus 40–48, 70–75 | 31–33 for migrations. 52–54 for incident-driven follow-up. |
| Maintain assurance | 49–54 and 67–69 | Repeat any other check whose evidence expired or inputs changed. |

### Record an observation, then make a decision

For each item, follow Inspect. Use the Pass condition as the acceptance test even when no repair appears necessary. If a valid exercise contradicts the expected result, record Failed. If a prerequisite prevents the exercise, record Blocked. Keep detection, uncertainty and stale evidence distinct as described in [Make uncertainty visible](#make-uncertainty-visible).

Example: check 24 passes for the client but fails for the service because its wrapper returns success after an assertion fails. Record two rows. Hold combined publication. Assign the wrapper repair to the service maintainer. An independent evaluator repeats both the failure and success cases on the repaired revision before lifting the finding.

> Copy the [worksheet](worksheet.md) for each scope and retain earlier runs under their original assessment IDs.
