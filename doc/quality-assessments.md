# Task quality assessments

Open **Quality assessments** on a task to review output against a named rubric
and version. In the review form, check the task brief and select the exact
document revision, record an artifact's SHA-256 digest, or record the digest
and independent verification of a state change. Artifact and state references
are reviewer attestations. Proprio saves the reference and digest without
retrieving the content or claiming to have verified it.

A requirement describes an acceptance criterion. A standing policy cites a
policy that applies to the result. A preference is advisory. Rejection requires
an unmet requirement or policy. Acceptance requires every requirement and
policy to be met. When evidence is insufficient, record an inconclusive grade.
Absence of a grade is unreviewed. The assessment leaves the run outcome, task
status, and all approvals independent.

The task's current read and mutation permissions govern who can submit.
A reviewer cannot grade their own assignment, run, or document revision.
Peer grades for the same evidence and rubric version become visible after
the reviewer grades it. Keep the arm assignment out of the task brief and
evidence handed to a blinded reviewer.

A new document revision starts unreviewed. The history retains grades of
previous revisions and superseded corrections. Use **Correct assessment** to
append a correction to your latest grade for the same evidence and rubric.
The original grade remains available with its reviewer and timestamp.

## Assessment API

- `GET /api/issues/{id}/quality-assessments` reads the current reviewer's history
  and eligible peer grades.
- `POST /api/issues/{id}/quality-assessments` records a grade. Retries with the
  same reviewer, task, submission key, and content return the saved grade.
  A changed payload for that key returns conflict. A newer document revision
  requires a fresh assessment of the new revision.

The analysis join uses `companyId` and `issueId` for the assigned task,
optional `runId` for the attempt, and `evidenceKey` for the revision or digest.
`reviewerType`, `reviewerId`, `rubricKey`, and `rubricVersion` identify
independent grading. `createdAt` is the time the grade was recorded.
`supersedesId` identifies the prior row for a correction. For blinded agreement,
use each reviewer's original grade within the cutoff. Its `supersedesId` is null.
Once they submit, reviewers can see peer grades, so later corrections do not
count as independent judgments. For a separate current-resolution analysis,
use the latest correction within the cutoff and label the result as corrected.
Retain all rows for historical reconstruction.
