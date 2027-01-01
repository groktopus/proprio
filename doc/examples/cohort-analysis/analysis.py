"""Deterministic analysis of the frozen Proprio cohort example."""

from collections import defaultdict
from decimal import Decimal
from hashlib import sha256
import json
import math
from pathlib import Path
import platform
import sqlite3
import subprocess

HERE = Path(__file__).resolve().parent
ROW_KEYS = {"tasks": ("issueId",), "attempts": ("heartbeatRunId",), "costs": ("costEventId",),
            "dispositions": ("id",), "approvals": ("issueId", "approvalId"), "artifacts": ("artifactId", "runId", "backupId"), "assessments": ("id",)}
ARMS = ("baseline", "candidate")
COST_SCALE = 10_000_000  # integer units of one ten-millionth of a cent


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def require(condition, message):
    if not condition:
        raise ValueError(message)


def index_unique(rows, *keys):
    indexed = {}
    for row in rows:
        key = tuple(row[field] for field in keys)
        require(key not in indexed, f"duplicate row at grain {keys}")
        indexed[key] = row
    return indexed


def load_dataset(folder, *, manifest_bytes=None):
    if manifest_bytes is None:
        manifest_bytes = (folder / "manifest.json").read_bytes()
    manifest = json.loads(manifest_bytes)
    require(manifest["schemaVersion"] == 1, "unsupported cohort export version")
    require(type(manifest.get("revision")) is int and manifest["revision"] > 0, "invalid cohort export revision")
    require(manifest["audience"] == "company-analysis-permission-and-current-source-readable", "unsupported export audience")
    entries = index_unique(manifest["files"], "name")
    require(entries.keys() == {(f"{name}.ndjson",) for name in ROW_KEYS}, "export file set does not match schema v1")
    rows = {}
    for (name,), entry in entries.items():
        require(name == Path(name).name and name.endswith(".ndjson"), "invalid export file name")
        content = (folder / name).read_bytes()
        require(sha256(content).hexdigest() == entry["sha256"], f"hash mismatch: {name}")
        require(not content or content.endswith(b"\n"), f"missing terminal LF: {name}")
        dataset = [json.loads(line) for line in content.decode("utf8").splitlines()]
        require(len(dataset) == entry["rowCount"], f"count mismatch: {name}")
        rows[name.removesuffix(".ndjson")] = dataset
    company = manifest["companyId"]
    require(all(row["companyId"] == company for dataset in rows.values() for row in dataset), "mixed company scope")
    for dataset, key in ROW_KEYS.items():
        index_unique(rows[dataset], *key)
    return manifest, rows


def load_study(path, manifest, rows, *, study_bytes=None):
    if study_bytes is None:
        study_bytes = path.read_bytes()
    study = json.loads(study_bytes)
    require(study["exportId"] == manifest["exportId"], "study index refers to another export")
    assignments = study["assignments"]
    index_unique(assignments, "pairId", "arm")
    by_issue = index_unique(assignments, "issueId")
    require(by_issue.keys() == index_unique(rows["tasks"], "issueId").keys(), "assignment/task population mismatch")
    pair_arms = defaultdict(set)
    for assignment in assignments:
        require(assignment.get("delivery") in ("on_time", "late", "missing"), "unsupported assignment delivery")
        pair_arms[assignment["pairId"]].add(assignment["arm"])
    require(pair_arms and all(arms == set(ARMS) for arms in pair_arms.values()), "incomplete pair")
    require(study["reviewPair"] in pair_arms, "review pair is outside the cohort")
    require(study["requiredReviewers"] > 0, "at least one reviewer is required")
    return study


def cost_units(value):
    number = Decimal(value) * COST_SCALE
    require(number == number.to_integral_value(), "cost precision exceeds SQLite example scale")
    return int(number)


def project(manifest, rows, study):
    """Validate source keys and project the verified export and study index into SQL columns."""
    assignments = index_unique(study["assignments"], "issueId")
    attempts = index_unique(rows["attempts"], "heartbeatRunId")
    for row in rows["attempts"]:
        require((row["issueId"],) in assignments, "attempt lacks an assigned task")
    costs = []
    for row in rows["costs"]:
        run = row["heartbeatRunId"]
        # A detached receipt cannot be joined to an assignment based on issue alone.
        if (run,) not in attempts:
            continue
        require(row.get("issueId") in (None, attempts[(run,)]["issueId"]), "receipt issue does not match its attempt")
        require(row["costStatus"] in {"reported", "estimated", "unpriced"}, "unknown cost status")
        amount = row["costCents"]
        priced = row["costStatus"] != "unpriced" and amount is not None
        costs.append((row["costEventId"], run, cost_units(amount) if priced else None))
    selected = []
    for row in rows["assessments"]:
        run_id = row["runId"]
        if run_id is not None:
            attempt = attempts.get((run_id,))
            require(attempt is not None and attempt["issueId"] == row["issueId"],
                    "assessment run does not belong to its issue")
        assignment = assignments.get((row["issueId"],))
        if not assignment or not assignment["evidenceKey"] or row["evidenceKey"] != assignment["evidenceKey"]:
            continue
        if (row["rubricKey"], row["rubricVersion"]) != (study["rubricKey"], study["rubricVersion"]):
            continue
        require(row["disposition"] in {"accepted", "rejected", "inconclusive"}, "unknown assessment disposition")
        selected.append(row)
    histories = ("companyId", "issueId", "runId", "evidenceKey", "rubricKey", "rubricVersion", "reviewerType", "reviewerId")
    assessments = index_unique(rows["assessments"], "id")
    replacements = {}
    for row in rows["assessments"]:
        target_id = row.get("supersedesId")
        if target_id is None:
            continue
        target = assessments.get((target_id,))
        require(target is not None and all(row[field] == target[field] for field in histories),
                "assessment supersession crosses review histories or lacks a target")
        require(target_id not in replacements, "assessment has multiple replacements")
        replacements[target_id] = row["id"]

    visited = set()
    for start in replacements:
        chain = set()
        current = start
        while current in replacements and current not in visited:
            require(current not in chain, "assessment supersession cycle")
            chain.add(current)
            current = replacements[current]
        visited.update(chain)
    selected = [row for row in selected if row["id"] not in replacements]
    index_unique(selected, "issueId", "reviewerType", "reviewerId")

    return {
        "header": [(study["workload"], study["revision"], manifest["exportId"], manifest["cutoff"],
                    "withheld", len(rows["costs"]) - len(costs), study["reviewPair"], COST_SCALE)],
        "assignments": [(row["issueId"], row["pairId"], row["arm"], row["evidenceKey"], row["delivery"],
                         row["elapsedMs"], row["interventionMinutes"]) for row in study["assignments"]],
        "attempts": [(row["heartbeatRunId"], row["issueId"], row["retryOfRunId"], row["status"]) for row in rows["attempts"]],
        "charges": costs,
        "reviews": [(row["id"], row["issueId"], row["runId"], row["evidenceKey"], row["reviewerType"],
                     row["reviewerId"], row["disposition"]) for row in selected],
        "policy": [(study["requiredReviewers"], COST_SCALE)],
    }


def python_summary(data):
    workload, revision, freeze, cutoff, eligibility, unmapped, review_pair, cost_scale = data["header"][0]
    required_reviewers, _ = data["policy"][0]
    run_charges = defaultdict(list)
    for _, run, amount in data["charges"]:
        run_charges[run].append(amount)
    task_runs = defaultdict(list)
    for run, issue, _, _ in data["attempts"]:
        amounts = run_charges[run]
        priced = [amount for amount in amounts if amount is not None]
        task_runs[issue].append((sum(priced), len(priced), len(amounts)))
    judgments = defaultdict(list)
    for _, issue, _, _, _, _, disposition in data["reviews"]:
        judgments[issue].append(disposition)

    tasks = []
    for issue, pair, arm, _, delivery, elapsed, intervention in data["assignments"]:
        reviews = judgments[issue]
        accepted = int(len(reviews) >= required_reviewers and set(reviews) == {"accepted"})
        ungraded = int(len(reviews) < required_reviewers or "inconclusive" in reviews or len(set(reviews)) != 1)
        runs = task_runs[issue]
        amount, priced, receipts = (sum(values) for values in zip(*runs)) if runs else (0, 0, 0)
        tasks.append(dict(issue_id=issue, pair_id=pair, arm=arm, accepted=accepted, ungraded=ungraded,
                          late_or_missing=int(delivery in ("late", "missing")), elapsed_ms=elapsed,
                          intervention_minutes=intervention, attempts=len(runs), priced_receipts=priced,
                          receipts=receipts, accounted_units=amount if priced else None))

    arms = []
    for arm in ARMS:
        group = [task for task in tasks if task["arm"] == arm]
        timings = sorted(task["elapsed_ms"] for task in group if task["elapsed_ms"] is not None)
        interventions = [task["intervention_minutes"] for task in group if task["intervention_minutes"] is not None]
        spend = [task["accounted_units"] for task in group if task["accounted_units"] is not None]
        arms.append({
            "arm": arm, "assigned": len(group), "accepted": sum(task["accepted"] for task in group),
            "ungraded": sum(task["ungraded"] for task in group), "late_or_missing": sum(task["late_or_missing"] for task in group),
            "attempts": sum(task["attempts"] for task in group),
            "elapsed_p95_ms": timings[math.ceil(0.95 * len(timings)) - 1] if timings else None,
            "elapsed_n": len(timings),
            "intervention_minutes": sum(interventions) if interventions else None, "intervention_n": len(interventions),
            "accounted_units": sum(spend) if spend else None,
            "priced_receipts": sum(task["priced_receipts"] for task in group), "receipts": sum(task["receipts"] for task in group),
        })

    pairs = defaultdict(dict)
    for task in tasks:
        pairs[task["pair_id"]][task["arm"]] = task
    differences = [
        {"pair_id": pair, "difference": members["candidate"]["accepted"] - members["baseline"]["accepted"],
         "incomplete": int(any(task["ungraded"] for task in members.values()))}
        for pair, members in sorted(pairs.items())
    ]
    mean = sum(row["difference"] for row in differences) / len(differences)
    radius = math.sqrt(2 * math.log(40) / len(differences))
    paired = dict(pairs=len(differences), incomplete=sum(row["incomplete"] for row in differences),
                  difference=mean, lower95=max(-1, mean - radius), upper95=min(1, mean + radius))
    header = dict(workload=workload, revision=revision, freeze=freeze, cutoff=cutoff,
                  decision_eligibility=eligibility, unmapped_receipts=unmapped)
    header["review_pair"] = review_pair
    header["cost_units_per_cent"] = cost_scale
    pair_assignments = [dict(issue_id=issue, arm=arm, evidence_key=evidence, delivery=delivery)
                        for issue, pair, arm, evidence, delivery, _, _ in data["assignments"] if pair == review_pair]
    review_issues = {row["issue_id"] for row in pair_assignments}
    pair_attempts = [dict(run_id=run, issue_id=issue, retry_of_run_id=retry, status=status)
                     for run, issue, retry, status in data["attempts"] if issue in review_issues]
    pair_assessments = [dict(review_id=review, issue_id=issue, run_id=run, evidence_key=evidence,
                             reviewer_type=kind, reviewer_id=reviewer, disposition=disposition)
                        for review, issue, run, evidence, kind, reviewer, disposition in data["reviews"]
                        if issue in review_issues]
    return {
        "header": [header], "arms": arms, "pairs": differences, "paired": [paired],
        "pair_assignments": sorted(pair_assignments, key=lambda row: row["arm"]),
        "pair_attempts": sorted(pair_attempts, key=lambda row: row["run_id"]),
        "pair_assessments": sorted(pair_assessments, key=lambda row: row["review_id"]),
    }


def sql_summary(data):
    with sqlite3.connect(":memory:") as connection:
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        connection.create_function("SQRT", 1, math.sqrt, deterministic=True)
        connection.create_function("LN", 1, math.log, deterministic=True)
        sql = (HERE / "comparison.sql").read_text()
        definition, *queries = sql.split("-- result ")
        before_views, views = definition.split("-- aggregation")
        connection.executescript(before_views)
        for table, rows in data.items():
            if rows:
                values = ", ".join("?" for _ in rows[0])
                connection.executemany(f"INSERT INTO {table} VALUES ({values})", rows)
        connection.executescript(views)
        return {name: [dict(row) for row in connection.execute(query)]
                for part in queries for name, query in [part.split("\n", 1)]}


def write_json(path, data):
    path.write_text(json.dumps(data, indent=2, sort_keys=True) + "\n", encoding="utf8")


def cents(units):
    return "missing" if units is None else f"{Decimal(units) / COST_SCALE:f}"


def render(report):
    header = report["header"][0]
    lines = [
        "# Synthetic Proprio cohort comparison", "",
        f"Workload **{header['workload']}** · Revision `{header['revision']}` · Freeze `{header['freeze']}`",
        f"Cutoff {header['cutoff']} · Decision eligibility **withheld**",
        "Synthetic results require independent reproduction and do not support a delegation recommendation.",
        f"Receipt coverage is restricted to mapped attempts. Unmapped receipts **{header['unmapped_receipts']}**.", "",
        "| Arm | Assigned | Accepted | Ungraded | Late or missing delivery | Attempts | Elapsed p95 ms (n) | Intervention min (n) | Accounted cents | Pricing coverage |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    label = lambda value: "missing" if value is None else str(value)
    for arm in report["arms"]:
        lines.append(
            f"| {arm['arm']} | {arm['assigned']} | {arm['accepted']}/{arm['assigned']} | {arm['ungraded']} | "
            f"{arm['late_or_missing']} | {arm['attempts']} | {label(arm['elapsed_p95_ms'])} ({arm['elapsed_n']}) | "
            f"{label(arm['intervention_minutes'])} ({arm['intervention_n']}) | {cents(arm['accounted_units'])} | "
            f"{arm['priced_receipts']}/{arm['receipts']} |"
        )
    paired = report["paired"][0]
    lines += [
        "", "Accounted cents sum captured priced receipts, including any estimated amounts. Partial coverage makes the total a captured subtotal.",
        "A numeric zero is measured. Missing means no measurement. Withheld means the evidence is ineligible for a recommendation.",
        "", "## Matched comparison", "",
        f"Candidate minus baseline accepted per assignment **{paired['difference']:+.1%}** "
        f"with a 95% Hoeffding interval of **[{paired['lower95']:+.1%}, {paired['upper95']:+.1%}]**.",
        f"Pairs **{paired['pairs']}** · Incomplete **{paired['incomplete']}**. Ungraded assignments stay in the assigned denominator.",
        "", "| Pair | Acceptance difference | Evidence incomplete |", "| --- | ---: | --- |",
    ]
    for pair in report["pairs"]:
        lines.append(f"| {pair['pair_id']} | {pair['difference']:+d} | {'yes' if pair['incomplete'] else 'no'} |")
    lines += ["", f"## Evidence for pair {header['review_pair']}", ""]
    for assignment in report["pair_assignments"]:
        issue = assignment["issue_id"]
        lines += [f"### {assignment['arm']}", "", f"Assignment `{issue}` · Delivery {assignment['delivery']} · "
                  f"Selected evidence `{assignment['evidence_key'] or 'missing'}`", ""]
        for attempt in report["pair_attempts"]:
            if attempt["issue_id"] == issue:
                lines.append(f"- Attempt `{attempt['run_id']}` · {attempt['status']} · Retry of `{attempt['retry_of_run_id'] or 'none'}`")
        for review in report["pair_assessments"]:
            if review["issue_id"] == issue:
                lines.append(f"- Assessment `{review['review_id']}` · {review['reviewer_type']} `{review['reviewer_id']}` "
                             f"· {review['disposition']} · Attempt `{review['run_id'] or 'missing'}` "
                             f"· Exact evidence `{review['evidence_key']}`")
        lines.append("")
    return "\n".join(lines)


def reproduce(fixture, study_path, output):
    require(platform.python_implementation() == "CPython" and
            platform.python_version() == (HERE / ".python-version").read_text(encoding="utf8").strip(),
            "use the CPython release pinned in .python-version")
    manifest_bytes = (fixture / "manifest.json").read_bytes()
    study_bytes = study_path.read_bytes()
    manifest, rows = load_dataset(fixture, manifest_bytes=manifest_bytes)
    study = load_study(study_path, manifest, rows, study_bytes=study_bytes)
    data = project(manifest, rows, study)
    result = python_summary(data)
    sql = sql_summary(data)
    require(result == sql, "SQL and notebook totals differ; report withheld")
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=HERE, text=True).strip()
    dirty = subprocess.check_output(["git", "status", "--porcelain", "--", "."], cwd=HERE, text=True)
    require(not dirty, "analysis files differ from the recorded commit; report withheld")
    output.mkdir(parents=True, exist_ok=False)
    (output / "report.md").write_text(render(result), encoding="utf8")
    write_json(output / "sql-result.json", sql)
    write_json(output / "reproduction.json", {
        "analysisCommit": commit, "datasetSnapshot": manifest["exportId"], "datasetRevision": manifest["revision"],
        "datasetManifestSha256": sha256(manifest_bytes).hexdigest(),
        "studyIndexSha256": sha256(study_bytes).hexdigest(), "dependencyLock": ".python-version",
        "dependencyLockSha256": digest(HERE / ".python-version"),
        "parameters": {"acceptance": "all selected current reviewers agree", "requiredReviewers": study["requiredReviewers"],
                       "rubricKey": study["rubricKey"], "rubricVersion": study["rubricVersion"], "p95": "nearest rank",
                       "pairedInterval": "95% paired Hoeffding", "reviewPair": study["reviewPair"]},
        "outputs": {name: digest(output / name) for name in ("report.md", "sql-result.json")},
    })
    return result
