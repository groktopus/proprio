# Upstream reliability review

This review is release-time lead intake for supported self-hosted runtimes. An
upstream report is not proof of a Proprio defect, a release blocker, or a
candidate to import. The existing Proprio-specific review guidance remains in
[UPSTREAM-TRIAGE.md](../UPSTREAM-TRIAGE.md).

## Owner and cadence

The release maintainer owns the review and its record. The Runner/runtime
maintainer supplies a source comparison when a lead matches a supported path.
Run one bounded pass for every self-hosted recovery qualification, before the
release maintainer records candidate go/no-go. This is part of the existing
release process, not a scheduled job.

If a review window is missed, record the gap and, before the next candidate
decision, catch up from the last recorded cutoff through the current review
date. Include changed or newly discovered source IDs, do not backdate the pass,
and do not describe an unreviewed interval as clear.

## Review method

Limit the pass to public Paperclip issues and pull requests about execution
ownership or wake delivery, Stop/cancellation, and restart/recovery in runtimes
Proprio still supports. Record the date window, search terms, source IDs and
URLs, reported upstream version/runtime when available, exact Proprio SHA,
evidence checked, disposition, and any Proprio issue or focused check.

Search the upstream issue and pull-request lists from the previous cutoff,
then follow links between a report and its proposed or merged fix. Compare
candidate fixes with the exact Proprio source and existing regression evidence;
do not infer applicability from a title, report, or upstream merge alone.

Deduplicate by symptom and affected execution path. Keep all upstream links on
one Proprio lead when they describe the same demonstrated cause. Keep records
separate when the mechanism differs, even if the visible symptom is similar.
Search existing Proprio issues before opening anything; do not copy reporter
identities, private deployment details, logs, or reproduction recipes.

## Dispositions and release decision

Use one disposition per lead:

| Disposition | Meaning |
| --- | --- |
| `fixed-on-base` | The applicable fix is already present at the inspected Proprio SHA. |
| `unsupported-environment` | The reported runtime or topology is outside the supported Proprio scope. |
| `unconfirmed` | The report is not yet supported by evidence on the inspected Proprio revision. |
| `needs-base-recheck` | The report is tied to another or unclear upstream version, or the source comparison is incomplete. |
| `verified-on-proprio` | A safe regression check confirms the behavior on the inspected Proprio revision. Link the test and one owning issue or check. |
| `duplicate-of` | The symptom and affected path are already tracked; link the canonical Proprio record. |
| `feature-defer` | The lead is a feature request rather than a supported-path reliability failure. |
| `private-security-review` | The lead may be security-sensitive; use the private process below. |

The lead record does not decide release readiness. Only the release maintainer
can hold or approve a candidate, using evidence for that exact candidate and
the existing gates in [RELEASE-CHECKLIST.md](RELEASE-CHECKLIST.md). A public
upstream report or a `needs-base-recheck` disposition is not by itself a hold.
When a behavior is verified on Proprio, link one owning issue or focused check,
its owner, and the candidate SHA before considering a release impact.

## Suspected security issues

Stop public discussion and do not publish technical details. Use the
[private vulnerability report form](https://github.com/groktopus/proprio/security/advisories/new)
described in [SECURITY.md](../SECURITY.md). Keep only a non-sensitive
`private-security-review` marker and restricted record reference in release
triage. SECURITY.md asks reporters to include the source SHA and says
maintainers aim to acknowledge within seven calendar days.

## First bounded pass: updated 2026-09-29 through 2026-12-28

The disposition cutoff is 2026-12-28, against exact Core revision
[`6ffc50c27059076b136efd66fa39b6377fbc3b73`](https://github.com/groktopus/proprio/commit/6ffc50c27059076b136efd66fa39b6377fbc3b73),
the fetched `origin/main` head. The date range is the upstream
`updated:` qualifier, not a claim that every report was created in this range.

Initial public-index discovery used these three searches, each capped at 10
results and without a date qualifier. They are retained as discovery queries,
not as evidence of chronological coverage:

- `site:github.com/paperclipai/paperclip/issues execution wake reviewer recovery Paperclip issue`
- `site:github.com/paperclipai/paperclip/issues stop cancellation stuck execution Paperclip issue`
- `site:github.com/paperclipai/paperclip/issues restart recovery agent run Paperclip issue`

The date-bounded audit used GitHub GraphQL Search through `gh api`. For each
string below, the request was `search(query: "<exact query>", type: ISSUE,
first: 10)`, reading `issueCount` and only `number`, `title`, `state`,
`createdAt`, `updatedAt`, and `url` from each result. Each query matched titles
only and sorted by most recently updated. The counts are the total number of
matches; the IDs are the returned first page. Counts above 10 mean the search
page was intentionally truncated.

| Set | Exact query | Matches; returned IDs (limit 10) |
| --- | --- | --- |
| Issues, wake | `repo:paperclipai/paperclip is:issue updated:2026-09-29..2026-12-28 wake in:title sort:updated-desc` | 210; #18315, #10195, #8617, #27511, #27497, #27481, #27439, #16882, #7784, #27346 |
| Issues, Stop | `repo:paperclipai/paperclip is:issue updated:2026-09-29..2026-12-28 stop in:title sort:updated-desc` | 102; #20801, #27584, #27582, #27478, #27474, #24192, #27189, #24458, #21728, #17704 |
| Issues, restart | `repo:paperclipai/paperclip is:issue updated:2026-09-29..2026-12-28 restart in:title sort:updated-desc` | 59; #27558, #27478, #27367, #27246, #27216, #14656, #24458, #20951, #26941, #14335 |
| PRs, wake | `repo:paperclipai/paperclip is:pr updated:2026-09-29..2026-12-28 wake in:title sort:updated-desc` | 438; #26378, #22273, #26820, #27625, #15019, #10199, #9766, #9721, #10051, #10278 |
| PRs, Stop | `repo:paperclipai/paperclip is:pr updated:2026-09-29..2026-12-28 stop in:title sort:updated-desc` | 534; #19907, #24542, #22508, #24598, #27658, #21459, #22978, #27574, #27572, #27571 |
| PRs, restart | `repo:paperclipai/paperclip is:pr updated:2026-09-29..2026-12-28 restart in:title sort:updated-desc` | 239; #21928, #26048, #19804, #21019, #26935, #27354, #26952, #24577, #26219, #24593 |

Minimal GitHub API metadata reads on 2026-12-28 used
`gh api repos/paperclipai/paperclip/issues/<number>` with the field filter
`{number,title,state,created_at,updated_at,closed_at,html_url}`. Metadata
lookups succeeded for the selected issues; no bodies or comments were included
in the output:

| Source | State at cutoff | Created | Updated |
| --- | --- | --- | --- |
| [#18315](https://github.com/paperclipai/paperclip/issues/18315) | open | 2026-10-30 14:17:27Z | 2026-12-28 10:19:36Z |
| [#18679](https://github.com/paperclipai/paperclip/issues/18679) | open | 2026-11-02 21:44:37Z | 2026-11-17 11:05:08Z |
| [#20801](https://github.com/paperclipai/paperclip/issues/20801) | open | 2026-11-11 11:08:36Z | 2026-12-28 17:17:51Z |
| [#27478](https://github.com/paperclipai/paperclip/issues/27478) | open | 2026-12-27 20:03:17Z | 2026-12-27 20:03:17Z |
| [#27481](https://github.com/paperclipai/paperclip/issues/27481) | open | 2026-12-27 20:27:59Z | 2026-12-27 20:27:59Z |

| Area | Sources and evidence | Disposition |
| --- | --- | --- |
| Execution ownership and wake | Proprio [#513](https://github.com/groktopus/proprio/issues/513) links upstream [#18315](https://github.com/paperclipai/paperclip/issues/18315) and [#18679](https://github.com/paperclipai/paperclip/issues/18679), both open at the cutoff. #513 recorded source-path evidence at `e013f302d8b3ad7c0528883a28f15ce116ffb1e7` but explicitly said it was unconfirmed end to end. Proprio [#691](https://github.com/groktopus/proprio/pull/691) is merged at [81ff90f2c79beab55e52cd74c5ed99228c1bfeed](https://github.com/groktopus/proprio/commit/81ff90f2c79beab55e52cd74c5ed99228c1bfeed), an ancestor of the inspected SHA. Current source includes durable review-wake saving and current-stage checks in [`issues.ts`](https://github.com/groktopus/proprio/blob/6ffc50c27059076b136efd66fa39b6377fbc3b73/server/src/routes/issues.ts#L3067-L3118) and [`issue-review-wake.ts`](https://github.com/groktopus/proprio/blob/6ffc50c27059076b136efd66fa39b6377fbc3b73/server/src/modules/wake-queue/domain/issue-review-wake.ts). | `fixed-on-base` for the Proprio #513 symptom. This does not establish that the upstream issues are closed or fixed. The PR records focused local regression results; this pass did not rerun them or qualify a release. |
| Additional review-wake lead | Upstream [#27481](https://github.com/paperclipai/paperclip/issues/27481) appeared in the capped wake-issue results and was open at the cutoff. Only public metadata/title were checked; there was no Proprio source comparison. | `needs-base-recheck`; unconfirmed on Proprio and not a release hold. |
| Stop/cancellation | Upstream [#20801](https://github.com/paperclipai/paperclip/issues/20801) appeared in the capped Stop-issue results and was open at the cutoff. No Proprio source comparison or focused check was made. | `needs-base-recheck`; unconfirmed on Proprio and not a release hold. |
| Restart/recovery | Upstream [#27478](https://github.com/paperclipai/paperclip/issues/27478) appeared in the capped Stop and restart issue results and was open at the cutoff. No Proprio source comparison or focused check was made. | `needs-base-recheck`; unconfirmed on Proprio and not a release hold. |

This is bounded discovery and metadata triage, not full review of all search
matches, an upstream code audit, or release qualification. The initial
`FetchUrl` attempts for #18315 and #18679 returned HTTP 400; the independent
review also reported HTTP 400 for #20801 and #27478. GitHub API metadata reads
later succeeded without displaying bodies or comments. Direct issue-page
content was not fetched, and the first-page caps leave the other matches
untriaged. The next pass starts after 2026-12-28, rechecks the carried leads
and searches changed/new source IDs.
