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
| `database_backup_stale` or `database_backup_missing` | The latest local published archive exceeds `PROPRIO_DB_BACKUP_MAX_AGE_HOURS`, or there is no published archive. Staging files do not count. | Check the last successful backup and scheduler logs on the host or in authorized operator health. Check the backup destination and fix the reported cause, then run a backup using the same configuration. Verify a new archive was published and received wherever you keep recovery copies. |
| `database_backup_last_failure` | An external backup wrapper recorded a failure. A recent local archive does not clear this alert. | Inspect the wrapper's local logs. Repair the failing step and confirm the full backup workflow succeeded before its owner removes the marker. Do not clear it just to silence the alert. |
| `storage_low_space` | Available bytes on the named filesystem are below its floor. | Run `df -h -- <mount>` and `findmnt --mountpoint <mount>` on the host to confirm which filesystem is affected. Add capacity or identify safe, recoverable cleanup candidates before deleting anything. Do not delete active worktrees, database files, or the last recovery copy. Check that headroom stays above the floor and that agent work can write on the recovered filesystem. |
| `database_backup_check_failed`, `backup_probe_unavailable` or `storage_probe_unavailable` | The monitor cannot verify the signal. A missing mount, failed health request, or disabled backup health is not a recovery. | Check the local app and monitor journal. Verify backup health is enabled and the configured volumes are mounted. Restore visibility before relying on a clear. |

Set `PROPRIO_DB_BACKUP_MAX_AGE_HOURS` on Proprio to match the acceptable age
of your local recovery point, allowing for the scheduled interval and normal
runtime. The built-in scheduler logs its own errors; without a wrapper's
failure marker, this profile detects missed backups from freshness, not
immediately from a scheduler error. If you already operate an external job,
have it write a private failure marker on failure (for example, a generic
message without backup output) and remove it only after a confirmed success.
Point `PROPRIO_DB_BACKUP_ALERT_FILE` at that marker. Keep backup health enabled.
See [automatic backups](database-backups.md) for the existing settings and CLI.

Map the application, instance data, workspace, and backup locations with
`findmnt --target <actual-path>`. For containers, look up host-side bind mount
and volume source paths first. Configure each distinct backing mount of those
data paths, not just the application's installation filesystem. The script
expects mount points, not subdirectories. Choose a free-space floor in MiB
that leaves room for writes until someone can respond, including space needed
to make the next backup. The sample numbers are not deployment defaults. This
probe measures bytes, not quotas, inodes or remote storage capacity.

## Run and schedule the example

Use Node 24+, GNU `df`, and util-linux `findmnt`. Place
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
Use an operator-owned loopback relay or an HTTPS receiver. The example sends
no credentials; let a local relay own any provider credentials. Neither
endpoint follows redirects. Use non-sensitive resource labels and a separate
receiver route per instance if the recipient needs to distinguish hosts.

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

First run the same command the service will use, with its state directory
already present:

```sh
node /opt/proprio/self-host-storage-alerts.mjs \
  /etc/proprio/storage-alerts.json /var/lib/proprio-storage-monitor
```

For systemd, create a service (`proprio-storage-monitor.service`) and matching
timer. The service account in this example must already exist.

```ini
[Service]
Type=oneshot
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
service. The poll interval contributes up to one interval to detection after
the source first reports the condition, plus probe and delivery latency. Slack
in the backup schedule also affects when Proprio's age threshold is crossed.
The monitor checks independent signals even if another signal cannot be read.

An initial healthy result is quiet. Changed conditions produce a `firing` or
`unknown` event; confirmed healthy after a reported condition produces
`cleared`. A failed delivery is visible in the service journal and is retried
if the condition persists next poll. A failed state write is visible in the
journal and does not stop delivery to the receiver. The receiver may get
duplicates if the monitor cannot record acknowledgments. No historical
outage is guaranteed to be delivered if it ends between successful polls.
Monitor the timer and receiver separately, since this process cannot use a
failed receiver to report its own delivery outage.

## Confirm recovery

Check both the receiver's clear event for the same resource and the source
evidence above. A fresh backup is not proof of a successful restore. See
[restore rehearsal (#134)](https://github.com/groktopus/proprio/issues/134),
[agent-run reliability objectives (#135)](https://github.com/groktopus/proprio/issues/135)
and [load and dependency-fault qualification (#136)](https://github.com/groktopus/proprio/issues/136).
