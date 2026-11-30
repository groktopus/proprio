# Contributing to Proprio

The current focus is reliable Linux self-hosting. Reproducible bug reports, focused fixes, and tests are welcome. We are not trying to expand the feature surface during the bootstrap.

- Search existing reports first. Include the version or commit, environment, steps, and expected and actual behavior. Remove credentials, private prompts, and deployment details from logs.
- Keep each pull request focused. Explain the failure, show that the regression test fails without the fix, and say what you verified locally.
- For changes to task authority, runtime isolation, session recovery, data layout, or external services, discuss the design before implementation. Say how to roll it back without losing work.
- Attribute any patch imported from upstream and verify it independently on Proprio. A green result in a different repository is not evidence here.

Use the [product vision](VISION.md) to evaluate proposal scope.
See [the stability triage plan](STABILITY.md) for initial priorities and [SECURITY.md](SECURITY.md) for private reporting.

## Reviewing and merging

The required smoke check runs on the exact PR head, including PRs from forks.
It uses a GitHub-hosted runner with a read-only token and no repository secrets.
GitHub may require a maintainer to approve workflow execution for a first-time
external contributor. That execution approval is separate from code review.

Pull requests authored by Codex through the sole maintainer account do not
require a GitHub approval or a recorded review comment, and contributors must
not request the account holder to approve them as a human reviewer. Codex must
still review its diff and acceptance evidence before merge: inspect the exact
head, summarize the behavior and relevant risks, run focused verification, and
confirm the applicable CI checks passed on that head. Do not describe this
self-review as independent. Repeat affected checks and review after a material
change. Self-review does not override a failed check, required platform rules,
or the design discussion required above. Merge does not authorize a release or
deployment.

After that self-review and all required exact-head checks pass, Codex must use
the configured merge queue or enable auto-merge. Do not ask the account holder
to review, approve, choose who merges, or authorize this routine merge. Pause
only for a genuine product or security decision, or when GitHub requires
approval to execute a workflow.

External/fork workflow execution approval remains a separate GitHub control.
Changes to privileged workflows still require security review of their
permissions, event context, secrets, and trust boundaries; this process change
does not waive those checks.

Automated review, including Greptile, is optional. No provider installation,
check-run, or score is required. Address actionable findings from available
reviewers. An optional reviewer job that fails solely because its service is
unavailable is missing optional reviewer evidence, not a code-check failure.
Note the outage when relevant. Required platform rules and applicable CI
typecheck, build, and test gates still apply.

## UI accessibility

Run `pnpm lint` for changed board JSX. Prefer native controls for actions and
use valid ARIA roles and properties for custom controls. If an existing handler
needs a lint exception, scope the exception to that element and explain the
keyboard behavior or why the handler does not activate an action. The shared
`EntityRow` also rejects pointer-only activation on generic containers.
Other board JSX reports generic static element interaction warnings. The
browser checks cover interaction behavior that markup rules cannot determine.

For changed navigation, dialogs, forms, and custom controls, describe how to
reach and activate the controls with a keyboard. Record where focus moves when
the interaction opens, closes, fails, or recovers. When names, roles, states,
or announcements change, record the screen reader and browser used and what
they announced. Include the applicable [browser accessibility checks](https://github.com/groktopus/proprio/issues/202)
and identify any manual checks that remain.
