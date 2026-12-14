"""Export path-compare reports without output text, arguments or credentials."""
import argparse
import csv
import json
from pathlib import Path
from statistics import median
import sys


def row(path):
    data = json.loads(path.read_text())
    report = data["report"]
    judge = data["judge"] or {}
    profiles = data["profiles"]
    usage = data["usage"]
    if not profiles or data["requests"] != usage["reported"] or len(profiles) != data["requests"]:
        raise ValueError(f"Incomplete usage for {path.name}")
    first = profiles[0]
    shell = next((result for p in profiles for result in p["results"] if "stablePathKey" in result), {})
    # Recover proposed batches from the next request's history. Exclude title/summary calls.
    steps = [p["actions"] for p in profiles if p["actions"]]
    sequence = "|".join("+".join(a["tool"] for a in s) for s in steps)
    keys = "|".join("+".join(a.get("key", "?") for a in s) for s in steps)
    second_read = next((a.get("file") for a in steps[1] if a["tool"] == "read"), None) if len(steps) > 1 else None
    return dict(trial=int(path.stem), fixed=int(report.get("fixed_path", False)),
                passed=int(data["passed"]), independent=int(bool(judge.get("passed"))),
                failed_case=judge.get("failed_case"), outcome=report["outcome"],
                seconds=report["seconds"], first_edit=(report["first_change"] or {}).get("seconds"),
                requests=data["requests"], input=usage["input"], output=usage["output"],
                initial=first["history"], shell=shell.get("key"), normalized=shell.get("stablePathKey"),
                fourth=profiles[3]["history"] if len(profiles) > 3 and profiles[3]["tools"] else None,
                second_read=second_read, tools=sequence, argument_hashes=keys)


def summarize(directory):
    rows = [row(path) for path in sorted(directory.glob("[0-9][0-9].json"))]
    if [r["trial"] for r in rows] != list(range(1, 11)) or [r["fixed"] for r in rows] != [0,1,1,0]*2+[0,1]:
        raise ValueError("Expected the 10 trials of path-compare.py")
    writer = csv.DictWriter(sys.stdout, fieldnames=rows[0], lineterminator="\n")
    writer.writeheader()
    writer.writerows(rows)
    for fixed in (0, 1):
        group = [r for r in rows if r["fixed"] == fixed]
        print("fixed" if fixed else "random", "passes", sum(r["passed"] for r in group),
              "medians", {k: median(r[k] for r in group) for k in ("seconds","requests","input","output")},
              "distinct", {k: len({r[k] for r in group if r[k]}) for k in
                           ("initial","shell","normalized","fourth","tools","argument_hashes")}, file=sys.stderr)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    summarize(parser.parse_args().directory)
