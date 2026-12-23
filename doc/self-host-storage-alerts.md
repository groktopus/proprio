# Backup and storage alerts for one Linux host

This optional profile checks the existing backup health signal and available
bytes on the filesystems that actually store your data. It does not change
Proprio, expose a new endpoint, or clean up any files. The deployment operator
owns its cadence, thresholds, state directory, notification receiver and
response. Use a monitor on the storage host, in the same mount namespace as the
paths you configure.

## Choose signals and first actions

| Signal | What it means | First action for the on-call operator |
| --- | --- | --- |
| `database_backup_stale` or `database_backup_missing` | The latest local published archive exceeds `PROPRIO_DB_BACKUP_MAX_AGE_HOURS`, or there is no published archive. Staging files do not count. | Check the last successful backup and scheduler logs on the host or in authorized operator health. Fix the reported cause. Run `proprio db:backup --dir /path/to/monitored-backups` with the right instance configuration. Verify a new archive was published and received wherever you keep recovery copies. |
| `database_backup_last_failure` | An external backup wrapper recorded a failure. A recent local archive does not clear this alert. | Inspect the wrapper's local logs. Repair the failing step and confirm the full backup workflow succeeded before its owner removes the marker. Do not clear it just to silence the alert. |
| `storage_low_space` | Available bytes on the named filesystem are below its floor. | Run `df -h -- <mount>` and `findmnt --mountpoint <mount>` on the host to confirm which filesystem is affected. Add capacity or identify safe, recoverable cleanup candidates before deleting anything. Do not delete active worktrees, database files, or the last recovery copy. Check that headroom stays above the floor and that agent work can write on the recovered filesystem. |
| `database_backup_check_failed`, `backup_probe_unavailable` or `storage_probe_unavailable` | The monitor cannot verify the signal. A missing mount, failed health request, or disabled backup health is not a recovery. | Check the local app and monitor journal. Verify backup health is enabled and the configured volumes are mounted. Restore visibility before relying on a clear. |
| `storage_identity_unavailable` | The current filesystem cannot be verified or does not match the owner of an open incident. | Check the active mount and the original incident separately. Restore the original filesystem if appropriate, or follow the [resource cutover steps](#change-or-retire-a-monitored-resource). |

Set `PROPRIO_DB_BACKUP_MAX_AGE_HOURS` on Proprio to match the acceptable age
of your local recovery point, allowing for the scheduled interval and normal
runtime. The built-in scheduler logs its own errors; without a wrapper's
failure marker, this profile detects missed backups from freshness, not
immediately from a scheduler error. If you already operate an external job,
have it write a private failure marker on failure (for example, a generic
message without backup output) and remove it only after a confirmed success.
Point `PROPRIO_DB_BACKUP_ALERT_FILE` at that marker. Keep backup health enabled.
See [automatic backups](database-backups.md) for the existing settings and CLI.
Pass `--dir` explicitly when recovering from the CLI. The CLI does not read
the server's `PROPRIO_DB_BACKUP_DIR` override.

Map the application, instance data, workspace, and backup locations with
`findmnt --target <actual-path>`. For containers, look up host-side bind mount
and volume source paths first. Configure each distinct backing mount of those
data paths, not just the application's installation filesystem. The script
expects the exact mount point reported by `findmnt`, not a subdirectory or a
symlink alias. Paths with a literal `..` component are rejected, even if that
component appears to lead to a valid mount. Choose a free-space floor in MiB
that leaves room for writes until someone can respond, including space needed
to make the next backup. The sample numbers are not deployment defaults. This
probe measures bytes, not quotas, inodes or remote storage capacity.

## Run and schedule the example

Use Node 24+, GNU `df` and `stat`, and util-linux `findmnt`. Place
[`self-host-storage-alerts.mjs`](../scripts/self-host-storage-alerts.mjs) on the
host. Give a dedicated, unprivileged service account read access to the monitor
configuration and write access to its private state directory. It needs neither
Proprio credentials nor access to backup contents. Keep the state directory
off the filesystems it watches where practical.

Example `/etc/proprio/storage-alerts.json` (adjust ports, mounts and values):

```json
{
  "healthPort": 3100,
  "receiver": "http://127.0.0.1:9310/storage-alerts",
  "storage": [
    { "label": "instance", "mount": "/var/lib/proprio", "minAvailableMiB": 4096 },
    { "label": "workspace", "mount": "/srv/workspaces", "minAvailableMiB": 8192 }
  ]
}
```

`receiver` accepts JSON via HTTP POST and acknowledges delivery with a 2xx.
Use an operator-owned loopback relay or an HTTPS receiver. Do not put credentials
in the URL. Let the relay own any provider credentials. Both connections go
directly to their destination without environment proxies or redirects.
Use non-sensitive resource labels and a separate receiver route per instance
if the recipient needs to distinguish hosts.
Group events by route, signal and resource. The signals `storage` and
`storage_manual` for the same alias are **different incidents**. Configure the
receiver to accept both, never merge them, and deduplicate repeated manual
notices as updates to the same manual incident.

The health request is always directly to `127.0.0.1:<healthPort>/api/health`.
Authenticated deployments return the redacted backup warning codes to anonymous
requests. In a loopback-only `local_trusted` instance the local response can
contain more detail; this monitor never logs or forwards the response. Do not
expose a trusted-mode health endpoint to make the probe work. The only webhook
fields are the signal, configured resource alias, status and allowlisted
condition codes. For example:

```json
{"signal":"backup","resource":"database","status":"firing","conditions":["database_backup_stale"]}
```

Before enabling the timer, create the private state directory and test it as
the service account:

```sh
node /opt/proprio/self-host-storage-alerts.mjs \
  /etc/proprio/storage-alerts.json /var/lib/proprio-storage-monitor --check-state
```

This check writes, syncs, renames and reads back a scratch file in the intended
writable directory. The directory itself may be a mount point, but the monitor
must be able to replace `observations.json`. Preflight rejects a file mount at
that path without changing live observations or contacting the receiver. Each
write uses a fresh private temporary file, so a leftover `observations.json.tmp`
from an older version is ignored and left untouched. A healthy
initial poll alone does not prove state can be saved. Run the normal poll as
the service account after the check passes. After enabling the timer,
[pause scheduled checks](#pause-scheduled-checks) before running a manual poll
or another state preflight.

```sh
node /opt/proprio/self-host-storage-alerts.mjs \
  /etc/proprio/storage-alerts.json /var/lib/proprio-storage-monitor
```

Also test delivery as the service account, even if every source is healthy:

```sh
node /opt/proprio/self-host-storage-alerts.mjs \
  /etc/proprio/storage-alerts.json --test-receiver
```

Confirm the test event appeared in the intended receiver. Treat
`{"signal":"monitor","resource":"receiver","status":"test","conditions":[]}`
as a delivery test, not an incident. This command does not check sources,
change state or open an alert. Verify the receiver's routing will not page for
test events before sending one.

For systemd, create a service (`proprio-storage-monitor.service`) and matching
timer. The service account in this example must already exist. Use an absolute
path to a Node 24+ binary that the account can run. Keep `StateDirectory` and
the script's state argument in sync.

```ini
[Service]
Type=oneshot
TimeoutStartSec=30s
TimeoutStopSec=5s
User=proprio-monitor
StateDirectory=proprio-storage-monitor
StateDirectoryMode=0700
ExecStart=/usr/bin/node /opt/proprio/self-host-storage-alerts.mjs /etc/proprio/storage-alerts.json /var/lib/proprio-storage-monitor
```

```ini
[Timer]
OnBootSec=1min
OnUnitActiveSec=1min
AccuracySec=1s

[Install]
WantedBy=timers.target
```

Start and check the service before enabling the timer. Schedule only one
instance per state directory; systemd does not overlap runs of the same
service. For the two-mount example, the parallel backup and storage probes
have a five-second budget. The three possible deliveries (one backup and two
storage) are sequential, with up to five seconds per request. This leaves ten
seconds of the 30-second start timeout for startup, state writes and other
overhead when every signal changes. If you monitor more mounts, budget five
seconds for concurrent probes plus five seconds per possible delivery (each
mount and the backup), then add margin for startup and state I/O. Adjust the
timeout and timer interval together so normal polls finish before the next tick.

If polls start and finish on schedule, allow up to one poll interval plus
timer and scheduling slack, probe time and delivery time after the condition
is observable at the source. This is not a bound when polls fail or are
missed. The backup schedule also affects when the age threshold is crossed.
The monitor checks independent signals even if another signal cannot be read.
Each storage sample has a five-second deadline. A mount helper that does not
finish produces `storage_probe_unavailable` and does not hold the poll open.

If the oneshot exceeds its start timeout, systemd reports a timeout and
requests termination, escalating to a kill after the stop timeout if needed.
The interrupted poll may not deliver all events. Linux may defer even a
kill while a process is stuck in uninterruptible I/O. The service may show
`failed` while processes are still alive. Investigate the filesystem rather
than starting another poll; lingering processes can interfere with later runs.
Follow the drain checks below before writing state manually.

Monitor failed runs and the time since the last successful completion
independently of the receiver. Healthy polls send no events, so receiver
silence does not prove polling still works. For a first check, inspect the
timer and service status plus the unit journal:

```sh
systemctl list-timers --all proprio-storage-monitor.timer
systemctl status proprio-storage-monitor.service
journalctl -u proprio-storage-monitor.service
```

### Pause scheduled checks

Before a manual poll, state preflight, reconciliation, receiver rotation or any
other change to the monitor's state, stop the timer:

```sh
sudo systemctl stop proprio-storage-monitor.timer
systemctl show -p ActiveState -p ControlGroup proprio-storage-monitor.service
systemctl list-jobs --no-legend
sudo systemd-cgls --all --no-pager --unit proprio-storage-monitor.service
```

Stopping the timer does not stop a running oneshot service. Wait for the
service to show `inactive` or `failed` and for the job list to show no start
job for `proprio-storage-monitor.service`. Also confirm that the service's
cgroup and all its subgroups contain no processes, even if the unit shows
`failed`. systemd may remove the cgroup after it empties; a confirmed removal
also satisfies this check. Do not treat an inspection error or an empty
`ControlGroup` value alone as proof. Recheck all three conditions immediately
before proceeding. If you cannot confirm any of them, leave the timer stopped
and resolve the issue before polling manually or writing state. Run only one
maintenance command at a time against the state directory.

After the manual work is finished, restore the timer if it was running:

```sh
sudo systemctl start proprio-storage-monitor.timer
```

### Delivery failure and reconciliation

An initial healthy result is quiet. Changed conditions produce a `firing` or
`unknown` event; confirmed healthy after a reported condition produces
`cleared`. The monitor records pending transitions before delivery. After a
failed delivery or acknowledgment write, it resends the current observation,
including a clear if the source recovered. The receiver should treat repeated
events for the same signal and resource as updates to one incident. Never
resolve an incident on `unknown`; only `cleared` confirms recovery. An outage
entirely between polls can go undetected. Monitor the timer and receiver
separately because the monitor cannot use a failed receiver to report its own
delivery outage.

If the state file cannot be read or its format is invalid, the monitor
reports a failure in the journal. It keeps the file unchanged and still sends
current problems, but neither clears nor deduplicates those events.
[Pause scheduled checks](#pause-scheduled-checks), preserve the file privately,
and restore a readable, valid state file or move the unusable file out of the
state directory. Compare open receiver
incidents with current observations, then use the reconciliation command below
only for incidents that remain open after the source has recovered.

If the monitor cannot both verify a pressure event's filesystem owner and
durably save the pending intent, it exits nonzero and routes that pressure to
`storage_manual:<label>` instead of updating `storage:<label>`. This includes
known low space on a replacement or unverified filesystem. It does not send
pressure to the managed key and still attempts delivery for backup and other
mounts. If the state rename succeeded but its directory sync failed, the new
record may be visible without being durable. Do not assume it proves delivery.
The monitor withholds managed storage clears while it cannot sync their
pending state. A visible pending owner is still treated conservatively: a
replacement mount cannot clear an incident attributed to the original.
A manual event always includes `storage_low_space`; it can also
include `storage_identity_unavailable`. The monitor can resend the manual
notice on every affected poll, including after a lost reply. It never sends
a clear for the manual key. Assign an operator to verify the original affected
filesystem and confirm closure at the receiver. If normal managed reporting
resumes, continue tracking the manual incident independently until closure.

Once state is writable again, check the receiver for incidents that might
have lost their local record. For a managed incident still open after recovery,
[pause scheduled checks](#pause-scheduled-checks). Use the same service
account, configuration and state directory to reconcile that resource:

```sh
node /opt/proprio/self-host-storage-alerts.mjs \
  /etc/proprio/storage-alerts.json /var/lib/proprio-storage-monitor \
  --reconcile=backup:database
```

For storage, use `--reconcile=storage:<label>`. It sends a clear only when
there is a recorded incident and the monitor can confirm recovery, including
any recorded filesystem identity. If a complete write outage left no storage
record, or if the older record does not identify the original filesystem,
verify the original source independently and reconcile or retire the incident
at the receiver instead. Do not use the current mount's health as proof of
recovery. Check the receiver and restore the timer when maintenance is done.

### Change or retire a monitored resource

The receiver groups events by its route, signal and resource alias. An alias
on one route names one monitored resource, not a position in the configuration.
Do not reuse an alias for a different mount. The monitor stores a local
fingerprint of the configured mount path and binds outstanding pressure to a
separate filesystem fingerprint. It uses mount IDs only to catch a change
during a single sample. Across polls, it prefers the filesystem UUID; when
there is no UUID, it uses the filesystem type, source and a nonzero kernel
filesystem ID. A routine remount does not block recovery if that fingerprint
is unchanged. The fallback is not guaranteed to be stable on every filesystem,
and cloned filesystems can share identifiers. Use a fresh alias when you know
the underlying resource has changed, even if its identifiers match. Paths,
sources, UUIDs, filesystem IDs and fingerprints stay local.

If the configured path differs from the recorded path, or older state did not
record a path, the monitor logs the alias and skips it. If the path still
matches but the filesystem cannot be verified, it reports `unknown` with
`storage_identity_unavailable` or sends a separate `storage_manual` event if
it detects pressure. The monitor exits nonzero without clearing or taking
ownership of the previous incident. Other resources still report
normally. A healthy sample from the verified original filesystem can clear
the incident; legacy pressure without verified identity and pressure recorded
with no usable identifier require receiver-side handling.

Some older state files mark an observation as pending but explicitly mark
the filesystem as visibility-only, without saying whether the pending event
was only a visibility warning. The monitor also cannot trust a low-space
record that claims to be visibility only. It quarantines just that alias:
it logs the alias and exits nonzero
without changing its record or sending an event for it. Backup and other
aliases still report and clear normally. After draining the timer and
service, restore known-good state if available, or verify the original
incident independently and reconcile or retire it at the receiver. Use a
fresh alias to resume coverage when the old binding cannot be verified;
do not guess a binding or edit the quarantined record by hand. A path-only
record with no filesystem field instead follows the `unknown` behavior above;
acknowledging that update does not give the monitor an owner or enable a clear.

Before moving or removing a mount, [pause scheduled checks](#pause-scheduled-checks)
and review open incidents on the receiver. With the original configuration,
reconcile the old resource if its source is confirmed healthy. If it is
unhealthy, unavailable, or has legacy state without a verified binding,
transfer incident ownership at the receiver. Close an old incident there
only after independently confirming recovery or formally retiring that source.
Do not use the new mount's health to close the old incident. Use a fresh alias
for the replacement, poll manually to verify its observation, and restore the
timer. Changing the free-space floor for the same mount does not require a new
alias. If you replace a volume at the same mount path, also use a fresh alias.

### Change the receiver

[Pause scheduled checks](#pause-scheduled-checks) before changing the receiver
or state directory. List the open incidents on the old receiver. Give each
one a named operator or receiver-side owner who can verify recovery of the
original source and confirm the receiver has acknowledged closure. Keep that
responsibility until closure, even if you transfer the incident. Do not
transfer open incidents into keys the new monitor will manage. If the old and
new routes share an incident store, isolate the new route's incident keys or
wait for the receiver to confirm closure of all overlapping incidents before
starting the new monitor. A different URL alone does not guarantee isolation.

A changed URL starts new observations without copying old acknowledgments.
The first ordinary poll saves the changed receiver even if it has no events.
On a quiet retry it confirms directory sync without rewriting the state.
Seeing the new receiver ID on disk is not proof of a durable change.
If the receiver changes behind the same URL, use a fresh private state
directory. Use a distinct route and state directory when repointing the
profile at a different Proprio instance. Run `--check-state` and
`--test-receiver`, then run one manual poll. Do not restore the timer until
that poll succeeds. If the receiver change cannot be saved, repair the state
directory and repeat the poll, or use a fresh private state directory. A
successful healthy poll reports no events. The new monitor
does not inherit or guarantee closure of pre-cutover incidents, and storage
reconciliation cannot clear an incident without its recorded identity. Keep
access to manually owned incidents until the receiver confirms closure.

## Confirm recovery

Check both the receiver's clear event for the same resource and the source
evidence above. A fresh backup is not proof of a successful restore. See
[restore rehearsal (#134)](https://github.com/groktopus/proprio/issues/134),
[agent-run reliability objectives (#135)](https://github.com/groktopus/proprio/issues/135)
and [load and dependency-fault qualification (#136)](https://github.com/groktopus/proprio/issues/136).
