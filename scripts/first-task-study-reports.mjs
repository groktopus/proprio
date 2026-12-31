#!/usr/bin/env node

import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const commonReportFields = [
  'schemaVersion', 'reportId', 'studyWindow', 'candidateSha', 'linuxProfile',
  'adapter', 'outcome', 'terminalStage', 'maintainerIntervened', 'optionalPathsExercised',
];
const allowed = new Set([...commonReportFields, 'startedAt', 'endedAt', 'completedElapsedBand']);
const profiles = new Set(['ubuntu-24.04-x86_64', 'debian-12-x86_64']);
const adapters = new Set(['codex', 'claude', 'cursor', 'opencode', 'other']);
const outcomes = new Set(['completed', 'stalled']);
const stages = new Set([
  'setup', 'onboarding', 'doctor', 'company_agent_setup', 'adapter_connection',
  'task_submission', 'agent_run', 'persisted_first_result',
]);
const optionalPaths = new Set(['restore', 'remote_database', 'alternate_adapter']);
const elapsedBands = ['<5m', '5–15m', '15–30m', '30–60m', '60m+'];
const MIN_PUBLISHABLE = 5;
const MAX_INPUT_BYTES = 16 * 1024;
const MAX_REPORTS = 1000;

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
  node scripts/first-task-study-reports.mjs template --out FILE
  node scripts/first-task-study-reports.mjs sanitize FILE --out FILE [--cohort FILE]
  node scripts/first-task-study-reports.mjs aggregate --cohort FILE REPORT... [--out FILE]

Report files are JSON objects. Aggregation is local and emits aggregate values
only. The cohort file sets the pinned window, SHA, profile, adapter and minimum.
At least ${MIN_PUBLISHABLE} reports are required.`);
}

function parseArgs(argv) {
  const args = [];
  let out;
  let cohort;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--out') {
      if (!argv[i + 1] || argv[i + 1].startsWith('--') || out) throw new Error('--out needs one file path');
      out = argv[++i];
    } else if (argv[i] === '--cohort') {
      if (!argv[i + 1] || argv[i + 1].startsWith('--') || cohort) throw new Error('--cohort needs one file path');
      cohort = argv[++i];
    } else if (argv[i].startsWith('--')) {
      throw new Error('unknown option');
    } else {
      args.push(argv[i]);
    }
  }
  return { args, out, cohort };
}

export function validateReport(report, label = 'report') {
  const errors = [];
  if (!report || typeof report !== 'object' || Array.isArray(report)) {
    return [`${label}: expected one JSON object`];
  }
  for (const key of Object.keys(report)) {
    if (!allowed.has(key)) errors.push(`${label}: contains unsupported fields`);
  }
  const required = [...commonReportFields];
  for (const key of required) {
    if (!(key in report)) errors.push(`${label}: missing ${key}`);
  }
  const hasStartedAt = Object.hasOwn(report, 'startedAt');
  const hasEndedAt = Object.hasOwn(report, 'endedAt');
  const hasElapsedBand = Object.hasOwn(report, 'completedElapsedBand');
  if (hasStartedAt || hasEndedAt) {
    if (!hasStartedAt || !hasEndedAt) errors.push(`${label}: startedAt and endedAt must be provided together`);
    if (hasElapsedBand) errors.push(`${label}: raw timestamps and completedElapsedBand cannot be combined`);
  } else if (!hasElapsedBand) {
    errors.push(`${label}: missing completedElapsedBand`);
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
  if (hasStartedAt && hasEndedAt) {
    for (const key of ['startedAt', 'endedAt']) {
      if (!isRealUtcTimestamp(report[key])) {
        errors.push(`${label}: ${key} must be an ISO UTC timestamp`);
      }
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
  if (hasStartedAt && hasEndedAt && typeof report.startedAt === 'string' && typeof report.endedAt === 'string' && Date.parse(report.endedAt) < Date.parse(report.startedAt)) {
    errors.push(`${label}: endedAt must not precede startedAt`);
  }
  if (hasStartedAt && hasEndedAt && typeof report.studyWindow === 'string' && typeof report.startedAt === 'string' && typeof report.endedAt === 'string') {
    const [windowStart, windowEnd] = report.studyWindow.split('..');
    for (const key of ['startedAt', 'endedAt']) {
      const day = report[key].slice(0, 10);
      if (day < windowStart || day > windowEnd) errors.push(`${label}: ${key} must fall within studyWindow`);
    }
  }
  if (hasElapsedBand && report.completedElapsedBand !== null && !elapsedBands.includes(report.completedElapsedBand)) {
    errors.push(`${label}: completedElapsedBand must be a supported band or null`);
  }
  if (hasElapsedBand && outcomes.has(report.outcome)
    && ((report.outcome === 'completed') !== (report.completedElapsedBand !== null))) {
    errors.push(`${label}: completedElapsedBand must be present only for completed reports`);
  }
  return errors;
}

function validateCohort(cohort) {
  const errors = [];
  const expected = ['studyWindow', 'candidateSha', 'linuxProfile', 'adapter', 'minReports'];
  if (!cohort || typeof cohort !== 'object' || Array.isArray(cohort)) return ['cohort must be one JSON object'];
  if (Object.keys(cohort).some((key) => !expected.includes(key))) errors.push('cohort contains unsupported fields');
  for (const key of expected) if (!(key in cohort)) errors.push(`cohort is missing ${key}`);
  if (typeof cohort.studyWindow !== 'string' || !/^\d{4}-\d\d-\d\d\.\.\d{4}-\d\d-\d\d$/.test(cohort.studyWindow)) {
    errors.push('cohort studyWindow must be an inclusive UTC date range');
  } else {
    const [start, end] = cohort.studyWindow.split('..');
    if (!isRealUtcDate(start) || !isRealUtcDate(end) || start > end) errors.push('cohort studyWindow must contain valid dates in ascending order');
  }
  if (typeof cohort.candidateSha !== 'string' || !/^[0-9a-f]{40}$/i.test(cohort.candidateSha)) errors.push('cohort candidateSha must be a full 40-character Git SHA');
  if (!profiles.has(cohort.linuxProfile)) errors.push('cohort linuxProfile is unsupported');
  if (!adapters.has(cohort.adapter)) errors.push('cohort adapter is unsupported');
  if (!Number.isSafeInteger(cohort.minReports) || cohort.minReports < 1 || cohort.minReports > MAX_REPORTS) {
    errors.push(`cohort minReports must be an integer from 1 to ${MAX_REPORTS}`);
  }
  return errors;
}

function reportMatchesCohort(report, cohort) {
  return report.studyWindow === cohort.studyWindow
    && report.candidateSha.toLowerCase() === cohort.candidateSha.toLowerCase()
    && report.linuxProfile === cohort.linuxProfile
    && report.adapter === cohort.adapter;
}

export function sanitizeReport(report, cohort) {
  const errors = validateReport(report);
  if (errors.length) throw new Error(errors.join('\n'));
  if (!Object.hasOwn(report, 'startedAt') || !Object.hasOwn(report, 'endedAt')) {
    throw new Error('sanitization requires the original start and end timestamps');
  }
  if (cohort !== undefined) {
    const cohortErrors = validateCohort(cohort);
    if (cohortErrors.length) throw new Error(cohortErrors.join('\n'));
    if (!reportMatchesCohort(report, cohort)) throw new Error('report does not match the announced cohort');
  }
  const completedElapsedBand = report.outcome === 'completed'
    ? elapsedBand((Date.parse(report.endedAt) - Date.parse(report.startedAt)) / 1000)
    : null;
  return {
    ...Object.fromEntries(commonReportFields.map((key) => [key, report[key]])),
    studyWindow: cohort?.studyWindow ?? report.studyWindow,
    candidateSha: (cohort?.candidateSha ?? report.candidateSha).toLowerCase(),
    linuxProfile: cohort?.linuxProfile ?? report.linuxProfile,
    adapter: cohort?.adapter ?? report.adapter,
    completedElapsedBand,
  };
}

async function loadReport(file) {
  const parsed = await loadJsonFile(file, 'report');
  const errors = validateReport(parsed);
  if (errors.length) throw new Error(errors.join('\n'));
  return parsed;
}

async function loadCohort(file) {
  const parsed = await loadJsonFile(file, 'cohort');
  const errors = validateCohort(parsed);
  if (errors.length) throw new Error(errors.join('\n'));
  return parsed;
}

async function loadJsonFile(file, kind) {
  let handle;
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
    const info = await handle.stat();
    if (!info.isFile()) {
      throw new Error(`cannot read ${kind} file: input must be a regular file`);
    }
    if (info.size > MAX_INPUT_BYTES) {
      throw new Error(`cannot read ${kind} file: input exceeds ${MAX_INPUT_BYTES} bytes`);
    }
    const buffer = Buffer.alloc(MAX_INPUT_BYTES + 1);
    let totalBytes = 0;
    while (totalBytes < buffer.length) {
      const { bytesRead } = await handle.read(buffer, totalBytes, buffer.length - totalBytes, totalBytes);
      if (bytesRead === 0) break;
      totalBytes += bytesRead;
    }
    if (totalBytes > MAX_INPUT_BYTES) {
      throw new Error(`cannot read ${kind} file: input exceeds ${MAX_INPUT_BYTES} bytes`);
    }
    return JSON.parse(buffer.toString('utf8', 0, totalBytes));
  } catch (error) {
    if (error instanceof Error && error.message.startsWith(`cannot read ${kind} file:`)) throw error;
    throw new Error(`cannot read valid JSON from ${kind} file`);
  } finally {
    try {
      await handle?.close();
    } catch {
      throw new Error(`cannot close ${kind} file`);
    }
  }
}

async function writeJsonFile(file, content, kind) {
  try {
    await writeFile(file, content, { flag: 'wx', mode: 0o600 });
  } catch {
    throw new Error(`cannot write ${kind} file`);
  }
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

export function aggregateReports(reports, cohort) {
  if (!Array.isArray(reports) || reports.length > MAX_REPORTS) {
    throw new Error(`cohort report input must contain at most ${MAX_REPORTS} reports`);
  }
  const cohortErrors = validateCohort(cohort);
  if (cohortErrors.length) throw new Error(cohortErrors.join('\n'));
  const errors = reports.flatMap((report, index) => validateReport(report, `report ${index + 1}`));
  if (errors.length) throw new Error(errors.join('\n'));
  const ids = new Set();
  for (const report of reports) {
    const canonicalId = report.reportId.toLowerCase();
    if (ids.has(canonicalId)) throw new Error('duplicate report ID');
    ids.add(canonicalId);
  }
  for (const report of reports) {
    if (report.studyWindow !== cohort.studyWindow
      || report.candidateSha.toLowerCase() !== cohort.candidateSha.toLowerCase()
      || report.linuxProfile !== cohort.linuxProfile
      || report.adapter !== cohort.adapter) {
      throw new Error('report does not match the announced cohort');
    }
  }
  const minimumReports = Math.max(MIN_PUBLISHABLE, cohort.minReports);
  if (reports.length < minimumReports) throw new Error(`cohort has fewer than the required ${minimumReports} reports`);

  const completed = reports.filter((r) => r.outcome === 'completed');
  const completedElapsedBands = completed.map((report) => report.completedElapsedBand
    ?? elapsedBand((Date.parse(report.endedAt) - Date.parse(report.startedAt)) / 1000));
  const elapsedBandCounts = new Map();
  const stalled = reports.filter((r) => r.outcome === 'stalled');
  const stalledStageCounts = new Map();
  const optionalCounts = new Map();
  for (const report of reports) {
    for (const path of report.optionalPathsExercised) optionalCounts.set(path, (optionalCounts.get(path) ?? 0) + 1);
  }
  for (const band of completedElapsedBands) {
    elapsedBandCounts.set(band, (elapsedBandCounts.get(band) ?? 0) + 1);
  }
  for (const report of stalled) {
    stalledStageCounts.set(report.terminalStage, (stalledStageCounts.get(report.terminalStage) ?? 0) + 1);
  }
  const completedCount = completed.length;
  const stalledCount = reports.length - completedCount;
  const interventionCount = reports.filter((r) => r.maintainerIntervened).length;
  const stageHasSmallCell = [...stalledStageCounts.values()].some((count) => count < MIN_PUBLISHABLE);
  const timingHasSmallCell = [...elapsedBandCounts.values()].some((count) =>
    (count > 0 && count < MIN_PUBLISHABLE)
      || (completedElapsedBands.length - count > 0 && completedElapsedBands.length - count < MIN_PUBLISHABLE));
  const completedPublic = privacyCount(completedCount, stalledCount);
  const stalledPublic = privacyCount(stalledCount, completedCount);
  const outcomeCountsArePublic = typeof completedPublic === 'number' && typeof stalledPublic === 'number';
  return {
    schemaVersion: 1,
    studyWindow: cohort.studyWindow,
    candidateSha: cohort.candidateSha.toLowerCase(),
    linuxProfile: cohort.linuxProfile,
    adapter: cohort.adapter,
    minimumReports,
    denominator: reports.length,
    completed: completedPublic,
    completionRate: outcomeCountsArePublic
      ? Number((completedCount / reports.length).toFixed(4))
      : { suppressed: true },
    stalled: stalledPublic,
    maintainerIntervened: privacyCount(interventionCount, reports.length - interventionCount),
    completedElapsedBandCounts: outcomeCountsArePublic && !timingHasSmallCell
      ? Object.fromEntries([...elapsedBandCounts.entries()].sort(([a], [b]) => elapsedBands.indexOf(a) - elapsedBands.indexOf(b)).map(([band, count]) => [band, count]))
      : { suppressed: true },
    stalledStageCounts: !outcomeCountsArePublic || stageHasSmallCell
      ? { suppressed: true, reason: 'complementary suppression for small stage counts' }
      : Object.fromEntries([...stalledStageCounts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, count]) => [key, count])),
    optionalPathCoverage: Object.fromEntries([...optionalPaths].sort().map((path) => {
      const count = optionalCounts.get(path) ?? 0;
      return [path, privacyCount(count, reports.length - count)];
    })),
    privacy: `No report-level values emitted. Outcome and intervention counts use safe suppression when either side is below ${MIN_PUBLISHABLE}; stall-stage and elapsed-band distributions are withheld when a small cell or complement could be recovered.`,
  };
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === '--help' || command === '-h') {
    usage();
    return;
  }
  const { args, out, cohort } = parseArgs(rest);
  if (command === 'template') {
    if (args.length || !out || cohort) throw new Error('template requires --out FILE');
    const template = {
      schemaVersion: 1,
      reportId: randomUUID(),
      studyWindow: 'REPLACE_WITH_COHORT_UTC_DATE_RANGE',
      candidateSha: 'REPLACE_WITH_FULL_40_CHARACTER_SHA',
      linuxProfile: 'REPLACE_WITH_COHORT_PROFILE',
      adapter: 'REPLACE_WITH_COHORT_ADAPTER',
      startedAt: 'REPLACE_WITH_UTC_TIMESTAMP',
      endedAt: 'REPLACE_WITH_UTC_TIMESTAMP',
      outcome: 'REPLACE_WITH_completed_OR_stalled',
      terminalStage: 'REPLACE_WITH_TERMINAL_STAGE',
      maintainerIntervened: null,
      optionalPathsExercised: null,
    };
    await writeJsonFile(out, `${JSON.stringify(template, null, 2)}\n`, 'template output');
    console.log(`Wrote private report template to ${out}; replace every placeholder before sanitizing.`);
    return;
  }
  if (command === 'sanitize') {
    if (args.length !== 1 || !out) throw new Error('sanitize requires one report file and --out FILE');
    const manifest = cohort ? await loadCohort(cohort) : undefined;
    const report = await loadReport(args[0]);
    const sanitized = sanitizeReport(report, manifest);
    await writeJsonFile(out, `${JSON.stringify(sanitized, null, 2)}\n`, 'sanitized report output');
    console.log(`Wrote sanitized report to ${out}. Send only this output, not the input file.`);
    return;
  }
  if (command === 'aggregate') {
    if (!args.length || !cohort) throw new Error('aggregate requires --cohort FILE and one or more report files');
    if (args.length > MAX_REPORTS) throw new Error(`aggregate accepts at most ${MAX_REPORTS} report files`);
    const manifest = await loadCohort(cohort);
    const reports = [];
    for (const file of args) reports.push(await loadReport(file));
    if (reports.some((report) => Object.hasOwn(report, 'startedAt') || Object.hasOwn(report, 'endedAt'))) {
      throw new Error('aggregate requires sanitized report handoffs; re-sanitize raw reports with sanitize FILE --cohort FILE --out FILE');
    }
    const result = aggregateReports(reports, manifest);
    const output = `${JSON.stringify(result, null, 2)}\n`;
    if (out) await writeJsonFile(out, output, 'aggregate output');
    else process.stdout.write(output);
    return;
  }
  throw new Error('unknown command');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
