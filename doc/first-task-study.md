# Linux first-task study

This is an opt-in, manual study for [#183](https://github.com/groktopus/proprio/issues/183) of the path from a clean Linux setup to the
first persisted task result. It measures operator-reported setup journeys; it
does not add product telemetry. Self-hosted telemetry defaults stay unchanged.
No cohort is active until the accountable maintainer announces a study window
and provides a report handoff route. Do not solicit participants or send
reports through public issue comments.

## Ownership and repeat measurement

The release maintainer is accountable for opening and closing each cohort,
reviewing its aggregate, and publishing the baseline. Name that maintainer in
the cohort note before opening it. The maintainer records the cohort window
and candidate SHA before accepting reports. After the
highest-friction step has an owner and a shipped or documented change, the
release maintainer schedules a new opt-in cohort using the same profile and
definitions. Keep the new cohort separate so changes in revision or profile
are visible. Issue #177 covers wait time after task submission; #179 covers
optional browser performance measurements. This study does not collect either
signal.

## Journey and denominator

One report represents one operator's attempt from one clean Linux installation.
The aggregate denominator is the number of accepted, validated reports with
distinct report IDs, whether the reported attempt completes, stalls, or needs
maintainer help. It is not a count of every attempt that began: participation
is voluntary, and people who stall may leave without submitting a report.
Treat the completion rate as the rate among submitted reports; nonresponse can
bias it upward relative to all setup attempts.
If the operator resets and begins setup again, record the new attempt
separately. Do not deduplicate attempts into people. The random report ID only
deduplicates accidentally repeated copies of the same report.

- **Start:** the UTC time the operator begins the first Proprio setup command
  on a clean Linux install for this attempt. This may be `proprio run`, the
  documented onboarding command, or the first documented source-install
  setup command. Record the command family in private notes only; do not send
  those notes with the report.
- **Success:** the UTC time the operator confirms that the first task result
  is persisted and visible in Proprio. A started run, a completed process
  without a saved result, or an onboarding success is not success.
- **Attempt end:** if a result is persisted, end the attempt when the
  operator confirms that result, even when maintainer help was requested
  earlier. Otherwise, classify it as stalled and end it when the operator
  actually stops observing. Asking for help ends the attempt only when the
  operator stops at that point; if they continue, use the later stop time.
  Record maintainer intervention separately. A later result does not change
  an attempt that was already ended as stalled or its elapsed time.
- **Terminal stage:** choose exactly one label for the step where the attempt
  stopped or became blocked. Use the most specific blocking action when a
  broader command contains it; if the blocker is unknown, use the last stage
  the operator actually entered. The accepted labels are:
  `setup` (prerequisite install or configuration), `onboarding` (guided
  onboarding), `doctor` (health check), `company_agent_setup` (company or agent
  configuration), `adapter_connection` (connecting the selected adapter),
  `task_submission` (submitting the first task), `agent_run` (agent execution
  after submission), and `persisted_first_result` (the completed outcome).
  For example, an adapter connection failure surfaced during onboarding is
  `adapter_connection`; stopping in onboarding before reaching adapter
  connection is `onboarding`; a stalled run after task submission is
  `agent_run`. Completed attempts always use `persisted_first_result`.
- **Maintainer intervention:** mark true if a maintainer had to diagnose,
  change configuration, or take an action for this attempt to proceed. A
  participant using the published docs or ordinary support materials does not
  count as maintainer intervention.

Each attempt records the exact Proprio revision, one supported Linux profile,
adapter family, study window, timestamps, terminal stage, and optional paths
actually exercised. The profile and adapter are fixed for a cohort. Use only
the profile labels in the report format; do not include hostnames, usernames,
hardware serials, IP addresses, organization names, or custom profile text.

## Report format and privacy

Create a report from the template in [the report tool](../scripts/first-task-study-reports.mjs),
fill every placeholder from the announced cohort, and explicitly answer the
intervention and optional-path fields (`false` and `[]` when none apply). The
template leaves those fields null so sanitization rejects unanswered fields.
Then sanitize the report before
sending it to the maintainer's announced handoff route. Send only the
sanitized output, never the original input. The route is supplied only when a
cohort opens. Participation is voluntary; operators can stop without sending
a report. Do not attach task
content, prompts, credentials, environment files, screenshots, private logs,
stack traces, or free-form comments. Do not add identifying context to a
report. The tool rejects fields outside its allowlist so accidental extra
content is caught before handoff. Sanitization checks that the timestamps fall
inside the report's declared window and preserves its cohort fields. When the
maintainer has supplied a manifest, add `--cohort FILE` to also check those
fields against the announced cohort and write the manifest's canonical values.
Sanitization removes both exact timestamps and replaces them with a broad
completed-time band; stalled reports carry no timing band. Send that sanitized
file so duplicate input keys cannot carry hidden earlier values into the
handoff. File errors omit local paths.

The tool runs locally, reads only the files named on the command line, and
does not make network requests. The maintainer keeps source reports in a
restricted local directory, reviews the generated aggregate, and deletes
source reports after the baseline is checked and published. Do not commit
source reports or add them to an issue or pull request. Retain only the
aggregate and the methodology needed to reproduce it.

## Collection and aggregation

When a cohort is open, the maintainer provides an inclusive UTC date range,
pinned revision, profile, adapter, minimum sample size, and private handoff
route. Keep the source report and sanitized copy outside the repository in a
restricted directory. The maintainer keeps the cohort manifest and received
sanitized reports there too. For example:

```sh
install -d -m 700 ~/.proprio/private/first-task-study/2027-q1/reports
node scripts/first-task-study-reports.mjs template \
  --out ~/.proprio/private/first-task-study/2027-q1/report-input.json
node scripts/first-task-study-reports.mjs sanitize \
  ~/.proprio/private/first-task-study/2027-q1/report-input.json \
  --out ~/.proprio/private/first-task-study/2027-q1/report-sanitized.json
```

Keep both files out of Git. Their mode is private, but it does not prevent an
accidental `git add`.

The maintainer also supplies a cohort manifest with the exact window, revision,
profile, adapter and minimum report count:

```json
{
  "studyWindow": "2027-01-01..2027-03-31",
  "candidateSha": "full 40-character candidate SHA",
  "linuxProfile": "ubuntu-24.04-x86_64",
  "adapter": "codex",
  "minReports": 8
}
```

After sanitized reports arrive through the announced route, place copies in a
restricted directory outside the repository and aggregate them against that
manifest. Aggregation uses the coarse band in each validated handoff, so it
does not need or receive the original timestamps:

```sh
node scripts/first-task-study-reports.mjs aggregate \
  --cohort ~/.proprio/private/first-task-study/2027-q1/cohort.json \
  ~/.proprio/private/first-task-study/2027-q1/reports/*.json \
  --out ~/.proprio/private/first-task-study/2027-q1/baseline.json
```

Aggregation rejects duplicate report IDs, malformed reports, and reports that
do not match the manifest. It requires the greater of five reports and the
manifest's `minReports`; values above five are enforced as announced. It emits
no report IDs or row-level
values. It rejects raw reports with exact timestamps; sanitize them first to
create handoffs with coarse elapsed bands. The output includes the denominator, outcome and intervention counts
when complementary suppression permits them, completion rate when available,
coarse timing-band distribution, stalled-stage counts, and optional-path
coverage. When either outcome count is 1–4, suppress both outcome totals, the
completion rate, and the timing distribution. Suppress optional-path counts
when their complement could reveal a count from 1–4; report zero coverage as
zero. If any stalled-stage count is 1–4, suppress the whole stalled-stage
breakdown. Also suppress stalled-stage counts when outcome counts are
suppressed. Suppress the whole timing distribution if any populated band or
its complement has a count from 1–4. These rules prevent subtraction from
recovering small counts. Timing uses broad bands (`<5m`, `5–15m`, `15–30m`,
`30–60m`, `60m+`), not observed order-statistic values. Keep the
cohort label, exact candidate SHA,
profile, adapter and observation window with the aggregate; do not merge
different contexts to reach the minimum.
The manifest is the authoritative source for aggregate cohort metadata. Each
report is checked against it, and the output uses the manifest values. The tool
accepts at most 1,000 report files and limits each report and manifest JSON file
to 16 KiB.

## Baseline publication

Close the cohort at its announced end date. Stop accepting reports into that
cohort and freeze its manifest and sanitized inputs. Publish one aggregate
snapshot only after the closed cohort meets its minimum. Keep interim
aggregates private. Exclude reports submitted after the close from the frozen
cohort; they cannot replace its inputs or public snapshot. Do not reassign a
late report to a later cohort. A later cohort accepts only new attempts started
and ended within its own announced window. Before
publishing any correction, compare it with the earlier public snapshot and
assess whether the difference could reveal an individual report. Do not
publish a correction that creates that disclosure.

In the published snapshot, define the denominator as accepted reports from
distinct attempts and state that voluntary nonresponse may bias the completion
rate upward. State the denominator explicitly and include
completed, stalled and maintainer-intervention counts when the tool publishes
them. Keep its suppression markers when it withholds a count. The timing
distribution covers only attempts with a persisted first result; failed
attempts remain in the denominator. Do not publish exact durations.
Describe the most common unsuppressed stalled terminal stage, when available.
The measures do not record per-stage time or intervention location, so the
highest-friction step may be **not identifiable from these measures** at any
sample size. If suppression or the results leave no defensible conclusion,
label the baseline **inconclusive** and say which measure could not be
identified; do not infer a highest-friction step from suppressed cells. State which
optional paths are unobserved or suppressed. These may include restore, remote
database setup, and alternate adapters; absence of a report is not evidence
that a path is reliable. Do not publish
individual reports, tiny breakdowns, or qualitative details that could
identify an operator.

This baseline is not a product analytics feed or a release gate. It does not
cover non-Linux systems, unlisted profiles, browser performance, task-request
wait time, or paths a cohort did not exercise. Record these limits alongside
the aggregate. Keep the report handoff, analysis, and any operational support
separate from product telemetry and from release go/no-go decisions.
