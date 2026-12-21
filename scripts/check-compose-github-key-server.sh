#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 1 ]]; then
  printf 'Usage: bash %s <local-production-image>\n' "$0" >&2
  exit 2
fi

repo_dir=$(cd "$(dirname "$0")/.." && pwd)
fixture_dir=$(mktemp -d)
fixture_nonce=${fixture_dir##*.}

# Compose gets only the disposable env file, even if the caller has provider
# keys, legacy GitHub variables or a default Compose env file on the host.
compose() {
  env -i PATH="$PATH" HOME="$HOME" docker compose \
    --env-file "$fixture_dir/compose.env" \
    --project-name "github-key-${fixture_nonce,,}" \
    -f "$repo_dir/docker/docker-compose.quickstart.yml" \
    -f "$repo_dir/docker/docker-compose.github.quickstart.yml" \
    -f "$fixture_dir/compose.override.yml" "$@"
}
cleanup() {
  if [[ -f "$fixture_dir/compose.override.yml" ]]; then
    compose down --volumes >/dev/null || true
  fi
  sudo -n rm -rf -- "$fixture_dir"
}
trap cleanup EXIT

umask 077
openssl genpkey -quiet -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$fixture_dir/generated.pem"
sudo -n install -o root -g root -m 0400 "$fixture_dir/generated.pem" "$fixture_dir/signing.pem"
rm "$fixture_dir/generated.pem"
mkdir "$fixture_dir/proprio"
cat >"$fixture_dir/compose.env" <<EOF_ENV
CANARY_IMAGE=$1
BETTER_AUTH_SECRET=$(openssl rand -hex 32)
PROPRIO_DATA_DIR=$fixture_dir/proprio
PROPRIO_PUBLIC_URL=http://127.0.0.1:3100
PROPRIO_GITHUB_DEVICE_ENABLED=true
PROPRIO_GITHUB_DEVICE_APP_ID=123
PROPRIO_GITHUB_DEVICE_CLIENT_ID=IvFixture
PROPRIO_GITHUB_DEVICE_APP_SLUG=canary
PROPRIO_GITHUB_DEVICE_PRIVATE_KEY_FILE=$fixture_dir/signing.pem
EOF_ENV
cat >"$fixture_dir/compose.override.yml" <<'YAML'
services:
  proprio:
    image: "${CANARY_IMAGE:?Set the local production image}"
    ports: !reset []
    network_mode: none
    environment:
      HOST: 127.0.0.1
      PROPRIO_BIND: loopback
      PROPRIO_DEPLOYMENT_MODE: local_trusted
      PROPRIO_MIGRATION_AUTO_APPLY: "true"
      PROPRIO_TELEMETRY_ENABLED: "false"
YAML

compose up --no-build --pull never -d
container_id=$(compose ps -q proprio)
if [[ $(docker inspect --format '{{.HostConfig.NetworkMode}} {{len .HostConfig.PortBindings}}' "$container_id") != 'none 0' ]]; then
  printf '%s\n' 'The signing qualification container must have no network or published ports.' >&2
  exit 1
fi

# Use the image's normal entrypoint and server command. All HTTP stays inside
# the container's loopback namespace, even for creation of the test company.
if ! docker exec -i --user node "$container_id" /usr/local/bin/node --input-type=module <<'JS'
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

for (const name of ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GH_TOKEN", "GITHUB_TOKEN",
  "PROPRIO_GITHUB_DEVICE_PRIVATE_KEY", "PROPRIO_GITHUB_DEVICE_LEGACY_KEY_CONFIGURED"]) {
  assert.ok(!process.env[name], `The offline container unexpectedly received ${name}`);
}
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
