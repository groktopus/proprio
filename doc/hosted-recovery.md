# Isolated hosted recovery and load gates

Use this procedure for the [ECS, RDS and EFS profile](../docs/deploy/aws-ecs.md)
in [plan 06](https://github.com/groktopus/proprio/issues/224). It contains
no hosted results. Keep the source deployment unchanged. Use a separate
disposable QA source seeded with synthetic data, a separate restore target
and a separate load fixture. Never reuse production credentials or routes.

## Prepare the recovery set

The deployment owner records the approved environment, exact source and
image digest, database version, encryption and storage configuration,
incident clock, maximum data loss (RPO), maximum time to useful service
(RTO), retention, cost limit and cleanup owner before the drill. Repeat
before qualifying a new profile and after changing the backup engine,
storage layout, key custody or worker recovery behavior.

1. Start with no real provider access. In the QA fixture create a task,
   a completed run, an attachment with known bytes, an encrypted test
   secret and an observable external effect against a stub with its own
   receipt ledger. Record every attempt before any deduplication,
   separately from accepted effects, keyed by unique test ID. Include
   an uncertain publication where the stub accepted
   a send but the application lacks its acknowledgement.
2. Drain and fence writers and schedulers across all QA replicas. Hold
   credentials and deny provider egress. Keep the stub ledger outside
   the rollback boundary. Record task history, object versions, content
   digests, workspace files, configuration version and key references in
   a restricted manifest. Retain separate recovery copies of the storage
   and keys. Test that the recovery identity can access them.
3. With only the fixture marker writer active, commit marker A in a
   dedicated QA table. Bracket each commit with database UTC clock
   samples immediately before and after it.
   Choose a later whole UTC second T. Keep the database otherwise quiet.
   Wait until the database clock is strictly past T, then commit B.
   Retain both commit brackets and verify both markers on the fixture.
   Make no further changes to that source. Declare loss at a time fixed
   before the exercise, after both commits and independent of backup
   availability. If either marker missed that cutoff, invalidate the trial.
   Record the latest restorable point and the full available interval at
   loss. Compare backup lag then against the RPO. If T is still pending,
   count the wait against RTO. A later successful restore cannot erase a
   failure at loss. For a hard-loss claim require proof that all recovery
   data through T was durable outside the failed source at cutoff.
   Without this evidence mark hard loss incomplete and report delayed
   restoration separately. Stop on an expired point or exceeded time bound.

## Restore and verify

1. Start the recovery timer at the declared loss. Ask the database owner
   to restore the QA instance to T under a new isolated identifier. In
   the restore request explicitly select the approved private QA subnet
   group, disable public access and attach only security groups that
   restrict database ingress to the isolated recovery client. Enforce
   default-deny outbound networking from database creation. Before
   requesting restore, verify the effective network rules and prepare
   restore settings that disable database-side job schedulers and
   application background workers from first startup. If the profile
   cannot guarantee isolation at creation, stop before restoring.
   Confirm the resulting controls through the management plane before
   any client connects and keep them active throughout validation. Verify the
   account, region, VPC, subnets, effective ingress rules and public access
   setting on the resulting instance before connecting. Confirm that
   the endpoint and immutable resource identity differ from the source.
   On any mismatch, quarantine the target and stop before querying data.
   Grant the designated validation service access only after checking
   its identity, egress and offline holds below.
   Query A and B before migrations. Require A present and B absent. A
   bracket establishes an interval. Record provider-reported replay time
   separately, or mark exact replay time unknown. For the target RPO
   check subtract the lower bound of the verified A commit bracket from
   declared loss time. Use this conservative upper bound on data age,
   independently of provider lag. Exclude B and any unverified later
   commits. Hold if clock uncertainty could change the decision.
2. Restore EFS and other objects to new storage from the matching frozen
   set. Restore configuration and key versions through the recovery
   identity. Before any target build process or worker starts, verify
   default-deny outbound rules from the target network and identity.
   Allow only the isolated dependencies and stubs. Verify denial with a
   controlled unlisted endpoint and confirm no live provider credentials
   are accessible through configuration, restored secrets or workload
   identity. Stop if any check fails. Replace every database, listener,
   storage and callback destination with its isolated equivalent. Check roles and grants,
   direct migration access, certificate verification and runtime identity.
   Verify actual filesystem, mount, access point, bucket, prefix and
   object version identities against the isolated inventory. Use a
   separate recovery identity for copying. Restrict the target runtime
   and migration identities to the restored resources, including through
   shared storage endpoints. Before migrations or startup verify access
   to a harmless target canary and denial of source storage access
   using effective policies and a read-only QA canary. Never test by
   writing to the source. Stop if access is ambiguous.
   Validate the manifest and reconcile deletions against independent
   records covering the checkpoint through fencing. If coverage is
   incomplete, quarantine the entire scope of the gap and mark validation
   incomplete. If the affected scope cannot be bounded, keep all ingress
   closed. Do not rely on the known deletion list alone. Verify deleted records and
   objects cannot be read or downloaded before opening ingress.
3. Before any application startup, follow the
   [offline publication hold](database-backups.md#restoring-a-database-with-outbound-slack-publications)
   for every restored Slack connection. Verify both sides are offline.
   Compare unresolved sends with the independent stub ledger. Preserve
   uncertain state when evidence is insufficient. A matching message
   body cannot establish identity. Before startup, snapshot the full stub attempt log and record the independent
   ledger counts for the pre-loss send (one attempt and one effect)
   and a fresh test ID (zero of each). Never replay to find out whether a send succeeded.
4. Reconcile queued agents, interrupted runs, missed schedules and
   background deliveries offline. Do not start a controller that could
   dispatch unrelated work. If isolation cannot be enforced, stop here.
   Run migrations on the target and start the pinned build privately.
   Check readiness, task history, run artifacts, attachment bytes and
   decryption without logging plaintext. Repeat denied reads and downloads
   for deleted data through the running candidate on every supported path.
   Admit one synthetic assignment,
   verify one durable receipt, then read the result back through the API.
   Send the fresh ID through the restored application's normal publication
   path on a new connection dedicated to the stub. Verify the application
   receipt and the stub's independent attribution to this connection.
   Keep every restored connection and pre-loss delivery fenced. Direct
   stub calls cannot qualify the path. If these routes cannot be separated,
   leave the trial incomplete without sending. After all validation attempts
   settle, compare the entire stub log to the snapshot. Require an intact
   prefix and exactly one additional attempt, the authorized fresh send
   on the dedicated connection. Fail on any unexpected or unattributed
   attempt, including rejected or deduplicated calls under new IDs.
   Require exactly one receipt
   each for the fresh ID and the pre-loss ID. Require zero new attempts
   for the pre-loss ID and one attempt for the fresh ID. Include rejected
   and deduplicated attempts in these counts. Any duplicate fails the
   drill. If the ledger cannot distinguish the two or outstanding attempts
   could still act, mark the result incomplete and keep delivery fenced.
   Record this time separately from first readiness. Compare time from
   loss through verified result with RTO.
5. In a real cutover, the deployment owner stops old admission,
   schedulers, workers and dispatch, blocks new provider egress and fences
   all writers. Account for requests already in flight and reconcile
   post-T work against independent receipts after outstanding attempts
   have settled. Leave every uncertain delivery fenced on the restored
   deployment. If this cannot be enforced, keep dispatch disabled.
   Before routing traffic, reconcile all acknowledged database writes
   and object changes from T through the actual write fence against
   independent records. Preserve or replay verified changes in order
   without repeating external effects. Stop if the gap is unbounded,
   exceeds the approved loss budget or cannot be reconciled safely.
   Repeat deletion reconciliation through the actual cutover fence,
   including changes after validation. Apply the same coverage and
   quarantine rules. Verify denied reads and downloads through all
   paths. Confirm one authoritative database and storage set before
   moving traffic. Reopen admission gradually and
   observe backlog and delivery. On regression close ingress, stop
   writers and preserve new writes before choosing a recovery point.
   Never switch back to a stale writable copy. In this drill leave real
   traffic untouched and remove only inventoried disposable resources.

## Restart and capacity evidence

Keep these trials separate from restore timing.

- For [#621](https://github.com/groktopus/proprio/issues/621), extend the
  [deployed audit exercise](../.github/workflows/deployed-audit-reconstruction.yml)
  in isolated staging. Record the accepted effect before shutdown. Hold
  one late worker through its deadline, require the named timeout and
  bounded exit, then verify readiness, durable receipts, unresolved work
  and a single effect after restart. Ordinary graceful restart alone
  leaves this gate open.
- For [#180](https://github.com/groktopus/proprio/issues/180), review
  each plan independently. The default ramp exceeds this scope. These
  commands exercise only the planner on loopback.

  ```sh
  node scripts/scale-agents-ramp.ts --dry-run --target-kind local --base-url http://127.0.0.1:34871 --steps 10
  node scripts/scale-agents-ramp.ts --dry-run --target-kind local --base-url http://127.0.0.1:34871 --steps 50
  ```

  For an approved hosted run, validate the target guard, workload, agent,
  budget and stop rules. Supply the instance-admin metrics URL ending in
  /api/instance/server-metrics via PROPRIO_SCALE_METRICS_URL and the
  approved credential via PROPRIO_SCALE_METRICS_TOKEN. Verify the sample
  source covers every serving process. Keep credentials out of evidence.
  Save offered and completed tasks, retries, event lateness, pre-handler
  and board latency, main-thread CPU, lease misses, spend and cleanup.
  Stop on a failed criterion, uncontrolled backlog, lease miss or connection
  exhaustion. Drain and verify recovery. Missing metrics and an untested
  process-kill criterion remain incomplete. Require a reviewed pass at
  10 before 50. Failed or incomplete gates block escalation. Review
  separate process-kill evidence alongside the ramp and preserve its
  original verdict. Match the candidate image digest, topology and worker,
  scheduler and database configuration. Any mismatch or missing provenance
  leaves the gate incomplete until the exercise passes on that candidate.
  A 200-agent test needs a new decision.
- For [#189](https://github.com/groktopus/proprio/issues/189), record
  steady, mixed release and post-drain backend peaks, reservations,
  migration activity, dedicated waits, over-limit admissions, lock waits
  and the first headroom alert and clearance. Separate pooler clients
  from server backends. Check continuity on both sides of the rollout.

Publish a sanitized record per trial with date, operator, revision,
topology, predeclared limits, actual timings, control and treatment counts,
observed gaps, cleanup result and evidence links. Record pass, fail or
incomplete for each gate and identify who owns any remaining condition.
