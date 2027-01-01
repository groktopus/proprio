"""Independently check the pinned synthetic delegation study. No live data."""
from collections import defaultdict
import hashlib
import json
import math
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from analysis import COST_SCALE, python_summary, sql_summary, require

STUDY = Path(__file__).resolve().parents[3] / "tests/runner-e2e/paired-trials"
SEAL = "aa9c67e9000b713bfeb08673fa5e8eeb2e45bd5d87f102ab661b587d60edfd33"
MANIFEST = "8fbc011b1ae4ea1d01d17f02c84c0744f780cc92e5e58d86b3caf11ca6d8a9f9"
LEDGER = "1c1224a27c16df34eb6b3899132ae35e23039b5ae7ac8e16b1bb35259f739098"


def artifact_digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def project_trials(manifest, rows):
    """Map synthetic IDs directly into the notebook's in-memory tables."""
    cases = {case["id"]: case["expected"] for case in manifest["cases"]}
    expected = {(case, repeat, arm) for case in cases for repeat in range(1, manifest["repeats"] + 1)
                for arm in ("baseline", "candidate")}
    data = dict(assignments=[], attempts=[], charges=[], reviews=[], policy=[(1, COST_SCALE)],
                header=[(manifest["version"], manifest["revision"], SEAL, "synthetic",
                         "withheld", 0, "change-stale/1", COST_SCALE)])
    for row in rows:
        case, repeat, arm = row["caseId"], row["repeat"], row["arm"]
        require((case, repeat, arm) in expected, "duplicate or unknown assignment")
        expected.remove((case, repeat, arm))
        issue = row["trialId"]
        attempts = row["attempts"]
        last = attempts[-1]
        evidence = None
        if "artifact" in last:
            artifact = last["artifact"]
            evidence = artifact_digest(artifact)
            require(last["evidenceKey"] == evidence, "artifact revision mismatch")
            verdict = "accepted" if evidence == artifact_digest(cases[case]) else "rejected"
            require(verdict == row["disposition"], "independent grade mismatch")
            data["reviews"].append((issue, issue, last["attemptId"], evidence, "oracle", "exact", verdict))
        else:
            require(row["disposition"] == "timed-out", "unexpected ungraded disposition")
        elapsed = sum(a["elapsedMs"] for a in attempts)
        intervention = sum(a["humanMs"] for a in attempts) / 60000
        data["assignments"].append((issue, f"{case}/{repeat}", arm, evidence,
                                    "late" if evidence is None else "on_time", elapsed, intervention))
        prior = None
        for attempt in attempts:
            run = attempt["attemptId"]
            data["attempts"].append((run, issue, prior, attempt["outcome"]))
            prior = run
            for i, turn in enumerate(attempt["turns"]):
                cents = turn["cents"]
                data["charges"].append((f"{run}/{i}", run, None if cents is None else cents * COST_SCALE))
    require(not expected, "missing assignment")
    return data


def check(manifest, ledger, report):
    require(ledger["seal"] == report["seal"] == SEAL, "wrong study")
    tables = project_trials(manifest, ledger["rows"])
    for arm in ("baseline", "candidate"):
        attempts = [a for row in ledger["rows"] if row["arm"] == arm for a in row["attempts"]]
        for key in ("reviewWaitMs", "rescue", "humanMs", "requiredDecisions", "queueMs"):
            require(sum(a[key] for a in attempts) == report[arm][key], f"{key} mismatch")
    sql = sql_summary(tables)
    python = python_summary(tables)
    for result in (sql, python):
        for row in result["arms"]:
            arm = report[row["arm"]]
            for column, key in [("assigned", "assigned"), ("accepted", "accepted"), ("attempts", "attempts"),
                                ("elapsed_p95_ms", "elapsedP95Ms"), ("elapsed_n", "elapsedN"),
                                ("late_or_missing", "missedDeliveries"), ("ungraded", "unknown"),
                                ("priced_receipts", "priced"), ("receipts", "turns")]:
                require(row[column] == arm[key], f"{column} mismatch")
            require(row["accounted_units"] == arm["accountedCents"] * COST_SCALE, "spend mismatch")
            require(math.isclose(row["intervention_minutes"] * 60000, arm["humanMs"]), "effort mismatch")
        # The notebook example has no repeats. Group its pair rows here before inference.
        clusters = defaultdict(list)
        for pair in result["pairs"]:
            clusters[pair["pair_id"].rsplit("/", 1)[0]].append(pair["difference"])
        complete = [pair for pair in result["pairs"] if not pair["incomplete"]]
        require(sum(p["difference"] > 0 for p in complete) == report["candidateOnly"], "split wins mismatch")
        require(sum(p["difference"] < 0 for p in complete) == report["baselineOnly"], "single wins mismatch")
        difference = sum(sum(v) / len(v) for v in clusters.values()) / len(clusters)
        radius = math.sqrt(2 * math.log(40) / len(clusters))
        require(len(clusters) == report["cases"] and len(result["pairs"]) == report["pairs"], "pair mismatch")
        require(sum(p["incomplete"] for p in result["pairs"]) == report["incomplete"], "attrition mismatch")
        require(math.isclose(difference, report["difference"]), "difference mismatch")
        interval = [max(-1, difference - radius), min(1, difference + radius)]
        require(all(math.isclose(x, y) for x, y in zip(interval, report["interval95"], strict=True)), "interval mismatch")
    require(sql["pairs"] == python["pairs"], "discordant pair mismatch")


def main():
    with TemporaryDirectory() as root:
        directory = Path(root) / "study"
        def execute(*args):
            return subprocess.check_output(["node", "delegation.mjs", *args], cwd=STUDY, text=True)
        require(execute("freeze", directory).strip() == SEAL, "manifest drift")
        report = execute("run", directory, SEAL)
        require(report == execute("report", directory, SEAL) == (STUDY / "report.json").read_text(), "report drift")
        raw = (directory / "ledger.json").read_bytes()
        require(hashlib.sha256(raw).hexdigest() == LEDGER, "ledger drift")
        manifest = (directory / "manifest.json").read_bytes()
        require(hashlib.sha256(manifest).hexdigest() == MANIFEST, "manifest bytes changed")
        check(json.loads(manifest), json.loads(raw), json.loads(report))
        print(f"Verified synthetic delegation report with SQL and Python. Ledger SHA-256 {LEDGER}")


if __name__ == "__main__":
    main()
