# Candidate action replay

This offline comparison supplements [#707](https://github.com/groktopus/proprio/pull/707)
for [#521](https://github.com/groktopus/proprio/issues/521). It uses synthetic
observations and a virtual clock. It cannot authorize wakes or merges.

## Before running

Use the seven criteria in #707. For one company, repository, PR and task
per trace, compare a single operator checking every 60 seconds with a
status projection reading on current-head hints, restart and one deadline
at 300 seconds. Run through 360 seconds, with closure at 330. A trusted
read always returns the latest combined state. Ignore hints from old
heads. Detect missing dispatch only on the scheduled read at second 300. Keep healthy pending
checks quiet. Assume an operator notices a result immediately on reading it.

For the candidate projection require zero missed actions, zero duplicates,
zero former-owner deliveries
and no reads after closure. Measure virtual delay to observation separately
from human response. Count reads with no actionable change. Record a
projection failure if an action is missed even when the final state is
correct. Polling is a comparison baseline with two expected misses.
The restart trace includes a hint at closure and a restart one second
later. Neither should trigger a read. Suppress the poll at 360 too.

## Results

Run `node scripts/__tests__/candidate-action-replay.test.mjs`. All seven
traces matched their expected outcomes on Linux with Node 24.24.0. Times below are virtual seconds
from the relevant state change or dispatch deadline to the first read
that projected the action. A dash indicates no action was due.

| Trace | Operator delay | Projection delay | Projection reads |
| --- | --- | --- | ---: |
| Missing dispatch | 0 | 0 | 1 |
| Long healthy CI | — | — | 3 |
| Stale head | 30 | 0 | 3 |
| Overlap | 41 | 0 | 4 |
| Lost hint | 50 | 230 | 1 |
| Revocation and reassignment | 35 | 0 | 3 |
| Restart and two further changes | 48, missed, missed | 2, 0, 0 | 6 |

The operator model read 35 times and observed six of eight actions.
It missed review and the return to repair between polls. The projection
read 21 times and observed all eight. That leaves 29 and 13 reads
respectively without a new action, including the interrupted read.
Neither model projected duplicates or former-owner actions. Both stop
at closure by construction. A lost hint cost the projection 180 seconds
relative to polling. A single deadline cannot cover a subsequent loss
after that deadline. Require a new bounded reconciliation decision if
the candidate remains unresolved.

**Decision** — continue with the status-only proposal from #707. Both
models sent zero messages and launched zero agents. Actual owner response,
billed cost per useful wake and durable queue delivery are unmeasured.
The restart trace interrupts before the first projection. It provides no
evidence for a crash between persisting acceptance and queuing a wake.
Require that separate replay and evidence of exactly one durable wake
before considering a paid path. Additional regression checks outside
the table verify that a late empty hint does not invent a second deadline
and a restarted projection suppresses an unchanged action using only its
serialized last key. Two fixed required checks, smoke and build, belong to each
head. Missing either dispatch prevents review readiness. Replacing a
head discards both results. A hint carries no results in this model.
These checks model storage in memory. Nothing here changes live scheduling.
