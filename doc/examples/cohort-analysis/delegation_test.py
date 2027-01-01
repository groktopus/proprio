import json
from pathlib import Path
import subprocess
import tempfile
import unittest

import check_delegation as study


class DelegationTest(unittest.TestCase):
    def test_grade_preserves_json_types(self):
        self.assertNotEqual(study.artifact_digest({"flag": True}), study.artifact_digest({"flag": 1}))

    def test_replay(self):
        study.main()

    def test_withdraw_incorrect_grade(self):
        with tempfile.TemporaryDirectory() as root:
            directory = Path(root) / "study"
            command = ["node", "delegation.mjs"]
            seal = subprocess.check_output(command + ["freeze", directory], cwd=study.STUDY, text=True).strip()
            report = json.loads(subprocess.check_output(command + ["run", directory, seal], cwd=study.STUDY))
            manifest = json.loads((directory / "manifest.json").read_text())
            ledger = json.loads((directory / "ledger.json").read_text())
            for key in ("reviewWaitMs", "rescue"):
                report["candidate"][key] += 1
                with self.assertRaisesRegex(ValueError, f"{key} mismatch"):
                    study.check(manifest, ledger, report)
                report["candidate"][key] -= 1
            row = next(row for row in ledger["rows"] if row["disposition"] == "rejected")
            row["disposition"] = "accepted"
            with self.assertRaisesRegex(ValueError, "independent grade mismatch"):
                study.check(manifest, ledger, report)
            row["disposition"] = "rejected"
            study.check(manifest, ledger, report)
