# Initiative · Keep projects ready for delegated engineering

Draft backlog · 14 December 2026 · [Specification](SPEC.md) · [Goal contract](GOALS.md)

**Published discovery.** [Initiative #649](https://github.com/groktopus/proprio/issues/649) and [release plan #650](https://github.com/groktopus/proprio/issues/650) govern the [five published studies](../../product/repository-readiness/README.md#proprio-discovery). Those studies combine questions from several plans below. Use the live issues for assignment and closure. The local IDs describe candidate outcomes and have no one-to-one correspondence with GitHub tickets.

**Outcome.** A maintainer can predict which work will reach review, remedy an avoidable interruption once and detect its recurrence. The owner retains control over delegation. The strongest signal is timely, independently accepted review handoffs without unplanned rescue among all eligible handoffs due. Pair it with harmful outcomes, false readiness, unnecessary holds, human effort and cost.

**Decision history.** The proposal uses the four-state model and continuous responsibility. Proposed pilot order follows [stability priorities](../../../STABILITY.md). The prevalence of avoidable intervention and the incremental benefit over existing diagnostics are unverified. Retain current behavior if the pilot cannot demonstrate value. A static checklist is cheaper but cannot distinguish runner drift from a changed contract. Immediate enforcement carries risk of stranding work before assessment accuracy is known.

**Reading the backlog.** Each plan is a proposed milestone and coordinating release plan under this initiative. Each ID is a draft child issue. Dependencies name required outcomes, not priority. Order below is a recommendation for refinement, with no dates or assignments. Only discovery is proposed to start. G1 can run alongside D1. Later work stays conditional. All issue checks are proposed tests.

| Horizon | Plan | Release decision |
|---|---|---|
| Now | [D](#plan-d--prove-the-operator-problem) | Continue, narrow or stop |
| Next | [A](#plan-a--explain-a-delegation-before-it-starts) | Permit an advisory pilot |
| Next | [B](#plan-b--keep-evidence-current) | Trust continuous observations |
| Next | [C](#plan-c--repair-one-cause-once) | Permit specifically approved repairs |
| Parallel | [G](#plan-g--connect-improvement-and-reliability-goals) | Bind to the shared goal frameworks |
| Later | [E](#plan-e--enforce-earned-authority) | Activate one independently governed effect |
| Later | [F](#plan-f--evolve-the-standard) | Migrate one requirement with traceable history |

## Plan D · Prove the operator problem

Compare current diagnostics, a small advisory assessment and doing nothing. No live mutations. Close with a recorded product-owner decision, evidence limits and reasons for any narrower pilot.

| ID and outcome | Requires | Acceptance and focused verification |
|---|---|---|
| D1 Identify avoidable rescue in recent work | — | Sample up to 20 authorized tasks across accepted, rescued, abandoned and wrongly accepted outcomes. Reconstruct only pre-dispatch evidence, then compare predictions with reviewer judgments. Record missing cases, intervention minutes, false holds and missed blockers. Insufficient data permits a stop decision. |
| D2 Choose a pilot and stopping rules | D1 | Walk maintainers, runner operators and an approver through a single repository, monorepo, coupled pair and missing source. Record disagreements and agreed cost, risk, minimum exposure and review limits before live observation. Reject a pilot that needs unapproved access. |

## Plan A · Explain a delegation before it starts

Advisory only, [S1–S4](SPEC.md#s1--what-a-maintainer-sees). Walk from project creation to a proposed clean handoff. A broken consumer must appear even when both repositories build. Disable enrollment to roll back and verify existing dispatch is unchanged.

| ID and outcome | Requires | Acceptance and focused verification |
|---|---|---|
| A1 Enroll active projects once | D2 | Replay create and backfill concurrently. One responsibility exists. No source, denied access and non-code produce distinct states without running setup. Archive and reactivate to verify scheduling and freshness. |
| A2 Resolve roots and dependency boundaries | A1 | Two aliases for one ref collapse. Separate refs and required client/API edges persist. A temporary checkout needs confirmation. Detach a required root and assert a visible gap. A foreign company sees no identifiers. |
| A3 Evaluate a versioned profile | D2 | Run the S4 fixture set with pass, failure, conflicting result, missing and inapplicable cases. Mandatory uncertainty prevents qualification. Reorder observations and reproduce the same verdict. |
| A4 Qualify a clean change | A2, A3 | On an authorized disposable runner, exercise clean setup, test discovery, known failure, corrected candidate and paired consumer check. Confirm status is propagated. Denied access or exhausted budget leaves evidence incomplete and no publication. |
| A5 Show the four states and next action | A4 | Compare the project, task and agent API for S1. Show demonstrated L3 with granted L2 and blocked credentials without suggesting promotion. An unauthorized viewer cannot open evidence. Verify live dispatch is untouched. |

## Plan B · Keep evidence current

Use ordinary runs plus independent expiry checks. Close after a changed dependency, missed event and restart leave a correct, explainable history. Pause collection without representing stale evidence as fresh.

| ID and outcome | Requires | Acceptance and focused verification |
|---|---|---|
| B1 Retain attributable assessment history | A3 | Reconstruct scope, revisions, original verdict, collector, correction and human decision from a sample. Test redaction, source access withdrawal and artifact expiry without silently deleting the decision trail. |
| B2 Reassess affected work only | A5, B1 | Change the service schema without editing the client. Observe invalidation of the pair and continued independent work. Replay duplicate notifications and a late older success. Only one current result survives. |
| B3 Recover overdue checks | B2 | Drop an event and restart after dispatch. A clock-controlled test shows stale status by deadline, bounded retries and one reconciled obligation. Pause on budget exhaustion and resume without duplicate effects. |
| B4 Measure advisory accuracy | B3 | Compare pre-task predictions with actual handoffs using D2 limits. Include missed starts, review and manual rescue. Publish disagreements and operational cost. Investigate every false-ready mandatory boundary before extending the pilot. |

## Plan C · Repair one cause once

Move from a finding to authorized work and independent recheck under [S5](SPEC.md#s5--continuous-operation-and-repair). Close with a demonstrated crash recovery and recurrence. Disable creation separately from observation and preserve existing issues.

| ID and outcome | Requires | Acceptance and focused verification |
|---|---|---|
| C1 Group actionable findings | B4 | Fail two workflows on one shared cause. Show one suggestion with affected claims and owner scope. Keep unrelated tenants and inaccessible evidence separate. A deferral expires without becoming a pass. |
| C2 Create approved repair work once | C1 | Double-submit and interrupt after issue creation before linking. Recover one issue, assignee and activity history with explicit goal preserved. Refused approval, budget pause or unresolved creation outcome cannot trigger a second mutation. |
| C3 Verify the integrated repair | C2 | Complete a task with a failing integrated fixture. Keep the finding open. Repeat with passing independent evidence for the exact pair. Resolve once and link a later recurrence as a new episode. |

## Plan G · Connect improvement and reliability goals

G1 is a coordination spike. Delivery waits for the shared goals contract. Close by replaying the [worked fixture](GOALS.md#worked-acceptance-fixture) through both frameworks. Disable contributions independently and retain unrouted observations.

| ID and outcome | Requires | Acceptance and focused verification |
|---|---|---|
| G1 Resolve ownership with the goals plan | — | Use #629 and #635 as the identified owners. Compare the agreed findings and current goal behavior against GOALS.md. Record owning plan links and decisions on identities, periods, corrections and retirement. If unavailable, document the blocker and defer binding without blocking D or A. |
| G2 Count logical opportunities once | B1, G1 agreement | Replay duplicate and out-of-order intake, outcomes and correction. Show original 2/4 and corrected 3/4. Zero demand and lost intake produce distinct states. A retired goal cannot be silently recreated. |
| G3 Show improvement and operating reliability together | G2, B4 | Display the fixed cohort KR beside the operational window and reconcile both to source facts. A missed delivery and successful escalation coexist. Test a shared repair with explicit primary goal unchanged. Exhausting a budget cannot grant authority. |

## Plan E · Enforce earned authority

Limit the first activation to a named repair effect in a disposable environment. Keep publication, production, incident closure and self-approval out of scope. Require an independent enforcement receipt and a demonstrated safe stop before activation. On rollback, stop affected effects and reconcile them with the controller.

| ID and outcome | Requires | Acceptance and focused verification |
|---|---|---|
| E1 Establish whether enforcement is possible | D2 | Reuse #641 and contribute the readiness repair example. Check only unresolved entry points including children, alternate tools and queued work. Identify controller owners and unsupported paths. A single ungoverned route keeps the effect advisory. Record an explicit no-go if coverage cannot be established. |
| E2 Review scoped decisions | E1 coverage, B4 | Present exact proposed scope, samples, counterevidence, ceiling, expiry, recovery owner and changes from prior decision. Test human veto, missing review, unauthorized self-approval and reduced desired target. Pending restriction remains visible until independently confirmed. |
| E3 Stop an effect when proof disappears | E2, C3 | Exercise allowed and denied actions, expiry after queueing, revoked child authority, lost mandatory telemetry and interrupted execution. Verify controller receipts, no duplicate effect, preserved work and visible hold. Require fresh authorized restoration after suspension. |

## Plan F · Evolve the standard

Run a new contract rule in shadow before adoption. Close with a prospective rollout and a rollback that preserves prior decisions. Hold any change that weakens a mandatory protection pending independent review.

| ID and outcome | Requires | Acceptance and focused verification |
|---|---|---|
| F1 Explain a changed verdict | B2 | Replay old and new client/API pairs against both rubric versions. Distinguish regression, newly detected pre-existing gap and unknown historical proof. Confirm historical views remain unchanged. |
| F2 Adopt and retire a requirement | F1, C1 | Independently approve effective date, affected owners and migration policy. Roll forward twice, yielding one suggestion per cause. Roll back the rule without deleting evidence or expanding permissions. |

## Existing work and open comparisons

[Cross-initiative review](CROSSWALK.md) maps every study to its readiness consumers. Use the shared fixture as acceptance evidence for D2, B3, B4, C1, C3, E3, F1 and G3. Reuse findings from the owning studies before opening overlapping spikes.

- [Agent-run reliability #135](https://github.com/groktopus/proprio/issues/135) covers run-level reliability. Reuse available observations while preserving task-level denominators, including work that never started.
- [Compliance plan #474](https://github.com/groktopus/proprio/issues/474), [evidence origin #467](https://github.com/groktopus/proprio/issues/467), [collection health #469](https://github.com/groktopus/proprio/issues/469) and [findings #472](https://github.com/groktopus/proprio/issues/472) are adjacent proposals. Coordinate records and links with their owners. Keep audit conclusions and engineering check results distinct.
- [GitHub connection work #451](https://github.com/groktopus/proprio/issues/451) informs access diagnostics. Do not build another credentials flow. Preserve [explicit goals #199](https://github.com/groktopus/proprio/issues/199).
- Repository review at 6781012d and backlog guidance from origin/main ed575889. Milestones 16–19 and strategy PR #627 reviewed. Recheck evolving findings and Project board placement before filing. No existing ticket is assumed delivered by virtue of its title.

## Evidence for closing any plan

Record exact revision, environment, normal entry point, visible result, persisted state, adverse case, recovery and links to relevant checks. Verify company and actor boundaries, budget behavior and activity history for every mutation. Require applicable hosted CI on implementation PRs. Document unresolved risks, acceptance owner and disposition of deferred work. No milestone closes on ticket count alone.
