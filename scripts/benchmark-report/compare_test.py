import contextlib
import csv
import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from compare import read, report

BASE = Path(__file__).resolve().parents[2] / "next/benchmark-v1"


class Archive(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.manifest, rows = read(BASE)
        self.rows = list(rows.values())

    def write(self):
        (self.folder / "manifest.json").write_text(json.dumps(self.manifest))
        with (self.folder / "scores.csv").open("w") as f:
            writer = csv.DictWriter(f, fieldnames=self.rows[0])
            writer.writeheader()
            writer.writerows(self.rows)

    def test_invalid(self):
        self.rows[-1] = self.rows[0]
        self.write()
        with self.assertRaisesRegex(ValueError, "Missing or duplicate"):
            read(self.folder)
        self.rows.pop()
        self.write()
        with self.assertRaisesRegex(ValueError, "Missing or duplicate"):
            read(self.folder)

    def test_model_build(self):
        self.manifest["reported_model_build"] = "changed"
        self.write()
        with self.assertRaisesRegex(ValueError, "reported_model_build"):
            report(self.folder, BASE)

    def test_version(self):
        self.manifest["next"] = "changed"
        self.rows[0].update(passed="0", result="checks")
        self.write()
        text = io.StringIO()
        with contextlib.redirect_stdout(text):
            report(self.folder, BASE)
        self.assertIn("regression 01-understand-next", text.getvalue())
        self.manifest["path"] = "B"
        for row in self.rows:
            row["path"] = "B"
        self.write()
        with self.assertRaisesRegex(ValueError, "Changed control"):
            report(self.folder, BASE)


if __name__ == "__main__":
    unittest.main()
