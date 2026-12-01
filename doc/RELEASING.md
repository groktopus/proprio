# Proprio source releases

Proprio publishes Linux source prereleases on GitHub. The source sequence uses
`v0.0.x` tags. The release provides GitHub source archives and a feature catalog.
Any supported installable artifact has its own qualification and provenance.

## Select and verify the candidate

The release maintainer selects an exact merged `main` commit and the preceding
published source tag. Fetch both before using a clean, detached checkout.
Install workspace dependencies with the frozen lockfile. Keep generated notes
outside the checkout.

Dispatch [Linux source qualification](https://github.com/groktopus/proprio/actions/workflows/linux-source-qualification.yml)
on `main`, with `test_head` set to the full candidate SHA and `base_sha` set
to the full preceding tag SHA. Record the run attempt and retain the
`durable-work-acceptance` artifact. The verifier requires a completed passing
run for those exact revisions. Publication requires that evidence even for a
docs-only diff.

For a Linux image paired with this source release, dispatch the image
qualification workflow from `main` after selecting the candidate and record
the workflow run's exact `head_sha`, candidate digest, run ID, and attempt.
If another commit reaches `main` before promotion, do not dispatch from the
source tag or silently substitute the new tip: publish the source release at
the recorded candidate SHA and pass that SHA and the retained qualification
evidence to the image promotion dispatch.

Review the [release checklist](RELEASE-CHECKLIST.md) with the CI and Linux
deployment owners. Record the exact candidate and predecessor SHAs, passing
run and artifact links, verified architecture and database topology, and
known gaps in `releases/v0.0.x-qualification.md`. Link the record from the
[release index](../releases/README.md). For upgrade qualification, record the
retained-record and rollback results, recovery time, and observed data loss.
Identify which results use synthetic tasks and which cover provider-backed runs.

## Draft and review release notes

Use the [release notes skill](../.agents/skills/release-changelog/SKILL.md).
Collect Git evidence for the exact candidate and preceding published source tag:

```sh
node scripts/release-notes-evidence.mjs --source "$candidate" --previous "$previous_tag"
```

The helper lists the resolved SHAs, the candidate-only commits, and the net
changed paths. Inspect the diff between the two commits for what ships.

Write the public Markdown outside the source checkout. Lead with required
upgrade actions or the most relevant change for operators. State the scope of
the prerelease and link the installation guide and qualification record. Give
the reviewer the two SHAs, evidence for material claims, and any open
questions. Resolve upgrade and compatibility questions before publication.
Recheck the notes when the candidate or release metadata changes.

Use the reviewed Markdown for the preview, the GitHub Release body, and
announcement drafts.

## Preview and publish

Use a GitHub remote for `groktopus/proprio` and a maintainer login with
permission to create a tag and release:

```sh
./scripts/create-github-release.sh 0.0.3 --previous-tag v0.0.2 \
  --notes-file /tmp/proprio-v0.0.3.md --dry-run
```

The dry run checks the remote, candidate, previous tag, and retained Linux
evidence. It generates the catalog from the pristine candidate. Missing,
skipped, failed, expired, or mismatched evidence blocks the command.

When the checklist and release authorization are satisfied, run the same
command without `--dry-run`. The script verifies before creating the tag.
It checks the remote tag again before publishing the GitHub prerelease and
attaches `feature-catalog.json`. Confirm the published release, asset, and
tag SHA on GitHub and record their links with the qualification attempt.

If publication stops after the tag is created, retry from the same clean
candidate with the same notes and arguments. The script reuses the matching
remote tag and can finish a draft. Investigate a mismatched tag or an
unexpected existing release before retrying.

For a failed upgrade, follow the rehearsed restore or roll-forward path. A
managed payload rollback does not reverse database migrations. Preserve the
pre-upgrade database backup, keys, and old revision until state retention and
task execution are verified.
