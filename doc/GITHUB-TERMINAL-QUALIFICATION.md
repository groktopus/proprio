# Qualifying GitHub access for coding agents

Use a fresh [Compose deployment](DOCKER.md#optional-github-repository-access)
of the candidate revision. Use an isolated GitHub App, two disposable private
repositories with an initial commit and a seed PR, and an unshared third
repository. Never use production credentials. Keep the observer's GitHub
session outside the agent environment. Record the revision, image digest,
worker image, agent ID, run ID, target repository and result for each trial.
Redact names, identifiers and URLs before sharing outside the fixture team.
Never collect tokens, device codes, environment dumps or raw request headers.

## Establish the workspace

For organization testing, verify the owner accepts **Members → Read-only**
at the organization level. Check the installed App's permissions as well as
the registration. Before granting this permission, verify that a signed-in
user cannot establish a new company connection without proof of admin status.
After approval, retry the existing attempt if still valid, or start a new one.
For the write tests, grant **Contents** and **Pull requests** read and write
on just the two test repositories. Leave the third repository unselected.

1. Start with an existing Codex agent. Record its runtime. As the workspace
   admin choose **Connect GitHub**, cancel, and verify no connection appeared.
   Repeat after expiry. Resume an approved flow twice and check there is only
   one installation. For an organization, exercise owner approval and recheck
   while approval is still pending.
2. Allow the two repositories on GitHub. Verify account, repository coverage,
   read, push and pull request permissions in Proprio. Check keyboard focus
   on return and on errors at desktop and 375 CSS pixels. Repeat after reload.
3. Apply workspace policy once. Add one repository to each of two projects.
   Confirm that neither requires another credential, runtime change or login.
   Preserve existing explicit grants and test an MCP-only connection separately.

## Exercise the actual task shell

Assign work through the board. Use a unique branch on each run. Replace the
sample names and seed PR number with the authorized fixture values. Stop on
the first failure and keep the checkout. Do not set tokens or use a host login.

```sh
set -eu
repo=example/disposable
branch=qualification/run-451
seed=1
git --version
gh --version
gh repo view "$repo" --json nameWithOwner,isPrivate
gh pr view "$seed" --repo "$repo" --json number,url
git clone "https://github.com/$repo.git" fixture
cd fixture
git fetch origin
git switch -c "$branch"
git commit --allow-empty -m "Verify workspace GitHub access"
git rev-parse HEAD
git push origin "$branch"
gh pr create -R "$repo" --head "$branch" --title "Verify workspace access" --body "Disposable test"
gh pr view "$branch" --repo "$repo" --json number,url,headRefOid,author
```

Use the repository's default base branch. If creation fails after push,
look up the branch with `gh pr view` first. Retry only creation after GitHub
confirms no PR exists. If lookup itself is unavailable, wait and check again.
Record the original SHA and verify only one PR resulted.

To qualify recovery for `-R`, push a fresh branch and first run the same
creation command with `--base` set to a confirmed nonexistent branch in
the fixture repository. Capture the original failure and exit status.
Set `GH_REPO` to the other fixture repository for the failed command only,
keeping the admitted workspace repository unchanged. Verify the launcher
suggests `gh pr view` for the pushed branch with `--repo` naming the
explicit target. After
confirming there is no PR in the intended repository, retry creation once
with the intended base. Check that the remote SHA is unchanged and exactly
one PR exists for the branch. The focused `github-launcher.test.ts` regression
covers the retry guidance independently of GitHub.

From a separate observer checkout with read access, use the expected App bot
login from the registration, the run's full SHA and the returned PR number.

```sh
node scripts/verify-github-agent-run.mjs example/disposable qualification/run-451 FULL_SHA 'fixture[bot]' 42
```

The observer reads the PR and remote ref independently. A pass corroborates
the remote change and App actor. Also compare the Proprio audit entry and
local commit author separately. Repeat for the second project.

## Candidate matrix

Expand each row into one result per available adapter, backend and execution
target on the candidate. Include custom providers that own a workspace.
[Issue #451](https://github.com/groktopus/proprio/issues/451) requires live
checks for existing `codex_local` agents and native Codex on Proprio Runner,
including supported remote execution. Record other providers as unverified
when no live result exists. They require no new connection or subscription.
All adapters must still enforce the same access restrictions.

Check `gh --version` in the actual task shell. The
heartbeat preflight covers managed shell runs with an active device grant
and uses the selected target. The starting inventory comes from
`server/src/adapters/registry.ts` and `server/src/services/github-shell-adapters.ts`.

| Adapter | Targets to check | Result |
| --- | --- | --- |
| Existing `codex_local` | Compose, local and supported remote workers | Pending |
| `claude_local`, `cursor`, `gemini_local`, `grok_local` | Each supported workspace target | Pending |
| `hermes_local`, `kimi_local`, `opencode_local`, `pi_local` | Each supported workspace target | Pending |
| `proprio_runner` with `codex_app_server` | Local, sandbox and SSH where supported | Pending |
| `proprio_runner` with `opencode_server` | Local, sandbox and SSH where supported | Pending |
| `proprio_runner` with `acpx_runtime` | Local, sandbox and SSH where supported | Pending |
| `acpx_local` | Retired adapter, execution returns `acpx_local_retired` | Excluded |
| Cursor Cloud, Hermes gateway, OpenClaw gateway and plugins | Determine who owns shell execution and qualify each supported path | Pending |

For each live run check read-only, contents write and PR write separately.
With read-only access require private read and denied push. With contents
write alone require push and denied PR creation. With both writes require
the full journey. Test issue reads and writes only where advertised and
record the exact permission set. GitHub rulesets still apply. A successful
feature branch push proves nothing about restrictions on other branches.

### SSH workspace check

Use a separate worker with a pinned SSH host key and managed credentials.
Keep the controller data directory, App key and Docker socket off the worker.
For native Runner, configure the [Runner WebSocket URL and CA bundle](../docs/deploy/environment-variables.md).
Verify the selected worker from the run record. For Codex Local, check that
the worker can start `codex-acp` and reach the authenticated runtime tools
and GitHub credential endpoints. Keep the board API private.
Check that `gh --version` produces no launcher warning on stderr. A copied
SSH workspace uses the private runtime directory for temporary GitHub CLI
configuration. The task must not need write access to the launcher directory.

For a synchronized Codex workspace, verify the shell starts in the directory
that received the checkout. Verify that a warm turn reuses the same directory.
After a new staging attempt, check that the session uses the new directory.
For an in-place workspace, confirm the configured root remains unchanged.

## Prior baseline evidence

- On production image revision `399a4cc9`, existing Codex Local and native
  Codex each read both private repositories, pushed an empty commit to each,
  recovered from a rejected PR base and verified the resulting PR. The observer
  matched all four remote refs, commit IDs and App actors. All four PRs closed
  without merge and their temporary branches were removed. These local runs
  used test-specific AppArmor and seccomp profiles for nested Bubblewrap.
  The SSH Codex Local run failed before the shell started with `spawn sh ENOENT`.
  The initial native SSH run lacked a Runner WebSocket URL.

- On isolated Compose source revision `a31cdc8e`, an existing `codex_local`
  agent read, pushed, created a PR with `gh`, and viewed the PR in each of
  two private project repositories. It used the same grant without a second
  login. An independent observer corroborated the App bot actor and pushed
  head SHA in each repository. See [terminal baseline #622](https://github.com/groktopus/proprio/pull/622)
  and [qualification follow-up #677](https://github.com/groktopus/proprio/pull/677).
- A separate provider probe exercised token-mint scope denial and revocation.
  The runtime recorded `github.unavailable` after revocation. Shell-side
  denial remains unverified. The native Codex runner session failed when
  Bubblewrap could not create a nested namespace. Other shell adapters and
  targets have no live result.
- For the connection-boundary baseline, a healthy organization MCP
  connection served `list_branches`. A native PAT selection for the same
  agent returned HTTP 409 `no_identity`, stayed pending, and left grants
  unchanged. A push with a read-only grant returned `action_denied`. An approved App
  grant bound successfully, and archiving disabled the stale MCP approval.
  See [connection-boundary issue #428](https://github.com/groktopus/proprio/issues/428).
- The hosted checks are baseline evidence from their tested revisions. The
  matrix above remains pending for the candidate revision. See
  [run 50789590184](https://github.com/groktopus/proprio/actions/runs/50789590184)
  and [run 50797364813](https://github.com/groktopus/proprio/actions/runs/50797364813).

## Local Docker retest on e7064b64

The source controller verified exactly two private repositories after a fresh
organization sign-in. A previous Codex agent remained paused because the
controller lacked stop evidence for a canceled legacy run. A temporary Sol
Codex agent received a managed grant, but Docker denied the nested sandbox
namespace before any GitHub command ran. Neither repository gained a test
branch or PR. All four fixture grants showed revoked, no installation remained
connected in Proprio, and the isolated controller was stopped. This leaves the
release image, existing-agent and live operation checks outstanding.

## Denial, recovery and cleanup

- Deny the third repository, a policy-excluded shared repository, an unapproved
  agent and another company. Repeat with a competing host login. Check there
  is no remote mutation, fallback identity or credential in persisted output.
- Revoke the installation during work, check new requests stop, and measure
  outstanding token expiry. Exercise a long run past expiry with active access.
  Confirm reapproval does not restore a revoked grant implicitly.
- Compare outage, revoked access, missing permission and ruleset rejection.
  Verify the exact next action, preserved local SHA and push-success recovery.
- Verify disconnect, MCP-only access and advanced native grants independently.
  Record failures as failures even if an unrelated connection still works.
- Have the fixture owner close the test PRs, remove disposable branches,
  revoke test access and retire the fixtures after retaining redacted evidence.
