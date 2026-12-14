# Repository readiness assessment worksheet

Copy this template for each operation and revision set. Use the [field guide](guide.md#run-a-scoped-review) to select checks from the [catalog](checks.md). Store completed records in an access-controlled location. Keep secrets and private evidence out of public issues.

## Assessment scope

| Field | Entry |
| --- | --- |
| Assessment ID, previous assessment and time in UTC | |
| Operation, owner, intended outcome and stop point | |
| Repository identities, components, commits and dependency edges | |
| Principal, configuration, runner and environment | |
| Catalog edition, rule revisions and evaluator | |
| Desired delegation, demonstrated capability and applicable grants | |
| Current executable scope and limiting conditions | |

## Observations

Use one row per check and component. Distinguish verified, detected, failed, blocked, unknown, stale and inapplicable. Record a rationale for exclusions. Replace the fictional examples below. Keep earlier observations when correcting an error.

| Check | Scope | Requirement | Result and reason | Evidence and observation time (UTC) | Valid until |
| --- | --- | --- | --- | --- | --- |
| 24 | Client c17 | Mandatory | Verified. Failed assertion stops the job | Run A, 03 May 09:00 | Wrapper or runner change |
| 24 | Service s43 | Mandatory | Failed. Wrapper returns success | Run B, 03 May 09:10 | Recheck repaired revision |

## Decisions and retest

Copy this block for each finding. Append a new decision when the disposition changes.

- Finding ID, related checks, affected operations and prior occurrence
- Decision, alternatives, rationale, deciding person, role and time in UTC
- Repair owner, due date, mitigation and required proof
- Any exception, approving authority, safeguards and expiry
- Retest revision, result, evidence, independent verifier and verification time
- Enforcement receipt or unresolved effect, next assessment and triggers
