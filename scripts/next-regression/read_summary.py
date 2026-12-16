"""Summarize exact numbered ranges, without estimating unnumbered file contents."""
import csv
import json
from pathlib import Path
import sys

from rule_summary import export, score


def summarize(path):
    data = json.loads(path.read_text())
    row = score(path, 48)
    profiles = data["profiles"]
    first = row["first_edit"]
    prefix = dict(trial=row["trial"], client=row["client"])
    steps = []
    for i, profile in enumerate(profiles):
        observation = profile["observation"]
        if len(observation["steps"]) != len(profile["actions"]):
            raise ValueError("Action mismatch")
        for call in observation["steps"]:
            phase = "before" if not first or i < first else "edit" if i == first else "after"
            steps.append(dict(**prefix, request=i, phase=phase, **call))
    before = [s for s in steps if s["phase"] == "before"]
    reads = [s for s in before if s["kind"] == "read"]
    tui = [s for s in reads if s["file"] == "tui.ts" and s["start"]]
    seen = set()
    total = 0
    target = None
    for s in tui:
        total += s["end"] - s["start"] + 1
        seen.update(range(s["start"], s["end"]+1))
        if target is None and {3886,3887,3888,3889} <= seen:
            target = s["request"]
    grep = [s for s in before if s["kind"] == "grep"]
    shell = [s for s in before if s["kind"] in ("bash","shell")]
    summary = dict(**prefix, first_edit=first, reads=len(reads), tui_ranges=len(tui),
                   unknown_tui=sum(s["file"]=="tui.ts" and not s["start"] for s in reads),
                   tests_reads=sum(s["file"]=="tui.test.ts" for s in reads),
                   reads_after=row["reads_after"],
                   first_check_after=next((s["request"] for s in steps if s["phase"]=="after"
                                           and s.get("category")=="test"),None),
                   explicit_limits=sum(s["limit"] is not None for s in reads),
                   lines=total, unique=len(seen), repeated=total-len(seen), target=target,
                   read_bytes=sum(s["size"] for s in reads), searches=len(grep),
                   grep_bytes=sum(s["size"] for s in grep),
                   grep_target=next((s["request"] for s in grep if s["rule"]),None),
                   shell_categories=" ".join(s["category"] for s in shell),
                   shell_bytes=sum(s["size"] for s in shell),
                   avoid_tiny=any(p["observation"]["avoidTiny"] for p in profiles))
    return summary, steps


def write(path, rows):
    with path.open("w") as stream:
        writer = csv.DictWriter(stream, fieldnames=list(dict.fromkeys(k for r in rows for k in r)), lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)


if __name__ == "__main__":
    source, target = map(Path, sys.argv[1:])
    export(source,target)
    rows = [summarize(p) for p in sorted(source.glob("[1-4]-*.json"))]
    write(target/"reads.csv",[r for r,_ in rows])
    write(target/"steps.csv",[s for _,steps in rows for s in steps])
