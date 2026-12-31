# GitHub task acceptance wake qualification

Source revision under test: `cc7b4ed4758715f8dea1b0a041a59772e5fb27df`. This spike supports [#521](https://github.com/groktopus/proprio/issues/521) and the [deployment release plan](https://github.com/groktopus/proprio/issues/224).

## Replay criteria

Set these criteria before running the fixtures. Bind each observation to the current company, repository, PR, candidate SHA and task. Keep GitHub authoritative for required checks and actual merge. Record the observed event or provider read, candidate, previous and next action, and disposition.

| Replay | Expected next action and wake budget |
| --- | --- |
| A docs PR misses dispatch | After the candidate deadline, show missing or unknown dispatch and ask the owner to investigate once. |
| Long CI makes progress | Keep waiting with zero wakes while the required checks are active. |
| An older head completes late | Ignore the old result for the new candidate. Zero wakes from the stale event. |
| Independent required checks finish together | Evaluate the combined GitHub state. Wake once if it changes the action. |
| An event drops | Reconcile the open candidate by its bounded deadline and emit the same action once. |
| Owner changes or loses access | Recheck current assignment and authority at settlement. Zero wakes to the former or revoked owner. |
| Process stops during settlement | Reconstruct pending work and settle once across the restart. |

Require zero missed actionable transitions, zero duplicate or unnecessary wakes or messages, and zero provider reads after all candidates settle. Require a durable wake by the first successful reconciliation after a trusted actionable observation. Report actual owner response time and billed cost separately from queue delay. If the fixture does not execute an owner run, leave response time and cost per useful wake unmeasured. A run may only be considered after the status projection meets these thresholds.

## Existing paths

- [GitHub connection events](../../server/src/services/github-connection-events.ts) record receipt by company, provider and delivery ID. Pull request events refresh linked external objects. A trusted closed-and-merged event can settle a matching pending confirmation in that company. The merge confirmation is bound to the repository and PR number. This is suitable for the fact of merge. A check acceptance observation needs an additional head SHA fence.
- [GitHub Chat review checks](../../server/src/services/chat-channels/github/review-check-work.ts) project Proprio review-run state to GitHub using endpoint, repository, PR, head and linked task. Task and PR hints recover changed review status. This is outbound check publication. Neither this path nor the [webhook event handler](../../server/src/services/chat-channels/github/webhook-events.ts) converts GitHub CI outcomes into task acceptance.
- [Merge confirmation work](../../server/src/services/merged-pr-confirmation-work.ts) registers pending cards with the shared scoped deadline worker. Startup restores pending work. An open confirmation gets a five-minute deadline. Acceptance records the system actor and interaction. The continuation uses the accepted interaction's idempotency key. The fixture verifies the quiet worker has no SQL or provider calls after settlement.
- [Routine dispatch](../../server/src/services/routines.ts) can coalesce equivalent runs into an active routine task. Merge confirmation explicitly isolates its continuation from unrelated queued work. An acceptance projection would need candidate and transition identity before coalescing multiple hints into one work item.
- [Grok Bot](../grok-bot-agent.md) already reads durable task feedback at its safe boundaries. An Inbox notice or durable task update is a separate outcome from a run request or provider publication. This spike did not run a Grok Bot assignment or validate Inbox delivery.

## Evidence

Run the focused fixtures from the repo root with Node 24 and loopback available. Build the shared and plugin SDK test prerequisites with `pnpm --filter @groktopus/plugin-sdk ensure-build-deps` on a fresh worktree.

```sh
pnpm exec vitest run --maxWorkers=1 \
  server/src/__tests__/merged-pr-confirmation-work.test.ts \
  server/src/__tests__/github-review-wait.test.ts \
  server/src/services/chat-channels/github/review-check-work.test.ts \
  server/src/services/chat-channels/github/webhook-ingress.test.ts \
  server/src/__tests__/scoped-deadline-work.test.ts
```

The baseline run passed 86 and failed one. The case-folding fixture sent a merge hint for `PROPRIO/proprio` while the stored card referred to `groktopus/proprio`. Zero confirmations were accepted, as expected for a different repository. The revised fixture varies the case of the correct owner and still verifies company isolation and duplicate delivery. The final run passed all 88 tests across five files in 25 seconds with Node 24.22.1 on Linux.

| Replay | Current-path result and evidence boundary |
| --- | --- |
| Missing docs dispatch | Source trace found no acceptance observation or deadline for missing CI dispatch. No automated detection is available. The referenced [SlopSearX PR](https://github.com/magnus919/SlopSearX/pull/1261) currently reports checks on its current head. Its current view cannot establish the earlier missing-dispatch timeline. |
| Long healthy CI | Source trace found no required-check progress classification. The merge fixture keeps an open confirmation pending with no wake before the scoped deadline. It covers a merge wait, without identifying CI health. |
| Superseded head and late result | The review-wait fixture rejects an older completed Proprio review when the newer head is queued. The merge fixture also prevents an expired card from waking after a newer card is created during the provider read. Those tests cover review and confirmation fences. An inbound GitHub CI result has no equivalent task path to exercise. |
| Overlapping independent checks | Source trace found no aggregation of required checks for task acceptance. Duplicate merge hints settle an existing card once. Two distinct check completions have no equivalent task path to exercise. |
| Dropped event and reconciliation | The merge fixture starts with one open provider observation, advances to the saved deadline, then observes merge. Two total provider calls, one acceptance and one wake. Unknown provider results leave retryable work. |
| Owner or visibility changes | The confirmation replay changes the assignee while the provider read is blocked. It checks that the accepted card wakes the new owner exactly once. The existing hidden-task case suppresses the wake after visibility changes during the read. This does not measure GitHub grant revocation across a live deployment. |
| Restart during settlement | Focused fixtures reconstruct the unaccepted card and retry after shutdown or failed provider reads. The merge fixture requires one accepted wake and zero idle provider calls after settlement. The webhook fixture retains the retry body and deadline after a retryable failure. |

The focused run uses local embedded PostgreSQL, fake timers, simulated GitHub responses and a spy for owner wake requests. The review worker uses Proprio data for check status. The fixtures did not start coding runners or deliver a human-facing notice. Run cost, human messages, owner response time, GitHub-to-Proprio observation time and Cloud or remote-runner parity remain unmeasured.

## Alternatives and decision

| Option | Evidence and limits |
| --- | --- |
| Current merge confirmation | Reuse for a task's pending confirmation of actual merge. It has measured settlement, retry and quiet-state behavior in the fixture. It cannot tell the owner why a PR has yet to merge. |
| One operator-managed Codex session | Have one session check the bound PR and head with GitHub's required-check view, compare the last recorded observed state and hand off only a changed action. This gives a baseline for distinguishing slow CI from missing dispatch. Measure human supervision time and cost separately in a timed comparison. No such session replay was executed for this report. |
| Bounded status projection | Extend the current task linkage with explicit candidate SHA, trusted observation provenance and reconciliation deadline. Persist the transition and project it into the existing authorized task surface before considering notifications. Coalesce pending reconciliation per candidate while preserving distinct action changes in the evidence ledger. Prefer startup, reconnect and explicit hints; retain one bounded deadline only while a candidate is open. |

Proceed with existing merge confirmations. A status-only experiment could close the CI classification gap. Paid owner wakes are a no-go on current evidence. Require the seven candidate replays, actual owner handoff and cost measurements before enabling them. If a future experimental projection is disabled, cancel its deadlines, preserve its pending evidence with a disabled disposition and let the operator reconcile through GitHub. The current merge confirmation worker has its own purpose and remains the authority for its pending cards.

For [#408](https://github.com/groktopus/proprio/issues/408), supply the candidate, last trusted observation, age and next action through the existing authorized evidence surface. The candidate owner handles remediation. An organization observer can consume unresolved or stale findings without duplicating provider reads, making merge decisions or taking control of the task.
