# Managed audit reconstruction rehearsal

Run the bounded exercise against an isolated authenticated application with
PostgreSQL, the local process adapter, and a synthetic HTTP MCP target. The
process adapter runs deterministic Node.js commands and uses no model account
or live connector credential. The target keeps an independent local ledger
outside the Proprio database and application storage.

```sh
PROPRIO_AUDIT_RECONSTRUCTION_EVIDENCE_PATH=/tmp/proprio-audit-reconstruction-evidence.json \
  pnpm exec vitest run server/src/__tests__/managed-audit-reconstruction.integration.test.ts
```

The fixture uses a separate reviewer with the operator role and the managed
audit grant. Before approval, the reviewer sees the invocation and its policy
snapshot. After the Express test server is recreated, the reviewer starts from
each issue, lists its runs, locates the invocation, and matches the action
request, decision principal, unchanged policy fingerprint and priority, and call
receipts. The owner changes policy priority after the first run. The successful
case must
have a `call_completed` success event linked to its invocation and request.
The reviewer also reads a managed audit export after server recreation and
matches its events to the task, invocation, run and human decision. The
interrupted action retains its dispatch intent and stays unresolved.

- The approved request calls the target once.
- The declined request has zero target effects.
- The interrupted request writes to the independent ledger and drops its HTTP
  response. The fixture counts target HTTP attempts separately from successful
  ledger effects and does not use a one-shot guard to suppress a repeat call.
  The fixture submits no post-loss retry, so it does not prove that a retry would
  be fenced. The reviewer reconciles the target ledger before any retry.

When the environment variable is set, the test writes a mode-0600 JSON evidence
file outside the disposable test home. It includes the tested revision, Node
and platform, runner and connector profiles, reviewer role, correlation IDs,
policy fingerprints/priorities, and outcomes. Store that file with the test and
CI result for the release; retain correlation IDs only when deployment policy
allows it.

## Deployed candidate acceptance

For release qualification, run the same reconstruction against the candidate's
production Docker image on an isolated GitHub-hosted Ubuntu runner:

```sh
gh workflow run "Deployed audit reconstruction acceptance" \
  --repo groktopus/proprio --ref main \
  -f candidate_sha=<40-character-source-sha>
```

The workflow builds the exact requested source SHA, starts it in authenticated
Compose against a disposable PostgreSQL service, and runs the test harness
from the workflow revision. It needs no live provider or connector secret. The
synthetic target listens only on the runner's Docker bridge gateway; its ledger
is written outside both the app container and PostgreSQL. The test restarts the
app container while an adapter process is active, checks recovery and reviewer
access through the normal API, and retains the minimized evidence JSON,
container logs, and image ID as a workflow artifact. The report records the
candidate SHA separately from the harness revision.

The ambiguous interrupted action intentionally receives no automatic retry.
The report records the independently observed target receipt and missing
terminal audit outcome, then directs the reviewer to reconcile those records
before any retry. The source-controller exercise above remains useful for
diagnosing application recovery, but does not substitute for the deployed
image run.

The restart here launches a source-based child controller through
`server/src/index.ts`'s `startServer()`, hard-stops it while a real process
adapter run is active, and launches a second child against the same PostgreSQL
database. It exercises the application startup/recovery path in that source
entry point, but not a production supervisor, deployment image, or external
deployment startup. It does not exercise database restore or an independent
target-ledger restore. PostgreSQL holds Proprio's audit, invocation, approval
and policy provenance; the synthetic target's JSONL file is the independent
evidence of the external effect. Missing or unknown provenance is not treated
as proof of absence: the reviewer must report the API's missing request, empty
event set, or `captureStatus: unknown` and obtain external evidence. A late or
interrupted effect is reconciled against the target ledger before any retry;
this fixture does not authorize automatic resubmission. Provider-native tool
execution, other adapters, and evidence survival across independent restore
remain unqualified.
