# Upstream reliability review

This review is release-time lead intake for supported self-hosted runtimes. An
upstream report is not proof of a Proprio defect, a release blocker, or a
candidate to import. The existing Proprio-specific review guidance remains in
[UPSTREAM-TRIAGE.md](../UPSTREAM-TRIAGE.md).

## Owner and cadence

The release maintainer owns the review and its record. The Runner/runtime
maintainer supplies a source comparison when a lead matches a supported path.
Run one bounded pass for every self-hosted recovery qualification, before the
release maintainer records candidate go/no-go. This is part of the existing
release process, not a scheduled job.

If a review window is missed, record the gap and, before the next candidate
decision, catch up from the last recorded cutoff through the current review
date. Include changed or newly discovered source IDs, do not backdate the pass,
and do not describe an unreviewed interval as clear.

## Review method

Limit the pass to public Paperclip issues and pull requests about execution
ownership or wake delivery, Stop/cancellation, and restart/recovery in runtimes
Proprio still supports. Record the date window, search terms, source IDs and
URLs, reported upstream version/runtime when available, exact Proprio SHA,
evidence checked, disposition, and any Proprio issue or focused check.

Search the upstream issue and pull-request lists from the previous cutoff,
then follow links between a report and its proposed or merged fix. Compare
candidate fixes with the exact Proprio source and existing regression evidence;
do not infer applicability from a title, report, or upstream merge alone.

Deduplicate by symptom and affected execution path. Keep all upstream links on
one Proprio lead when they describe the same demonstrated cause. Keep records
separate when the mechanism differs, even if the visible symptom is similar.
Search existing Proprio issues before opening anything; do not copy reporter
identities, private deployment details, logs, or reproduction recipes.

## Dispositions and release decision

Use one disposition per lead:

| Disposition | Meaning |
| --- | --- |
| `fixed-on-base` | The applicable fix is already present at the inspected Proprio SHA. |
| `unsupported-environment` | The reported runtime or topology is outside the supported Proprio scope. |
| `unconfirmed` | The report is not yet supported by evidence on the inspected Proprio revision. |
| `needs-base-recheck` | The report is tied to another or unclear upstream version, or the source comparison is incomplete. |
| `verified-on-proprio` | A safe regression check confirms the behavior on the inspected Proprio revision. Link the test and one owning issue or check. |
| `duplicate-of` | The symptom and affected path are already tracked; link the canonical Proprio record. |
| `feature-defer` | The lead is a feature request rather than a supported-path reliability failure. |
| `private-security-review` | The lead may be security-sensitive; use the private process below. |

The lead record does not decide release readiness. Only the release maintainer
can hold or approve a candidate, using evidence for that exact candidate and
the existing gates in [RELEASE-CHECKLIST.md](RELEASE-CHECKLIST.md). A public
upstream report or a `needs-base-recheck` disposition is not by itself a hold.
When a behavior is verified on Proprio, link one owning issue or focused check,
its owner, and the candidate SHA before considering a release impact.

## Suspected security issues

Stop public discussion and do not publish technical details. Use the
[private vulnerability report form](https://github.com/groktopus/proprio/security/advisories/new)
described in [SECURITY.md](../SECURITY.md). Keep only a non-sensitive
`private-security-review` marker and restricted record reference in release
triage. SECURITY.md asks reporters to include the source SHA and says
maintainers aim to acknowledge within seven calendar days.

## First bounded pass: 2026-09-29 through 2026-12-28

The pass used three public indexed searches on 2026-12-28:

- `site:github.com/paperclipai/paperclip/issues execution wake reviewer recovery`
- `site:github.com/paperclipai/paperclip/issues stop cancellation stuck execution`
- `site:github.com/paperclipai/paperclip/issues restart recovery agent run`

The Proprio comparison target was
[`6ffc50c27059076b136efd66fa39b6377fbc3b73`](https://github.com/groktopus/proprio/commit/6ffc50c27059076b136efd66fa39b6377fbc3b73),
the fetched `origin/main` head. This is a bounded discovery pass, not a full
upstream backlog inventory or a release qualification.

| Area | Sources and evidence | Disposition |
| --- | --- | --- |
| Execution ownership and wake | The Proprio report [#513](https://github.com/groktopus/proprio/issues/513) links the related upstream reports [#18315](https://github.com/paperclipai/paperclip/issues/18315) and [#18679](https://github.com/paperclipai/paperclip/issues/18679). #513 recorded source-path evidence at `e013f302d8b3ad7c0528883a28f15ce116ffb1e7`, explicitly unconfirmed end to end. Proprio [#691](https://github.com/groktopus/proprio/pull/691) is merged at [81ff90f2c79beab55e52cd74c5ed99228c1bfeed](https://github.com/groktopus/proprio/commit/81ff90f2c79beab55e52cd74c5ed99228c1bfeed), an ancestor of the inspected SHA. Current source includes durable review-wake saving and current-stage checks in [`issues.ts`](https://github.com/groktopus/proprio/blob/6ffc50c27059076b136efd66fa39b6377fbc3b73/server/src/routes/issues.ts#L3067-L3118) and [`issue-review-wake.ts`](https://github.com/groktopus/proprio/blob/6ffc50c27059076b136efd66fa39b6377fbc3b73/server/src/modules/wake-queue/domain/issue-review-wake.ts). | `fixed-on-base` for this Proprio symptom. Do not open a second lead or port the fix. The PR records focused local regression results; this pass did not rerun them or qualify a release. |
| Stop/cancellation | Public search surfaced upstream [#20801](https://github.com/paperclipai/paperclip/issues/20801), a Stop/pause lifecycle report. No comparison against the inspected Proprio SHA or focused Proprio check was made. | `needs-base-recheck`; unconfirmed on Proprio and not a release hold. |
| Restart/recovery | Public search surfaced upstream [#27478](https://github.com/paperclipai/paperclip/issues/27478), a restart-recovery report. No comparison against the inspected Proprio SHA or focused Proprio check was made. | `needs-base-recheck`; unconfirmed on Proprio and not a release hold. |

The public search results established discoverable links and titles, not the
current state or full evidence for every upstream report. Direct retrieval of
upstream #18315 and #18679 failed during this pass; the Stop and restart
records were not fetched directly. Carry #20801 and #27478 as
`needs-base-recheck`; revisit the full source pages for #18315 and #18679 before
treating their upstream status as fully reviewed. The next pass starts after
2026-12-28 and rechecks carried leads as well as new or changed source IDs.
