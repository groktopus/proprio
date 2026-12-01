# Authenticated Compose onboarding fixture

This opt-in check uses the existing Docker smoke image and the actual public
API/browser. Its Codex command is a controlled local fixture: it verifies that
the application invokes the configured CLI and reports the selected model,
but it does not contact OpenAI or establish that a genuine provider credential
is accepted. A separate run with a real Codex account is required for that.

## GitHub-hosted source qualification

From the `main` branch, open **Actions → Linux source qualification → Run
workflow** and enable **Build the exact source SHA and run provider-free
Compose onboarding acceptance**. Leave **Exact source SHA** (`test_head`)
empty to test the selected `main` revision. To test another exact commit, set
`test_head` to its full 40-character SHA and also provide the required full
`base_sha` for the workflow's existing source qualification validation. The
conditional `ubuntu-24.04` job checks out and verifies `test_head` (or the
selected `main` revision when it is empty), builds its local `production`
Docker target with `PROPRIO_BUILD_COMMIT` set to that SHA, then starts the
existing smoke script with the controlled Codex fixture and no provider mock.
The job starts a pinned, disposable PostgreSQL service because authenticated
public deployments do not allow the embedded database. The smoke script passes
its optional `SMOKE_DATABASE_URL` into the container as `DATABASE_URL`; the
service uses a throwaway password and is removed with the runner. Do not pass
production database URLs to this check. The smoke script generates a fresh
auth secret for each container run; it does not need a production auth secret.
A fresh test-only CA and localhost server certificate provide HTTPS through a
loopback reverse proxy to the HTTP app port. The runner trusts the test CA for
curl, Node, and Chromium; the app image receives neither certificate key. This
lets the fixture keep `public` exposure and the product's HTTPS requirement.
The check does not disable certificate verification or relax public-mode
security rules. A local run must provide an HTTPS reverse proxy with a
certificate trusted by curl, Node, and Chromium, then set
`PROPRIO_PUBLIC_URL` to that HTTPS origin; the default HTTP URL is unsuitable
for public exposure.
A local authenticated/public run also needs a disposable PostgreSQL instance
published on the Docker host at port 5432. Set `SMOKE_DATABASE_URL` to its
`host.docker.internal` URL before running the smoke script. Omit this setting
only when the selected deployment mode and exposure allow embedded storage.
A Compose-only dispatch skips the separate source-and-runner qualification;
the onboarding job validates its own checked-out SHA. The image is not pushed
or signed. The workflow uses read-only repository permissions and needs no
provider or deployment secrets.

A passing run proves the onboarding and browser flow against the synthetic
Codex command only. It does not verify OpenAI credentials or provider
availability, and is not genuine-provider acceptance.

```sh
export DATA_DIR="$(mktemp -d)"
export SMOKE_METADATA_FILE="$(mktemp)"
export SMOKE_LOG_FILE="$(mktemp)"
export SMOKE_DATABASE_URL="postgres://proprio:smoke-only-password@host.docker.internal:5432/proprio"
export PROPRIO_PUBLIC_URL="https://localhost:3132" # use your locally trusted HTTPS proxy origin
SMOKE_DETACH=true \
PROPRIO_DEPLOYMENT_MODE=authenticated \
PROPRIO_DEPLOYMENT_EXPOSURE=public \
SMOKE_ONBOARDING_CODEX_FIXTURE=true \
SMOKE_SKIP_BUILD=true \
bash scripts/docker-onboard-smoke.sh
set -a
. "$SMOKE_METADATA_FILE"
set +a
export SMOKE_DATA_DIR="$DATA_DIR"
export SMOKE_LOG_FILE
pnpm exec playwright test --config tests/e2e/playwright-docker-onboard.config.ts
```

`SMOKE_SKIP_BUILD=true` requires an already-built `proprio-onboard-smoke`
image. `IMAGE_NAME` already accepts an explicit local tag or an exact
`repository/image@sha256:...` reference. Pull or build and tag the image before
running this script; the script checks that exact image and does not build it.
For source qualification, that image must contain the app built from the exact
PR revision. The default Dockerfile installs the published npm package, so a
version tag alone cannot qualify unpublished source.

The Playwright global teardown captures container logs and removes the app and
provider-mock containers; the data directory and metadata remain for
inspection. Do not reuse production data for this test.

The browser check also opens the held setup conversation and confirms its
greeting is blocked with no run or welcome-start activity. After the same draft
passes the controlled Codex probe, the check uses the normal chat transition,
reloads the chat, and submits two concurrent duplicate greeting requests. It
expects one welcome-start activity and one issue run. This checks request
deduplication through the public API and issue read endpoints; it does not
replace a genuine-provider acceptance run.
