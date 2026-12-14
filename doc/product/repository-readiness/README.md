# Repository readiness

Can a worker start clean, prepare a change that another person can verify and stop safely if something goes wrong?

1. [Define the operation and assess it](guide.md). Start with one recurring task where a maintainer often has to intervene.
2. [Select relevant checks](checks.md). Each includes an inspection, a mitigation and a pass condition.
3. [Record evidence and decisions](worksheet.md). Preserve the original finding and verify the repair independently.

## Proprio discovery

[Milestone 20](https://github.com/groktopus/proprio/milestone/20) tests whether these methods improve delegation decisions. The [product proposal](../../plans/2026-12-14-autonomy-strategy/00-index.md) describes possible behavior. The guide does not imply that Proprio implements the checks or grants authority.

| Study | Use these sections |
| --- | --- |
| [#651 · Avoidable rescue](https://github.com/groktopus/proprio/issues/651) | [Learning from ordinary work](checks.md#learning-from-ordinary-work) |
| [#652 · Clean handoff](https://github.com/groktopus/proprio/issues/652) | [Test selection](checks.md#test-selection-and-failure-signals) and [compatibility](checks.md#interfaces-and-user-journeys) |
| [#653 · Decision rights](https://github.com/groktopus/proprio/issues/653) | [Delegation levels](guide.md#separate-evidence-from-authority) and [control integrity](checks.md#governance-and-control-integrity) |
| [#654 · Regression or new rule](https://github.com/groktopus/proprio/issues/654) | [Worked history](guide.md#follow-one-change-through-time) |
| [#655 · Compare approaches](https://github.com/groktopus/proprio/issues/655) | [Improvement](guide.md#use-okrs-to-expand-capability) and [reliability](guide.md#use-sre-to-maintain-capability) |
