import copy
from pathlib import Path
import shutil
import sqlite3
from tempfile import TemporaryDirectory
import unittest

from analysis import COST_SCALE, HERE, load_dataset, load_study, project, python_summary, sql_summary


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

    def test_duplicate_receipts_cannot_expand_spend(self):
        self.rows["costs"].append(self.rows["costs"][0])
        with self.assertRaises(sqlite3.IntegrityError):
            self.summarize()


if __name__ == "__main__":
    unittest.main()
