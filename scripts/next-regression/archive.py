"""Keep user-reported model identity separate from the served alias in benchmark archives."""
import argparse
import csv
import json
from pathlib import Path
import shutil
from collections import Counter

cli = argparse.ArgumentParser(description=__doc__)
cli.add_argument("source", type=Path)
cli.add_argument("out", type=Path)
cli.add_argument("--model-build", required=True)
args = cli.parse_args()
manifest = json.loads((args.source / "manifest.json").read_text())
manifest["reported_model_build"] = args.model_build
manifest["identity_source"] = "operator report, not verified from provider"
with (args.source / "scores.csv").open() as stream:
    rows = list(csv.DictReader(stream))
if len(rows) != 2 * len(manifest["tasks"]) * manifest["repeats"]:
    raise ValueError("Expected complete run")
records = []
for row in rows:
    key = row["run"]
    data = json.loads((args.source / (key + ".json")).read_text())
    judge = data["judge"] or {}
    report = data["report"]
    batches = [p["actions"] for p in data["profiles"] if p["actions"]]
    counts = Counter(a["tool"] for batch in batches for a in batch)
    records.append(dict(run=key, changed=len(report["changed"]), extras=int(report["extras"]),
                        tests=judge.get("tests"), hidden=judge.get("hidden", judge.get("held_out")),
                        added=judge.get("added"), detects_original=judge.get("catches"),
                        preserved=judge.get("preserved"), reads=counts["read"], searches=counts["grep"],
                        edit_proposals=sum(counts[t] for t in ("edit", "write", "apply_patch")),
                        sequence="|".join("+".join(a["tool"] for a in batch) for batch in batches)))
args.out.mkdir(parents=True, exist_ok=False)
(args.out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
shutil.copyfile(args.source / "scores.csv", args.out / "scores.csv")
with (args.out / "steps.csv").open("w") as f:
    writer = csv.DictWriter(f, fieldnames=records[0], lineterminator="\n")
    writer.writeheader()
    writer.writerows(records)
