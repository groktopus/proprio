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

One report is one operator's attempt from one clean Linux installation. It is
one denominator unit, whether it completes, stalls, or needs maintainer help.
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
- **Attempt end:** for a stalled or assisted attempt, record when the
  operator stops observing or requests maintainer help. Keep the same start
  definition and include the elapsed time, even when there is no result.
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
then validate it before sending it to the maintainer's announced handoff
route. The route is supplied only when a cohort opens. Participation is
voluntary; operators can stop without sending a report. Do not attach task
content, prompts, credentials, environment files, screenshots, private logs,
stack traces, or free-form comments. Do not add identifying context to a
report. The tool rejects fields outside its allowlist so accidental extra
content is caught before handoff.

The tool runs locally, reads only the files named on the command line, and
does not make network requests. The maintainer keeps source reports in a
restricted local directory, reviews the generated aggregate, and deletes
source reports after the baseline is checked and published. Do not commit
source reports or add them to an issue or pull request. Retain only the
aggregate and the methodology needed to reproduce it.

## Collection and aggregation

When a cohort is open, the maintainer provides an inclusive UTC date range, pinned
revision, profile, adapter, minimum sample size, and private handoff route.
Participants can generate a blank report and validate a completed file:

```sh
node scripts/first-task-study-reports.mjs template --out first-task-report.json
node scripts/first-task-study-reports.mjs validate first-task-report.json
```

After reports arrive through the announced route, place copies in a restricted
local directory and aggregate them without editing their source files:

```sh
node scripts/first-task-study-reports.mjs aggregate ./private-reports/*.json \
  --out first-task-baseline.json
```

Aggregation rejects duplicate report IDs, malformed reports, mixed cohort
windows, revisions, profiles or adapters, and fewer than five records. Five
is the minimum publishable cohort size. It emits no report IDs or row-level
values. The output includes the denominator, completed count and rate,
completion elapsed-time median and 90th percentile, stalled and intervention
counts, terminal-stage counts, and optional-path coverage. Breakdown counts
below five are marked suppressed. Keep the cohort label, exact candidate SHA,
profile, adapter and observation window with the aggregate; do not merge
different contexts to reach the minimum.

## Baseline publication

Publish only the aggregate once at least five attempts are represented. State
the denominator explicitly and include completed, stalled and
maintainer-intervention attempts. Report elapsed times only for attempts with
a persisted first result; do not omit failed attempts from the denominator.
Describe the most common unsuppressed terminal stages, and state which
optional paths are unobserved or suppressed. These may include restore, remote
database setup, and alternate adapters; absence of a report is not evidence
that a path is reliable. Identify the highest-friction step and its owner, or
state that the sample is too small to prioritize one. Do not publish
individual reports, tiny breakdowns, or qualitative details that could
identify an operator.

This baseline is not a product analytics feed or a release gate. It does not
cover non-Linux systems, unlisted profiles, browser performance, task-request
wait time, or paths a cohort did not exercise. Record these limits alongside
the aggregate. Keep the report handoff, analysis, and any operational support
separate from product telemetry and from release go/no-go decisions.
