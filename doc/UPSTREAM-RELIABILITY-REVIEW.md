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

Keep the `last review date` and `coverage cutoff` separate. The last review
date is the date of the most recent pass, even when it left search pages
unreviewed. The coverage cutoff is the latest date through which every
required query result was reviewed or an explicit sampling decision was
recorded. Do not describe a sampled interval as fully covered.

If a review window is missed, record the date gap and its exact queries as
backlog. Before the next candidate decision, run a fresh search from the last
review date, inclusive, and resume older backlog. A pass may advance the last
review date while backlog remains; it must not advance the coverage cutoff
past that backlog.

## Review method

Limit the pass to public Paperclip issues and pull requests about execution
ownership or wake delivery, Stop/cancellation, and restart/recovery in runtimes
Proprio still supports. Record the date window, search terms, source IDs and
URLs, reported upstream version/runtime when available, exact Proprio SHA,
evidence checked, disposition, and any Proprio issue or focused check.

Search the upstream issue and pull-request lists for new activity from the last
review date through the current review date, inclusive. Use UTC date
boundaries. This deliberately overlaps the previous scan's final day. Record
that exact date window; do not change an earlier pass's historical query.
Deduplicate by source kind and ID, then compare `updatedAt` with the last
recorded value. If the ID has no stored timestamp or its timestamp changed,
review it again and record the new value. Do not skip a repeated ID by ID
alone.

Then follow links between a report and its proposed or merged fix. Compare
candidate fixes with the exact Proprio source and existing regression evidence;
do not infer applicability from a title, report, or upstream merge alone.

Keep each pass bounded to at most 10 results per exact query. Record the fixed
date window, exact query, total match count, returned IDs, `hasNextPage`,
`endCursor`, and the next cursor. If a window has more than 10 matches, split
it at the midpoint into non-overlapping, day-aligned date subwindows. The
earlier subwindow ends the day before the later one starts. Split each
overflowing subwindow again until its result count fits in one page. Record
each exact subwindow and its result count in the backlog. If a one-day
subwindow still has more than 10 matches, use cursor pagination and record the
next cursor.

Keep a parent window open until every child subwindow is complete. A subwindow
is complete only when all returned IDs have been recorded and reviewed and
`hasNextPage` is false. Do not move a cursor or coverage cutoff past
unreviewed results. If no cursor was saved, or a cursor no longer works, rerun
the exact query from the first page and deduplicate IDs already recorded. Do
not replace an open backlog window with a newer window. Keep the original
window open until its results are exhausted or explicitly sampled.

If a source or metadata read fails, record its URL, UTC attempt date, method,
status or error, query window, and retry owner/date. Keep the source and its
page in backlog with evidence status `read-unavailable`. Retry before closing
the page. If the retry also fails, retain `read-unavailable`; it is not a
reviewed result and does not advance the coverage cutoff. Keep this evidence
status separate from the lead disposition. A window may close with an
unavailable result only after an explicit sampling decision says that result
is dropped.

For sampling, record that unsampled results are dropped and mark the window
`sampled`, not fully covered. Advancing the coverage cutoff after sampling
means those results will not be reviewed later unless they appear in a new
window.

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

## First bounded pass: reviewed 2026-12-28; query window 2026-09-29 through 2026-12-28

The last review date is 2026-12-28. No coverage cutoff is established because
the six date-bounded queries below were not exhausted and no sampling decision
was recorded. The inspected Core revision was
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

All six date-bounded queries remain open backlog. The first 10 IDs in each row
were checked for metadata; the remaining results were not reviewed. The
original pass did not save GraphQL pagination cursors or subwindow counts. On
the next pass, rerun each exact query with the same root date window, skip the
IDs already listed here, and split overflowing results into non-overlapping
date subwindows as described above. Record every subwindow, its query, count,
reviewed IDs, and cursor state. Keep each root query in backlog until every
subwindow is complete or a sampling decision records that the unsampled
results are dropped. Search new activity from 2026-12-28 through the current
review date, inclusive, even while this backlog remains. This one-day overlap
is a new query window; it does not change the historical root window above.
The first-pass IDs here have no per-ID `updatedAt` saved, so review each again
once in the overlap and record its timestamp before deduplicating later passes.

The reproducible seed split for each root query is
`2026-09-29..2026-11-12` and `2026-11-13..2026-12-28`. These inclusive
subwindows do not overlap and cover the full root date window. Apply the same
title term and `is:issue` or `is:pr` filter from the root query to each
subwindow. Record each new count; split any subwindow above 10 at its midpoint
until it fits one page, or paginate a one-day subwindow with a saved cursor.
Keep the historical root queries above unchanged. The next fresh query starts
at 2026-12-28, the last review date, to overlap that UTC day.

Minimal GitHub API metadata reads on 2026-12-28 used
`gh api repos/paperclipai/paperclip/issues/<number>` with the field filter
`{number,title,state,created_at,updated_at,closed_at,html_url}`. Metadata
lookups succeeded for the selected issues; no bodies or comments were included
in the output:

| Source | State at review date | Created | Updated |
| --- | --- | --- | --- |
| [#18315](https://github.com/paperclipai/paperclip/issues/18315) | open | 2026-10-30 14:17:27Z | 2026-12-28 10:19:36Z |
| [#18679](https://github.com/paperclipai/paperclip/issues/18679) | open | 2026-11-02 21:44:37Z | 2026-11-17 11:05:08Z |
| [#20801](https://github.com/paperclipai/paperclip/issues/20801) | open | 2026-11-11 11:08:36Z | 2026-12-28 17:17:51Z |
| [#27478](https://github.com/paperclipai/paperclip/issues/27478) | open | 2026-12-27 20:03:17Z | 2026-12-27 20:03:17Z |
| [#27481](https://github.com/paperclipai/paperclip/issues/27481) | open | 2026-12-27 20:27:59Z | 2026-12-27 20:27:59Z |

The filtered metadata reads succeeded for these selected issues. Separate
content reads failed for the sources below; those failures do not mean the
content or the matching query interval was reviewed:

| Source | Link | Query window | Failure record | Next action |
| --- | --- | --- | --- | --- |
| #18315 | [Upstream issue](https://github.com/paperclipai/paperclip/issues/18315) | Issues, wake; 2026-09-29..2026-12-28 | `FetchUrl` returned HTTP 400; recorded 2026-12-28, exact attempt time not retained. | Keep body evidence `read-unavailable`; release maintainer retries in the next pass, date not yet set, before candidate go/no-go. |
| #18679 | [Upstream issue](https://github.com/paperclipai/paperclip/issues/18679) | Issues, wake; 2026-09-29..2026-12-28 | `FetchUrl` returned HTTP 400; recorded 2026-12-28, exact attempt time not retained. | Keep body evidence `read-unavailable`; release maintainer retries in the next pass, date not yet set, before candidate go/no-go. |
| #20801 | [Upstream issue](https://github.com/paperclipai/paperclip/issues/20801) | Issues, Stop; 2026-09-29..2026-12-28 | HTTP 400 was reported in the independent review dated 2026-12-28; the attempt time was not retained. | Keep body evidence `read-unavailable`; release maintainer retries in the next pass, date not yet set, before candidate go/no-go. |
| #27478 | [Upstream issue](https://github.com/paperclipai/paperclip/issues/27478) | Issues, Stop and restart; 2026-09-29..2026-12-28 | HTTP 400 was reported in the independent review dated 2026-12-28; the attempt time was not retained. | Keep body evidence `read-unavailable`; release maintainer retries in the next pass, date not yet set, before candidate go/no-go. |

| Area | Sources and evidence | Disposition |
| --- | --- | --- |
| Execution ownership and wake | Proprio [#513](https://github.com/groktopus/proprio/issues/513) links upstream [#18315](https://github.com/paperclipai/paperclip/issues/18315) and [#18679](https://github.com/paperclipai/paperclip/issues/18679), both open at the review date. #513 recorded source-path evidence at `e013f302d8b3ad7c0528883a28f15ce116ffb1e7` but explicitly said it was unconfirmed end to end. Proprio [#691](https://github.com/groktopus/proprio/pull/691) is merged at [81ff90f2c79beab55e52cd74c5ed99228c1bfeed](https://github.com/groktopus/proprio/commit/81ff90f2c79beab55e52cd74c5ed99228c1bfeed), an ancestor of the inspected SHA. Current source includes durable review-wake saving and current-stage checks in [`issues.ts`](https://github.com/groktopus/proprio/blob/6ffc50c27059076b136efd66fa39b6377fbc3b73/server/src/routes/issues.ts#L3067-L3118) and [`issue-review-wake.ts`](https://github.com/groktopus/proprio/blob/6ffc50c27059076b136efd66fa39b6377fbc3b73/server/src/modules/wake-queue/domain/issue-review-wake.ts). | `fixed-on-base` for the Proprio #513 symptom. This does not establish that the upstream issues are closed or fixed. The PR records focused local regression results; this pass did not rerun them or qualify a release. |
| Additional review-wake lead | Upstream [#27481](https://github.com/paperclipai/paperclip/issues/27481) appeared in the capped wake-issue results and was open at the review date. Only public metadata/title were checked; there was no Proprio source comparison. | `needs-base-recheck`; unconfirmed on Proprio and not a release hold. |
| Stop/cancellation | Upstream [#20801](https://github.com/paperclipai/paperclip/issues/20801) appeared in the capped Stop-issue results and was open at the review date. No Proprio source comparison or focused check was made. | `needs-base-recheck`; unconfirmed on Proprio and not a release hold. |
| Restart/recovery | Upstream [#27478](https://github.com/paperclipai/paperclip/issues/27478) appeared in the capped Stop and restart issue results and was open at the review date. No Proprio source comparison or focused check was made. | `needs-base-recheck`; unconfirmed on Proprio and not a release hold. |

This is bounded discovery and metadata triage, not full review of all search
matches, an upstream code audit, or release qualification. The first pass did
not retrieve issue-page content or comments; the table above records each
failed read, its link and available date, and the required retry. The
first-page caps leave the other matches untriaged. The next pass searches new
activity from 2026-12-28 through its review date, rechecks the carried leads,
retries the listed content reads, and resumes all six open query windows. The
one-day overlap is deduplicated by source kind, ID, and `updatedAt`; it does
not change the historical query window. The coverage cutoff stays unset until
each window is exhausted or explicitly marked sampled with its unsampled
results recorded as dropped.
