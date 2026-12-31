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
   Exclude a confirmed intentional operator Stop from both cohorts and report
   it separately. Never infer Stop from a cancelled status alone.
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
   before joining observations. Count an overdue unresolved assignment once
   in backlog. Keep missing observations in the denominator. Reconcile the
   full ledger, since a recent-runs page alone can omit work.

## Evaluate and respond

For example, use a rolling 24-hour cohort ending five minutes ago, sampled
every minute, with 99% good within 45 seconds for accepted work and 99%
within five minutes for recovery. The owner sets these parameters, poll
interval, probe frequency and destination. Use separate scheduled recovery
probes when interruptions are rare. Do not inject faults into customer work.

Run `node scripts/run-reliability.mjs < window.json` with this input shape.

```json
{
  "scope": "probe",
  "accepted": {
    "reconciled": true, "eligible": 2, "deadlineMs": 45000, "targetBps": 9900,
    "observations": [
      {"sequence": 1, "visibleSuccess": true, "effects": 1, "artifactsIntact": true, "elapsedMs": 669},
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
failures to an independent monitor. Verify delivery and replay an older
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
  Measure from before POST through the terminal API read. The first agent
  appended one verified line in 669 ms.
- Give a second agent a separate receipt. Before append, exit 75 if a
  fixture hold file exists. Create the file and wake once. Failure appeared
  after 229 ms with no receipt. Feed the example above to the evaluator,
  redirect stdout to the inbox and read it back. The alarm showed 1/2 good
  admissions and 0/1 recoveries observed. One assignment was unresolved
  but still inside its five-minute deadline. The initial exercise counted
  it as backlog too early. Replaying with zero overdue assignments still
  produced the alarm.
- Confirm only the two terminal runs exist and the second receipt is absent.
  Verify worker exit and no replacement before retry. Move the hold file aside and wake the second agent once. It succeeded
  in 246 ms. Recovery took 26,604 ms from recording failure. After two
  more seconds the API showed three terminal runs, zero pending and one
  line in the recovered receipt. Evaluate the new admission and completed
  recovery under scope "probe" with one good observation each, their
  measured times and zero backlog. The initial local exercise used an
  unkeyed inbox. Replay both on the same isolated probe key in order.
  The successful probe can clear only a prior probe alert.
- Preserve the first report and alarm at 1/2. Its window starts just
  before the first submission and ends at the failure observation,
  before the retry. Never change this denominator. For the cumulative
  drill result open a separate window from that original start through
  the final read after recovery. Keep this analysis offline under a new
  evaluation ID, outside the alert delivery stream. This second
  window includes all three admissions, one completed recovery and zero
  overdue assignments. It also breaches the target at 2/3. Do not sum
  the overlapping windows or treat this probe as a production cohort.

This is a small operator-assisted drill. It establishes neither automatic
restart recovery nor a production rate. For shutdown recovery see
[#621](https://github.com/groktopus/proprio/issues/621).
