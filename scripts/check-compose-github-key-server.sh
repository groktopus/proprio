#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 1 ]]; then
  printf 'Usage: bash %s <local-production-image>\n' "$0" >&2
  exit 2
fi

fixture_dir=$(mktemp -d)
container_id=
cleanup() {
  if [[ -n "$container_id" ]]; then
    docker rm --force --volumes "$container_id" >/dev/null
  fi
  rm -rf "$fixture_dir"
}
trap cleanup EXIT

umask 077
openssl genpkey -quiet -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$fixture_dir/generated.pem"
sudo -n install -o root -g root -m 0400 "$fixture_dir/generated.pem" "$fixture_dir/signing.pem"
rm "$fixture_dir/generated.pem"

container_id=$(docker run -d --pull never --network none \
  --tmpfs /proprio --security-opt no-new-privileges:true --cap-drop SYS_PTRACE \
  --env HOST=127.0.0.1 \
  --env PROPRIO_BIND=loopback \
  --env PROPRIO_PUBLIC_URL=http://127.0.0.1:3100 \
  --env PROPRIO_DEPLOYMENT_MODE=local_trusted \
  --env PROPRIO_MIGRATION_AUTO_APPLY=true \
  --env PROPRIO_TELEMETRY_ENABLED=false \
  --env PROPRIO_GITHUB_DEVICE_CONTAINER=true \
  --env PROPRIO_GITHUB_DEVICE_KEY_OVERLAY=true \
  --env PROPRIO_GITHUB_DEVICE_ENABLED=true \
  --env PROPRIO_GITHUB_DEVICE_APP_ID=123 \
  --env PROPRIO_GITHUB_DEVICE_CLIENT_ID=IvFixture \
  --env PROPRIO_GITHUB_DEVICE_APP_SLUG=canary \
  --mount "type=bind,source=$fixture_dir/signing.pem,target=/run/proprio-github-device-key,readonly" \
  "$1")

# Use the image's normal entrypoint and server command. All HTTP stays inside
# the container's loopback namespace, even for creation of the test company.
if ! docker exec -i --user node "$container_id" /usr/local/bin/node --input-type=module <<'JS'
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

const origin = "http://127.0.0.1:3100";
const deadline = Date.now() + 180_000;
let healthy = false;
while (!healthy && Date.now() < deadline) {
  try {
    const res = await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(2_000) });
    healthy = res.ok && (await res.json()).status === "ok";
  } catch {
    // The server may not be listening yet.
  }
  if (!healthy) await delay(1_000);
}
assert.ok(healthy, "The packaged server did not become healthy");
const companyResponse = await fetch(`${origin}/api/companies`, {
  method: "POST",
  headers: { "Content-Type": "application/json", origin },
  body: JSON.stringify({ name: "Offline GitHub signing qualification" }),
  signal: AbortSignal.timeout(10_000),
});
assert.equal(companyResponse.status, 201, "The local board could not create a test company");
const { id } = await companyResponse.json();
assert.match(id, /^[0-9a-f-]{36}$/i);
const status = await fetch(`${origin}/api/companies/${id}/github-device`, {
  signal: AbortSignal.timeout(10_000),
});
assert.equal(status.status, 200, "The GitHub device status endpoint failed");
assert.deepEqual(await status.json(), { available: true });
JS
then
  docker logs --tail 60 "$container_id" >&2
  exit 1
fi

# Tini has one direct child, the packaged Node controller. Check the inode
# identity of its open descriptors from the host without reading any contents.
tini_pid=$(docker inspect --format '{{.State.Pid}}' "$container_id")
sudo -n python3 - "$tini_pid" "$fixture_dir/signing.pem" <<'PY'
import os
import pathlib
import sys

tini_pid, key_path = sys.argv[1:]
children = pathlib.Path(f"/proc/{tini_pid}/task/{tini_pid}/children").read_text().split()
assert len(children) == 1, "Expected one controller child under tini"
controller = pathlib.Path("/proc") / children[0]
assert (controller / "cmdline").read_bytes().split(b"\x00")[:3] == [
    b"/usr/local/bin/node", b"--disable-sigusr1", b"/app/server/dist-runtime/index.mjs"
], "Expected the packaged controller command"
key = os.stat(key_path)
for descriptor in (controller / "fd").iterdir():
    try:
        opened = descriptor.stat()
    except FileNotFoundError:
        continue  # A transient controller descriptor closed after enumeration.
    assert (opened.st_dev, opened.st_ino) != (key.st_dev, key.st_ino), "The controller retained its key descriptor"
PY

printf '%s\n' 'Packaged Compose GitHub signing configuration is available and its key descriptor is closed.'
