# PostgreSQL connection headroom during a rolling change

Measure the database connection envelope before a rolling change. Use the
deployment's release pair, connection settings, workload, and pooler mode in a
disposable environment. Record the configured limit and available connections
through steady state, migration, old and new process overlap, and drain.

## Run the Linux pilot

From `server/` in a prepared checkout on Linux:

```sh
PROPRIO_LINUX_ROLLING_OVERLAP=1 pnpm exec vitest run --disableConsoleIntercept \
  src/__tests__/linux-database-rolling-overlap.test.ts
```

Use a clean shell without deployment credentials or a test database admin URL.
The fixture starts a disposable loopback PostgreSQL cluster. It opens separate
outgoing and incoming database owners, starts local process agents through the
heartbeat service, and leaves the outgoing agent active during a real migration.
It initializes an empty database by running the normal migrator against
a private copy of the migration set ending at `0521_jazzy_natasha_romanoff`.
The fixture checks that the target migration set ends at
`0522_aromatic_firestar` and that this is the only pending migration.
An outgoing transaction holds a conflicting lock when the normal migration
entry point applies it. The diagnostic sample can observe the relation lock
wait and the separate migration backend.

The fixture checks threshold crossing and recovery with a floor derived from
the steady sample. It forces a dedicated-client waiter over its configured
limit and opens the incoming pools. Headroom drops below the floor. After
both agent runs and the dedicated work drain, the test samples once immediately
before the outgoing owner's pools close and once immediately after, with
incoming demand held constant. Both process agents persist their output. Alert delivery needs separate
verification through the deployment's monitoring system.

This is connection overlap between real database owners plus a real schema
migration. Both owners use one Proprio source revision in one test process.
The process agents execute as separate child processes. Full controller
process startup, separate release binaries, runner adoption, and deployment
traffic are outside this pilot. Use the procedure below to qualify a rolling
release.

## Measure and set the rollout gate

1. Record the release revisions, PostgreSQL version, server and worker counts,
   per-process pool sizes, and the separate migration identity if used. Record
   the normal and reserved connection limits and every other PostgreSQL
   workload sharing those slots.
2. Measure a representative steady interval and a rollout that includes the
   period with both process generations open. Count PostgreSQL backends across
   the cluster, including monitoring, migrations, and other users. Sample
   continuously through admission, migration, overlap, and drain. On a pooler
   deployment, collect client connection counts from the pooler and backend
   counts from PostgreSQL. Size each limit separately.
3. Compute a conservative ordinary-role headroom as `max_connections` minus
   `superuser_reserved_connections`, any normal-role-inaccessible
   `reserved_connections`, and the sampled client backends. Count all client
   backends for a conservative result, including backends using reserved roles.
   Subtract an operator buffer for non-Proprio demand and measurement error.
4. Compare the observed peak with the
   [configured connection budget](DATABASE.md#client-tuning-optional). Budget
   for each concurrent process and a separate migration owner if configured.
   Add rollout burst and timed-out dedicated admissions to the plan. Use the
   measured value to test the estimate. Keep capacity for idle sessions that
   the pools retain after bursts.
5. Set a headroom floor with the deployment owner based on the next permitted
   rollout step and the emergency buffer. In the disposable environment, drive
   the value below the floor, verify alert delivery, and verify clearance after
   draining or reducing the fixture demand. In deployment, stop admitting new
   replicas at the floor, identify the session sources and blockers, and wait
   for clearance before continuing.
6. Verify controller and runner continuity using known in-flight work. Check
   that the same work settles, that a new run can complete, and that the
   database records both outputs. When the sample is long enough, track
   database and relation size, dead tuples, autovacuum timing, and vacuum
   progress. Leave growth and vacuum rate conclusions open for short samples.

## Use existing diagnostics

- Use `pg_stat_activity` and `pg_blocking_pids` to confirm backend counts,
  idle-in-transaction sessions, and wait chains. Proprio's session report
  groups sessions by application name and state and returns redacted lock and
  transaction details. The stalled runner-event logs already use database
  session diagnostics.
- Use one main pool application name per boot. Private and dedicated
  application names identify their function. When they are shared across
  process generations, use process telemetry or distinct deployment identities
  for attribution. Keep the migration application's backend visible.
- `dedicatedDbConnectionStats` exposes in-process queue and admission counters,
  including timed-out and nested over-limit admissions. Export the counters per
  owner and add a per-acquisition queue duration histogram for deployment-level
  alerting. The fixture measures one wait around the acquisition call.
- Sample `pg_database_size`, `pg_stat_user_tables` and
  `pg_stat_progress_vacuum` over a representative workload window for a growth
  and vacuum baseline. The pilot captures database size at each stage.

## Pilot record for 2026-12-31

Ubuntu 24.04 x86-64, Node 24.24.0, PostgreSQL 18.1 on loopback with no pooler. Both
database owners ran Proprio source revision
`cc7b4ed4758715f8dea1b0a041a59772e5fb27df`.
Fixture SHA-256 was `b5cfe3bf58caf8ae937b46196da7452a4bac1df1886f85d50f464af0a2f39e3e`. The migrator applied
`0522_aromatic_firestar.sql`. The cluster had 100 total connections, 3 reserved
for superusers, and 0 other reserved slots. Each owner configured 2 main-pool
connections, 1 dedicated slot, a 200 ms dedicated admission wait, and no idle
timeout. The computed connection budget was 19 per owner before timed
over-limit admissions. Each backend is one direct client session.

| Stage | Client backends | Ordinary headroom | Database bytes |
| --- | ---: | ---: | ---: |
| Outgoing steady workload | 7 | 90 | 35,354,303 |
| Overlap with migration waiting on a relation lock | 13 | 84 | 35,387,071 |
| Both agent processes active after migration | 15 | 82 | 35,403,455 |
| Work drained just before closing outgoing pools | 15 | 82 | 35,772,095 |
| Outgoing pools closed | 10 | 87 | 35,772,095 |

The exercise floor was 87 slots. Headroom crossed below the floor during
overlap and was still at 82 after work drained. Closing the outgoing owner
returned headroom to 87. The
migration report captured one blocker on a relation lock. None of the samples
showed a transaction more than 30 seconds old. The deliberate dedicated
acquisition waited 210 ms. During the fixture, the incoming owner's queue
recorded 3 timed over-limit admissions with peak dedicated use of 3. The old
run was still active during the migration wait and succeeded after release.
The new run started after migration while the old run was still active and
also succeeded. Both output excerpts were present in persisted run state.

For this fixture, compare the 15 observed backends with the 38 slots from two
configured owners before migration, monitoring and over-limit allowances. Keep
the additional budget for rollout sizing since this workload opened only part
of each owner's private pools and used no background listeners. The pilot
ran too briefly to establish a vacuum or growth rate. The size samples record
footprint only. The process agents also reported that runtime connection
tools were unavailable, as the fixture uses no live external connections.
