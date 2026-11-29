---
title: Activity
summary: Activity log queries
---

Query the audit trail of all mutations across the company.

## List Activity

```
GET /api/companies/{companyId}/activity
```

Query parameters:

| Param | Description |
|-------|-------------|
| `agentId` | Filter by actor agent |
| `entityType` | Filter by entity type (`issue`, `agent`, `approval`) |
| `entityId` | Filter by specific entity |

## Activity Record

Each entry includes:

| Field | Description |
|-------|-------------|
| `actor` | Agent or user who performed the action |
| `action` | What was done (created, updated, commented, etc.) |
| `entityType` | What type of entity was affected |
| `entityId` | ID of the affected entity |
| `details` | Specifics of the change |
| `createdAt` | When the action occurred |

## What Gets Logged

All mutations are recorded:

- Issue creation, updates, status transitions, assignments
- Agent creation, configuration changes, pausing, resuming, termination
- Approval creation, approval/rejection decisions
- Comment creation
- Budget changes
- Company configuration changes

The activity log is append-only and immutable.

## Managed Audit Exports

`POST /api/companies/{companyId}/audit/managed-exports` opens a snapshot for a
half-open interval given by the `from` and `to` timestamps.

`GET /api/companies/{companyId}/audit/managed-exports/{exportId}` reads a page.
Use the preceding page's `nextCursor` as the `cursor` query parameter to resume.
Responses are `no-store`; a GET returns its authenticated page body despite
conditional request headers, and records access before releasing that body.
HEAD validates the request without recording a page release. A page access
record failure returns HTTP `500` with a fixed diagnostic and releases no page.
An upgraded reader verifies access to all events in the snapshot. If any event is
missing or no longer visible, the API returns HTTP `409` with
`details.reasonCode` set to `snapshot_incomplete`. The response contains no
events, event count, or watermark. The snapshot and its cursors remain invalid
if the missing event returns or becomes visible again. Reconcile the checkpoint
before opening a new snapshot.
Marker-aware cleanup retains existing markers for at least 24 hours after
expiry once every export-serving replica uses that cleanup. With a retained
marker in the current epoch and retention window, an expired snapshot returns
`409 snapshot_expired`. An older replica can remove a marker early during
rollout or rollback. A deleted marker stays missing after the rollout and
returns `404 snapshot_missing`; reconcile that checkpoint.

While any reader runs the older code, a cleared snapshot may return `200` with
no events and `complete: true`. Compare the response and archived membership
with the count and watermark saved at creation before accepting completion.

Both endpoints require an authenticated board session with audit access. Either
endpoint can return HTTP `409` with `details.reasonCode` set to
`retention_window_expired`. If the requested interval begins before the
configured retention cutoff, open a new snapshot with a start time at or after
the cutoff. A cursor for an expired window cannot be resumed. For
`409 snapshot_membership_limit`, create a narrower snapshot. For
`429 export_busy` or `503 export_retry_required`, retry the same request or
cursor with backoff. A creation request with `429 active_snapshot_limit` has a
different recovery: resume a retained snapshot or retry after one expires.
At the operator limit, creation returns `429 principal_snapshot_limit`; at the
company limit it returns `429 active_snapshot_limit`.
Retired checkpoints keep their expiry and return the applicable source-epoch or
retention conflict before the invalidation fence; a matching current scope
receives `snapshot_incomplete`.
For ordinary expiry, marker-aware same-epoch deployments return
`409 snapshot_expired` for 24 hours; older replicas may remove the marker
earlier during rollout or rollback, after which the cursor returns
`404 snapshot_missing`. Retirement activity/summary and peak-cost evidence
remain deferred to #386.
For a creation request with `413 snapshot_membership_limit`,
narrow the time window and consult the [export guide](../../doc/managed-audit-export.md)
for intervals that cannot be split.
