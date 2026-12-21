#!/bin/sh
set -e

# Timestamped progress lines make the pre-start phase (container start to
# the first app log line) measurable from the container log alone.
log() {
    echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) docker-entrypoint.sh: $*"
}

if [ "${PROPRIO_GITHUB_DEVICE_CONTAINER:-}" = true ] && [ -n "${PROPRIO_GITHUB_DEVICE_PRIVATE_KEY:-}" ]; then
    printf '%s\n' 'docker-entrypoint.sh: GitHub App setup requires a protected key file in Compose. Remove PROPRIO_GITHUB_DEVICE_PRIVATE_KEY and recreate the service.' >&2
    exit 1
fi

log "starting"

if [ "${PROPRIO_GITHUB_DEVICE_ENABLED:-}" = true ] && [ "${PROPRIO_GITHUB_DEVICE_LEGACY_KEY_CONFIGURED:-}" = true ]; then
    log "GitHub App setup requires PROPRIO_GITHUB_DEVICE_PRIVATE_KEY_FILE. Remove PROPRIO_GITHUB_DEVICE_PRIVATE_KEY from the Compose environment and recreate the service."
    exit 1
fi

# Capture runtime UID/GID from environment variables, defaulting to 1000
PUID=${USER_UID:-1000}
PGID=${USER_GID:-1000}

if [ "${PROPRIO_GITHUB_DEVICE_CONTAINER:-}" = true ] && [ "${PROPRIO_GITHUB_DEVICE_ENABLED:-}" = true ]; then
    if [ "${PROPRIO_GITHUB_DEVICE_KEY_OVERLAY:-}" != true ]; then
        log "GitHub App setup requires the GitHub App Compose override for this layout. See doc/DOCKER.md."
        exit 1
    fi
    if [ "$(id -u)" -ne 0 ] || [ "$#" -ne 2 ] || [ "${1:-}" != node ] \
        || [ "${2:-}" != server/dist-runtime/index.mjs ] || [ -n "${NODE_OPTIONS:-}" ]; then
        log "GitHub App setup requires the default root-start Compose command (node server/dist-runtime/index.mjs) with NODE_OPTIONS unset."
        exit 1
    fi
    if ! [ "$PUID" -gt 0 ] || ! [ "$PGID" -gt 0 ]; then
        log "GitHub App setup requires positive USER_UID and USER_GID values."
        exit 1
    fi
    case "$(cat /proc/sys/kernel/yama/ptrace_scope 2>/dev/null || true)" in
        1|2|3) ;;
        *)
            log "GitHub App setup requires Linux Yama kernel.yama.ptrace_scope of 1, 2 or 3."
            exit 1
            ;;
    esac
fi

# Without root we can neither remap the node user (usermod/groupmod/chown)
# nor switch users (gosu needs CAP_SETUID/CAP_SETGID), so exec directly.
# This covers Kubernetes restricted PodSecurity (runAsNonRoot + runAsUser)
# as well as platforms that assign arbitrary UIDs (e.g. OpenShift); for the
# latter a UID/GID mismatch is unfixable here, so warn instead of letting
# usermod fail cryptically and keep volume-permission issues diagnosable.
if [ "$(id -u)" -ne 0 ]; then
    if [ "$(id -u)" -ne "$PUID" ] || [ "$(id -g)" -ne "$PGID" ]; then
        echo "docker-entrypoint.sh: running unprivileged as $(id -u):$(id -g); cannot remap to requested ${PUID}:${PGID}" >&2
    fi
    log "starting app as $(id -u):$(id -g)"
    exec "$@"
fi

# Adjust the node user's UID/GID if they differ from the runtime request.
#
# `usermod -u` and `usermod -g` also re-own every file under the user's home
# directory. When that home is the app home (the data volume), the walk can
# take minutes on a large home, and the app cannot start until it ends. In
# that case the remap runs while the home points at a placeholder path that
# does not exist, so usermod changes only the account, and the ownership probe
# below repairs the app home when the IDs really changed (the home directory
# itself then has the old owner, which the shallow probe detects on the same
# boot). A passwd home outside the app home is not covered by that probe, so
# it keeps the plain usermod behavior, which re-owns it.
#
# The placeholder embeds the original home, so a boot that stops between the
# two usermod -d calls is repaired on the next start of the same container.
remap_home_prefix="/nonexistent/proprio-uid-remap"
node_home="$(getent passwd node 2>/dev/null | cut -d: -f6 || true)"
case "$node_home" in
    "$remap_home_prefix"/*)
        node_home="${node_home#"$remap_home_prefix"}"
        echo "Restoring node home to $node_home after an interrupted remap"
        usermod -d "$node_home" node
        ;;
esac

remap_uid=0
remap_gid=0
[ "$(id -u node)" -ne "$PUID" ] && remap_uid=1
[ "$(id -g node)" -ne "$PGID" ] && remap_gid=1
app_home="${PROPRIO_HOME:-/proprio}"
move_home=0
if { [ "$remap_uid" -eq 1 ] || [ "$remap_gid" -eq 1 ]; } \
    && [ -n "$node_home" ] && [ "${node_home%/}" = "${app_home%/}" ]; then
    move_home=1
    usermod -d "$remap_home_prefix$node_home" node
fi

if [ "$remap_uid" -eq 1 ]; then
    echo "Updating node UID to $PUID"
    usermod -o -u "$PUID" node
fi

if [ "$remap_gid" -eq 1 ]; then
    echo "Updating node GID to $PGID"
    groupmod -o -g "$PGID" node
    usermod -g "$PGID" node
fi

if [ "$move_home" -eq 1 ]; then
    usermod -d "$node_home" node
fi

# Ensure the app home is owned by the runtime user BEFORE dropping
# privileges -- not only after a UID/GID remap. A freshly mounted volume
# (Docker named volume, Railway volume, Kubernetes PV) arrives root-owned
# and shadows the image's build-time chown, so with the default UID the old
# remap-only condition dropped privileges onto an unwritable home and the
# server crashed on its first mkdir.
#
# A full-tree probe costs one stat per file. On a home with many agent
# worktrees and node_modules trees that is minutes of boot time, so the
# probe is tiered:
#  1. A shallow probe (the home and its first few levels) runs on every
#     boot. It catches a fresh root-owned mount and a UID/GID remap, because
#     both change the owner of the home directory itself.
#  2. A full-tree probe runs only when the marker file below is missing or
#     records a different node UID/GID. It catches a mismatch deeper in the
#     tree (init containers, backup restores, files written before a remap,
#     the first boot after an upgrade from an older image).
# Any mismatch repairs the whole tree. After a clean probe or a repair, the
# marker records the verified node UID/GID, so later boots skip the full
# walk. Delete the marker to force a full probe on the next boot.
home_dir="${PROPRIO_HOME:-/proprio}"
ownership_marker="$home_dir/.proprio-ownership-verified"
ownership_shallow_depth=3

# Sets needs_repair=1 when any entry is not node:node, and probe_failed=1
# when find exits non-zero (for example, an I/O error), so an incomplete
# walk is never recorded as verified. The arguments bound the walk (empty
# for the full tree); -quit stops at the first mismatch.
probe_ownership() {
    if ! first_mismatch="$(find "$home_dir" "$@" \( ! -user node -o ! -group node \) -print -quit 2>/dev/null)"; then
        probe_failed=1
        log "ownership probe of $home_dir failed; it will run again on the next boot"
    fi
    if [ -n "$first_mismatch" ]; then
        needs_repair=1
    fi
}

if [ -d "$home_dir" ]; then
    expected_marker="v1 $(id -u node):$(id -g node)"
    current_marker="$(cat "$ownership_marker" 2>/dev/null || true)"
    needs_repair=0
    probe_failed=0
    probe_ownership -maxdepth "$ownership_shallow_depth"
    if [ "$needs_repair" -eq 0 ] && [ "$current_marker" != "$expected_marker" ]; then
        log "full ownership probe of $home_dir (no current marker)"
        probe_started=$(date +%s)
        probe_ownership
        log "full ownership probe finished in $(( $(date +%s) - probe_started ))s"
    fi

    if [ "$needs_repair" -eq 1 ]; then
        log "repairing ownership of $home_dir to node:node"
        repair_started=$(date +%s)
        chown -R node:node "$home_dir"
        log "ownership repair finished in $(( $(date +%s) - repair_started ))s"
    fi

    # Record the marker only when the tree is known good: a successful
    # recursive chown (set -e stops the script if it fails), or probes that
    # all completed without a mismatch.
    if [ "$current_marker" != "$expected_marker" ] && { [ "$needs_repair" -eq 1 ] || [ "$probe_failed" -eq 0 ]; }; then
        # Write as node so the marker itself never trips the shallow probe
        # (root-squashed network mounts included). Best effort: a read-only
        # home only costs a full probe on the next boot.
        # shellcheck disable=SC2016 # $1/$2 expand in the inner shell
        gosu node sh -c 'printf "%s\n" "$1" > "$2"' sh "$expected_marker" "$ownership_marker" 2>/dev/null || true
    fi
fi

log "starting app as node"
if [ "${PROPRIO_GITHUB_DEVICE_CONTAINER:-}" = true ] && [ "${PROPRIO_GITHUB_DEVICE_ENABLED:-}" = true ]; then
    key_file=/run/proprio-github-device-key
    if [ ! -f "$key_file" ] || [ "$(stat -Lc '%u:%a' "$key_file")" != 0:400 ]; then
        log "GitHub App setup requires a root-owned regular key file with mode 0400. Set PROPRIO_GITHUB_DEVICE_PRIVATE_KEY_FILE before recreating the service."
        exit 1
    fi
    if ! ulimit -c 0; then
        log "GitHub App setup could not set the controller core file size limit."
        exit 1
    fi
    # Open after initialization and privilege-remapping probes, so only the
    # final exec chain receives the descriptor. The server consumes and closes it.
    exec 3< "$key_file"
    exec gosu node /usr/local/bin/node --disable-sigusr1 /app/server/dist-runtime/index.mjs
fi

exec gosu node "$@"
