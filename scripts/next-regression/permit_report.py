"""Compare historical Next runs, retaining only aggregate counts and fixture IDs."""
import csv
import json
from pathlib import Path
import sys
from product_summary import rows


def summarize(folder, condition):
    meta = json.loads((folder / "manifest.json").read_text())
    row = next(row for row in rows(folder, ["hangul"]) if row["client"] == "next")
    data = json.loads((folder / "next-hangul.json").read_text())
    if not meta["product"] or set(data["denied"]) - {"shell"}:
        raise ValueError(folder)
    return dict(condition=condition, **row, allowed_shell=data["permits"].count("shell"),
                limit=data["limitReached"], binary=meta["binary"], workload=meta["evaluator"]["workload.py"])


if __name__ == "__main__":
    records = [summarize(Path(folder), label) for folder, label in zip(
        sys.argv[1:], ["baseline", "guide", "denied", "both"], strict=True)]
    for index in (0, 1):
        if records[index]["workload"] != records[index+2]["workload"]:
            raise ValueError("Workload mismatch")
    for index in (0, 2):
        if records[index]["binary"] != records[index+1]["binary"]:
            raise ValueError("Build mismatch")
    writer = csv.DictWriter(sys.stdout, fieldnames=list(records[0]), lineterminator="\n")
    writer.writeheader()
    writer.writerows(records)
