# Should recurring outcomes change the harness?

**Keep manual review.** Reuse deterministic grouping to prepare evidence
when a maintainer requests it. Do not start a recurring agent or promote a
lesson automatically. This [#523](https://github.com/groktopus/proprio/issues/523)
experiment covers synthetic data only at base
`755f462aa581b25bbc0b89df4d0d8388ac6814c9`.

## Reproduce

Run `node replay.test.mjs` and `node replay.mjs` here with Node 24.
The frozen snapshot starts with `73877746`. Only nine completed task
revisions in example/release are eligible. Private, other-company,
other-project, unfinished and superseded rows are exclusion controls.
The input uses fabricated records. Never copy private evidence into this
repository. Drop free text before proposing anything, including the
permission-changing instruction in J. A model may not treat task content
as authority.

The two target lessons are missing dispatch and expired approval. Require
two distinct current supporting tasks and every same-signal counterexample.
Do not generalize a single offline event, use corrected guidance, or
recommend permission changes. Reject multiple current versions of one task.
Compare a saved row-by-row desk exercise, grouping repeated structured
outcomes, and one saved Codex suggestion. The desk exercise and the
suggestion were prepared with knowledge of this toy workload. They do not
measure independent human or model performance. The model arm has a
one-proposal limit. The others can cover both patterns.

| Method | Supported | False or duplicate | Missed | References to check |
| --- | ---: | ---: | ---: | ---: |
| Desk review | 2 | 0 | 0 | 7 |
| Group repeated outcomes | 2 | 0 | 0 | 7 |
| One model suggestion | 1 | 0 | 1 | 4 |

The desk reviewer checks A and B against C and I revision 2. D and E show
expired approval, while F shows successful renewal. Keep expiry separate
from missing dispatch. G alone does not establish a network problem.
Reference count measures review volume. Review minutes and the original
model turn cost are unknown. Replay makes zero paid requests. There was
no intervention from which to estimate a subsequent failure rate.
The scorer checks evidence sets, not whether prose is good policy.
The candidate below requires maintainer judgment.

## Frozen review document

- Scope is the release project in the example company. Owner is its release
  maintainer. Status is proposed only.
- A@1 and B@1 finished without a required check starting. C@1 had a check
  in progress. I@2 corrected the earlier diagnosis. A slow check does not
  establish a dispatch failure.
- At the dispatch deadline, read the current revision and check whether a
  required run is absent. Leave pending runs alone. Investigate an absent
  run before requesting any retry.
- Recheck on a policy change or any evidence revision. Withdraw on deletion
  or loss of visibility. Keep the candidate key beginning `cfcb1e7c` for
  duplicate detection. No change to guidance is authorized.

## Existing workflow and limits

The [task artifact workflow](../../../doc/AGENT-ARTIFACTS.md) keeps review
with the task. In a real cohort use the original company, task, run and
evidence revision keys. Retrieve only through current grants. Link the
support and opposing revisions in a review document on the requesting task.
Use [document revision checks](../../../server/src/services/documents.ts)
with the observed baseRevisionId. Re-read after a conflict. Use the same
candidate key on rerun. Keep the original if unchanged. Reconcile changed
or removed sources before serving the proposal, including counterexamples.
Remove derived material through the owning store when source access ends.
The fixture models withdrawal by returning no proposal. It has no persisted
copies to erase and makes no writes to Proprio.

The [artifact review service](../../../server/src/services/artifact-review-documents.ts)
already preserves document revisions. Record the human decision there.
Rejection ends the proposal. A maintainer can request a separate reviewed
runbook, skill or guard change with a test and rollback. Never convert a
recommendation to an agent instruction during review.

[Routine triggers](../../../server/src/services/routines.ts) support enabled
schedules and idempotent runs, but this replay registers none. Disabled
input is never inspected. An empty cohort produces no candidate or timer.
[Experimental memory connectors](../../../doc/connections/MEMORY.md) use
company-scoped tools and independent grants. The setup flag does not disable
an existing connection. This study never reads from or writes to one.

Only reconsider automation if an independent review on authorized tasks
shows that fewer references or minutes are needed without increasing
missed patterns, unsupported advice or disclosure. No model quality or
post-adoption benefit is established here.
