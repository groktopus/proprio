# Task cohort exports

`proprio company task-export <companyId>` freezes company task data for analysis.
The command requires an inclusive `--from` and exclusive `--to` ISO 8601 task
creation window, reserves a new private output directory under `--out`, writes a
`manifest.json` and NDJSON datasets, and verifies each file's row count and
SHA-256 before reporting success. The parent directory must already exist and
be owned by the current user or be sticky; it and its ancestors must not be
writable by other users unless sticky. Optional filters are `--status` and
`--project-id`. Use `--supersedes-export-id` to make a corrected freeze linked
to an earlier export with the same selection. Retrying that same correction
request returns its already-created freeze, which recovers from a lost POST
response without consuming a second correction slot. Use `--resume-export-id`
to download a known export ID again after a download or local write failure;
when resuming a correction, also provide its `--supersedes-export-id` so the
predecessor is checked against the manifest. Both recovery paths validate the
company, window, filters, and correction predecessor against the manifest.

Schema version 1 uses these files:

| File | Row meaning |
| --- | --- |
| `tasks.ndjson` | One eligible issue, including tasks with no runs. The stable key is `(companyId, issueId)`. Parent IDs are included only when the parent is also in the visible cohort. |
| `attempts.ndjson` | One readable heartbeat run. The stable key is `(companyId, heartbeatRunId)`; `issueId`, visible `retryOfRunId` links, and task lineage filtered to visible cohort issues preserve assignment and retry joins. |
| `costs.ndjson` | One cost event, deduplicated by `(companyId, costEventId)`. The event may join through `issueId`, `heartbeatRunId`, both, or neither. `attributionStatus` describes the visible join. |
| `dispositions.ndjson` | One recorded status decision with its issue, run, assessment, version, reason code, application state, and supersession link. Decision payloads are omitted. |
| `approvals.ndjson` | One issue-to-approval link with status and decision timing. Approval payloads and decision notes are omitted. |
| `artifacts.ndjson` | One run-to-artifact reference with opaque artifact ID and closure digest. Provider reference payloads are omitted. |
| `assessments.ndjson` | One reviewer assessment keyed for joining by `(companyId, issueId, runId?, evidenceKey)`. Evidence objects and criterion requirement/reason text are omitted. `supersedesId` preserves correction lineage. |

Rows use deterministic key ordering and stable ID order. File hashes cover the
exact UTF-8 bytes, including each row's trailing LF. The manifest records the
window, snapshot cutoff, audience, expiry, revision, selection, row counts,
hashes, and optional superseded export ID. All rows come from one repeatable-read database
snapshot. Later changes do not alter the frozen bytes.

The candidate is an issue created in `[from, to)` and present by the cutoff,
optionally narrowed by project and status. Runs and task-linked records include
all qualifying records present at the cutoff; all company-level cost events
without an issue or run include only those whose `occurredAt` falls in the
selection window. A task with several attempts remains one task row. Cost
events remain separate rows so retries and late receipts can be reconciled.

`costCents` is exact decimal cents as a string for `reported` and `estimated`
events. It is `null` for `unpriced`, which means the amount is unknown rather
than zero. A measured zero remains a numeric string such as `"0.0000000"` with
its status. `reportedCostCents` is preserved separately. `accountingPending`
is nullable when no readable run supplies that state. For a cost whose task is
readable but whose run is not, run IDs and run usage fields are redacted while
the task-level amount/status can remain in the cohort.

The creating actor must have board and company access, the
`audit:view_agent_actions` permission, and read access to every task in the
selected snapshot. The creator alone can retrieve files or create a correction,
so another analyst cannot invalidate the owner's freeze. Every file page
rechecks current company, task, and run access. If a source becomes unreadable, the export is invalidated and its
stored membership and file content are cleared; the API returns not found
without returning prior counts. Exports expire after 24 hours. The next export
can link a same-selection correction with `supersedesExportId`; the correction's
revision increments from its predecessor. An expired
original remains explicitly unavailable after its retained file content is
cleared.

Assessment evidence keys use the #146 contract: `document:<revision UUID>`,
`artifact:<sha256>`, or `state:<sha256>`. Reviewer disposition values are
`accepted`, `rejected`, or `inconclusive`. Cost status values are `reported`,
`estimated`, and `unpriced`. Exported reviewer rows preserve original grades
and corrections for authorized analysis. Ordinary task assessment reads keep
their reviewer-specific blinding rules.
