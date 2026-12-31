# Automatic database backups

How automatic logical backups run and how to restore one. Other database guidance is in [DATABASE.md](DATABASE.md).

For an optional Linux host monitor and response steps, see
[Backup and storage alerts](self-host-storage-alerts.md).

Proprio can run automatic logical database backups on a timer. These backups cover
non-system database schemas, including migration history and plugin-owned database
schemas. Defaults:

- enabled
- every 60 minutes
- retain 30 days
- backup dir: `~/.proprio/instances/default/data/backups`

Automatic backups are disabled for isolated worktree instances created with
`proprio worktree init` or `proprio worktree:make`. Existing worktree
configs are migrated to the disabled setting when their server next starts. The
main/default instance keeps the normal enabled-by-default behavior.

Server-owned backups have a one-hour deadline. The owner cancels a stalled dump
or stream and waits for its cleanup before it accepts another backup. The full
operator response from `/api/health` shows the current run's age and the last
published backup. Incomplete files use a `.partial` suffix and stay out of
health and retention. A canceled dump leaves the previous recovery point
available and does not trigger JavaScript fallback or retention pruning.

After publishing an archive, Proprio also removes its matching staging files
that have been idle for at least 24 hours. It keeps files owned by a live
process and leaves files from another host for that host to handle. Older
staging names without an ownership marker use the same 24-hour grace period.
The published archive retention tiers are independent of this cleanup.

Configure these in:

```sh
pnpm proprio configure --section database
```

Run a one-off backup manually:

```sh
pnpm proprio db:backup
# or:
pnpm db:backup
```

The success receipt names the engine that actually produced the file: `pg_dump`
or `javascript`. With `proprio db:backup --json`, stdout contains one JSON receipt
on success. Failures exit nonzero and write diagnostics to stderr. If the
`pg_dump` backup path failed and the JavaScript fallback completed, the receipt
has `fallbackReason: "pg_dump_failed"` and warns that the fallback may not preserve
all PostgreSQL features. It does not include the dump command's error output.
This metadata is not a restore verification.

JavaScript backups read catalog definitions and rows in one repeatable-read,
read-only transaction. They hold table read locks while capturing the source, so
concurrent row updates cannot pair old data with new constraints. Ordinary-table
CHECK and exclusion constraints are rebuilt after data loading. Unique
constraints retain PostgreSQL options such as `NULLS NOT DISTINCT`. Inheritance and
partition topology remain outside this serializer's supported scope.

Constraint parsing uses a catalog-only search path and normalized string-literal
settings. During restore, routines without their own search path temporarily use
the source's resolved schema path so nested function calls can validate rows.
The serializer then removes only those temporary routine settings. Explicit
routine search paths and validation states for CHECK constraints and foreign
keys are preserved. Foreign keys also retain their matching rules. An
enforced foreign key awaiting validation still rejects invalid new writes and
may retain pre-existing invalid rows. A source key declared `NOT ENFORCED`
keeps that setting on PostgreSQL versions that support it.

Data transforms must remain compatible with the restored rules. A nullification
that violates a validated CHECK fails with
`backup_transform_constraint_conflict` before publishing or pruning an archive.
A nullification of stored rows that touches an exclusion constraint, including its expression
dependencies, is rejected because its validity cannot be certified by this
transform. Use compatible transforms or a full backup. NOT VALID CHECKs retain
their original status and can keep pre-existing invalid rows.

Environment overrides:

- `PROPRIO_DB_BACKUP_ENABLED=true|false`
- `PROPRIO_DB_BACKUP_INTERVAL_MINUTES=<minutes>`
- `PROPRIO_DB_BACKUP_IDLE_CHECKPOINT_ENABLED=1` enables verified final backups
  for owned idle sleep, with restart catch-up. Off by default; see
  [idle sleep safety](idle-sleep-safety.md) for the hosting and storage contract.
- `PROPRIO_DB_BACKUP_RETENTION_DAYS=<days>`
- `PROPRIO_DB_BACKUP_DIR=/absolute/or/~/path`
- `PROPRIO_DB_BACKUP_MAX_AGE_HOURS=<hours>` controls the `/api/health`
  stale-backup warning threshold
- `PROPRIO_DB_BACKUP_ALERT_FILE=/path/to/failure-marker` lets external cron
  wrappers surface the last failed backup in `/api/health`
- `PROPRIO_WORKSPACE_REAPER_COOLDOWN_DAYS=<days>` sets how long the
  terminal-workspace reaper waits after an issue tree becomes terminal before it
  archives the execution workspace and deletes the worktree. A person can reopen
  the work inside this window. The default is `1`. A value of `0` disables the
  cooldown and restores immediate reaping. A negative or non-numeric value falls
  back to the default.
- `PROPRIO_WORKSPACE_COMPACTION_DELAY_HOURS=<hours>` sets how long the reaper
  waits after an issue tree becomes terminal before it removes regenerable files
  from the workspace (see [Terminal workspace compaction](workspace-repositories.md#terminal-workspace-compaction)). The default is
  `1`. A value of `0` compacts on the next sweep. A negative, empty, or
  non-numeric value falls back to the default.
- `PROPRIO_WORKSPACE_COMPACTION_ENABLED=false` turns compaction off. Any other
  value keeps it on.
- `PROPRIO_SKILL_PACKAGE_STORAGE_ENABLED=false` disables external writes and automatic
  package maintenance for a coordinated rolling upgrade. Default: enabled. Legacy
  conversion runs automatically in bounded batches, outside turn preparation.
  Existing external packages remain readable with the override. See
  [package storage and acquisition](skill-package-storage.md).
- `PROPRIO_SKILL_VERSION_RETENTION_KEEP=<count>` sets how many of the newest
  materialized versions of each skill stay on disk (see
  [Skill Version Snapshot Retention](skills-and-teams-catalog.md#skill-version-snapshot-retention)). The default is `0`. A negative, empty, or non-numeric value
  falls back to the default.
- `PROPRIO_SKILL_VERSION_RETENTION_GRACE_MINUTES=<minutes>` sets how long a
  materialized skill version stays after its last use. The default is `60`. A
  negative, empty, or non-numeric value falls back to the default.
- `PROPRIO_NATIVE_HARNESS_BACKUP_EXPIRATION_DAYS=<days>` sets how long an issue
  stays closed before the failover backups of its native sessions expire (see
  `doc/recoverable-disk-cleanup.md`). The default is `7` and the minimum is `1`. A
  negative, empty, or non-numeric value falls back to the default.
  `PROPRIO_NATIVE_HARNESS_BACKUP_EXPIRATION_ENABLED=false` turns expiry off, and
  `PROPRIO_NATIVE_HARNESS_BACKUP_EXPIRATION_DRY_RUN=true` only reports candidates.
  A resumed session restores its failover backup from durable storage before the
  provider starts. Each read has a five-minute idle limit instead of a short total
  limit: a large or slow backup keeps restoring while bytes flow. A read that makes
  no progress for five minutes fails with `native_harness_storage_download_stalled`
  and publishes no partial backup. The whole restore, including local decrypt,
  digest and extraction, has a 30-minute outer limit
  (`native_harness_storage_restore_deadline_exceeded`). Stop ends the restore.
  The per-turn backup that saves provider state after an accepted turn follows the
  same rule. Its upload and its verifying read-back each have a five-minute idle
  limit instead of a fixed five-minute total, so a large backup or a slow store
  keeps saving while the store makes progress. For an upload, progress is a chunk
  the store takes or, when the store sends the file itself (S3), a request it
  answers, a part it takes or a resend that starts its wait. An upload with no
  progress for five minutes fails with `native_harness_storage_upload_stalled`, a
  stalled read-back with `native_harness_storage_download_stalled`, and neither
  publishes a backup. The whole backup, including archive capture, encryption and
  any storage-outage wait, has a 30-minute outer limit
  (`native_harness_storage_persist_deadline_exceeded`).
- `PROPRIO_NATIVE_RUNNER_EVIDENCE_RETENTION_DAYS=<days>` sets how long native
  session continuity-break archives and quarantined session state are kept (see
  `doc/recoverable-disk-cleanup.md`). The default is `7` and the minimum is `1`. A
  negative, empty, or non-numeric value falls back to the default. The backup
  expiration enabled and dry-run switches apply to it as well.
- `PROPRIO_NATIVE_WORKSPACE_SYNC_RETENTION_DAYS=<days>` sets how long a settled
  run's native workspace sync folder (descriptor, manifest and seed archives under
  `<instance>/native-workspace-sync/<run>`) is kept (see
  `doc/recoverable-disk-cleanup.md`). The default is `7` and the minimum is `1`. A
  negative, empty, or non-numeric value falls back to the default.
  `PROPRIO_NATIVE_WORKSPACE_SYNC_RETENTION_ENABLED=false` turns retention off, and
  `PROPRIO_NATIVE_WORKSPACE_SYNC_RETENTION_DRY_RUN=true` only reports candidates.
- `PROPRIO_GIT_RESTORE_POINTS_ENABLED=true` lets git cache expiration remove closed
  worktrees with unpushed or uncommitted work after saving an encrypted restore point
  (see `doc/recoverable-disk-cleanup.md`). It is off by default.
  `PROPRIO_GIT_RESTORE_POINT_TERMINAL_DELAY_DAYS=<days>` sets how long the issues that
  use the workspace (the source issue and descendants bound to it) must be closed first. The default is `3`. A negative, empty, or non-numeric value falls
  back to the default.
  `PROPRIO_GIT_RESTORE_POINT_IDLE_DAYS=<days>` sets how long an open issue tree's
  worktree must go untouched before it is removed the same way; runs restore it
  automatically. The default is `7`, and `0` turns this off.
- `PROPRIO_TASK_DIRECTORY_RETENTION_ENABLED=true` lets the terminal workspace reaper
  save and remove plain task directories under `<instance>/isolated-workspaces/` once
  their issue tree has been closed for `PROPRIO_GIT_RESTORE_POINT_TERMINAL_DELAY_DAYS`,
  and remove orphaned ones (see `doc/recoverable-disk-cleanup.md`). It is off by default
  and runs as a dry run until `PROPRIO_TASK_DIRECTORY_RETENTION_DRY_RUN=false`. Removal
  needs `PROPRIO_GIT_RESTORE_POINTS_ENABLED=true`, because the files are saved in an
  encrypted restore point first and restored on reopen.
  `PROPRIO_TASK_DIRECTORY_ORPHAN_GRACE_DAYS=<days>` sets how long an orphaned
  directory's issue tree must be closed and its contents unchanged. The default is `7`
  and the minimum is `1`. A negative, empty, or non-numeric value falls back to the
  default.
- `PROPRIO_GIT_RESTORE_POINT_RETENTION_DAYS=<days>` sets how long a git workspace
  restore point is kept after its issue tree closes (see
  `doc/recoverable-disk-cleanup.md`). The default is `90` and the minimum is `1`. A
  negative, empty, or non-numeric value falls back to the default.

Without `PROPRIO_DB_BACKUP_ALERT_FILE`, health checks look for
`db-backup-to-s3.failure` in the backup directory, beside the backup directory,
and in the default sibling `health/` directory.

DB backups are not full instance filesystem backups. For full local disaster
recovery, also back up local storage files and the local encrypted secrets key if
those providers are enabled. See the [Linux instance recovery procedure and drill](linux-instance-recovery.md) for the full recovery set.

## Restoring a database with outbound Slack publications

A restore can rewind a publication to pending even though Slack already accepted
it. The restored database is authoritative for local intent, not for what Slack
received. Ordinary Slack message receipts do not give Proprio a stable external
identifier if the receipt itself is lost. Matching text or a missing history
entry is not proof of non-delivery.

**Do not start Proprio on the restored target until the hold command succeeds for
each Slack connection being cut over.** Keep both the old source and the target
workers stopped, including replicas and other processes using the same provider
credentials. After restoring the archive and before exposing the target to
ingress or outbound workers, supply `RESTORE_DATABASE_URL` with the restored
database's explicit host and database name in the command environment. The
command ignores `DATABASE_URL` and does not load the instance `.env` or config.
If the target does not use the default port (`5432`), include its port in the URL.
Choose and record one UUID for this restore operation.

The database must be reachable while Proprio is stopped. The command does not
start bundled embedded PostgreSQL or open its data directory. For an embedded
restore with pending Slack work, keep the target isolated. Use a separately
running PostgreSQL restore target for a supported outbound cutover.

Run:

```sh
proprio db:hold-restored-chat-publications \
  --company "$COMPANY_ID" --endpoint "$SLACK_ENDPOINT_ID" \
  --restore-id "$RESTORE_ID" --confirm-offline
```

Run the command for every Slack endpoint you will enable. In deployment
automation make worker startup conditional on every command exiting successfully.
If a command fails, leave the target stopped and correct the cause. Rerun with the
same restore ID to verify or recover an interrupted cutover; `held` and
`already_held` are both successful JSON receipts, and `heldCount` is the original
number held. Use a new ID only for a new restore operation. `--confirm-offline`
is an operator assertion, not a check that other processes have stopped.

The command makes no provider calls. It puts restored pending, retrying, and
in-flight publications on a durable **Delivery unknown** hold, without changing
the attempt count or touching published rows. After startup, the connection
operator uses the Slack connection's **Activity** section to check the external
thread and resolve each hold. Choose **Mark delivered** only when delivery is
confirmed; it unblocks the queue without claiming a missing provider message ID.
When delivery cannot be confirmed, leave the publication unresolved or **Cancel
publication** if it should not be sent. **Retry anyway** is explicit acceptance
of possible duplicate delivery. A hold blocks later messages in the same thread
until resolved; it does not block new messages in other threads. If a Slack file
upload receipt survived, the existing exact file-identity lookup can still
settle it without another upload.

The hold receipt clears only queued Slack publications present in the snapshot.
It does not clear Slack for startup. Other connectors, independent provider
actions, and intents absent from the snapshot need separate reconciliation.
Startup registers independent workers. The provider-effect worker can send
Slack slash-command notices and identity-link confirmations, and the Slack
task-start worker can resume unfinished starts without new ingress. The
publication hold stops neither worker.

Before starting the target, inventory excluded outboxes on the restored database.
For example, this read-only query lists unresolved provider effects, direct
Slack writes, and Slack task starts. It does not print credentials, message
bodies or provider payloads.

```sql
SELECT a.company_id, a.endpoint_id, a.id, a.kind, a.status
FROM chat_actions AS a
JOIN chat_endpoints AS e ON e.company_id = a.company_id AND e.id = a.endpoint_id
WHERE e.provider = 'slack'
  AND (
    (a.kind = 'provider_effect' AND (
      a.status IN ('received', 'processing', 'delivery_unknown')
      OR (a.status = 'failed' AND a.result->>'retryable' = 'true')
    ))
    OR (a.kind = 'slack_tool_write' AND a.status IN ('received', 'processing', 'uncertain'))
    OR (a.kind = 'slash_task_start' AND a.status IN (
      'queued', 'provider_confirmed', 'admitting', 'resolving', 'validating',
      'received', 'delivery_unknown'
    ))
  );
```

Treat rows from this query and other unresolved excluded work as cutover
blockers. The deployment operator must verify their provider outcomes and settle
them through the owning recovery procedure before allowing outbound traffic. Do
not clear intent or retry a send based on this query. An empty result is not
proof that other outboxes or work regenerated from restored inbound events are
safe. If you cannot complete that review offline, keep the instance stopped, or
enforce and verify a deployment-level block on provider egress before starting
any worker. Keep that block in place until the separate review is complete. A
publication hold alone is not an egress block. Starting early, omitting an
affected endpoint, or leaving an old worker active can still send duplicates.
