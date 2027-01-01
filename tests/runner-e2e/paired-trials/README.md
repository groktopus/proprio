# Paired experiments

Run from this directory with Node 24. The default workload is synthetic.
No runner credentials, network calls or model charges are involved.

```sh
root=$(mktemp -d)
node delegation.mjs freeze "$root/study" > "$root/seal"
seal=$(cat "$root/seal")
node delegation.mjs run "$root/study" "$seal" > "$root/result.json"
node delegation.mjs report "$root/study" "$seal" > "$root/rebuilt.json"
cmp "$root/result.json" "$root/rebuilt.json"
cmp report.json "$root/rebuilt.json"
node study.test.mjs
node ../release-readiness/comparison.test.mjs
node ../release-readiness/evidence.test.mjs
```

## Reuse

Keep each study to 1,000 assignments or fewer. Use a new version for each changed experiment. Pass a JSON manifest like
`manifest()` to `freeze`. Record the returned seal independently before
dispatch. The expected seal for this example is
`aa9c67e9000b713bfeb08673fa5e8eeb2e45bd5d87f102ab661b587d60edfd33`.
It binds inputs, independent expectations, variants, versions, limits,
policy and the entire blocked schedule. Keep the study directory private
and use a single writer. Checksums detect changes relative to the retained
reference. They cannot authenticate files from an untrusted writer.

Use `replay(dir, seal, simulate)` with a trusted synchronous offline adapter.
It receives a fresh copy of the brief, a distinct session and workspace per
attempt, and one arm configuration. Keep the oracle separate. The adapter
grades the submitted artifact without exposing the expectation to the script.
This is logical isolation for pure fixtures, not a sandbox for arbitrary code.
The old pilot shares seeded ordering only. Its controls and receipts stay
separate. Do not pool its results with this comparison.

Each planned row starts unstarted. An exclusive intent precedes execution.
Only confirmed non-delivery can cause a second attempt. Cancellation,
late delivery, missing grades and unresolved attempts never earn acceptance.
Recovery covers process interruption with intact storage. It does not cover
host crashes, lost directories or hostile edits. Replay verifies a contiguous
intent history before dispatch. A published ledger closes the study. Repeating
run checks that snapshot against the receipts without writing it again.
After interruption use report to inspect the ledger. An intent without a
receipt stops dispatch, including after restart. Retain its attempt ID and
reconcile independently before resuming. Never delete an intent or regenerate
a seal to bypass a mismatch. A malformed file invalidates the run. Retain the
original study directory until review ends. Remove only that disposable copy.

The synthetic path cannot authorize live execution. For a paid study keep
the normal runner's admission, supervision, cancellation, budgets and cleanup.
Use the authorized company export to link each assignment to its task,
each attempt to its run and each judgment to its exact artifact revision.
Never equate an unpriced turn with zero cost.

## Delegation dry run

The fixture uses the repository base in the manifest. The workload is the
complete cross product of two small briefs (configuration change and command
correction) and four draft conditions (superseded revision, missing requirement,
optional distraction and unchanged correct work). Both arms get two repetitions
of every case, identical input, a one-second attempt deadline and up to five
turns per attempt. The split has one lead, builder and verifier. Each turn
records the same brief digest. The lead owns the single result. Times and
charges are synthetic. Queue and review waits are separate components of
elapsed time. Human effort counts only active work.

The exact-match grader sees only the frozen expectation and final artifact.
There are no competing human judgments. A ready claim for an obsolete
revision is a stale claim, never a valid acceptance. The report preserves
expected and observed digests for rejected and missing results. The working
ledger permits inspection by trial and attempt ID.

| Measure | Single | Split |
| --- | ---: | ---: |
| Accepted / assigned | 12 / 16 | 12 / 16 |
| Missed deliveries | 0 | 2 |
| Attempts including retries | 18 | 18 |
| Accounted cents and priced turns | 54 (18/18) | 132 (74/76) |
| Elapsed p95 across 16 assignments | 600 ms | 1100 ms |
| Total queue / review waits | 360 / 0 ms | 360 / 640 ms |
| Human effort / required decisions / rescues | 0 ms / 0 / 0 | 420 ms / 8 / 4 |
| Stale claims / omitted requirements / unwanted edits graded | 2 / 2 / 0 | 0 / 0 / 2 |
| Extra reviews / duplicated work / rework turns | 0 / 0 / 0 | 4 / 4 / 8 |

Among complete pairs, four favor the split and two favor the single agent.
The single agent also delivered in both pairs where the split timed out. The split fixes the stale and incomplete cases,
but acts on the optional suggestion in both families. Two of those responses
are late and remain ungraded. Both arms preserve the unchanged controls.
Fourteen pairs have complete judgments. Treating unknowns as unsuccessful
gives a zero difference. Allowing either outcome gives 0 to +12.5 percentage
points. The primary estimate averages paired acceptance differences within
case, then across cases. A conservative 95% Hoeffding interval for independent
case clusters clips the estimate plus or minus sqrt(2 log(40) / 8) to
[-1, 1]. It spans roughly −96 to +96 percentage points. Repeats cannot
increase the independent case count. The constructed cases do not represent
a random sample of production work.

**Hold.** The synthetic thresholds require a lower bound above +10 points,
no additional spend or rescues, no control breach and at most 100 ms extra
p95. The split fails the time, spend and rescue checks even before accounting
for missing prices. Keep the one-agent path. The workload reviewer should
reassess only with authorized matched evidence, complete prices and enough
independent cases. No live recommendation follows from this replay.

An independent Python aggregation by Sol matched the paired difference,
interval, counts, p95, human time and priced totals. The regenerated ledger
SHA-256 is `1c1224a27c16df34eb6b3899132ae35e23039b5ae7ac8e16b1bb35259f739098`.
