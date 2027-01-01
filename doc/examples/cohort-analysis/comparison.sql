-- Load the verified projection from the four cohort files and paired index.
CREATE TABLE header (
  workload TEXT, revision TEXT, freeze TEXT, cutoff TEXT,
  decision_eligibility TEXT, unmapped_receipts INTEGER, review_pair TEXT, cost_units_per_cent INTEGER
);
CREATE TABLE policy (required_reviewers INTEGER, cost_scale INTEGER);
CREATE TABLE assignments (
  issue_id TEXT PRIMARY KEY, pair_id TEXT NOT NULL, arm TEXT NOT NULL,
  evidence_key TEXT, delivery TEXT, elapsed_ms INTEGER, intervention_minutes INTEGER,
  UNIQUE (pair_id, arm)
);
CREATE TABLE attempts (
  run_id TEXT PRIMARY KEY, issue_id TEXT NOT NULL REFERENCES assignments(issue_id), retry_of_run_id TEXT, status TEXT
);
CREATE TABLE charges (
  cost_event_id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES attempts(run_id), amount_units INTEGER
);
CREATE TABLE reviews (
  review_id TEXT PRIMARY KEY, issue_id TEXT NOT NULL REFERENCES assignments(issue_id),
  run_id TEXT, evidence_key TEXT NOT NULL, reviewer_type TEXT NOT NULL, reviewer_id TEXT NOT NULL,
  disposition TEXT NOT NULL, UNIQUE (issue_id, reviewer_type, reviewer_id)
);
-- aggregation
-- One row per run, before joining into the attempt population.
CREATE TEMP VIEW run_costs AS
SELECT run_id, SUM(amount_units) AS accounted_units, COUNT(amount_units) AS priced, COUNT(*) AS receipts
FROM charges
GROUP BY run_id;

CREATE TEMP VIEW task_attempts AS
SELECT a.issue_id, COUNT(*) AS attempts, SUM(c.accounted_units) AS accounted_units,
       COALESCE(SUM(c.priced), 0) AS priced, COALESCE(SUM(c.receipts), 0) AS receipts
FROM attempts a
LEFT JOIN run_costs c ON c.run_id = a.run_id
GROUP BY a.issue_id;

-- One outcome per assignment, independently of attempts and costs.
CREATE TEMP VIEW task_outcomes AS
SELECT issue_id, COUNT(*) AS reviewers,
       MIN(disposition) AS lowest_disposition, MAX(disposition) AS highest_disposition
FROM reviews
GROUP BY issue_id;

CREATE TEMP VIEW task_totals AS
SELECT a.issue_id, a.pair_id, a.arm, a.elapsed_ms, a.intervention_minutes,
       CASE WHEN r.reviewers >= p.required_reviewers
                  AND r.lowest_disposition = 'accepted' AND r.highest_disposition = 'accepted'
            THEN 1 ELSE 0 END AS accepted,
       CASE WHEN r.reviewers IS NULL OR r.reviewers < p.required_reviewers
                  OR r.lowest_disposition <> r.highest_disposition OR r.lowest_disposition = 'inconclusive'
            THEN 1 ELSE 0 END AS ungraded,
       CASE WHEN a.delivery IN ('late', 'missing') THEN 1 ELSE 0 END AS late_or_missing,
       COALESCE(t.attempts, 0) AS attempts, t.accounted_units,
       COALESCE(t.priced, 0) AS priced_receipts, COALESCE(t.receipts, 0) AS receipts
FROM assignments a
CROSS JOIN policy p
LEFT JOIN task_attempts t ON t.issue_id = a.issue_id
LEFT JOIN task_outcomes r ON r.issue_id = a.issue_id;

CREATE TEMP VIEW paired_differences AS
SELECT b.pair_id, c.accepted - b.accepted AS difference, MAX(c.ungraded, b.ungraded) AS incomplete
FROM task_totals b
JOIN task_totals c ON b.pair_id = c.pair_id
WHERE b.arm = 'baseline' AND c.arm = 'candidate';

-- result header
SELECT * FROM header;
-- result arms
WITH elapsed AS (
  SELECT arm, elapsed_ms,
         ROW_NUMBER() OVER (PARTITION BY arm ORDER BY elapsed_ms) AS rank,
         COUNT(*) OVER (PARTITION BY arm) AS elapsed_n
  FROM task_totals
  WHERE elapsed_ms IS NOT NULL
),
p95 AS (
  SELECT arm, elapsed_ms AS elapsed_p95_ms, elapsed_n FROM elapsed
  WHERE rank = (95 * elapsed_n + 99) / 100
)
SELECT t.arm, COUNT(*) AS assigned, SUM(t.accepted) AS accepted, SUM(t.ungraded) AS ungraded,
       SUM(t.late_or_missing) AS late_or_missing, SUM(t.attempts) AS attempts,
       p.elapsed_p95_ms, COALESCE(p.elapsed_n, 0) AS elapsed_n,
       SUM(t.intervention_minutes) AS intervention_minutes, COUNT(t.intervention_minutes) AS intervention_n,
       SUM(t.accounted_units) AS accounted_units, SUM(t.priced_receipts) AS priced_receipts,
       SUM(t.receipts) AS receipts
FROM task_totals t
LEFT JOIN p95 p ON p.arm = t.arm
GROUP BY t.arm, p.elapsed_p95_ms, p.elapsed_n
ORDER BY t.arm;
-- result pairs
SELECT * FROM paired_differences ORDER BY pair_id;
-- result paired
WITH summarized AS (
  SELECT COUNT(*) AS pairs, SUM(incomplete) AS incomplete, AVG(difference) AS difference
  FROM paired_differences
)
SELECT pairs, incomplete, difference,
       MAX(-1, difference - SQRT(2 * LN(40) / pairs)) AS lower95,
       MIN(1, difference + SQRT(2 * LN(40) / pairs)) AS upper95
FROM summarized;

-- result pair_assignments
SELECT a.issue_id, a.arm, a.evidence_key, a.delivery
FROM assignments a JOIN header h ON h.review_pair = a.pair_id
ORDER BY a.arm;
-- result pair_attempts
SELECT t.*
FROM attempts t JOIN assignments a USING (issue_id) JOIN header h ON h.review_pair = a.pair_id
ORDER BY t.run_id;
-- result pair_assessments
SELECT r.*
FROM reviews r JOIN assignments a USING (issue_id) JOIN header h ON h.review_pair = a.pair_id
ORDER BY r.review_id;
