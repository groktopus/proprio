# Linux run reliability drill

The deployment owner runs this check per instance and company. Keep the
source ledger private. Use a separate ledger for synthetic probes. The
reference drill uses a local trusted source instance, a process agent and a
disposable file as the only external effect.

## Count journeys

1. Record each persisted wake with a run ID in the admission ledger. Count
   elapsed time from submission through the first verified board result.
   Record refused admissions separately. A lost response needs reconciliation
   against run history before any retry. Include accepted provider failures,
   timeouts and cancellations caused by infrastructure as bad outcomes.
2. Open one recovery record per disrupted logical assignment at the first
   observed interruption, including a provider exit before delivery. Link
   successor attempts to that record. Each newly admitted run also enters the
   accepted ledger. Measure through verified recovery, including manual delay.
   Exclude an intentional operator Stop only if it caused the interruption.
   Record it separately. Retain failures and stalls observed before a
   later Stop in both applicable ledgers. Never infer Stop from a cancelled status alone.
3. Check the company run history and GET /api/heartbeat-runs/{id} with a
   board identity that can read the run. Verify the expected result is
   visible and correct. Compare all expected artifacts with the fixture and
   count durable effect receipts across attempts. For this workload exactly
   one effect must exist. The fixture append is itself the effect. For
   real cohorts use an authoritative destination record covering every
   attempt. A local receipt alone cannot rule out a second external write.
   When uncertain, omit effects, fence retry and escalate for independent
   reconciliation. Omit elapsedMs if timing is unknown. This counts
   as a bad outcome. A supplied duration must be a nonnegative integer.
4. Freeze cohort membership by start time. Assign ordinals 1 through eligible
   before joining observations. Count every overdue unresolved
   assignment once in backlog across the instance, company and scope,
   including assignments started before the cohort window. If the backlog
   cannot be reconciled, set both reconciled flags to false. Keep missing observations in the denominator. Reconcile the
   full ledger, since a recent-runs page alone can omit work.

## Evaluate and respond

For example, use a rolling 24-hour cohort ending five minutes ago, sampled
every minute, with 99% good within 45 seconds for accepted work and 99%
within five minutes for recovery. The owner sets these parameters, poll
interval, probe frequency and destination. For scheduled cohorts, increase
the lag to cover the longest deadline plus observation delay before scoring.
Use separate scheduled recovery
probes when interruptions are rare. Do not inject faults into customer work.

Run `node scripts/run-reliability.mjs < window.json` with this synthetic
example. Its elapsed time illustrates a verified outcome.

```json
{
  "scope": "probe",
  "accepted": {
    "reconciled": true, "eligible": 2, "deadlineMs": 45000, "targetBps": 9900,
    "observations": [
      {"sequence": 1, "visibleSuccess": true, "effects": 1, "artifactsIntact": true, "elapsedMs": 800},
      {"sequence": 2, "visibleSuccess": false}
    ]
  },
  "interrupted": {
    "reconciled": true, "eligible": 1, "deadlineMs": 300000, "targetBps": 9900,
    "observations": []
  },
  "backlog": 0
}
```

Specify the target as integer basis points from 1 through 10000.
The example uses scope "probe". Use scope "cohort" only for real
admission and interruption ledgers. Use separate incident keys per
instance, company and scope. Only a full
cohort evaluation with zero backlog can clear a cohort alert. Route probe
results to a separate key and invalid input to the monitoring outage key.
The evaluator has no delivery state. Before starting evaluation the scheduler
must bind each immutable input to its window end and a durable increasing
evaluation ID per key. Send stdout inside that authenticated envelope.
Retry with the same ID and payload. The receiver must atomically persist
the highest ID, window end, complete aggregate envelope and incident
state before acknowledging. Compare the full saved envelope on retry,
including after receiver restart.
Acknowledge exact duplicates without applying them again. Reject conflicting
duplicates, older windows, expired evidence and out-of-order IDs. Never
apply a clear from an unkeyed or stale report. Route scheduler or receiver
failures to an independent monitor. Track the last fresh acknowledged
evaluation for each scheduled key there. Raise a monitoring outage when
the next acknowledgement is overdue, even during silence. Duplicate
acknowledgements never reset this timer. Verify delivery and replay an older
clear after a newer alarm to confirm that the alarm stays open.
Set reconciled to true only after checking the full admission or interruption
ledger for that window. This confirms the denominator, even when some
outcomes are unknown. Exit 1 reports a breach, backlog or incomplete coverage.
An empty reconciled interruption cohort is not_applicable. Empty admissions,
empty probe windows, missing rows and unreconciled ledgers stay incomplete.
Use only the shown fields, boolean flags and nonnegative integer counts.
Both deadlineMs values must be positive safe integers. elapsedMs may be zero.
Use literal ASCII field names and scopes and plain decimal integer tokens.
Indentation is allowed. Repeated keys, escapes, fractions, negative zero
and exponential notation invalidate the report.
Each report is limited to 4 MiB including whitespace. Configure a bounded
scheduler runtime and a window size that fits the ledger. Never truncate
or split a cohort to manufacture a pass. Exit 2 indicates invalid input,
including oversize reports. Treat missing output, failed delivery or a
stale ledger as monitoring outages. Keep the last alarm open. The evaluator
cannot verify the source ledger, receiver or scheduler.
Clear only the separate monitoring-outage key after fresh reconciled
coverage, a successful delivery and an observed acknowledgement under
the same ordering rules. This is independent of any journey alarm.
A positive duplicateJourneys count forces an alarm even when the numeric
target is met. Immediately escalate to the integration owner, fence the
assignment and track remediation independently until reconciliation.
A later healthy window cannot close that investigation.

The Linux operator acknowledges the alert, pauses load increases and checks
failed runs, pending work, provider health and receipt storage. Escalate an
unacknowledged alert after five minutes to the deployment lead. Escalate
ambiguous effects immediately to the integration owner. Fence retries until
the original worker has stopped and the effect is reconciled. Restore the
dependency, then resume one safe assignment. Check the board, artifacts,
receipt count and backlog again. Verify a clear event at the receiver.
Freeze rollout while bad events exceed eligible × (1 − targetBps/10000).
Keep the failed window in history even when a fresh probe succeeds.

## Controlled baseline

On Linux at cc7b4ed4758715f8dea1b0a041a59772e5fb27df with Node 24.24.0,
embedded PostgreSQL and a loopback API, one operator used the following
event-based probe windows on a new company. The receiver was a private
append-only test inbox inspected locally. No external paging was exercised.
Use scope "probe" for every drill input, including failure and recovery.
Never route the exercise to a production receiver.

- Follow the process agent and wakeup calls in
  [Linux qualification](../scripts/ci/linux-source-qualification.mjs).
  Record terminal latency separately. For the journey timer start before
  POST and stop only after the board result, artifacts and authoritative
  effect count are all verified. The first terminal read took 669 ms.
  The single correct line was verified immediately afterwards, without a
  separate timestamp. Omit elapsedMs for that historical admission.
- Give a second agent a separate receipt. Have it exit 75 before append
  while a fixture hold file exists. Failure appeared after 229 ms with no
  receipt. Close the first probe window at this observation. Preserve
  its denominator of two and the alarm. One run succeeded, but neither
  has a verified on-time success. Recovery was unresolved within its
  five-minute deadline, so the corrected overdue count is zero.
- Verify both attempts are terminal, the worker has exited, no replacement
  is pending and the second receipt is absent. Remove the hold and wake
  once. The retry reached terminal success in 246 ms. The probe clock
  from recording the failure through checking the retry's one correct
  line measured 26,604 ms. The board API had returned success before
  this receipt check. That line was the only expected artifact and effect. This also bounds the retry's verified duration
  from above because its submission followed the failure. Two seconds
  later the API showed three terminal runs, zero pending and the recovered
  receipt still contained one line.
- Replay the failed report and a fresh recovery probe on the same private
  probe key. For the latter use 26,604 ms for recovery and as a conservative
  upper bound for the retry. Require an alarm then a clear, and confirm
  receipt of both. The historical inbox had no delivery keys and initially
  used terminal times and counted the pending assignment as overdue.
  Retain that history separately from the corrected replay.
- For offline analysis assign a new evaluation ID and a wider window
  from the original start through the final read. Two of three admissions
  succeeded. Only the retry has a proven deadline bound, so the corrected
  admission score is 1/3. Recovery met its deadline in 1/1 cases.
  Do not combine overlapping windows or route this analysis to a pager.

This is a small operator-assisted drill. It establishes neither automatic
restart recovery nor a production rate. For shutdown recovery see
[#621](https://github.com/groktopus/proprio/issues/621).
