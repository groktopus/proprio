import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { aggregateReports, sanitizeReport, validateReport } from '../first-task-study-reports.mjs';

function report(overrides = {}) {
  return {
    schemaVersion: 1,
    reportId: randomUUID(),
    studyWindow: '2027-01-01..2027-03-31',
    candidateSha: 'a'.repeat(40),
    linuxProfile: 'ubuntu-24.04-x86_64',
    adapter: 'codex',
    startedAt: '2027-01-02T09:00:00Z',
    endedAt: '2027-01-02T09:30:00Z',
    outcome: 'completed',
    terminalStage: 'persisted_first_result',
    maintainerIntervened: false,
    optionalPathsExercised: [],
    ...overrides,
  };
}

function cohort(overrides = {}) {
  return {
    studyWindow: '2027-01-01..2027-03-31',
    candidateSha: 'a'.repeat(40),
    linuxProfile: 'ubuntu-24.04-x86_64',
    adapter: 'codex',
    minReports: 5,
    ...overrides,
  };
}

test('uses complementary suppression when totals could reveal a small outcome or stage count', () => {
  const reports = Array.from({ length: 5 }, () => report({ optionalPathsExercised: ['restore'] }));
  reports.push(report({
    outcome: 'stalled',
    terminalStage: 'onboarding',
    endedAt: '2027-01-02T09:10:00Z',
    maintainerIntervened: true,
  }));
  const aggregate = aggregateReports(reports, cohort());
  assert.equal(aggregate.denominator, 6);
  assert.deepEqual(aggregate.completed, { suppressed: true });
  assert.deepEqual(aggregate.stalled, { suppressed: true });
  assert.deepEqual(aggregate.completionRate, { suppressed: true });
  assert.deepEqual(aggregate.completedElapsedBandCounts, { suppressed: true });
  assert.deepEqual(aggregate.maintainerIntervened, { suppressed: true });
  assert.equal(aggregate.stalledStageCounts.suppressed, true);
  assert.deepEqual(aggregate.optionalPathCoverage.restore, { suppressed: true });
  assert.equal(aggregate.optionalPathCoverage.remote_database, 0);
  assert.equal(JSON.stringify(aggregate).includes('reportId'), false);
});

test('suppresses the full elapsed-time distribution when one band has small support', () => {
  const durations = [10, 15, 20, 30, 60];
  const reports = durations.map((minute, index) => report({
    reportId: randomUUID(),
    endedAt: new Date(Date.parse('2027-01-02T09:00:00Z') + minute * 60_000).toISOString(),
    maintainerIntervened: index === 0,
  }));
  const aggregate = aggregateReports(reports, cohort());
  assert.deepEqual(aggregate.completedElapsedBandCounts, { suppressed: true });
});

test('publishes a coarse elapsed-time distribution only when every band and complement has support', () => {
  const durations = [...Array(5).fill(10), ...Array(5).fill(60)];
  const reports = durations.map((minute, index) => report({
    reportId: randomUUID(),
    endedAt: new Date(Date.parse('2027-01-02T09:00:00Z') + minute * 60_000).toISOString(),
    maintainerIntervened: index === 0,
  }));
  const aggregate = aggregateReports(reports, cohort());
  assert.deepEqual(aggregate.completedElapsedBandCounts, { '5–15m': 5, '60m+': 5 });
});

test('suppresses a timing band when its complementary elapsed band has small support', () => {
  const durations = [...Array(5).fill(10), 60];
  const reports = durations.map((minute) => report({
    reportId: randomUUID(),
    endedAt: new Date(Date.parse('2027-01-02T09:00:00Z') + minute * 60_000).toISOString(),
  }));
  assert.deepEqual(aggregateReports(reports, cohort()).completedElapsedBandCounts, { suppressed: true });
});

test('publishes completion rates for all-completed and all-stalled cohorts', () => {
  const completed = Array.from({ length: 5 }, () => report());
  assert.equal(aggregateReports(completed, cohort()).completionRate, 1);

  const stalled = Array.from({ length: 5 }, () => report({
    outcome: 'stalled',
    terminalStage: 'onboarding',
  }));
  const stalledAggregate = aggregateReports(stalled, cohort());
  assert.equal(stalledAggregate.completionRate, 0);
  assert.deepEqual(stalledAggregate.stalledStageCounts, { onboarding: 5 });
});

test('rejects normalized calendar dates in cohort windows and report timestamps', () => {
  assert.match(validateReport(report({ studyWindow: '2027-02-30..2027-03-31' })).join('\n'), /valid dates/);
  assert.match(validateReport(report({ startedAt: '2027-02-30T09:00:00Z' })).join('\n'), /ISO UTC timestamp/);
});

test('requires canonical lowercase UUIDs and rejects duplicate report IDs', () => {
  const uppercase = report({ reportId: 'A1B2C3D4-1234-4ABC-8DEF-1234567890AB' });
  assert.match(validateReport(uppercase).join('\n'), /lowercase generated UUID/);
  const duplicate = report();
  assert.throws(() => aggregateReports([duplicate, { ...duplicate }], cohort()), /duplicate report ID/);
});

test('requires reports to match the announced cohort and minimum sample size', () => {
  const reports = Array.from({ length: 5 }, () => report());
  assert.throws(() => aggregateReports(reports, cohort({ candidateSha: 'b'.repeat(40) })), /does not match the announced cohort/);
  assert.throws(() => aggregateReports(reports, cohort({ minReports: 6 })), /fewer than the required 6 reports/);
});

test('uses canonical cohort metadata from the manifest', () => {
  const canonical = cohort({ candidateSha: 'A'.repeat(40) });
  const reports = Array.from({ length: 5 }, () => report());
  const aggregate = aggregateReports(reports, canonical);
  assert.equal(aggregate.studyWindow, canonical.studyWindow);
  assert.equal(aggregate.candidateSha, 'a'.repeat(40));
  assert.equal(aggregate.linuxProfile, canonical.linuxProfile);
  assert.equal(aggregate.adapter, canonical.adapter);
});

test('rejects unbounded cohort report arrays', () => {
  assert.throws(() => aggregateReports(Array(1001), cohort()), /at most 1000 reports/);
  assert.throws(() => aggregateReports([], cohort({ minReports: 1001 })), /minReports must be an integer from 1 to 1000/);
});

test('rejects a separate help-request timestamp so completed timing ends at result confirmation', () => {
  const assisted = report({ helpRequestedAt: '2027-01-02T09:10:00Z' });
  assert.match(validateReport(assisted).join('\n'), /contains unsupported fields/);
});

test('rejects unanswered intervention and optional-path fields during sanitization', () => {
  assert.throws(() => sanitizeReport(report({
    maintainerIntervened: null,
    optionalPathsExercised: null,
  }), cohort()), /maintainerIntervened must be a boolean[\s\S]*optionalPathsExercised must contain unique supported path names/);
});

test('sanitizes timestamps into coarse bands and aggregates handoffs without losing cohort binding', () => {
  const manifest = cohort({ candidateSha: 'A'.repeat(40) });
  const timingBoundaries = [[4, '<5m'], [5, '5–15m'], [15, '15–30m'], [30, '30–60m'], [60, '60m+']];
  for (const [minutes, expectedBand] of timingBoundaries) {
    const input = report({
      candidateSha: 'A'.repeat(40),
      endedAt: new Date(Date.parse('2027-01-02T09:00:00Z') + minutes * 60_000).toISOString(),
    });
    assert.equal(sanitizeReport(input, manifest).completedElapsedBand, expectedBand);
  }
  const reports = Array.from({ length: 10 }, (_, index) => report({
    reportId: randomUUID(),
    candidateSha: 'A'.repeat(40),
    endedAt: new Date(Date.parse('2027-01-02T09:00:00Z') + (index < 5 ? 10 : 60) * 60_000).toISOString(),
  }));
  const handoffs = reports.map((item) => sanitizeReport(item, manifest));
  const legacyHandoff = sanitizeReport(reports[0]);
  assert.equal(legacyHandoff.studyWindow, reports[0].studyWindow);
  assert.equal(legacyHandoff.candidateSha, reports[0].candidateSha.toLowerCase());
  assert.equal(handoffs[0].studyWindow, manifest.studyWindow);
  assert.equal(handoffs[0].candidateSha, 'a'.repeat(40));
  assert.equal(handoffs[0].linuxProfile, manifest.linuxProfile);
  assert.equal(handoffs[0].adapter, manifest.adapter);
  assert.equal(handoffs[0].completedElapsedBand, '5–15m');
  assert.equal(handoffs[5].completedElapsedBand, '60m+');
  assert.equal('startedAt' in handoffs[0], false);
  assert.equal('endedAt' in handoffs[0], false);
  assert.deepEqual(aggregateReports(handoffs, manifest).completedElapsedBandCounts, { '5–15m': 5, '60m+': 5 });
  assert.throws(() => sanitizeReport(reports[0], cohort({ candidateSha: 'b'.repeat(40) })), /does not match the announced cohort/);
  assert.throws(() => sanitizeReport(reports[0], null), /cohort must be one JSON object/);
});
