"""Export diagnostic counts and hashes only. Keep raw agent reports private."""
import csv
import json
from pathlib import Path
import sys


def inspect(folder):
    with (folder / "scores.csv").open() as f:
        for row in csv.DictReader(f):
            data = json.loads((folder / (row["run"] + ".json")).read_text())
            tests = data["report"]["test_runs"]
            profiles = [p for p in data["profiles"] if p["tools"]]
            first = next(p for p in profiles if p["actions"])
            yield dict(run=row["run"], system=profiles[0]["system"], task=profiles[0]["task"],
                       schema=profiles[0]["schema"], first_batch="+".join(a["tool"] for a in first["actions"]),
                       overview_denied=data["denied"].count("repo_overview"),
                       overview_permitted=data["permits"].count("repo_overview"),
                       initial_nonpass=int(bool(tests) and tests[0] is None),
                       final_count=tests[-1] if tests else None,
                       public=int(data["judge"]["tests"]), hidden=int(data["judge"]["held_out"]))


if __name__ == "__main__":
    records = list(inspect(Path(sys.argv[1])))
    writer = csv.DictWriter(sys.stdout, fieldnames=records[0], lineterminator="\n")
    writer.writeheader()
    writer.writerows(records)
