# TASK-13 Verification

Status: focused regressions and the shared, adapter-utils, server, and UI
typechecks pass on the candidate. No candidate CI or independent review has run;
Runner support qualification remains blocked.

## Tested revision and environment

- Branch: `droid/task-13-runner-selection-501`
- Base: `505a00a1addc54c4c7b6fd59884af1cb4f6976fb`
- Candidate is prepared on this branch for independent review; its exact local
  commit SHA will be reported in the handoff. No push or PR was made.
- macOS 27.3, Node `v26.10.0`, pnpm `9.15.4`.
- All provider and platform fixtures below are synthetic. No live provider or
  deployment qualification was performed.

## Focused results

| Check | Result |
| --- | --- |
| `node scripts/agent-preflight.mjs` | Passed in 1.5s; install, SDK, Runner, and debug-build inputs were current, and Copilot assets verified |
| `pnpm --filter @groktopus/shared typecheck` | Passed |
| `pnpm --filter @groktopus/adapter-utils typecheck` | Passed on the final code |
| `pnpm --filter @groktopus/server typecheck` | Passed, including Runner TypeScript builds, SDK build dependencies, and all server typecheck layers |
| `pnpm --filter @groktopus/ui typecheck` | Passed on rerun after aligning the API request input with the shared schema |
| `pnpm --filter @groktopus/server exec vitest run src/services/agent-setup-runner-verification.test.ts` | Passed, 19/19 |
| `pnpm --filter @groktopus/server exec vitest run src/__tests__/ai-connections.test.ts` | Passed, 165/165, including the setup proof timing regression |
| `pnpm --filter @groktopus/server exec vitest run src/__tests__/agent-harness-verification-preflight.test.ts -t 'keeps a pass whose probe refreshed its own credential, never one rotated by a person meanwhile'` | Passed, 1 selected; 27 skipped; confirms activation still snapshots before testing and revalidates before recording |
| `pnpm --filter @groktopus/server exec vitest run src/modules/agent-lifecycle/__tests__/lifecycle.test.ts -t 'current automatic runner|explicit Legacy setup choice|explicit native setup test'` | Passed, 3 selected; 81 skipped |
| `pnpm --filter @groktopus/server exec vitest run src/services/heartbeat/runtime-selection.test.ts -t 'persists the resolved first-dispatch mode'` | Passed, 2 selected; 93 skipped |
| `pnpm --filter @groktopus/ui exec vitest run src/pages/NewAgent.test.tsx src/lib/test-agent-setup.test.ts` | Passed, 138/138 |
| `git diff --check` | Passed on the current worktree |

The UI test run emitted existing Vite `configLoader: native`, Node
`localStorage`, and React `layout`-attribute warnings. They did not fail tests.
The first UI typecheck caught that `agentsApi.testEnvironment` omitted
`runnerChoice` from its inline request type. It now accepts the shared
`TestAdapterEnvironment` contract; the final UI typecheck passed.

## SDK pin and qualification scope

The Runner E2E README describes `pnpm test:e2e:runner:unit`, but the exact-base
hosted-workflow routing check found no workflow invoking Runner support
unit/source-pin checks at `505a00a1addc54c4c7b6fd59884af1cb4f6976fb`. The
separate hosted source/group smoke is not that suite; the [base protected-smoke
run](https://github.com/groktopus/proprio/actions/runs/51621254494) passed.
Runner support qualification remains **blocked**, not passed or bypassed.

The shared agent response and request schemas are part of the SDK-source input
graph. `packages/shared/src/types/agent.ts` and
`packages/shared/src/validators/agent.ts` are the intended owners; adapters do
not own this server-signed proof. This change does not require changing Runner
protocol pins or performing live provider qualification.

At base `505a00a1…`, 25 entries were already stale. The worktree has 27 stale
entries. A supported full sync would update these `inputs` paths:

- `package.json`
- `packages/plugins/sdk/src/types.ts`
- `packages/shared/src/case-handoffs.test.ts`
- `packages/shared/src/case-handoffs.ts`
- `packages/shared/src/connection-intent-guidance.ts`
- `packages/shared/src/constants.ts`
- `packages/shared/src/crash-point-registry.ts`
- `packages/shared/src/github-native-git.ts` (currently unpinned)
- `packages/shared/src/index.ts`
- `packages/shared/src/issue-updated-pagination.ts` (currently unpinned)
- `packages/shared/src/runner-goal.ts`
- `packages/shared/src/types/agent.ts`
- `packages/shared/src/types/budget.ts`
- `packages/shared/src/types/chat-channels.ts`
- `packages/shared/src/types/connection-intent.ts`
- `packages/shared/src/types/execution-projection.ts`
- `packages/shared/src/types/index.ts`
- `packages/shared/src/types/issue.ts`
- `packages/shared/src/types/native-completion-history.ts` (currently unpinned)
- `packages/shared/src/types/tool-access.ts`
- `packages/shared/src/validators/access.ts`
- `packages/shared/src/validators/agent.ts`
- `packages/shared/src/validators/budget.ts`
- `packages/shared/src/validators/connection-intent.ts`
- `packages/shared/src/validators/index.ts`
- `packages/shared/src/validators/issue.ts`
- `pnpm-lock.yaml`

The sync regenerates the `inputs` map from the complete committed source graph,
preserves compiler/parser/zod runtime pins, and derives `lockSha256` from the
reviewed report-lock output. At the base, committed `pnpm-lock.yaml` SHA-256 is
`535010469947806e6b8f0edff97bd211ca96b573dccd81dd08556e3f7b43b337`; report-lock
input/output and the registry lock pin are
`f54797a4c415df7a40ec6550479a903cb33ba4225921eefcbe7e7d5fb7e7dc8e`. The sync
rejects the unreviewed base lock before writing.

The [trusted lock refresh run](https://github.com/groktopus/proprio/actions/runs/52300158240)
failed at “Derive trusted input hash” because `GH_TOKEN` was missing. No
workflow, credential, registry, or lock policy was changed, and the workflow was
not retried. Runner support qualification and the source-pin refresh remain
blocked.

## Findings and regression fixes

- The final hire proof mismatch came from the test route turning an omitted
  managed environment override into `env: {}`, while hire used an omitted `env`
  property. Proof-input normalization now treats an empty override as omitted;
  nonempty environment configuration remains bound.
- Hire proofs are now issued and accepted only for a successful `runner_test` or
  `account_model` result. Warning, not-run, pool-readiness, metadata-readiness,
  and environment-readiness evidence cannot authorize hire.
- The setup-test route now captures the selected proof context before the
  adapter probe, then rereads the context and signs only if the dependencies
  still match. A connection revision changed during the probe produces no proof;
  hire returns the stale-proof conflict and retains the setup hold. A stable
  retest against the new revision produces a proof that hires successfully.
- Activation validation already follows the same safe timing: it snapshots
  dependencies before the probe and revalidates them before recording the
  digest. Its existing credential-rotation race regression still passes; no
  activation changes were needed.
- The shared-connection route regression now proves missing and changed-choice
  proofs return the stale-proof conflict while retaining the setup hold, and a
  fresh matching proof completes hire and installs the connection.
- The Legacy lifecycle test needed a synthetic Linux host while exercising a
  mocked local process probe; the fixture now restores the original platform.
- First-dispatch runs have a database default of `runtimeMode: "legacy"`.
  Coverage now asserts that the resolution timestamp starts unset and is
  persisted with the resolved native or Legacy mode.

## Remaining gates

- Broader verification and full test/build suites beyond the focused checks
  above were not run. No candidate hosted CI or independent review has run.
- `pnpm verify --base 505a00a1addc54c4c7b6fd59884af1cb4f6976fb --explain`
  stopped before test selection because the SDK public-input registry is stale.
  Runner support qualification has not run; the registry and report-lock
  blockers are detailed above. The hosted source/group smoke result is a
  separate gate.
- No registry or lock policy was changed. The supported source-pin update still
  requires a committed revision followed by
  `node tests/runner-e2e/source-sdk-public-inputs.mjs "$(git rev-parse HEAD)" --write`
  and a committed registry; the current report-lock policy must be repaired
  first through its trusted refresh path.
- The report is in Shared File Space but was not uploaded or linked on the
  Proprio task because this workstream prohibits issue writes. The repository's
  artifact workflow requires an issue attachment before final disposition, so
  that step remains blocked on authorization.
- The changed UI was not exercised in a real browser and no visual capture was
  recorded. The isolated app is running, but the embedded browser tab is hidden
  and rejected keyboard input; capture remains pending the user's Browser-pane
  choice and does not block the local commit or independent-review handoff.
