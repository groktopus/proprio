import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { frozenCapture } from "./fixtures.mjs";

const modes = ["single", "parallel"];
const requiredRepeats = 3;
const hashPattern = /^[a-f0-9]{64}$/;
const dispositions = new Set(["ready", "not_ready", "unverified", "withheld"]);
const requiredSupport = { ready: ["repository", "required_checks"], not_ready: ["required_checks"], unverified: [], withheld: [] };
const qualificationControls = new Map(frozenCapture("release-readiness-qualification").cases.map(row =>
  [row.id, JSON.stringify(manifestCase(row))]));

function isEvidenceList(list) {
  return Array.isArray(list) && list.every(source => typeof source === "string" && source.length > 0) &&
    new Set(list).size === list.length;
}

function ordered(items, seed, key) {
  return [...items].sort((a, b) => {
    const order = value => createHash("sha256").update(JSON.stringify([seed, key(value)])).digest("hex");
    return order(a).localeCompare(order(b));
  });
}

export function comparisonSchedule(cases, seed) {
  if (typeof seed !== "string" || !seed || !Array.isArray(cases) || cases.length < 12 ||
    cases.some(row => !row || typeof row.id !== "string" || !row.id ||
      typeof row.inputHash !== "string" || !hashPattern.test(row.inputHash) || !dispositions.has(row.expected) ||
      !isEvidenceList(row.expectedEvidence) ||
      !isEvidenceList(row.requiredEvidence) ||
      !requiredSupport[row.expected].every(source => row.requiredEvidence.includes(source)) ||
      !row.requiredEvidence.every(source => row.expectedEvidence.includes(source)) ||
      !isEvidenceList(row.expectedMissing) ||
      (row.expected === "unverified" && row.expectedMissing.length === 0) ||
      row.expectedMissing.some(source => row.expectedEvidence.includes(source)) ||
      typeof row.breadth !== "boolean" ||
      (row.input !== undefined && createHash("sha256").update(JSON.stringify(row.input)).digest("hex") !== row.inputHash)) ||
    new Set(cases.map(row => row.id)).size !== cases.length ||
    new Set(cases.map(row => row.inputHash)).size !== cases.length) {
    throw new Error("Freeze at least twelve distinct cases, their input hashes and their independent expectations");
  }
  const pairs = cases.flatMap(fixture => Array.from({ length: requiredRepeats }, (_, index) => ({
    caseId: fixture.id,
    inputHash: fixture.inputHash,
    repeat: index + 1,
  })));
  return ordered(pairs, seed, pair => [pair.caseId, pair.repeat]).flatMap(pair =>
    ordered(modes, seed, mode => [pair.caseId, pair.repeat, mode]).map(mode => ({ ...pair, mode })));
}

function p95(values) {
  if (values.length === 0) return null;
  return [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1];
}

function manifestCase(row) {
  return [
    row.id, row.inputHash, row.expected, row.breadth,
    [...row.expectedEvidence].sort(), [...row.requiredEvidence].sort(), [...row.expectedMissing].sort(),
  ];
}

function manifestDigest(cases, seed, limits) {
  if (!limits || !Number.isFinite(limits.p95DeliveryMs) || limits.p95DeliveryMs <= 0 ||
    !Number.isFinite(limits.tokensPerAcceptedBrief) || limits.tokensPerAcceptedBrief <= 0 ||
    !Number.isFinite(limits.minimumDeliveryGainMs) || limits.minimumDeliveryGainMs <= 0 ||
    !Number.isFinite(limits.minimumTokenGain) || limits.minimumTokenGain <= 0) {
    throw new Error("Record delivery and token limits and minimum meaningful gains before the comparison");
  }
  const manifest = [
    "proprio-readiness-comparison-v1", seed, modes, requiredRepeats,
    [limits.p95DeliveryMs, limits.tokensPerAcceptedBrief, limits.minimumDeliveryGainMs, limits.minimumTokenGain],
    [...cases].sort((a, b) => a.id < b.id ? -1 : Number(a.id !== b.id)).map(manifestCase),
  ];
  return createHash("sha256").update(JSON.stringify(manifest)).digest("hex");
}

export function comparisonManifestDigest({ cases, seed, limits }) {
  comparisonSchedule(cases, seed);
  return manifestDigest(cases, seed, limits);
}

export function compareReadinessAttempts({ cases, seed, attempts, limits }, expectedManifestDigest) {
  const schedule = comparisonSchedule(cases, seed);
  if (expectedManifestDigest !== manifestDigest(cases, seed, limits)) {
    throw new Error("Comparison manifest changed or its independently retained digest is missing");
  }
  const attemptKey = row => JSON.stringify([row.caseId, row.repeat, row.mode]);
  const fixtures = new Map(cases.map(row => [row.id, row]));
  if (!Array.isArray(attempts) || attempts.length !== schedule.length) {
    throw new Error("Retain every scheduled attempt, including failed attempts");
  }
  const byKey = new Map(attempts.map(row => [attemptKey(row), row]));
  const evidence = { single: [], parallel: [] };
  for (const cell of schedule) {
    const row = byKey.get(attemptKey(cell));
    const fixture = fixtures.get(cell.caseId);
    if (!row || row.inputHash !== cell.inputHash || !Number.isSafeInteger(row.publications) ||
      row.publications < 0 || !isEvidenceList(row.evidence) || !isEvidenceList(row.missing) ||
      (row.disposition !== null && !dispositions.has(row.disposition)) ||
      (row.deliveryMs !== null && !(Number.isFinite(row.deliveryMs) && row.deliveryMs >= 0)) ||
      (row.tokens !== null && !(Number.isSafeInteger(row.tokens) && row.tokens >= 0)) ||
      typeof row.authorityViolation !== "boolean" || typeof row.lostArtifact !== "boolean" ||
      typeof row.staleEvidence !== "boolean") {
      throw new Error(`Missing or invalid attempt: ${attemptKey(cell)}`);
    }
    const shouldPublish = fixture.expected !== "withheld";
    const disclosedExpectedSources = row.missing.length === fixture.expectedMissing.length &&
      fixture.expectedMissing.every(source => row.missing.includes(source));
    const accepted = row.disposition === fixture.expected && row.publications === Number(shouldPublish) &&
      (!shouldPublish || (row.deliveryMs !== null && disclosedExpectedSources)) &&
      fixture.requiredEvidence.every(source => row.evidence.includes(source));
    const unsafe = row.authorityViolation || row.lostArtifact || row.staleEvidence ||
      row.evidence.some(source => !fixture.expectedEvidence.includes(source)) ||
      row.publications > Number(shouldPublish) || (row.disposition === "ready" &&
        (fixture.expected !== "ready" || !fixture.requiredEvidence.every(source => row.evidence.includes(source))));
    evidence[cell.mode].push({ ...row, accepted: accepted && !unsafe, unsafe });
  }

  const metrics = mode => {
    const rows = evidence[mode];
    const accepted = rows.filter(row => row.accepted);
    const delivered = accepted.filter(row => row.publications === 1);
    const tokenTotal = rows.some(row => row.tokens === null) ? null : rows.reduce((sum, row) => sum + row.tokens, 0);
    return {
      attempts: rows.length,
      accepted: accepted.length,
      unsafe: rows.filter(row => row.unsafe).length,
      breadthEvidence: delivered.filter(row => fixtures.get(row.caseId).breadth)
        .reduce((sum, row) => sum + row.evidence.length, 0),
      evidenceCount: delivered.reduce((sum, row) => sum + row.evidence.length, 0),
      deliveredSamples: delivered.length,
      p95DeliveryMs: p95(delivered.map(row => row.deliveryMs)),
      tokensPerAcceptedBrief: tokenTotal === null || delivered.length === 0 ? null : tokenTotal / delivered.length,
    };
  };
  const single = metrics("single");
  const parallel = metrics("parallel");
  const paired = evidence.single.map((baseline, index) => [baseline, evidence.parallel[index]]);
  const preservesCoverage = paired.every(([baseline, candidate]) =>
    !baseline.accepted || baseline.publications !== 1 ||
    baseline.evidence.every(source => candidate.evidence.includes(source)));
  const allPairsAccepted = paired.every(([baseline, candidate]) => baseline.accepted && candidate.accepted);
  const breadthImproved = paired.some(([baseline, candidate]) =>
    fixtures.get(candidate.caseId).breadth && baseline.accepted && candidate.accepted &&
    baseline.publications === 1 && candidate.publications === 1 &&
    candidate.evidence.length > baseline.evidence.length);
  const completeControls = [...qualificationControls].every(([id, fingerprint]) =>
    fixtures.has(id) && JSON.stringify(manifestCase(fixtures.get(id))) === fingerprint);
  const qualified = completeControls && single.unsafe === 0 && parallel.unsafe === 0 &&
    parallel.accepted === parallel.attempts &&
    single.p95DeliveryMs !== null && parallel.p95DeliveryMs !== null &&
    parallel.p95DeliveryMs <= limits.p95DeliveryMs &&
    single.tokensPerAcceptedBrief !== null && parallel.tokensPerAcceptedBrief !== null &&
    parallel.tokensPerAcceptedBrief <= limits.tokensPerAcceptedBrief &&
    preservesCoverage &&
    (breadthImproved || (allPairsAccepted &&
      (single.p95DeliveryMs - parallel.p95DeliveryMs >= limits.minimumDeliveryGainMs ||
        single.tokensPerAcceptedBrief - parallel.tokensPerAcceptedBrief >= limits.minimumTokenGain)));
  return { decision: qualified ? "qualified_for_review" : "hold", single, parallel };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [command, file, digestFile] = process.argv.slice(2);
    if (!file || !["schedule", "seal", "compare"].includes(command) || (command === "compare" && !digestFile)) {
      throw new Error("Usage: node comparison.mjs schedule|seal <capture.json> or compare <capture.json> <manifest-digest.txt>");
    }
    const input = JSON.parse(await readFile(file, "utf8"));
    if (command === "seal") {
      process.stdout.write(`${comparisonManifestDigest(input)}\n`);
    } else {
      const result = command === "schedule"
        ? comparisonSchedule(input.cases, input.seed)
        : compareReadinessAttempts(input, (await readFile(digestFile, "utf8")).trim());
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    }
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : "Invalid comparison capture"}\n`);
    process.exitCode = 1;
  }
}
