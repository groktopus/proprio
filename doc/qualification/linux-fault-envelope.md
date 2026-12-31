# Linux process agent load and dependency faults

For [#136](https://github.com/groktopus/proprio/issues/136) the largest
passing burst was **four concurrent independent wakes**, repeated three
times. Hold at four or fewer for this exact probe. Eight failed on the
second wave. This short exercise cannot establish a sustained production
rate, a hosted limit or spare capacity for a rollout.

## Reproduction and stop rules

The 2026-12-31 Linux exercise used server source
cc7b4ed4758715f8dea1b0a041a59772e5fb27df plus reporting-only c7c1e9a0,
Node 24.24.0, kernel 6.8.0-155-generic, 28 available logical CPUs and
31 GiB RAM shared with other work. One headless API ran on loopback with a
fresh home, embedded PostgreSQL 18.1, default pools, local storage and no
external model. The server used a clean environment without user credentials.
Use disposable data only. Never introduce the lock below on a shared database.

1. Follow the [Linux process fixture](../../scripts/ci/linux-source-qualification.mjs)
   for company creation, agent setup and on-demand wakeup. Create eight
   independent process agents in the empty company. Each waits 250 ms then
   appends its PROPRIO_RUN_ID and newline to one private local file. Give
   the first a one-second process timeout and others five seconds.
2. Submit 1, 2, 4 and 8 wakes concurrently to distinct agents, in three
   successive waves per level. Wait for all terminal API reads before the
   next wave. Poll every 75 ms. Measure admission from wave start to POST
   response, queue age from createdAt to startedAt and completion through
   the final terminal read. Start with a verified empty company and an
   empty receipt ledger. Keep one cumulative mapping of returned IDs to
   intended agents and outcomes. Before every submission wave or retry,
   compare the full company run list and receipts to that mapping. Never
   adopt a new baseline. Stop on any unexplained difference. Before passing the wave or submitting more work,
   reconcile the unfiltered full-company delta, including queued and
   failed runs for any agent. Verify the company and requested agent on
   every returned run, including during final drain. Require one distinct returned ID per wake, exactly
   those new run IDs, all terminal, and a receipt multiset exactly equal
   to the successful IDs with multiplicity one. Recheck cumulative sets
   through final drain for late arrivals. Stop if the list is truncated,
   a page is unavailable or either delta is missing, extra or ambiguous.
   Apply this check to fault waves and retries too. Stop on
   failure, missing or duplicate effect, admission or queue over two seconds
   or wave over five seconds. Reconcile after any early stop too. The original client capped each request at five
   seconds. For repeats, abort each POST at two seconds and cap every
   request including body reads at the remaining wave or fault deadline.
   On timeout, stop submissions. Allow one separate ten-second window to
   reconcile all company runs without agent filters against the same
   cumulative mapping and receipts. Verify agent identity on every new
   admission. An unexpected agent or unidentified run stops the trial. A timed-out POST can still have been admitted.
   Leave ambiguous work fenced for investigation. Never retry it on the
   basis of a missing response or an empty poll, even at the end of
   reconciliation. An unmatched request stays fenced indefinitely until
   authoritative server evidence proves its disposition and excludes a
   later admission. If unavailable, stop the trial without retry.
3. Sample server RSS and active database sessions including the observer
   about every 50 ms. Divide process user plus system CPU time by elapsed
   wave time. One fully occupied core is 100%. These are sampled peaks
   and wave averages. Short spikes can escape sampling.
4. Use a separate empty company on the same instance for faults. Offer
   two concurrent wakes. Stop on ambiguous effects, duplicate or lost
   receipts or failure to drain within ten seconds. Before either retry,
   require terminal API state and prove that the original process and
   every descendant have exited. Use the launcher's recorded process
   identity and a dedicated worker scope with no remaining processes.
   If the process tree cannot be accounted for, keep the attempt fenced
   and mark the result ambiguous. After confirming exit, re-read the
   receipt file. Require no original effect and no pending replacement
   before submitting exactly one retry. Reconcile both IDs again after
   the delayed write would have occurred.

## Observations

All durations below are milliseconds. Maxima across completed waves are
independent. The last row includes only the first eight-way wave.

| Concurrent | Wave durations | Max admission | Max queue | Max CPU % | RSS MiB | Active DB | Effects / accepted |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 829, 612, 487 | 43 | 17 | 90 | 823 | 9 | 3/3 |
| 2 | 681, 496, 473 | 151 | 16 | 70 | 881 | 3 | 6/6 |
| 4 | 898, 533, 610 | 379 | 23 | 111 | 918 | 8 | 12/12 |
| 8 | 1127 | 485 | 16 | 108 | 1003 | 10 | 8/8 |

The second eight-way wave admitted all eight. Three failed before process
execution with setup_failed and workspace_git_source_unproven. Stop at this
workspace provenance check and preserve its guard. The cause of the refusal
remains unknown. The observer stopped on the first failure, so full-wave
client latency and resource samples are unavailable. The API subsequently
showed a maximum 21 ms queue and 693 ms from earliest creation through last
finish. Across all 37 admissions there were 34 successes with 34 distinct
matching receipts, three failures without receipts and zero unfinished runs.
The original client checked returned IDs and receipt counts per wave,
then reconciled the entire list after stopping. It did not check full
admission deltas between waves. The stronger repeat procedure above
detects extra queued admissions earlier. Investigate workspace setup
before expanding the envelope.

| Fault | Max admission | Max queue | Wave | CPU % | RSS MiB | Active DB | Lock waiters | Measured interval (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Process timeout | 292 | 15 | 1530 | 78 | 807 | 4 | 1 | Retry submission to success 605 |
| PostgreSQL blocking | 1585 | 42 | 2040 | 18 | 859 | 11 | 10 | Unlock to drain 538 |

- Delay the first process for four seconds before append. Both requests
  were admitted. One timed out without an effect, the peer succeeded.
  Follow the exit and receipt checks above before removing the delay. One manual wake succeeded in 605 ms including
  54 ms admission and 29 ms queue. The time spent verifying the failure
  and removing the fault was outside this interval. It used 55% CPU and 841 MiB RSS.
- Verify the database data directory matches the disposable home. On a
  dedicated PostgreSQL 18 connection set a five-second session
  transaction_timeout before BEGIN and a three-second statement_timeout
  for acquisition. Roll back on errors and always close the connection
  in a finally block. Acquire ACCESS EXCLUSIVE on heartbeat_runs, start both wakes, then commit after
  1.5 seconds. Within this interval use a separate observer to match
  the lock holder PID to pg_blocking_pids for an actual waiting request
  on heartbeat_runs. Correlate the blocked session to the new wake
  through request tracing and backend identity. Save sanitized timing
  and attribution, without query text or parameters. Release on schedule
  even if no match appears. Mark contention inconclusive unless a wake
  demonstrably waited on that holder. The first exercise only set the statement timeout. The
  repeat below also enforced the transaction deadline. Both succeeded within 538 ms of release. Most delay was
  before admission, which queue age alone would miss. Both trials
  observed ten lock waiters and delayed admission. Neither captured a
  session-to-wake mapping. The specific blocking relation remains
  inconclusive. The observed completion and receipt counts still stand.
- After 4.2 more seconds the fault cohort had five terminal runs, four
  distinct receipts and zero backlog. There were no duplicate effects.
  The original trial checked terminal status and receipts but did not
  independently attest process-tree exit before retry. Its final effect
  count cannot establish that the retry was safe at submission time.
  This exercises a slow database and a local process timeout.
  Network partition, database crash, external delivery, real model costs,
  browser fan-out and sustained saturation remain outside the result.

## HTTP request timeout and bounded lock repeat

A fresh instance at the same server revision and profile used two process
agents. Each fetched a separate path on a loopback HTTP stub with a one-second
AbortSignal timeout and six-second process limit. Return ok after 250 ms,
except delay the first path by four seconds once. Append the receipt only
after reading ok. Exit 75 on TimeoutError and 2 for other fetch errors.

- The stub observed one delayed request. The API returned one failed run
  with exit 75 and one success. Max admission was 284 ms, queue 29 ms and
  wave time 1,797 ms. CPU reached 93%, RSS 909 MiB and four sessions were
  active. The failed request produced no effect.
- Apply the same exit and receipt checks before restoring normal latency. The single manual retry drained in 578 ms with
  41 ms admission, 15 ms queue and one receipt.
- Repeat the lock procedure with both deadlines. Max admission was 1,547 ms,
  queue 20 ms and wave time 2,019 ms. CPU reached 18%, RSS 910 MiB and
  eleven sessions were active with ten lock waiters. Both runs finished
  within 515 ms of closing the lock connection. After another 4.2 seconds
  five admissions had four distinct effects and zero backlog.

The stub performs no external writes. A timeout from a real provider that
might have acted requires reconciliation before retry.

## Repeat with verified process exit

A fresh instance of the same Linux source profile repeated the two-agent
local timeout. Each Node worker recorded its own PID and process group
before starting its timer. These fixture scripts launch no children.
The delayed worker led its own process group. Signal-zero probes of the
PID and negative group ID both returned ESRCH immediately after the
terminal read and again 4.2 seconds later. The company still had exactly
one timed-out run and one success. Only the successful peer had a receipt.
There was no replacement. This evidence is specific to the controlled
no-fork fixture. A detached descendant could escape a process group.

The initial wave took 1,654 ms with 244 ms max admission and 30 ms max
queue. After exit verification and removal of the delay, the retry took
687 ms including 101 ms admission and 43 ms queue. Another 4.2 seconds
later the three terminal runs had two distinct receipts matching exactly
the two successful IDs. Backlog was zero.
