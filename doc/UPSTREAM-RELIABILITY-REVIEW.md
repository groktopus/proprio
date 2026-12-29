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

Maintain one inventory record for every returned or linked source, keyed by
source kind (`issue` or `pull_request`) and ID. Record its exact UTC
`updatedAt`, or `unknown` if it was not saved; the last lookup date, method,
and result; evidence status; review status; lead disposition; and next action.
A result-list entry or metadata-only lookup is not a completed disposition.
Keep `review_status=open` until source evidence is checked and a disposition
is recorded. An explicit sampling decision sets `review_status=sampled` and
marks the parent window `sampled`, not complete. Record the exact source kind,
ID, and query window sampled; that decision does not become a reusable
deduplication record for later windows.

Use an item-by-ID lookup for every source whose timestamp is unknown or
changed, or whose evidence or disposition is incomplete. Do this independently
of the moving `updated:` search, so an older item does not disappear from
follow-up when its last update predates the next date window. For an upstream
issue, use `gh api repos/paperclipai/paperclip/issues/<number>`; for a pull
request, use `gh api repos/paperclipai/paperclip/pulls/<number>`. Retrieve and
review the source evidence, then record the new timestamp and result. Skip a
source only when its current `updatedAt` is known, matches the stored value,
and its evidence review has a completed disposition. A metadata-only or
`read-unavailable` item remains open even if a provisional lead disposition
was recorded. If a point lookup or content read fails, retain the item as open
and queue another item-by-ID retry; only an explicit sampling decision can
drop it.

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

### Hard pass budget and checkpoints

Each pass has a hard budget of 24 upstream request units: at most 12 for new
activity and at most 12 for open backlog. One unit is one upstream search-page
request (including discovery queries), cursor-page request, or item-by-ID
metadata/content read attempt. Count each separate request and retry again.
Item reads for results discovered by a new search use the new-activity budget.
Do not transfer unused units between buckets.

Spend the new-activity bucket in the listed query-family order, then in
returned-ID order, including the source reads needed to disposition those
items. Spend the backlog bucket first on open item inventory rows with unknown
timestamps, incomplete evidence, or no completed disposition, in saved
inventory order, using item-by-ID lookup. Then resume historical query windows,
child subwindows, and cursors in their saved order. Every root/subwindow
first-page request and every cursor-page request consumes a unit; do not widen
a window or start another subwindow request after its bucket is exhausted.

At the start of a pass, number the remaining operations in an ordered
checkpoint ledger. Each checkpoint records its bucket, exact fixed query and
date window plus cursor, or source kind and ID, units spent, latest attempt
date/result, and exact next action. Save the next uncompleted operation when a
bucket is exhausted. The next pass resumes that checkpoint before starting a
new window in that bucket. If the fresh window remains open when its budget is
exhausted, keep its original end date and do not advance the last review date.
Advance that date only after the fresh window is complete or explicitly
sampled. Do not advance the coverage cutoff past any open query window or
incomplete item.

Keep a parent window open until every child subwindow is complete. A subwindow
is complete only when all returned IDs have an evidence status and completed
disposition (or an explicit sampling decision), and `hasNextPage` is false.
Metadata-only and `read-unavailable` items are incomplete. Do not move a cursor
or coverage cutoff past unreviewed results. If no cursor was saved, or a cursor
no longer works, rerun the exact query from the first page and skip only IDs
whose known current `updatedAt` matches the inventory and whose evidence has a
completed disposition. Do not replace an open backlog window with a newer
window. Keep the original window open until its results are exhausted or
explicitly sampled.

If a source or metadata read fails, record its URL, UTC attempt date, method,
status or error, query window, and retry owner/date in the source's inventory
row. Keep the source and its page in backlog with evidence status
`read-unavailable`. Retry with an item-by-ID lookup before closing the page;
do not wait for the source to reappear in a later `updated:` search. If the
retry also fails, retain `read-unavailable`; it is not a reviewed result and
does not advance the coverage cutoff. Keep this evidence status separate from
the lead disposition. A window may close with an unavailable result only after
an explicit sampling decision says that result is dropped.

For sampling, record the exact source kind and ID of each dropped result, its
query window, and why it is sampled out. Mark that window `sampled`, not fully
covered. A sampling decision closes only the item in that exact window; it
does not create a reusable skip for a later window. Advancing the coverage
cutoff after sampling means those results will not be reviewed later unless
they appear in a new window.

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

## First-pass inventory: reviewed 2026-12-28; query window 2026-09-29 through 2026-12-28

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

| Source kind | Set | Exact query | Matches; returned IDs (limit 10) |
| --- | --- | --- | --- |
| `issue` | Wake | `repo:paperclipai/paperclip is:issue updated:2026-09-29..2026-12-28 wake in:title sort:updated-desc` | 210; #18315, #10195, #8617, #27511, #27497, #27481, #27439, #16882, #7784, #27346 |
| `issue` | Stop | `repo:paperclipai/paperclip is:issue updated:2026-09-29..2026-12-28 stop in:title sort:updated-desc` | 102; #20801, #27584, #27582, #27478, #27474, #24192, #27189, #24458, #21728, #17704 |
| `issue` | Restart | `repo:paperclipai/paperclip is:issue updated:2026-09-29..2026-12-28 restart in:title sort:updated-desc` | 59; #27558, #27478, #27367, #27246, #27216, #14656, #24458, #20951, #26941, #14335 |
| `pull_request` | Wake | `repo:paperclipai/paperclip is:pr updated:2026-09-29..2026-12-28 wake in:title sort:updated-desc` | 438; #26378, #22273, #26820, #27625, #15019, #10199, #9766, #9721, #10051, #10278 |
| `pull_request` | Stop | `repo:paperclipai/paperclip is:pr updated:2026-09-29..2026-12-28 stop in:title sort:updated-desc` | 534; #19907, #24542, #22508, #24598, #27658, #21459, #22978, #27574, #27572, #27571 |
| `pull_request` | Restart | `repo:paperclipai/paperclip is:pr updated:2026-09-29..2026-12-28 restart in:title sort:updated-desc` | 239; #21928, #26048, #19804, #21019, #26935, #27354, #26952, #24577, #26219, #24593 |

All six date-bounded queries remain open backlog. These returned-ID lists are
the first-page inventory, not a completed disposition list. The source kind is
shown for each set; every ID is an item keyed by that kind and ID. Although
the search responses included `updatedAt`, this record retained per-ID values
only for the five selected issues below. Treat the saved timestamp as
`unknown` for every other listed ID. The first 10 IDs in each row were checked
for metadata; the remaining results were not reviewed. Listing an ID or
checking its title/metadata does not complete its evidence review or
disposition. For every other first-page ID not expanded in the selected-issue
and failed-read rows below, the saved inventory values are:

- `last_lookup`: GraphQL search on 2026-12-28
- `updatedAt`: `unknown`
- `evidence_status`: `metadata-only`
- `review_status`: `open`
- `disposition`: `undispositioned`
- `next_action`: point lookup by the recorded source kind and ID

On the next pass, create or update one inventory row per unique source kind
and ID, preserving every query window in which it appeared. Record the known
timestamp or `unknown`, latest dated lookup result, evidence/review status,
disposition, and exact next action. Point-lookup every unknown, unavailable,
or otherwise incomplete item by source kind and ID independently of the new
date search. Rerun each exact historical query with the same root date window;
skip an item only when its current timestamp is known, unchanged, and its
evidence has a completed disposition. The original pass did not save GraphQL
pagination cursors or subwindow counts, so preserve each root query as open and
rebuild its ordered child-window/cursor checkpoints under the pass budget.
Keep each root open until every item and subwindow is complete or an explicit
sampling decision records which unsampled results are dropped. Search new
activity from 2026-12-28 through the current review date, inclusive, even
while this backlog remains. This one-day overlap is a new query window; it
does not replace item-by-ID retries or change the historical root window.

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

| Source kind / ID | State at review date | Created | `updatedAt` |
| --- | --- | --- | --- |
| `issue` / [#18315](https://github.com/paperclipai/paperclip/issues/18315) | open | 2026-10-30 14:17:27Z | 2026-12-28 10:19:36Z |
| `issue` / [#18679](https://github.com/paperclipai/paperclip/issues/18679) | open | 2026-11-02 21:44:37Z | 2026-11-17 11:05:08Z |
| `issue` / [#20801](https://github.com/paperclipai/paperclip/issues/20801) | open | 2026-11-11 11:08:36Z | 2026-12-28 17:17:51Z |
| `issue` / [#27478](https://github.com/paperclipai/paperclip/issues/27478) | open | 2026-12-27 20:03:17Z | 2026-12-27 20:03:17Z |
| `issue` / [#27481](https://github.com/paperclipai/paperclip/issues/27481) | open | 2026-12-27 20:27:59Z | 2026-12-27 20:27:59Z |

The filtered metadata reads succeeded for these selected issues. They do not
complete a source review. The content failures below have dated open retries;
the `updatedAt` values for #18679 and #27478 are older than the next
one-day-overlap search and must be retrieved directly by ID. #27481 is
metadata-only; its metadata lookup was recorded on 2026-12-28, but no
body-read attempt was recorded. It remains open for an item-by-ID source read.

| Source | Link | Query window | Failure record | Next action |
| --- | --- | --- | --- | --- |
| #18315 | [Upstream issue](https://github.com/paperclipai/paperclip/issues/18315) | Issues, wake; 2026-09-29..2026-12-28 | `FetchUrl` returned HTTP 400; attempt date 2026-12-28, exact time not retained. | `read-unavailable`; release maintainer point-looks up `issue #18315` and retries the source read by ID before candidate go/no-go. Keep open until read or explicitly sampled. |
| #18679 | [Upstream issue](https://github.com/paperclipai/paperclip/issues/18679) | Issues, wake; 2026-09-29..2026-12-28; also linked from #513 | `FetchUrl` returned HTTP 400; attempt date 2026-12-28, exact time not retained. | `read-unavailable`; release maintainer point-looks up `issue #18679` and retries the source read by ID before candidate go/no-go. Keep open until read or explicitly sampled. |
| #20801 | [Upstream issue](https://github.com/paperclipai/paperclip/issues/20801) | Issues, Stop; 2026-09-29..2026-12-28 | HTTP 400 reported in the independent review; attempt date 2026-12-28, exact time and method not retained. | `read-unavailable`; release maintainer point-looks up `issue #20801` and retries the source read by ID before candidate go/no-go. Keep open until read or explicitly sampled. |
| #27478 | [Upstream issue](https://github.com/paperclipai/paperclip/issues/27478) | Issues, Stop and restart; 2026-09-29..2026-12-28 | HTTP 400 reported in the independent review; attempt date 2026-12-28, exact time and method not retained. | `read-unavailable`; release maintainer point-looks up `issue #27478` and retries the source read by ID before candidate go/no-go. Keep open until read or explicitly sampled. |

| Area | Sources and evidence | Disposition |
| --- | --- | --- |
| Execution ownership and wake | Proprio [#513](https://github.com/groktopus/proprio/issues/513) links upstream [#18315](https://github.com/paperclipai/paperclip/issues/18315) and [#18679](https://github.com/paperclipai/paperclip/issues/18679), both open at the review date. #513 recorded source-path evidence at `e013f302d8b3ad7c0528883a28f15ce116ffb1e7` but explicitly said it was unconfirmed end to end. Proprio [#691](https://github.com/groktopus/proprio/pull/691) is merged at [81ff90f2c79beab55e52cd74c5ed99228c1bfeed](https://github.com/groktopus/proprio/commit/81ff90f2c79beab55e52cd74c5ed99228c1bfeed), an ancestor of the inspected SHA. Current source includes durable review-wake saving and current-stage checks in [`issues.ts`](https://github.com/groktopus/proprio/blob/6ffc50c27059076b136efd66fa39b6377fbc3b73/server/src/routes/issues.ts#L3067-L3118) and [`issue-review-wake.ts`](https://github.com/groktopus/proprio/blob/6ffc50c27059076b136efd66fa39b6377fbc3b73/server/src/modules/wake-queue/domain/issue-review-wake.ts). | `fixed-on-base` for the Proprio #513 symptom. This does not establish that the upstream issues are closed or fixed. The PR records focused local regression results; this pass did not rerun them or qualify a release. |
| Additional review-wake lead | Upstream [#27481](https://github.com/paperclipai/paperclip/issues/27481) appeared in the capped wake-issue results and was open at the review date. Only public metadata/title were checked; there was no Proprio source comparison. | Provisional `needs-base-recheck`; metadata-only inventory remains open for point lookup and source review. Not a release hold. |
| Stop/cancellation | Upstream [#20801](https://github.com/paperclipai/paperclip/issues/20801) appeared in the capped Stop-issue results and was open at the review date. The content read failed; no Proprio source comparison or focused check was made. | Provisional `needs-base-recheck`; `read-unavailable` inventory remains open for point lookup and retry. Not a release hold. |
| Restart/recovery | Upstream [#27478](https://github.com/paperclipai/paperclip/issues/27478) appeared in the capped Stop and restart issue results and was open at the review date. The content read failed; no Proprio source comparison or focused check was made. | Provisional `needs-base-recheck`; `read-unavailable` inventory remains open for point lookup and retry. Not a release hold. |

The `fixed-on-base` disposition in the #513 row applies only to the Proprio
symptom; it does not complete upstream inventory items #18315 or #18679. Both
remain `read-unavailable` and open for point lookup and retry.

### Resume example: older item and exhausted budget

The saved inventory for `issue #18679` has `updatedAt=2026-11-17` and a
source-read failure dated 2026-12-28. A later fresh query beginning
`updated:2026-12-28..2026-12-29` will not return it because its timestamp is
older. The backlog checkpoint still names `issue #18679`, so the next item
operation is a point lookup by ID, for example
`gh api repos/paperclipai/paperclip/issues/18679`; do not wait for a new date
search to surface it. If the 12-unit backlog budget is exhausted while
`issue #18679` is the next item, save its exact lookup/read as the next
checkpoint in order. Keep it `read-unavailable`, leave the window open, and do
not advance the coverage cutoff. The next pass resumes the saved checkpoints
in order within its new backlog budget.

This is first-pass discovery and metadata triage, not full review of all search
matches, an upstream code audit, or release qualification. The first pass did
not retrieve issue-page content or comments; the table above records each
failed read, its link and available date, and the required retry. The
first-page caps leave the other matches untriaged, and this pass did not retain
a complete request-unit ledger. Do not claim it met the 24-unit budget
retroactively. The next pass searches new
activity from 2026-12-28 through its review date, rechecks the carried leads,
retries all unknown, unavailable, or undispositioned inventory items by ID,
and resumes all six open query windows under the hard pass budget. The one-day
overlap does not replace these point lookups or the historical query windows.
The coverage cutoff stays unset until every result is reviewed or explicitly
sampled with the unsampled results recorded as dropped.
