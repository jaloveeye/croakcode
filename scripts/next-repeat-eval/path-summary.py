"""Export path-compare reports without output text, arguments or credentials."""
import argparse
import csv
import json
from pathlib import Path
from statistics import median
import sys


def row(path, names=False):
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
    result = dict(trial=int(path.stem), fixed=int(report.get("fixed_path", False)),
                passed=int(data["passed"]), independent=int(bool(judge.get("passed"))),
                failed_case=judge.get("failed_case"), outcome=report["outcome"],
                seconds=report["seconds"], first_edit=(report["first_change"] or {}).get("seconds"),
                requests=data["requests"], input=usage["input"], output=usage["output"],
                initial=first["history"], shell=shell.get("key"), normalized=shell.get("stablePathKey"),
                fourth=profiles[3]["history"] if len(profiles) > 3 and profiles[3]["tools"] else None,
                second_read=second_read, tools=sequence, argument_hashes=keys)


    if names:
        result.update(variant=report["path_variant"], scope=int(report["scope"]),
                      test_count=judge.get("test_count"), held_out=int(bool(judge.get("held_out"))),
                      first_tools_hash=first["schema"], options_hash=first["options"],
                      model=data["selected"], first_result_input=data["timings"][1]["input"] if len(profiles)>1 else None)
    if data.get("intervention"):
        mode = data["intervention"]
        second = profiles[1]
        if not data["applied"] or (first["task"] != second["task"]) != (mode in ("hint", "both")):
            raise ValueError(f"Unexpected guidance for {path.name}")
        result.update(mode=mode, limit=int(data["limitReached"]), tests=int(judge["tests"]), applied=data["applied"], second_history=second["history"],
                      second_task=second["task"], read_tests=int(any(
                          a["tool"] == "read" and a.get("file") == "test_results.py" for a in steps[1])))
    return result


def summarize(directory, names=False, interventions=False, mirror=False):
    names = names or interventions
    rows = [row(path, names) for path in sorted(directory.glob("[0-9][0-9].json"))]
    key = "variant" if names else "fixed"
    order = list("ABCCBA") if names else [0,1,1,0]*2+[0,1]
    if interventions:
        order = list("BABAABAB" if mirror else "ABABBABA")
        if [r.get("mode") for r in rows] != "raw clean both hint hint both clean raw".split():
            raise ValueError("Unexpected intervention order")
        clean = [r for r in rows if r["mode"] in ("clean", "both")]
        if len({r["shell"] for r in clean}) != 1 or not clean[0]["shell"]:
            raise ValueError("Failure logs differ after cleanup")
    if ([r["trial"] for r in rows] != list(range(1, len(order)+1))
            or [r[key] for r in rows] != order or (names and not all(r["fixed"] for r in rows))):
        raise ValueError(f"Expected the {len(order)} trials of path-compare.py")
    if names:
        for field in ("initial", "first_tools_hash", "options_hash", "model"):
            if len({r[field] for r in rows}) != 1:
                raise ValueError(f"Inconsistent {field}")
    writer = csv.DictWriter(sys.stdout, fieldnames=rows[0], lineterminator="\n")
    writer.writeheader()
    writer.writerows(rows)
    if interventions:
        key = "mode"
        order = [r[key] for r in rows]
    for value in dict.fromkeys(order):
        group = [r for r in rows if r[key] == value]
        label = value if names else ("fixed" if value else "random")
        print(label, "passes", sum(r["passed"] for r in group),
              "medians", {k: median(r[k] for r in group) for k in ("seconds","requests","input","output")},
              "distinct", {k: len({r[k] for r in group if r[k]}) for k in
                           ("initial","shell","normalized","fourth","tools","argument_hashes")}, file=sys.stderr)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--interventions", action="store_true")
    group.add_argument("--names", action="store_true", help="summarize the three fixed names")
    group.add_argument("--mirror", action="store_true", help="swap paths for the second intervention block")
    args = parser.parse_args()
    summarize(args.directory, args.names, args.interventions or args.mirror, args.mirror)
