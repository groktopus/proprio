---
name: prepare-proprio-pr
description: Prepare a Proprio branch for PR with commits, template body, and checks.
---
# Prepare Proprio PR

The standard Proprio procedure for turning branch work into a reviewed,
green pull request against `groktopus/proprio` main. Apply it once per
PR (if a task splits a branch into several PRs, run the whole procedure for
each one).

## 0. Preconditions — worktree safety

* Do all PR work in a **git worktree** on a dedicated branch. The main
  `~/proprio` checkout typically runs the live Proprio server — never
  check out branches there. If you are already on a worktree/branch, verify it
  (`git rev-parse --git-dir`, `git branch --show-current`) and proceed.
* Confirm which remote/ref you are targeting. The default is `main` on
  `groktopus/proprio`. The task can specify another remote or branch.

## 1. Commit everything — lose no work

* Make **logical commits** of all uncommitted changes before anything else.
  Do not stash and forget; do not leave files behind. If commits are missing,
  make them.
* Commit messages must end with exactly:
  `Co-Authored-By: Proprio <noreply@groktop.us>`

## 2. Check integration with the target branch

* Fetch the target remote and check for merge conflicts. Base movement alone
  does not require a rebase. Update the branch when it has a conflict, the
  change depends on a newer target commit, or the branch rules require it.
* After updating the branch, rerun the relevant checks on the new PR head.
  When a merge queue is active, it checks the combined commit before landing.

## 3. Guardrails checklist (every PR)

* **Never commit `pnpm-lock.yaml`** — the repo has actions that manage it.
  If it is already in a commit, rewrite/drop that change before pushing.
* **Never change `.github/workflows/*`** unless the underlying commit was
  explicitly about that and the task calls it out.
* **No design screenshots / wireframe images** committed to the repo unless
  they are genuinely part of the work product.
* **Migrations**: numbered incrementally with no conflicts against the target.
  If the target took your number, renumber on top. Make migrations
  **idempotent** so users who already applied the old number are safe.
* **Review size**: keep each PR under **100 changed files**; if a PR
  exceeds that, split it into two.

## 4. Open the PR

* Follow `CONTRIBUTING.md` (repo root,
  https://github.com/groktopus/proprio/blob/main/CONTRIBUTING.md) for
  the PR title, message format, and issue description.
* Push the branch and open the PR with `gh`.
* Record the PR URL immediately — every report must include URLs to every PR.

## 5. Review loops

* Review the exact current head under `CONTRIBUTING.md`. Codex must self-review
  its diff and acceptance evidence. Do not ask the account holder for a review,
  approval, or merge decision. Address all actionable reviewer findings.
* Automated review, including Greptile, is optional. Do not require a provider,
  check-run, or score. Record unavailable review as missing evidence, not approval.
* Run **/prcheckloop** and address applicable CI failures. Required platform rules,
  passing current-head typecheck/build/test checks, and conflict-free mergeability
  remain required.
* Once all required checks pass on the exact head, use the configured merge
  queue or enable auto-merge without another prompt. Pause only for a genuine
  product or security decision, or when GitHub requires approval to execute a
  workflow.

## 6. Report back and hand off

* Comment on the driving task: what you did, the PR URL(s), the worktree path
  (use `~` for home), review evidence, any reviewer outage, and check status.
* Create a `pull_request` work product for each opened PR (plus `branch` /
  `commit` work products where the branch or a commit is itself the handoff).
* If the task requires follow-up per PR (e.g. sub-issues per PR), create them
  as the task directs and link them.

## Hard rules

* Never lose work: no orphaned stashes, no dropped files, no force-pushes
  that discard commits.
* Always post the URLs to every pull request you created.
