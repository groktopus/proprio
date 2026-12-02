# CI workflows

This page describes workflows tracked in `.github/workflows/` at this revision.
It is not a specification for centrally managed workflows or past CI setups.

## Pull request workflows

### Stability smoke

`.github/workflows/stability-smoke.yml` runs for pull requests targeting `main`
from forks and branches in this repository, including PRs retargeted to
`main`. It checks out the exact PR head, verifies the event SHA without
persisting checkout credentials, and installs the workspace from the frozen
pnpm lockfile. Its checks include:

- `pnpm lint` for server, UI, and CLI source using the locked workspace version of Oxlint;
- the named authorization, credential lifecycle, and audit cases described in
  [Secure engineering](SECURE-ENGINEERING.md);
- the `AGENTS.md` local-link check and its Node test suite;
- the CLI service-onboarding test;
- managed service restart and same-version Git update validation;
- server cost-summary and database-backup tests, with named PostgreSQL assertions;
- Agent Chat supersession and Stop regressions across server and UI;
- company import rollback and retry after a late document write fails;
- the standalone release-registry test suite;
- native heartbeat replay cadence and settlement callback consumers;
- strict cron parsing and routine and plugin schedule recovery;
- late live-settlement metadata regressions;
- Team Catalog runtime preview parity and the install wizard tests;
- the Agent Detail header regression for a loaded agent;
- the server and board UI typechecks, Hermes adapter build, and server TypeScript build compilation;
- recovery of interrupted plugin jobs and preservation of active owners.

Named PostgreSQL and selected regression cases must report a passing result.
A platform skip does not satisfy those assertions.

The workflow has read-only repository permissions and a 25-minute timeout. It
is a focused smoke lane. The typechecks and selected builds do not replace
repo-wide typecheck, release packaging, the full test suite, or E2E acceptance.
Fork runs use no secrets, a read-only token, and checkout without credential
persistence. GitHub can require a maintainer to approve a fork workflow run.

For a fork contribution, open or retarget the pull request to `main`. If
GitHub holds its workflow, a maintainer reviews the proposed changes for
workflow execution safety, opens **Awaiting approval** to see the **Merge
status** panel, then selects **Approve workflows to run**. This approves
execution only; it is not a PR review or merge approval. Open the run from the Checks tab and
match its head SHA to the pull request's current head. Confirm that
`stability-checks` executed and passed, and that the required `smoke` check
passed. The aggregate job requires a successful test job and routing job, plus
a successful Linux qualification when routing selects it. A missing,
skipped, failed, or superseded test run provides no merge evidence. A new head
needs its own successful run.

Title and body edits skip the expensive lanes. The aggregate keeps the required
`smoke` check name and verifies that the latest prior `smoke` result passed for
the same pull request, head SHA, and base SHA. It fails closed when that evidence
is missing, pending, failed, canceled, or stale. A base retarget still runs the
full lanes.

The first fork qualification used [PR #144](https://github.com/groktopus/proprio/pull/144)
at `1bffbc100ac85d0f0c48c5c4347de9cc72645f5a`. The
[successful smoke job](https://github.com/groktopus/proprio/actions/runs/45195834705/job/137783508363)
was attempt 3. It checked out that head and ran tests, typecheck, and build.
[Attempt 1](https://github.com/groktopus/proprio/actions/runs/45195834705/attempts/1)
required approval and ran no jobs.
[Attempt 2](https://github.com/groktopus/proprio/actions/runs/45195834705/job/137771466960)
was cancelled during typecheck and build. These attempts provide no passing
evidence. The run predates the split of the
test job and aggregate check. For the current split on a same-repository PR,
see [PR #257](https://github.com/groktopus/proprio/pull/257) at
`a3ade7df7c560734f4a88cc54de64d96050c23c4` and its
[executed test job](https://github.com/groktopus/proprio/actions/runs/45323253671/job/138206578219)
and [required check](https://github.com/groktopus/proprio/actions/runs/45323253671/job/138220078291).
Both examples ran on GitHub-hosted `ubuntu-24.04` runners.

### Merge queue pilot

On `merge_group` for `main`, Stability smoke checks out the exact candidate
and reports the same required `smoke` check. It finds the common ancestor of
the candidate and the protected target branch. The routing policy comes from
that ancestor, and both qualification routes compare it with the candidate.
A rebuilt candidate has its own SHA and check result. PR runs continue to test
the exact PR head.

After this workflow lands, the maintainer can test queue enforcement on a
disposable target that includes the updated routers, the same `smoke`
requirement, and workflow filters for that target. Use a passing change, two
changes that pass individually but fail together, and a replacement candidate
after removing a predecessor. Verify that `smoke` reports on the exact
candidate and that the replacement gets its own result.

Before enabling the `main` queue for this public repository, enforce review
of workflow changes at admission. Confirm that credentials used by privileged
workflows are in protected environments that exclude queue refs. Queued
candidates run workflows in the base repository, where fork PR workflow
restrictions do not provide the same boundary.

Start `main` with one build at a time, minimum merge size one, and **Only merge
non-failing pull requests** enabled. Use a 90-minute check timeout to cover the
75-minute Linux lane, routing, the aggregate verdict, and runner wait. Keep the
existing required check. To stop the pilot, remove the queue requirement and
retain the required `smoke` check for pull requests.

After the required `smoke` check and exact-head self-review and focused
verification pass, use **Add to merge queue** on the pull request. Changes
under `.github/workflows/` require security review of permissions, event
context, secrets, and trust boundaries. A new commit requires fresh exact-head
CI and self-review evidence. If an entry
fails, open its merge queue check and confirm the tested SHA before fixing or
requeueing it. An ordinary main-branch update does not require a rebase.

Track conflict repairs, freshness-only pushes, and the median and 95th
percentile time from exact-head verification completion to merge. Increase queue
build concurrency only if ready changes are waiting and runners have spare
capacity.

### Board performance

The [Board performance workflow](../.github/workflows/board-performance.yml)
runs on applicable pull requests and by manual dispatch. A pinned Chromium on
Ubuntu uses a production board and an isolated seeded instance. The workflow
checks deterministic request and browser work and retains a separate timing
report, readiness samples, and Playwright failure artifacts. Diagnostic timing
outcomes do not determine the work check. The workflow is informational for
`main`. [Local command and fixture scope](../tests/perf/collections/README.md#focused-ci-suite)

### Durable-work acceptance

The required `smoke` job combines Stability smoke with [Linux source
qualification](../.github/workflows/linux-source-qualification.yml) when
[the target branch's routing rules](../scripts/ci/durable-work-acceptance.mjs)
match the PR diff. The router compares GitHub's comparison commit with its
target-branch parent and verifies the PR head. During bootstrap it requires
Linux qualification for every PR whose base predates the policy. Both
execution jobs use read-only permissions and check out the exact PR head.

The separate [trusted policy workflow](../.github/workflows/durable-work-policy.yml)
uses the default branch and the GitHub API to classify all changed paths. It
checks the qualification job for the open PR's current head and publishes
`trusted durable-work acceptance`. The workflow reads run metadata only. It
does not check out PR code or use PR artifacts. Add that status to the main
ruleset after validating both an applicable run and an unrelated PR.

If the PR changes the workflow or its routing and report checks, run the
Linux workflow on `main` with its PR number, exact head SHA, and exact base
SHA. The trusted policy uses that default-branch run as evidence. To qualify a
source candidate outside a PR, select `main`, then provide the candidate's
exact source SHA and the exact previous-release SHA as `test_head` and
`base_sha`. The run title and report bind both values; for the first source
qualification, use the `v0.0.1` tag's commit as the base.

The Linux lane requires a source build, a fresh disposable agent run, native
PostgreSQL 18 backup and restore into a fresh target, and named runner recovery
cases. A managed update builds a Git payload and restarts a real systemd user
service. The check verifies the running commit and a saved database record
after the update and after rollback to the original commit. Chromium also reads
the output from the task recovered by that same managed update, then reloads
that task URL and reads the output again. The workflow requires the recovered-task
browser check to pass. It uploads one `durable-work-acceptance` artifact
containing exact source/base SHAs and the five required case outcomes with links
to the workflow attempt. The existing
simulated backup and restart cases also run in Stability smoke. The Linux job
summary retains both revisions and the executed case outcomes. The active-work
schema migration and its run and workspace recovery evidence remain tracked in
[#127](https://github.com/groktopus/proprio/issues/127).

The workflow's opt-in `onboarding_compose_acceptance` input runs a separate
provider-free Compose onboarding check on `main`. It builds the checked-out
source, runs the CLI from that checkout against disposable PostgreSQL, and
retains container and browser diagnostics for 14 days. This fixture does not
qualify live provider inference or native Git access.

If the managed update command fails, its wrapper reports the child exit code,
signal, killed state, and bounded sanitized stdout and stderr tails. The wrapper
still exits nonzero, so diagnostics do not turn a failed qualification into a
pass.

### Scheduled Linux source qualification

GitHub Actions runs Linux source qualification on the default branch daily at
07:43 UTC. See [Workspace regression](#workspace-regression) for its schedule. The
scheduled source run uses the event's exact `main` SHA and the `v0.0.1`
upgrade baseline. Use **Run workflow** on `main` to repeat the
current checkout. For a pinned candidate and predecessor, use the
[paired SHA dispatch above](#durable-work-acceptance).

The job summary identifies the test revision and attempt. It reports the
locked install, managed update and rollback, source build, first synthetic
task and persisted receipt, fresh-target restore, and Runner recovery.
Failed, skipped and incomplete stages remain visible. Successful runs
retain the linked `durable-work-acceptance` artifact on the run page.

The [repository owner](../.github/CODEOWNERS) triages failed and interrupted jobs. Open the
first failed stage and route a source or Runner regression to the owning
maintainer. Record the revision and run link when filing or updating the
issue. A passing scheduled run is a regression baseline. For release
publication, use the separately recorded dispatch described below.

### Source publication gate

For a `v0.0.x` source prerelease, use the
[release runbook](RELEASING.md). Before tagging, the command verifies a trusted
`main` dispatch for the exact candidate and previous published source tag.
The `source-and-runner` job must pass on the same attempt and retain the
unexpired `durable-work-acceptance` artifact. The source dry run also verifies
the report and performs no remote writes.

The report binds the exact source and base SHAs. It requires passed evidence
for managed update and rollback, fresh-target backup and restore,
interruption and restart/cancellation/disk pressure, and browser task
readback. A tracked migration SQL change also requires active-run recovery
evidence with recovery time and observed data loss. Without that change the
migration case records `not_applicable`. Each case links to the validated
`groktopus/proprio` run attempt.

The legacy calendar and suffixed release paths use the durable-work diff
classifier and check matching evidence before creating or editing the
GitHub release.

### Workspace regression

[Workspace regression](../.github/workflows/workspace-regression.yml) runs on
the exact `main` revision selected by the daily 08:23 UTC schedule or manual
dispatch. Each lane installs frozen dependencies on GitHub-hosted Ubuntu
24.04. The workflow uses the stable test runner's existing general, chat,
serialized, native Runner, and workspace groupings. Server lanes build the
Runner TypeScript package before collecting tests. The native Runner lane
also builds its test binaries. A separate baseline job verifies that the
CLI install, update, and server health files ran and passed.

Each lane retains its Vitest results, retry timings, and a summary with the
tested SHA and counts for executed, failed, skipped, and unresolved cases.
The summary names incomplete suites and counts tests blocked by suite setup
separately from intentional skips.
A failed or incomplete required lane fails the workflow. A test that passes
on retry is visible in the summary. Live provider journeys, real browser E2E,
and non-Linux environments remain separate coverage. The CI maintainers
triage failures and record any excluded environments and test skips.

The first [manual baseline](https://github.com/groktopus/proprio/actions/runs/45338518747)
tested `8c88f5605cdfa48f9d73bf8b41703c2a5688534e` on Ubuntu 24.04. The
CLI install, update, and health lane passed all 71 tests. The full run
reported failures in the broader workspace lanes, including Runner package
collection errors before the server lanes built its TypeScript exports.

### Standalone sandbox-provider dependencies

`.github/workflows/sandbox-providers.yml` checks same-repository PRs that touch
sandbox providers, the plugin SDK/shared inputs, or the qualification tools. Its
Linux `provider-dependencies (locked)` job installs the root workspace and Daytona's
standalone lockfile frozen, builds the plugin SDK, and typechecks, builds, and
tests Daytona. The `provider-dependencies (shared)` job installs the separate
shared-provider lockfile frozen and checks every provider that workspace owns,
including the Cloudflare bridge template. Individual check failures are retained
while the other providers run; any failure makes the job fail.

JSON reports must include an executed passing test; all-skipped
suites do not qualify. Cloud credential-dependent live tests remain opt-in.

The runner derives lockfile ownership from `scripts/typecheck-test-programs.mjs`.
It does not resolve or rewrite stale locks during verification. These checks
prove package compatibility and the executed tests, not live cloud acceptance.

### Automatic PR Review

`.github/workflows/droid-review.yml` reviews each opened, updated, reopened,
or newly ready same-repository PR targeting `main`. The workflow runs from the trusted
target commit. It retrieves the proposed diff from GitHub as text and sends it
to the existing Nous Portal review model. The model has no tools. The job
posts one advisory comment for the exact head and reports how many files were
included. It skips a workflow event superseded by a newer head.

The `droid-review` environment holds `NOUS_API_KEY` and allows only `main`.
GitHub Actions may read the PR and write its review comment. The review model
receives the patch text and has no GitHub credentials.

### Droid Tag

`.github/workflows/droid.yml` runs from `main` when the maintainer uses a Droid
tag. On issues it runs Factory Droid from the trusted checkout in the
`droid-tag` environment. On pull requests it sends the requested diff as text
to the same reviewer used for automatic reviews. A `fill` request drafts a
PR description in an advisory comment. The maintainer can apply it after
reviewing the text.

Both jobs check the original actor and the actor who reran the workflow.
Inline PR comments and submitted reviews use a signal with no secrets. The
main workflow checks the author, PR, and timestamp against the GitHub review
record before processing it. Conversation comments request the current PR
head when the job starts and the reviewer records that exact SHA. It does not
check out or execute the PR's code.
Both credential environments allow only `main`. A Droid request does not need
a second approval to use either environment. Queue refs match neither policy.
Keep repository-wide Actions secrets empty and exclude Proprio from inherited
organization secrets. The signal's token permissions do not restrict a
repository-wide secret. Verify both secret lists before switching the workflow.

## Local verification

Install the pinned package manager and workspace dependencies using the setup
instructions in [DEVELOPING.md](DEVELOPING.md). The ordinary local verification
entry point is `pnpm verify`. It selects affected Vitest files conservatively
and may report that broader verification is needed. Follow the verification
instructions in `AGENTS.md` and `doc/DEVELOPING.md` for the relevant change.
Use `--base <ref>` to override the locally recorded default branch.

The repository contains test-selection, test-duration, CI profiling, sharding,
and incremental verification utilities. Their presence does not mean the
tracked workflows currently run a full source/test matrix. Changes that add
or restore broader CI must update this page from the workflow definitions and
identify the checks actually required on `main`.

## Release registry tests

Run `pnpm test:release-registry` for the package, registry, and release tooling
owned by this checkout. The suite uses test archives and does not require an
external workflow checkout. Proprio's source distribution has no configured
preview or cloud-migrator publisher. The standalone tests cover local packaging
and validation, plus the error returned by unconfigured distribution commands.

The suite also retains wiring assertions for workflows and deployment policy
stored outside this repository. To check them, set `PROPRIO_RELEASE_WORKFLOW_ROOT`
to the root of the owning checkout before running the same command. Without that
path, the test output lists those assertions as skipped. With a path, missing
workflow or policy inputs fail the relevant assertion.

Run `pnpm test:scale-ramp` for the separate capacity-test harness. Its hosted
target fixtures require the deployment's test-host policy.

## Security configuration status

Workflow YAML and repository security settings are separate controls.
Dependabot configuration is tracked in `.github/dependabot.yml`.

At the 2026-11-22 settings check, secret scanning, push protection, and
Dependabot security updates were enabled. CodeQL default setup was configured
for weekly remote analysis, with Actions, C/C++, Go, JavaScript/TypeScript,
Python, and Rust selected. Completed PR analyses confirmed that scanning ran.

The `main` ruleset required the `smoke` check and zero approvals. It did not
require Code Owner approval. `.github/CODEOWNERS` names `@magnus919` as the sole
owner for `.github/**`. Ownership does not add an approval requirement by itself.

Repository settings can change independently of this checkout. Verify them
before relying on this dated snapshot. Optional automated review follows
[CONTRIBUTING.md](../CONTRIBUTING.md); a service outage is not a passing review.
