# Upstream reliability review

This review is release-time lead intake for supported self-hosted runtimes. An
upstream report is not proof of a Proprio defect, a release blocker, or a
candidate to import. The existing Proprio-specific review guidance remains in
[UPSTREAM-TRIAGE.md](../UPSTREAM-TRIAGE.md).

## Privacy exception

When a source or linked report may be security-sensitive, stop public
discussion and use the private disclosure route described under
**Suspected security issues**. Keep its source identifier, URL, title,
technical details, and evidence only in the restricted disclosure record. Do
not add them to this shared/public record, its query-result lists, inventory,
backlog, or retry history. If this shared/public record needs an audit marker,
use only a non-identifying `private-security-review` marker. This exception
overrides all source-link, inventory, evidence, retry, and historical-record
requirements. If a source is recognized as security-sensitive after it was
recorded, stop further publication and contact the project maintainers through
the private disclosure route to coordinate removal or redaction of its
identifiers, URL, title, details, and evidence from the current shared/public
record, replacing them only with the non-identifying marker if needed. Editing
the visible record does not remove prior Git revisions, diffs, mirrors, or
cached copies. Do not rewrite Git history or purge caches as part of this
review; follow the disclosure maintainers' guidance for broader remediation
and do not claim full redaction unless they confirm it. Continue the bounded
pass without adding a public row for the source.

## Owner and cadence

The release maintainer owns the review and its record. The Runner/runtime
maintainer supplies a source comparison when a lead matches a supported path.
Run one bounded pass for every self-hosted recovery qualification, before the
release maintainer records candidate go/no-go. This is part of the existing
release process, not a scheduled job.

Record the `last review date` as the date of the most recent bounded pass.
Each pass observes only its exact queries and returned IDs. A capped `updated:`
search is not a complete history and never establishes that all results in its
date range were reviewed. Report the exact query/date buckets, source revisions
checked, and any overflow left `unreviewed` or explicitly `sampled`; do not
claim full coverage of a date range from a capped search.

If a review window is missed, record the date gap and its exact query families.
Before the next candidate decision, run a fresh bounded search from the last
review date, inclusive, through the current review date, then process known
unresolved source IDs from a separate backlog. An unavailable source never
blocks the fresh search. Keep each query/date record unchanged; a later search
is a new observation, not a continuation of an older result page.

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
source kind (`issue` or `pull_request`) and ID. Record
`latest_observed_updatedAt` from search or metadata and
`evidence_reviewed_updatedAt` only after evidence at that revision is checked
as separate exact UTC values or `unknown`. Also record the last lookup date,
method, result, evidence status, review status, lead disposition, and next
action. A result-list entry or metadata-only lookup is not a completion
receipt.
`evidence_reviewed_updatedAt` is the only completion receipt: a changed or
unknown observed revision remains eligible for the backlog even when an
earlier revision has a completed disposition. Sampling is intentionally not
review: a known `sampled_updatedAt` suppresses retries until that revision
changes; an unknown sample suppresses retries only for that pass.
For each disposition supported by a Proprio source comparison or regression
check, also record `disposition_proprio_sha`. This identifies the exact
candidate revision supporting the local conclusion; it is separate from the
upstream evidence completion receipt.

Queue an item-by-ID lookup for each source whose latest observed revision is
unknown or differs from its evidence-reviewed revision, or whose evidence or
disposition is incomplete. Process these in saved inventory order up to the
per-pass backlog budget; carry unattempted IDs forward. Do this independently
of the fresh `updated:` searches, so an older item does not disappear from
follow-up when its last update predates the next date window. For an upstream
issue, use `gh api repos/paperclipai/paperclip/issues/<number>`; for a pull
request, use `gh api repos/paperclipai/paperclip/pulls/<number>`. Prefer one
item-by-ID response that supplies both the reviewed content and its `updated_at`;
record `evidence_reviewed_updatedAt` from that response. If content and revision
metadata are separate and their match cannot be established, leave the item
open with evidence incomplete and its evidence-reviewed revision `unknown`.
A metadata-only or `read-unavailable` item remains open unless explicitly
sampled, even if a provisional lead disposition was recorded. If a point lookup
or content read fails, retain the item as open and queue another item-by-ID
retry; it does not hold the fresh search open and cannot support `fixed-on-base`.

A Proprio-local disposition is candidate-specific. Before relying on one for a
candidate decision, require `disposition_proprio_sha` to match the candidate
SHA. Otherwise, treat the old disposition as historical and recheck only that
lead locally, recording the new SHA and result before relying on it. Unchanged
upstream evidence remains reusable; a candidate SHA change alone does not
enqueue or require rereading the entire upstream backlog. These local
candidate rechecks do not consume the 24-unit upstream request budget.

Then follow links between a report and its proposed or merged fix. Compare
candidate fixes with the exact Proprio source and existing regression evidence;
do not infer applicability from a title, report, or upstream merge alone.

### Bounded searches and hard pass budget

Treat each exact query/date bucket as one bounded observation. Limit each
search to 10 returned IDs. Record the fixed UTC date range, exact query, total
match count, returned IDs, returned `updatedAt` values when available, and
whether the response indicates more results. Search results sorted by
`updatedAt` can change membership or order between requests. Never save or
resume a cursor across passes, and do not infer complete coverage from a
returned page, `hasNextPage`, or an empty later page. Do not recursively split
or paginate an over-cap query to exhaust upstream history.

When the match count exceeds the returned IDs, mark the unreturned portion
`unreviewed`. If the release maintainer chooses a sample, record the sample
rule, the IDs actually inspected, and mark that query bucket `sampled`. In
either case, do not say the unreturned results were reviewed or that the date
range is fully covered. Keep each observation unchanged; a rerun is a new
observation of the same query/date bucket. Deduplicate source evidence by
source kind, ID, and `updatedAt` revision. A revision is reusable only when
`latest_observed_updatedAt` matches `evidence_reviewed_updatedAt`; a changed
or unknown observed revision is backlog-eligible.

Each pass has a hard budget of 24 upstream request units: at most 12 for fresh
activity and at most 12 for the open per-ID backlog. One unit is one search
request or one item-by-ID metadata/content read attempt; count each separate
request and retry. Do not transfer unused units between buckets.

Use the fresh-activity bucket first for one first-page request for each of the
six source-kind/topic query families (issue and pull request searches for
wake, stop, and restart), in that order. Use at most the remaining six units
for eligible ID reads of sources returned by those searches, in returned-ID
order.
Record a failed search and continue with the remaining query families. A
failed source read becomes an open per-ID backlog item and does not prevent
fresh searches from running.

Before spending an ID-read unit in either bucket, apply the completion and
sampling rule above. Record each fresh search observation even when that rule
skips an ID read.

Use the backlog bucket only for item-by-ID retries eligible under the
completion and sampling rule above. Initialize both counters at zero at pass
start; count each search, item read, and retry against its bucket as it happens.
Run the fresh searches first, then reconcile the saved ordered backlog with
their results. Resume at the first still-eligible entry in that saved order,
skipping entries made complete or sampled by fresh reads; do not restart or
drop later entries when the saved next ID is no longer eligible. After each
item attempt, move any still-eligible failed or incomplete item behind IDs not
yet attempted. Append newly eligible revisions at the tail. At pass end, save
actual units used in each bucket and the next still-eligible backlog source
kind and ID, or `none`. Search failures and source-read failures remain
separate records; neither is evidence that a lead is `fixed-on-base`.

For a failed source or metadata read, record its URL, UTC attempt date, method,
status or error, and retry owner/date in the source's inventory row. Keep the
item open with evidence status `read-unavailable`, separate from its lead
disposition. A failed lookup does not hold a query bucket open. For source-level
sampling, record the exact source kind and ID, query bucket, sample reason,
`sampled_updatedAt` or `unknown`, and pass; set `review_status=sampled` for
that item.

Deduplicate by symptom and affected execution path. Keep all upstream links on
one Proprio lead when they describe the same demonstrated cause. Keep records
separate when the mechanism differs, even if the visible symptom is similar.
Search existing Proprio issues before opening anything; do not copy reporter
identities, private deployment details, logs, or reproduction recipes.

## Dispositions and release decision

Use one disposition per lead:

| Disposition | Meaning |
| --- | --- |
| `fixed-on-base` | The applicable fix is present at the exact `disposition_proprio_sha`. |
| `unsupported-environment` | The reported runtime or topology is outside the supported Proprio scope. |
| `unconfirmed` | The report is not yet supported by evidence on the exact `disposition_proprio_sha`. |
| `needs-base-recheck` | The report is tied to another or unclear upstream version, or the source comparison is incomplete. |
| `verified-on-proprio` | A safe regression check confirms the behavior at the exact `disposition_proprio_sha`. Link the test and one owning issue or check. |
| `duplicate-of` | The symptom and affected path are already tracked; link the canonical Proprio record. |
| `feature-defer` | The lead is a feature request rather than a supported-path reliability failure. |
| `private-security-review` | The lead may be security-sensitive; use the private process below. |

The lead record does not decide release readiness. Only the release maintainer
can hold or approve a candidate, using evidence for that exact candidate and
the existing gates in [RELEASE-CHECKLIST.md](RELEASE-CHECKLIST.md). A public
upstream report or a `needs-base-recheck` disposition is not by itself a hold.
When a behavior is verified on Proprio, link one owning issue or focused check,
its owner, and the candidate SHA before considering a release impact. A
metadata-only or `read-unavailable` upstream source cannot support
`fixed-on-base`; that disposition requires source-path evidence at the exact
inspected Proprio SHA.

## Suspected security issues

Stop public discussion and do not publish technical details. Use the
[private vulnerability report form](https://github.com/groktopus/proprio/security/advisories/new)
described in [SECURITY.md](../SECURITY.md). Keep source identity, details, and
evidence only in the restricted disclosure record. Do not put a source ID, URL,
title, or restricted-record identifier in shared/public release triage; if a
marker is needed, use only non-identifying `private-security-review`.
SECURITY.md asks reporters to include the source SHA and says maintainers aim
to acknowledge within seven calendar days.

## First-pass inventory: reviewed 2026-12-28; query window 2026-09-29 through 2026-12-28

The last review date is 2026-12-28. The six date-bounded queries below are
bounded first-page observations; their counts exceed the 10-result cap, so
their unreturned results are `unreviewed`. This record makes no claim of
complete chronological coverage. The inspected Core revision was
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

The six date-bounded queries are first-page observations, not an exhaustive
backlog to resume with cursors. All six counts exceed the 10-result cap, so
each query's unreturned remainder is `unreviewed`. The source kind is shown
for each set; every returned ID is an item keyed by that kind and ID. Although
the search responses included `updatedAt`, this record retained per-ID values
only for the five selected issues below. Treat both
`latest_observed_updatedAt` and `evidence_reviewed_updatedAt` as `unknown` for
every other returned ID. The first 10 IDs in each row were checked for
metadata; the unreturned results were not reviewed. Listing an ID or checking
its title/metadata does not complete its evidence review or disposition. For
every other returned ID not expanded in the selected-issue and failed-read
rows below, the saved inventory values are:

- `last_lookup`: GraphQL search on 2026-12-28
- `latest_observed_updatedAt`: `unknown`
- `evidence_reviewed_updatedAt`: `unknown`
- `evidence_status`: `metadata-only`
- `review_status`: `open`
- `disposition`: `undispositioned`
- `next_action`: point lookup by the recorded source kind and ID

On the next pass, create or update one inventory row per unique source kind
and ID, preserving the query/date buckets in which it appeared. Record both
revisions, latest dated lookup result, evidence/review status, disposition,
and exact next action. Queue IDs under the completion and sampling rule above,
separate from the fresh date searches. Process queued IDs in saved order under
the 12-unit backlog cap and carry unattempted items forward. The original pass
did not save a complete request-unit ledger; do not reconstruct one or claim
it met the new budget retroactively.

Keep the six historical root queries and their exact date range above
unchanged. A new fresh pass runs the six query families from 2026-12-28, the
last review date, through its current review date, inclusive. If a later pass
repeats a historical query/date bucket, rerun it from the first page and append
the returned IDs and revisions as a new observation; never resume a saved
cursor or replace the earlier record.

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

The timestamps in this table are `latest_observed_updatedAt`; all five
`evidence_reviewed_updatedAt` values remain `unknown` because the source bodies
were not reviewed. The filtered metadata reads succeeded for these selected
issues but do not complete a source review. The content failures below have
dated open retries;
the `updatedAt` values for #18679 and #27478 are older than the next
one-day-overlap search and must be retrieved directly by ID. #27481 is
metadata-only; its metadata lookup was recorded on 2026-12-28, but no
body-read attempt was recorded. It remains open for an item-by-ID source read.

| Source | Link | Query window | Failure record | Next action |
| --- | --- | --- | --- | --- |
| #18315 | [Upstream issue](https://github.com/paperclipai/paperclip/issues/18315) | Issues, wake; 2026-09-29..2026-12-28 | `FetchUrl` returned HTTP 400; attempt date 2026-12-28, exact time not retained. | `read-unavailable`; retry by ID within the per-pass backlog budget or explicitly sample. Carry it forward if the budget runs out; the unavailable source alone is not a release hold. |
| #18679 | [Upstream issue](https://github.com/paperclipai/paperclip/issues/18679) | Issues, wake; 2026-09-29..2026-12-28; also linked from #513 | `FetchUrl` returned HTTP 400; attempt date 2026-12-28, exact time not retained. | `read-unavailable`; retry by ID within the per-pass backlog budget or explicitly sample. Carry it forward if the budget runs out; the unavailable source alone is not a release hold. |
| #20801 | [Upstream issue](https://github.com/paperclipai/paperclip/issues/20801) | Issues, Stop; 2026-09-29..2026-12-28 | HTTP 400 reported in the independent review; attempt date 2026-12-28, exact time and method not retained. | `read-unavailable`; retry by ID within the per-pass backlog budget or explicitly sample. Carry it forward if the budget runs out; the unavailable source alone is not a release hold. |
| #27478 | [Upstream issue](https://github.com/paperclipai/paperclip/issues/27478) | Issues, Stop and restart; 2026-09-29..2026-12-28 | HTTP 400 reported in the independent review; attempt date 2026-12-28, exact time and method not retained. | `read-unavailable`; retry by ID within the per-pass backlog budget or explicitly sample. Carry it forward if the budget runs out; the unavailable source alone is not a release hold. |

| Area | Sources and evidence | Disposition |
| --- | --- | --- |
| Execution ownership and wake | Proprio [#513](https://github.com/groktopus/proprio/issues/513) links upstream [#18315](https://github.com/paperclipai/paperclip/issues/18315) and [#18679](https://github.com/paperclipai/paperclip/issues/18679), both open at the review date. #513 recorded source-path evidence at `e013f302d8b3ad7c0528883a28f15ce116ffb1e7` but explicitly said it was unconfirmed end to end. Proprio [#691](https://github.com/groktopus/proprio/pull/691) is merged at [81ff90f2c79beab55e52cd74c5ed99228c1bfeed](https://github.com/groktopus/proprio/commit/81ff90f2c79beab55e52cd74c5ed99228c1bfeed), an ancestor of the inspected SHA. Current source includes durable review-wake saving and current-stage checks in [`issues.ts`](https://github.com/groktopus/proprio/blob/6ffc50c27059076b136efd66fa39b6377fbc3b73/server/src/routes/issues.ts#L3067-L3118) and [`issue-review-wake.ts`](https://github.com/groktopus/proprio/blob/6ffc50c27059076b136efd66fa39b6377fbc3b73/server/src/modules/wake-queue/domain/issue-review-wake.ts). | `fixed-on-base` for the Proprio #513 symptom (`disposition_proprio_sha=6ffc50c27059076b136efd66fa39b6377fbc3b73`). This does not establish that the upstream issues are closed or fixed. The PR records focused local regression results; this pass did not rerun them or qualify a release. |
| Additional review-wake lead | Upstream [#27481](https://github.com/paperclipai/paperclip/issues/27481) appeared in the capped wake-issue results and was open at the review date. Only public metadata/title were checked; there was no Proprio source comparison. | Provisional `needs-base-recheck`; metadata-only inventory remains open for point lookup and source review. Not a release hold. |
| Stop/cancellation | Upstream [#20801](https://github.com/paperclipai/paperclip/issues/20801) appeared in the capped Stop-issue results and was open at the review date. The content read failed; no Proprio source comparison or focused check was made. | Provisional `needs-base-recheck`; `read-unavailable` inventory remains open for point lookup and retry. Not a release hold. |
| Restart/recovery | Upstream [#27478](https://github.com/paperclipai/paperclip/issues/27478) appeared in the capped Stop and restart issue results and was open at the review date. The content read failed; no Proprio source comparison or focused check was made. | Provisional `needs-base-recheck`; `read-unavailable` inventory remains open for point lookup and retry. Not a release hold. |

The `fixed-on-base` disposition in the #513 row applies only to the Proprio
symptom at the recorded `disposition_proprio_sha`; it does not complete
upstream inventory items #18315 or #18679. Both remain `read-unavailable` and
open for point lookup and retry.

### Example: fresh intake and an older failed read

The saved inventory for `issue #18679` has `updatedAt=2026-11-17` and a
source-read failure dated 2026-12-28. A later fresh query beginning
`updated:2026-12-28..2026-12-29` will not return it because its timestamp is
older. The six fresh query requests still run from the new-activity budget;
they do not wait for the #18679 read. The separate backlog budget retries the
known ID, for example with
`gh api repos/paperclipai/paperclip/issues/18679`. If the 12-unit backlog
budget ends while #18679 is next, record the next source kind, ID, and exact
lookup action. Keep it `read-unavailable` and open; its missing source
evidence cannot mark a lead `fixed-on-base`.

For a query with 534 matches and 10 returned IDs, record the first-page IDs as
the observed sample and mark the unreturned remainder `unreviewed`, unless the
release maintainer records a deliberate query-level sample and its rule. A
later observation starts from the first page and compares source kind, ID, and
`updatedAt` revision. It does not continue a cursor or claim that the mutable
search returned every matching source.

This is first-pass discovery and metadata triage, not full review of all search
matches, an upstream code audit, or release qualification. The first pass did
not retrieve issue-page content or comments; the table above records each
failed read, its link and available date, and the required retry. The
first-page caps leave the other matches untriaged, and this pass did not retain
a complete request-unit ledger. Do not claim it met the 24-unit budget
retroactively. The next pass searches fresh activity from 2026-12-28 through
its review date, then retries unknown, unavailable, or undispositioned
inventory items by ID under the separate backlog budget. The one-day overlap
does not replace these point lookups or rewrite the historical query records.
Keep each query's unreturned results explicitly `unreviewed` or `sampled`;
never describe this bounded procedure as exhaustive chronological coverage.
