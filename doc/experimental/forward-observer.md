# Mouse forward observer decision

For [#408](https://github.com/groktopus/proprio/issues/408), use the existing
recovery and handoff records first. **Do not deploy a standing agent.** A
separate, read-only projection of due obligations is worth testing if owners
report missed dependencies across trees. Nothing here enables a scan,
launches a worker or grants access.

## Where a second view helps

At `755f462aa581b25bbc0b89df4d0d8388ac6814c9`, the
[Task Watchdog](../../server/src/services/task-watchdogs.ts#L382-L443)
classifies one subscribed subtree. It rejects a foreign company root,
excludes watchdog descendants, distinguishes incomplete coverage and
returns live when any included task has live work. Preserve that behavior.
Extending its stopped verdict to individual overdue children would conflate
two different questions. A lead can already
[assign a subtask](../../docs/guides/agent-developer/task-workflow.md#L55).
An org chart alone establishes neither authority nor current availability.

Compare per-tree opt-in against projecting every eligible, readable obligation
in an opted-in company. Per-tree subscriptions minimize exposure and cost
but miss unsubscribed dependencies. Automatic coverage must still exclude
private trees and projects outside the observer's current grants. Never
infer that inaccessible work is idle, even indirectly through totals.
A separate agent would duplicate reads and consume budget on healthy work.
Prefer a projection over existing signals and send only ambiguous patterns
for judgment. Start with opt-in. Require evidence of incremental value
before expanding.

On enrollment or expanded access, checkpoint the source event position,
backfill the newly readable obligations under current permissions, then
replay changes since the checkpoint. Keep coverage incomplete until caught
up. Never overwrite a newer revision or resurrect a deletion from a stale
page. Revoke derived visibility when grants shrink.

On a task, run, artifact, offer or check transition, persist the source
version and the reconciliation job in one transaction. A rolled back
write publishes neither. A crash after commit but before wake must leave
the job due. On replay, upsert the obligation by source revision and
acknowledge the job in the same transaction. Repeated recovery of this
crash case must yield one deadline and at most one finding. Ignore older
versions after a superseding transition. Keep a durable next deadline for
each open obligation. On restart or periodic recovery of overdue records,
read the latest authorized versions, including missing event intervals.
Re-arm while a transition is still due. Stop scheduling at settlement.
A failed read, incomplete tree or stale cursor means degraded coverage.
Expose last successful check and retry due to the authorized operator.
Record event persistence, wake attempt, handler completion, notice and
recipient decision separately. None proves the next one happened.

## Reproduction and decision rules

Run from the repository root with Node 24. No provider is needed.

```sh
node scripts/__tests__/candidate-action-replay.test.mjs
(cd server && pnpm exec vitest run src/__tests__/task-watchdogs-classifier.test.ts --maxWorkers=1)
```

Use the [fixed #521 expectations](../qualification/acceptance-replay.md)
before inspecting observed actions. An absent dispatch at second 300
merits investigation. Known pending checks remain quiet. Ignore superseded
heads. Route a current failure or ready result to its existing authorized
owner. Do not spend an agent turn on deterministic transitions.

All 11 replay checks and 20 classifier checks passed. Across seven virtual
traces the status projection recognized 8/8 expected actions in 21 reads,
with zero missed or duplicate actions and zero deliveries to former owners.
Polling recognized 6/8 in 35 reads. Healthy CI produced zero actions.
The old head produced none for the current candidate. The new head's own
failure still produced one. Missing dispatch was recognized at its deadline.
One dropped hint delayed detection by 230 seconds. Losing the one scheduled
read can still hide an overdue action. This is why a projection would need
durable overdue recovery before use. Neither approach sent messages.
Actual worker wakes, unnecessary agent wakes and observer spend were zero
by design. Human notice and mitigation ownership latency were unobserved,
not zero. These fixtures cannot estimate the benefit of agent judgment.

## Tabletop comparison

For a reproducible paper exercise, freeze these inputs and expected outcomes.
A tick is one virtual minute after a due transition. Count only a matching
acceptance as ownership. Treat a repeated fingerprint as the same finding.
Tree A is subscribed, B is readable but unsubscribed, and C is private.
These are design calculations, not measured service timings.

| Input at tick 0 | Expected action | Per-tree | All eligible |
| --- | --- | --- | --- |
| A awaits a signed human decision due at tick 30. No artifact is due yet. | Quiet until the due transition. | Quiet | Quiet |
| A has a running sibling. A child owes artifact revision 4. Its run ended, no retry or wait exists and only revision 3 is visible. | One finding. Offer at tick 1, qualified builder accepts at 3. | Child due | Child due |
| A and B each repeat the same failed handoff twice. Both leads can see the shared dependency. | One pattern review once both teams are visible. Lead accepts at 5. | Correlation missed | One review |
| B has an expired offer. The specialist lost access and no other available agent or lead can receive it. | Keep unresolved. Escalate to an authorized human if one exists. | Missed | Pending |
| C has an unrelated stopped run. | Exclude at source. | Excluded | Excluded |

With a per-obligation check, opt-in detects 1/3 expected findings and broader
coverage detects 3/3. The broader policy has two accepted mitigations at
3 and 5 ticks and one still unowned. Do not average away the latter.
The four recurring hints collapse to one review, zero duplicate findings.
The broader policy would request one judgment wake for the cross-team
pattern. The other rows require zero. Budget the paper exercise at zero
paid turns. If the build fleet is exhausted, preserve the due record and
show the escalation in an authorized human queue. An independently capped
observer allowance could fund that one review only through ordinary
admission. Denial leaves the review pending. Never bypass a budget stop.

## Handoff and follow-through

Key a finding by company, authorized project scope, affected task or shared
dependency, expected transition and requirement revision. Attach source
references and versions, last run and retry state, observed artifact
digest, due time, uncertainty, impact, proposed check, authority needed,
triage owner and next acknowledgement deadline. Use references rather
than copied private text. Recheck access to every source on reads, offers
and decisions. Keep details inside an authenticated inbox that rechecks
every source grant when opened. External notifications may contain only a
generic prompt to visit the inbox. Suppress even that prompt if the
existence of a finding could disclose private activity. Immediately before delivering any queued notice, including
retries and retractions, recheck every grant for that recipient. Suppress
the entire notice on revocation or uncertainty, including titles and links.
Return to authorized triage without exposing why to the former recipient.
If recipients cannot see the combined evidence, split
the review by scope or withhold it. Keep deduplication inside that boundary.

For the child above, propose finding F1 revision 1, child A2, artifact
revision 4 due, revision 3 observed, completed run R1, missing delivery
blocking parent A. Ask the authorized builder to verify the version gap.
Use the existing [versioned Case offer](../case-handoffs.md#versioned-handoff-offers)
only from an eligible same-task source run. Bind the offer to the current
brief, workflow and completion contract. Give the recipient evidence links
and the proposed deadline. Mouse cannot impersonate that run or reassign
the source. Otherwise route the finding to the authorized lead for normal
delegation. A finding by itself cannot grant write access.

Select a domain owner with demonstrated capability, current access and
available capacity. A submitted offer stays pending until the named
recipient accepts the observed revisions and normal admission succeeds.
A stale decision requires a fresh read. Clarification, decline, expiry or
no response returns to triage for one bounded escalation. Without a safe
recipient, record unowned and the next review time. On acceptance, the
recipient owns mitigation. Mouse follows up until the missing artifact or
other expected transition is independently observed. Retract a false
finding with the correcting evidence and notify only its authorized
recipients. Never restart a run, alter policy or close the source task.

The missing pieces are a permission-aware cross-tree obligation index,
durable detection of lost deadlines and a verified path from a finding to
accepted ownership. A future comparison must beat deterministic checks
on missed findings and time to accepted ownership without duplicate
mitigation, unauthorized disclosure or unexplained spend. Until then use
the existing Watchdog and human triage.
