# Linux self-hosted instance recovery

This procedure covers a single Linux Proprio instance with separately running
PostgreSQL, local disk storage, local workspaces and the local encrypted secret
provider. The deployment owner sets the recovery point objective (RPO), recovery
time objective (RTO), and the maximum interval between usable recovery sets.

## Capture a recovery set

| Input | What to retain |
| --- | --- |
| PostgreSQL | Keep a complete logical archive with its completion timestamp, engine, PostgreSQL versions and integrity digest. Record the Proprio build or image digest and migration revision. Use a compatible `pg_dump` and `psql`. The [database backup guide](database-backups.md) describes engine provenance and fallback. |
| Instance configuration | Keep sanitized copies of `config.json`, the instance `.env`, and the service or Compose definition. Include mounted configuration and environment overrides, with references for values supplied from separate secret custody. Include PostgreSQL role and access-policy definitions. |
| Files and workspaces | Inventory the actual storage directories, mounted local workspaces, unpushed Git refs and changes, run logs, and any runner or account directories needed for recovery. For object storage, retain the version or exported copy of each required bucket or prefix and verify that the restore identity can fetch it. |
| Key material | Keep the exact local encrypted master key or the secret-manager reference and key version. Include any other deployment-managed keys required to access or decrypt restored objects, secrets or services. Apply the original restrictive file modes. |
| Deletion record | Retain an authoritative deletion journal or external record that survives loss of the source and its volumes. Keep it current between database backups. Record the checkpoint or cursor that ties it to each backup. |

1. Stop write admission and drain or stop Proprio, its workers and runners, and
   other writers to the database and the inventoried storage. Keep PostgreSQL
   available for the dump. Record the last durable checkpoint and time.
2. Capture the database and the file copies during the same quiet period. The
   native dump omits ownership and privilege commands. Record the PostgreSQL
   owner, runtime login, any separate migration login, and role memberships.
   Capture the intended access policy from provisioning configuration and
   reconcile it with the source database. Include object ownership, grants and
   revocations, including revocations from `PUBLIC` and changes to each
   owner's default privileges. Cover the database, schemas, tables, sequences
   and routines. Record the source database's encoding, locale provider,
   collation, character classification and collation version. Include server
   locale or ICU dependencies and configuration overrides specific to the
   database, role or database-role pair. Store login credentials in separate
   secret custody. If
   storage changes independently, hold its writers too or capture an immutable
   version whose relationship to the database checkpoint you can verify.
3. Replace inline secrets in configuration copies with references to
   separately controlled secret custody. Check the ordinary backup payload and
   manifest for embedded copies of key material, including
   `PROPRIO_SECRETS_MASTER_KEY` in environment files or service definitions.
   Record only secret references or versions in the ordinary manifest.
4. Transfer the complete set to storage that survives loss of the primary host
   and its attached volumes. Record the archive and file digests, object
   versions, time, release revision and key references in a restricted manifest.
   Keep the exact key material under separate access control.
5. Use the recovery identity to retrieve and verify every manifest entry from
   backup custody. Check the database archive and integrity digests, the
   contents of file copies, and the readability and integrity of object
   versions. Use the authorized secret recovery identity to verify retrieval of
   every required key without printing its value. Record when the whole set is
   usable. Keep the previous known-good set until all checks pass. Resume the
   source only after capture is complete.

## Restore and validate

1. Record when the loss is declared. Keep the old source fenced from the
   database, storage and providers. Provision clean Linux storage and a
   compatible, empty PostgreSQL database. Provision the recorded roles and
   memberships while admission is restricted. Recreate the source encoding,
   locale provider, collation and character classification. Apply the recorded
   database and role settings after the database and roles exist. Verify these
   values and the collation version before importing the archive. Qualify a
   different collation as a separate migration because it can change sorting
   and index behavior. Restrict database admission before enabling connections.
   Admit the provisioning and restore identities first. Admit only designated
   validation identities after applying the restored access policy. Block
   provider egress and public ingress until cutover approval.
   Keep normal agent workers, schedulers and other background jobs paused.
   An ingress or egress block alone does not stop local job execution.
2. Retrieve the selected set and verify the manifest. Use an administrative
   login for provisioning only. Restore as the designated non-superuser owner
   of the target database, with the rights its restore objects require. Arrange
   prerequisites that require elevated rights separately. Reapply the recorded
   ownership, memberships, existing-object grants and revocations, and default
   privileges. Apply explicit `PUBLIC` revocations even if the archive ran
   successfully.
3. Place configuration, key material, objects and workspace files at their
   configured paths. Resolve secret references through the recovery identity
   and inject their values into the target runtime without logging them.
   Supply the new target database URL and rebind host-specific paths or
   settings. Connect with the runtime URL and check the session identity and
   target database. Test representative reads, writes, sequence access and
   routine execution against the recorded policy. Connect as a role without
   the corresponding grants and verify its restricted operations are denied.
   Use the runtime identity for the controlled run below. Start with the
   archived Proprio revision and qualify upgrades separately. Validate key file
   ownership and access before attempting decryption.
4. Before restarting workers, reconcile outbound side effects. Use the
   independently durable deletion record to identify deletions the restore can
   undo. Verify continuous coverage from the recovered checkpoint through
   source fencing. If there is a gap, quarantine the affected scope and keep
   its ingress closed until you can establish coverage. Replay required
   deletions or quarantine affected records and objects before reopening
   ingress. Verify through the application that protected data cannot be read
   and attachments or other objects cannot be downloaded, including through
   access paths that bypass a task queue. Keep ingress closed until these
   negative checks pass. Follow the
   [offline Slack publication cutover](database-backups.md#restoring-a-database-with-outbound-slack-publications)
   when applicable. Check each enabled connector and its separate outboxes.
   Review pending agent runs, missed schedules and durable background jobs.
   Identify the owner and disposition for each unresolved item before the
   deployment can resume processing it.
5. Validate a historical task and its comments, download and verify an
   attachment, read saved workspace or run data, and resolve a test secret
   without exposing its value. Keep normal queues and schedules paused while
   you run only the designated validation agent. If the deployment cannot
   isolate that execution from other background jobs, use a separate isolated
   validation copy. Confirm the designated run's successful status and
   persisted output after it finishes.
6. Record the latest recovered checkpoint, recovery time, missing work and
   discrepancies. Keep the source fenced through cutover. After the deployment
   owner accepts the result, resume only the reconciled queues and schedules.
   Keep unresolved items held and reopen egress only for approved connectors.
   Confirm that resumed workers process a controlled item and that unresolved
   items remain held. Confirm the deletion checks still pass before reopening
   public ingress.

Measure backup age from the archive publication to declared loss. Measure the
recovery point from the last durable checkpoint recovered to declared loss.
Measure recovery time from declared loss to a validated target ready for the
agreed scope. Include retrieval and provisioning in the clock for production
qualification. Compare measured values with the deployment's RPO and RTO.
The Linux deployment owner owns the drill and should repeat it quarterly and
after changes to storage, keys, database version, recovery tooling or topology.

## Disposable Linux drill

From `server/` in a prepared checkout, with compatible native PostgreSQL clients
on `PATH`, run:

```sh
PROPRIO_LINUX_RECOVERY_DRILL=1 pnpm exec vitest run \
  --config vitest.backup-qualification.config.ts --disableConsoleIntercept \
  src/__tests__/linux-instance-recovery.integration.ts
pnpm exec vitest run src/__tests__/chat-publication-restore.test.ts
```

Run the drill without deployment environment overrides or credentials. The
instance fixture uses disposable data and separate loopback PostgreSQL
clusters. It stops the source cluster and removes the original instance
files before it starts recovery. The retained archive, configuration, local
objects, workspace file and master key supply all restored data. The fixture
writes and reloads a manifest of the archive and ordinary files. It stores the
test key in a separate directory and saves ciphertext for a known fixture
value in the manifest-verified set. Before database import, it checks that the
held key decrypts that value using the read-only key loader. An incomplete
copy of the recovery set, a missing key, and a valid-format but incorrect key each leave
the target schema empty. The missing key stays missing and the incorrect key
file stays intact. The check reports failure without printing key contents.
After restore, the runtime login still decrypts the secret in PostgreSQL.
The valid manifest also includes a representative routine
access policy captured from the source. After source teardown, the drill checks
that the restored policy matches the expected values. It applies fixed SQL
statements and checks allowed and denied access. This manifest and policy
check is part of the disposable fixture. The deployment's independent
deletion record and quarantine controls need separate qualification.
The fixture uses one host and test identity for custody. This verifies that the selected
inputs can restore an instance after source teardown. The deployment drill
must verify independent custody and separate access to secret material.
The fixture verifies the archived agent command, arguments and working directory. It rebinds
the working directory to the target and runs the restored command. The
program reads the restored workspace and emits its contents. The heartbeat service persists both the terminal status and the log.

The separate Slack fixture backs up a pending publication, delivers it to a fake
provider and restores the older database. The provider ledger survives that
restore. The offline cutover command holds the restored publications, records the
connection operator's next action, and returns the same count on repeat. The
operator confirms the existing message and resolves the hold. The fixture
asserts one provider delivery for the original publication and one for new
work after reopening. Ambiguous publications remain held.

## Drill record for 2026-12-31

| Item | Result |
| --- | --- |
| Revision | Proprio base `9c2a06dce0e97c4ebab89ed6e3255872d43c9449`. The instance drill source SHA-256 was `1bd15cdb2dac6b2bb3cc805d80368af2d929ec35fd6f55467177ac1ddc92cf7b`. |
| Topology | Ubuntu 24.04 x86-64, Node 24.24.0, two disposable PostgreSQL 18.1 clusters, separate primary, custody and recovery directories on one Linux host. A provisioning login creates the target. A non-superuser database owner without role-creation or database-creation rights restores it. Separate ordinary logins verify database admission during restore, allowed runtime access, and denied routine execution after a `PUBLIC` revocation. |
| Backup and restore | Native `pg_dump` and `psql` 18.7. The archive reported `pg_dump` and a null fallback reason. |
| Backup age | 22 ms from archive publication to simulated loss. |
| Recovery point | 247 ms from the last recovered checkpoint to simulated loss. The post-capture comment was absent after restore. |
| Recovery time | 3.848 s from simulated loss through source teardown, clean target preparation, negative manifest and key checks, restore and persisted output from a new agent run. |
| Comparison | The fixture met the exercise targets of a 1-minute RPO and a 5-minute RTO. These pilot targets were chosen for the disposable topology. |
| Discrepancies | The process agent logged that connection tools could not be delivered. The fixture uses no live connection or provider credentials. It exercises the Proprio service entry points with a local process and fake Slack transport. Independent backup custody, live network cutover, full service startup and deployment-owned RPO and RTO measurements remain open. |
| Owner and cadence | Linux deployment owner. Repeat quarterly and after changes to recovery inputs or topology. |

The recorded instance drill passed against the revision and fixture above.
The separate Slack cases passed on base revision `cc7b4ed4758715f8dea1b0a041a59772e5fb27df`. The Slack backup case
uses an explicitly selected JavaScript dump, a separate target database in
the same disposable PostgreSQL cluster, and a fake provider ledger. See the
[Slack cutover change](https://github.com/groktopus/proprio/pull/686).
