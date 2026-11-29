---
name: release-changelog
description: Draft or review Proprio's public release notes from a specific release commit and the version users are upgrading from. Use for GitHub Release copy, user-visible changes, and upgrade guidance.
---

# Write Proprio release notes

Write for self-hosters, board users, and CLI or API users as affected. The first
screen should tell them why this release matters to them and whether they need
to do anything before upgrading. Review and publication use the workflow in
[doc/RELEASING.md](../../../doc/RELEASING.md).

## Establish what ships

- Use the exact candidate commit selected for release. Resolve the intended
  version and UTC release date from the release plan. Confirm the
  previous version actually shipped to the same audience and use its commit as
  the comparison. For a Linux source prerelease, use the preceding published
  source tag. Confirm publication before using a qualification or historical tag.
- Run `node scripts/release-notes-evidence.mjs --source <candidate> --previous <shipped-ref>`
  from the repo root. For a confirmed first public release, use `--first-release`
  in place of `--previous`. Describe what is available and how to start on a
  first release. If the candidate or baseline is unresolved, report it in the
  handoff and keep the draft provisional.
- Read the endpoint diff and the candidate's code, tests, and docs. The helper
  lists candidate-only commits and the net changed paths. Use both. Reverts can
  cancel a feature, and a hotfix in the previous release can be absent from a
  diverged candidate. Inspect what the shipped and candidate trees actually do.
  Match qualification runs to both SHAs. Distinguish synthetic tests from
  provider-backed or staging coverage. Use PRs for context and credit. Read the
  last public notes when useful to identify what users already know.
- Check migrations and persisted state, config and default changes, supported
  runtimes, CLI and API contracts, and feature flags when the diff touches
  them. Verify consequential claims against the candidate. Use approved public
  advisory language for security fixes. Confirm command syntax, supported
  upgrade paths, and rollback limits before recommending them.

## Write the public copy

Start with `# Proprio v<version>` and the release date. Lead with required
action when there is any. Name who is affected, what changes, and the steps
they need before or after upgrading. Lead with the most useful outcome when
the upgrade needs no special preparation. A patch can fit in a paragraph.

Group entries around the workflow or outcome users recognize. Give a feature's
entry point and any availability conditions. For a fix, name the symptom and
when it occurred. For an existing feature, explain what changed since the
previous release. Give known limitations a place when they change someone's
decision, ideally with a verified workaround. Add useful install or upgrade
links, a full comparison when available, and verified contributor credit.
For a source prerelease, state what is distributed and link the tagged install
guide and qualification evidence. Keep PR links near the claims they support.
Use public GitHub handles for credit.

Use headings only where they help readers scan. Leave internal work in the
full comparison unless it changes the experience for the intended audience.
For example, “If your config sets `worker_count`, rename it to `max_workers`
before restarting” is more useful than “Refactored worker configuration.”

## Hand off for review

- For the Linux source path, write publishable Markdown outside the pristine
  candidate checkout and pass the same reviewed file to both the dry run and
  publisher with `--notes-file`. Retain intentional edits when updating a draft.
  Review the evidence again if the candidate changes. If the version or date
  changes, update the heading, filename, and version-specific instructions and links.
- In the maintainer handoff, identify the version, date, exact candidate and
  baseline SHAs (or first release), sources for consequential claims, and
  unresolved questions. Keep the evidence and review notes out of the public
  copy. A missing upgrade step, unverified compatibility claim, or unresolved
  change in shipped behavior keeps the draft in review.
- Ask for editorial review before publication. Use the reviewed Markdown as
  the source for any Discord, blog, or social copy. For historical calendar-
  versioned stable content with authorized Case context, use the
  [historical Case workflow](../release/references/historical-release-content-cases.md).
