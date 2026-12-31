#!/usr/bin/env node

import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const allowed = new Set([
  'schemaVersion', 'reportId', 'studyWindow', 'candidateSha', 'linuxProfile',
  'adapter', 'startedAt', 'endedAt', 'outcome', 'terminalStage',
  'maintainerIntervened', 'optionalPathsExercised',
]);
const profiles = new Set(['ubuntu-24.04-x86_64', 'debian-12-x86_64']);
const adapters = new Set(['codex', 'claude', 'cursor', 'opencode', 'other']);
const outcomes = new Set(['completed', 'stalled']);
const stages = new Set([
  'setup', 'onboarding', 'doctor', 'company_agent_setup', 'adapter_connection',
  'task_submission', 'agent_run', 'persisted_first_result',
]);
const optionalPaths = new Set(['restore', 'remote_database', 'alternate_adapter']);
const MIN_PUBLISHABLE = 5;

function isRealUtcDate(value) {
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

function isRealUtcTimestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value)) return false;
  const date = new Date(value);
  if (!Number.isFinite(date.valueOf())) return false;
  const canonical = value.includes('.')
    ? value.replace(/\.(\d{1,3})Z$/, (_, milliseconds) => `.${milliseconds.padEnd(3, '0')}Z`)
    : value.replace(/Z$/, '.000Z');
  return date.toISOString() === canonical;
}

function usage() {
  console.log(`Usage:
  node scripts/first-task-study-reports.mjs template [--out FILE]
  node scripts/first-task-study-reports.mjs validate FILE
  node scripts/first-task-study-reports.mjs aggregate FILE... [--out FILE]

Report files are JSON objects. Aggregation is local and emits aggregate values
only. At least ${MIN_PUBLISHABLE} reports are required.`);
}

function parseArgs(argv) {
  const args = [];
  let out;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--out') {
      if (!argv[i + 1] || out) throw new Error('--out needs one file path');
      out = argv[++i];
    } else if (argv[i].startsWith('--')) {
      throw new Error(`unknown option: ${argv[i]}`);
    } else {
      args.push(argv[i]);
    }
  }
  return { args, out };
}

export function validateReport(report, label = 'report') {
  const errors = [];
  if (!report || typeof report !== 'object' || Array.isArray(report)) {
    return [`${label}: expected one JSON object`];
  }
  for (const key of Object.keys(report)) {
    if (!allowed.has(key)) errors.push(`${label}: contains unsupported fields`);
  }
  const required = [...allowed];
  for (const key of required) {
    if (!(key in report)) errors.push(`${label}: missing ${key}`);
  }
  if (report.schemaVersion !== 1) errors.push(`${label}: schemaVersion must be 1`);
  if (typeof report.reportId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(report.reportId)) {
    errors.push(`${label}: reportId must be a lowercase generated UUID v4`);
  }
  if (typeof report.studyWindow !== 'string' || !/^\d{4}-\d\d-\d\d\.\.\d{4}-\d\d-\d\d$/.test(report.studyWindow)) {
    errors.push(`${label}: studyWindow must be an inclusive UTC date range (YYYY-MM-DD..YYYY-MM-DD)`);
  } else {
    const [start, end] = report.studyWindow.split('..');
    if (!isRealUtcDate(start) || !isRealUtcDate(end) || start > end) {
      errors.push(`${label}: studyWindow must contain valid dates in ascending order`);
    }
  }
  if (typeof report.candidateSha !== 'string' || !/^[0-9a-f]{40}$/i.test(report.candidateSha)) {
    errors.push(`${label}: candidateSha must be a full 40-character Git SHA`);
  }
  if (!profiles.has(report.linuxProfile)) errors.push(`${label}: unsupported linuxProfile`);
  if (!adapters.has(report.adapter)) errors.push(`${label}: unsupported adapter`);
  for (const key of ['startedAt', 'endedAt']) {
    if (!isRealUtcTimestamp(report[key])) {
      errors.push(`${label}: ${key} must be an ISO UTC timestamp`);
    }
  }
  if (!outcomes.has(report.outcome)) errors.push(`${label}: outcome must be completed or stalled`);
  if (!stages.has(report.terminalStage)) errors.push(`${label}: unsupported terminalStage`);
  if (report.outcome === 'completed' && report.terminalStage !== 'persisted_first_result') {
    errors.push(`${label}: completed reports must end at persisted_first_result`);
  }
  if (report.outcome === 'stalled' && report.terminalStage === 'persisted_first_result') {
    errors.push(`${label}: stalled reports cannot end at persisted_first_result`);
  }
  if (typeof report.maintainerIntervened !== 'boolean') {
    errors.push(`${label}: maintainerIntervened must be a boolean`);
  }
  if (!Array.isArray(report.optionalPathsExercised) || report.optionalPathsExercised.some((path) => !optionalPaths.has(path)) || new Set(report.optionalPathsExercised).size !== report.optionalPathsExercised.length) {
    errors.push(`${label}: optionalPathsExercised must contain unique supported path names`);
  }
  if (typeof report.startedAt === 'string' && typeof report.endedAt === 'string' && Date.parse(report.endedAt) < Date.parse(report.startedAt)) {
    errors.push(`${label}: endedAt must not precede startedAt`);
  }
  if (typeof report.studyWindow === 'string' && typeof report.startedAt === 'string' && typeof report.endedAt === 'string') {
    const [windowStart, windowEnd] = report.studyWindow.split('..');
    for (const key of ['startedAt', 'endedAt']) {
      const day = report[key].slice(0, 10);
      if (day < windowStart || day > windowEnd) errors.push(`${label}: ${key} must fall within studyWindow`);
    }
  }
  return errors;
}

async function loadReport(file) {
  let parsed;
  try {
    parsed = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    throw new Error('cannot read valid JSON from report file');
  }
  const errors = validateReport(parsed);
  if (errors.length) throw new Error(errors.join('\n'));
  return parsed;
}

function percentile(sorted, percentile) {
  if (!sorted.length) return null;
  const index = Math.ceil(percentile * sorted.length) - 1;
  return sorted[Math.max(0, index)];
}

function privacyCount(count, complement) {
  if ((count > 0 && count < MIN_PUBLISHABLE) || (complement > 0 && complement < MIN_PUBLISHABLE)) {
    return { suppressed: true };
  }
  return count;
}

function elapsedBand(seconds) {
  if (seconds < 5 * 60) return '<5m';
  if (seconds < 15 * 60) return '5–15m';
  if (seconds < 30 * 60) return '15–30m';
  if (seconds < 60 * 60) return '30–60m';
  return '60m+';
}

export function aggregateReports(reports) {
  const errors = reports.flatMap((report, index) => validateReport(report, `report ${index + 1}`));
  if (errors.length) throw new Error(errors.join('\n'));
  const ids = new Set();
  for (const report of reports) {
    const canonicalId = report.reportId.toLowerCase();
    if (ids.has(canonicalId)) throw new Error('duplicate report ID');
    ids.add(canonicalId);
  }
  const cohortKeys = new Set(reports.map((r) => JSON.stringify([r.studyWindow, r.candidateSha, r.linuxProfile, r.adapter])));
  if (cohortKeys.size !== 1) throw new Error('reports must share studyWindow, candidateSha, linuxProfile and adapter');
  if (reports.length < MIN_PUBLISHABLE) throw new Error(`cohort has ${reports.length} reports; ${MIN_PUBLISHABLE} are required for a publishable aggregate`);

  const completed = reports.filter((r) => r.outcome === 'completed');
  const elapsed = completed.map((r) => (Date.parse(r.endedAt) - Date.parse(r.startedAt)) / 1000).sort((a, b) => a - b);
  const stageCounts = new Map();
  const optionalCounts = new Map();
  for (const report of reports) {
    stageCounts.set(report.terminalStage, (stageCounts.get(report.terminalStage) ?? 0) + 1);
    for (const path of report.optionalPathsExercised) optionalCounts.set(path, (optionalCounts.get(path) ?? 0) + 1);
  }
  const metadata = reports[0];
  const completedCount = completed.length;
  const stalledCount = reports.length - completedCount;
  const interventionCount = reports.filter((r) => r.maintainerIntervened).length;
  const stageHasSmallCell = [...stageCounts.values()].some((count) => count > 0 && count < MIN_PUBLISHABLE);
  const completedPublic = privacyCount(completedCount, stalledCount);
  const stalledPublic = privacyCount(stalledCount, completedCount);
  const outcomeCountsArePublic = typeof completedPublic === 'number' && typeof stalledPublic === 'number';
  return {
    schemaVersion: 1,
    studyWindow: metadata.studyWindow,
    candidateSha: metadata.candidateSha,
    linuxProfile: metadata.linuxProfile,
    adapter: metadata.adapter,
    denominator: reports.length,
    completed: completedPublic,
    completionRate: outcomeCountsArePublic
      ? Number((completedCount / reports.length).toFixed(4))
      : { suppressed: true },
    stalled: stalledPublic,
    maintainerIntervened: privacyCount(interventionCount, reports.length - interventionCount),
    completedElapsedBands: outcomeCountsArePublic && elapsed.length >= MIN_PUBLISHABLE ? {
      median: elapsedBand(percentile(elapsed, 0.5)),
      p90: elapsedBand(percentile(elapsed, 0.9)),
    } : { suppressed: true },
    terminalStageCounts: stageHasSmallCell
      ? { suppressed: true, reason: 'complementary suppression for small stage counts' }
      : Object.fromEntries([...stageCounts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, count]) => [key, { count }])),
    optionalPathCoverage: Object.fromEntries([...optionalPaths].sort().map((path) => {
      const count = optionalCounts.get(path) ?? 0;
      return [path, privacyCount(count, reports.length - count)];
    })),
    privacy: `No report-level values emitted. Outcome and intervention counts use safe ranges when either side is below ${MIN_PUBLISHABLE}; stage breakdowns are withheld when any stage has a small count; duration summaries use coarse bands.`,
  };
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === '--help' || command === '-h') {
    usage();
    return;
  }
  const { args, out } = parseArgs(rest);
  if (command === 'template') {
    if (args.length || !out) throw new Error('template requires --out FILE');
    const template = {
      schemaVersion: 1,
      reportId: randomUUID(),
      studyWindow: '2027-01-01..2027-03-31',
      candidateSha: 'REPLACE_WITH_FULL_40_CHARACTER_SHA',
      linuxProfile: 'ubuntu-24.04-x86_64',
      adapter: 'codex',
      startedAt: '2027-01-01T09:00:00Z',
      endedAt: '2027-01-01T09:30:00Z',
      outcome: 'stalled',
      terminalStage: 'onboarding',
      maintainerIntervened: false,
      optionalPathsExercised: [],
    };
    await writeFile(out, `${JSON.stringify(template, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    console.log(`Wrote private report template to ${out}; replace every example value before validation.`);
    return;
  }
  if (command === 'validate') {
    if (args.length !== 1 || out) throw new Error('validate requires exactly one report file');
    await loadReport(args[0]);
    console.log('Report is valid.');
    return;
  }
  if (command === 'aggregate') {
    if (!args.length) throw new Error('aggregate needs one or more report files');
    const reports = await Promise.all(args.map(loadReport));
    const result = aggregateReports(reports);
    const output = `${JSON.stringify(result, null, 2)}\n`;
    if (out) await writeFile(out, output, { flag: 'wx', mode: 0o600 });
    else process.stdout.write(output);
    return;
  }
  throw new Error(`unknown command: ${command}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
