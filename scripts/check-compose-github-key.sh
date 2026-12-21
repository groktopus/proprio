#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 1 || $# -gt 2 || "${2:-}" != "" && "$2" != "--source" ]]; then
  printf 'Usage: bash %s <local-candidate-image> [--source]\n' "$0" >&2
  exit 2
fi

entrypoint=/usr/local/bin/docker-entrypoint.sh
config=/app/server/dist/services/github-device-config.js
mounts=()
if [[ "${2:-}" == --source ]]; then
  # A local Node 24 fixture image with gosu, tini and the built addon can
  # exercise the current checkout without rebuilding the production image.
  repo_dir=$(cd "$(dirname "$0")/.." && pwd)
  entrypoint=/candidate/docker-entrypoint.sh
  config=/candidate/github-device-config.ts
  mounts=(
    --mount "type=bind,source=$repo_dir/scripts/docker-entrypoint.sh,target=$entrypoint,readonly"
    --mount "type=bind,source=$repo_dir/server/src/services/github-device-config.ts,target=$config,readonly"
  )
fi

canary_dir=$(mktemp -d)
trap 'rm -rf "$canary_dir"' EXIT
cat >"$canary_dir/index.mjs" <<'JS'
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, sign, verify } from "node:crypto";
import { fstatSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

const keyPath = "/run/proprio-github-device-key";
const publicKeyPath = "/run/key-canary-public.pem";
const mode = process.argv[2];
if (mode === "prepare") {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  writeFileSync(keyPath, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o400 });
  writeFileSync(publicKeyPath, publicKey.export({ type: "spki", format: "pem" }), { mode: 0o444 });
} else {
  const { captureGitHubDeviceSigningKey, githubDeviceAppConfig } = await import(process.env.GITHUB_KEY_CANARY_CONFIG);
  assert.ok(process.getuid() > 0 && process.getgid() > 0);
  const fd = fstatSync(3);
  assert.equal(fd.uid, 0);
  assert.equal(fd.mode & 0o777, 0o400);
  assert.throws(() => readFileSync(keyPath), { code: "EACCES" });
  const nativePath = "/usr/local/lib/proprio/github-device-nondumpable.node";
  // Check the cache so this probe cannot load the addon and change the state.
  const loadedModules = createRequire(import.meta.url).cache;
  assert.equal(loadedModules[nativePath], undefined);
  captureGitHubDeviceSigningKey();
  assert.equal(loadedModules[nativePath]?.exports.isNondumpable(), true);
  const app = githubDeviceAppConfig();
  assert.equal(app?.appId, 123);
  assert.throws(() => fstatSync(3), { code: "EBADF" });
  const challenge = Buffer.from("Proprio Compose GitHub signing canary");
  const signature = sign("RSA-SHA256", challenge, app.privateKey);
  assert.equal(verify("RSA-SHA256", challenge, readFileSync(publicKeyPath), signature), true);
  execFileSync(process.execPath, ["-e", `
    const assert = require("node:assert/strict");
    const fs = require("node:fs");
    assert.ok(!("PROPRIO_GITHUB_DEVICE_PRIVATE_KEY" in process.env));
    assert.throws(() => fs.readFileSync(${JSON.stringify(keyPath)}), { code: "EACCES" });
  `]);
  console.log("Compose GitHub signing key canary passed");
}
JS

chmod 0444 "$canary_dir/index.mjs"
docker run --rm --pull never --network none --read-only \
  --tmpfs /run --tmpfs /tmp --tmpfs /proprio \
  --security-opt no-new-privileges:true --cap-drop SYS_PTRACE \
  --env PROPRIO_GITHUB_DEVICE_CONTAINER=true \
  --env PROPRIO_GITHUB_DEVICE_KEY_OVERLAY=true \
  --env PROPRIO_GITHUB_DEVICE_ENABLED=true \
  --env PROPRIO_GITHUB_DEVICE_APP_ID=123 \
  --env PROPRIO_GITHUB_DEVICE_CLIENT_ID=IvFixture \
  --env PROPRIO_GITHUB_DEVICE_APP_SLUG=canary \
  --env "GITHUB_KEY_CANARY_CONFIG=$config" \
  --mount "type=bind,source=$canary_dir/index.mjs,target=/app/server/dist-runtime/index.mjs,readonly" \
  "${mounts[@]}" --entrypoint /bin/sh "$1" -ec '
    /usr/local/bin/node /app/server/dist-runtime/index.mjs prepare
    exec /usr/bin/tini -s -- /bin/sh "$1" node server/dist-runtime/index.mjs
  ' canary "$entrypoint"
