import copy
import json
from pathlib import Path
import shutil
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from analysis import COST_SCALE, HERE, digest, load_dataset, load_study, project, python_summary, reproduce, sql_summary


class CohortAnalysisTest(unittest.TestCase):
    def setUp(self):
        self.manifest, self.rows = load_dataset(HERE / "fixture")
        self.study = load_study(HERE / "study.json", self.manifest, self.rows)

    def summarize(self):
        data = project(self.manifest, self.rows, self.study)
        report = python_summary(data)
        self.assertEqual(report, sql_summary(data))
        return report

    def test_freeze_counts_retries_once_and_grades_only_selected_evidence(self):
        result = self.summarize()
        baseline, candidate = result["arms"]
        for arm in result["arms"]:
            self.assertEqual((arm["assigned"], arm["accepted"], arm["attempts"]), (2, 1, 2))
            self.assertEqual((arm["ungraded"], arm["late_or_missing"], arm["elapsed_n"]), (1, 1, 1))
        self.assertEqual((baseline["accounted_units"], baseline["priced_receipts"], baseline["receipts"]),
                         (10 * COST_SCALE, 3, 3))
        self.assertEqual((candidate["accounted_units"], candidate["priced_receipts"], candidate["receipts"]),
                         (5 * COST_SCALE, 2, 3))
        self.assertEqual(baseline["intervention_minutes"], 0)
        self.assertEqual(len(result["pair_attempts"]), 4)
        self.assertEqual(len(result["pair_assessments"]), 4)
        self.assertTrue(all(row["disposition"] == "accepted" for row in result["pair_assessments"]))
        self.assertEqual(result["paired"], [{"pairs": 2, "incomplete": 1, "difference": 0, "lower95": -1, "upper95": 1}])
        self.assertEqual(result["header"][0]["decision_eligibility"], "withheld")

    def test_restoring_the_missing_synthetic_price_recovers_full_cost(self):
        receipt = next(row for row in self.rows["costs"] if row["costStatus"] == "unpriced")
        receipt.update(costStatus="estimated", costCents="5")
        self.assertEqual(self.summarize()["arms"][1]["accounted_units"], 10 * COST_SCALE)

    def test_unpriced_and_zero_are_distinct(self):
        original = copy.deepcopy(self.rows["costs"])
        self.rows["costs"] = [dict(row, costStatus="unpriced", costCents=None) for row in original]
        self.assertTrue(all(arm["accounted_units"] is None for arm in self.summarize()["arms"]))
        self.rows["costs"][0].update(costStatus="reported", costCents="0")
        arms = self.summarize()["arms"]
        self.assertEqual([arm["accounted_units"] for arm in arms].count(0), 1)
        self.assertEqual([arm["accounted_units"] for arm in arms].count(None), 1)

    def test_invalid_frozen_bytes_are_rejected(self):
        with TemporaryDirectory() as directory:
            copy_path = Path(directory) / "fixture"
            shutil.copytree(HERE / "fixture", copy_path)
            with (copy_path / "attempts.ndjson").open("a", encoding="utf8") as handle:
                handle.write("\n")
            with self.assertRaisesRegex(ValueError, "hash mismatch"):
                load_dataset(copy_path)

    def test_required_empty_exports_must_exist(self):
        with TemporaryDirectory() as directory:
            fixture = Path(directory) / "fixture"
            shutil.copytree(HERE / "fixture", fixture)
            for name in ("dispositions.ndjson", "approvals.ndjson", "artifacts.ndjson"):
                with self.subTest(name=name):
                    path = fixture / name
                    self.assertEqual(path.read_bytes(), b"")
                    path.unlink()
                    with self.assertRaises(FileNotFoundError):
                        load_dataset(fixture)
                    path.touch()

    def test_correction_cannot_remove_another_reviewers_judgment(self):
        correction = next(row for row in self.rows["assessments"] if row["supersedesId"])
        replacement_target = next(row for row in self.rows["assessments"]
                                  if row["issueId"] == correction["issueId"]
                                  and row["evidenceKey"] == correction["evidenceKey"]
                                  and row["reviewerId"] != correction["reviewerId"])
        correction["supersedesId"] = replacement_target["id"]
        with self.assertRaisesRegex(ValueError, "crosses review histories"):
            self.summarize()

    def test_correction_cannot_escape_validation_by_changing_rubric(self):
        correction = next(row for row in self.rows["assessments"] if row["supersedesId"])
        correction["rubricVersion"] = "other"
        with self.assertRaisesRegex(ValueError, "supersession"):
            self.summarize()

    def test_assessment_run_must_belong_to_its_issue(self):
        assessment = self.rows["assessments"][0]
        other_issue_attempt = next(row for row in self.rows["attempts"] if row["issueId"] != assessment["issueId"])
        for run_id in (other_issue_attempt["heartbeatRunId"], "missing-run"):
            with self.subTest(run_id=run_id):
                assessment["runId"] = run_id
                with self.assertRaisesRegex(ValueError, "assessment run does not belong to its issue"):
                    self.summarize()

    def test_assignment_requires_explicit_valid_delivery(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "study.json"
            for assignment in ({"delivery": None}, {"delivery": "on-time"}, {}):
                with self.subTest(assignment=assignment):
                    invalid = copy.deepcopy(self.study)
                    original = invalid["assignments"][0]
                    original.pop("delivery")
                    original.update(assignment)
                    path.write_text(json.dumps(invalid), encoding="utf8")
                    with self.assertRaisesRegex(ValueError, "unsupported assignment delivery"):
                        load_study(path, self.manifest, self.rows)

    def test_reproduction_hashes_the_analyzed_bytes(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            fixture = root / "fixture"
            shutil.copytree(HERE / "fixture", fixture)
            manifest = fixture / "manifest.json"
            study = root / "study.json"
            shutil.copyfile(HERE / "study.json", study)
            expected = (digest(manifest), digest(study))

            def summarize_after_input_changes(projected):
                manifest.write_bytes(b"changed after parsing")
                study.write_bytes(b"changed after parsing")
                return python_summary(projected)

            output = root / "report"
            with patch("analysis.python_summary", side_effect=summarize_after_input_changes), \
                 patch("analysis.subprocess.check_output", side_effect=["fixture-commit", ""]):
                reproduce(fixture, study, output)
            recorded = json.loads((output / "reproduction.json").read_bytes())
            self.assertEqual((recorded["datasetManifestSha256"], recorded["studyIndexSha256"]), expected)

    def test_duplicate_receipts_cannot_expand_spend(self):
        self.rows["costs"].append(self.rows["costs"][0])
        with self.assertRaises(sqlite3.IntegrityError):
            self.summarize()


if __name__ == "__main__":
    unittest.main()
