"""Reconstruct tool batches, not HTTP request ordinals, from Next repository runs."""
import csv
import json
from pathlib import Path
import sys

from phases import KEY
from rounds import ORDER
from requirements import ORDER as INITIAL, REVIEW_ORDER


def batches(data):
    groups = []
    for i, p in enumerate(data["profiles"]):
        if not p["actions"]:
            continue
        prev = data["profiles"][i-1]
        if (i and data["finishes"][i-1]=="length" and
                (prev["actions"],prev["results"])==(p["actions"],p["results"])):
            continue
        groups.append(p)
    if len(groups)!=data["finishes"].count("tool_calls"):
        raise ValueError("Unmatched tool batches")
    return groups


def summarize(data):
    groups = batches(data)
    edits, tests, lookups = [], [], []
    for n,p in enumerate(groups,1):
        tools = {a["tool"] for a in p["actions"]}
        if tools & {"write","edit","apply_patch"}:
            edits.append(n)
        if tools & {"read","grep","glob","repo_overview","list"}:
            lookups.append(n)
        tests.extend(n for a in p["actions"] if a["tool"]=="shell" and a.get("key")==KEY)
    report = data["report"]
    if len(tests)!=len(report["test_runs"]):
        raise ValueError("Cannot align checks")
    first = edits[0] if edits else None
    last = edits[-1] if edits else None
    return dict(batches=len(groups),first_attempt=first,last_attempt=last,
                changed=(report["first_change"] or {}).get("file"),
                lookup_before=sum(first is None or i<first for i in lookups),
                lookup_after_last=sum(i>last for i in lookups) if last else None,
                test_batches=" ".join(map(str,tests)),
                test_after_first=any(i>first for i in tests) if first else None,
                test_after_last=any(i>last for i in tests) if last else None,
                same_as_last=last in tests if last else None,
                test_pass=any(report["test_runs"]),added=data["judge"]["added"],passed=data["passed"])


def main(paths):
    if len(paths)!=3:
        raise ValueError("Expected requirements, review and rounds directories")
    rows = []
    inputs = set()
    for group,folder,order in zip(("initial","review","rounds"),paths,(INITIAL,REVIEW_ORDER,ORDER)):
        for trial,condition in enumerate(order,1):
            data = json.loads((folder/f"{trial}-{condition}.json").read_text())
            p = data["profiles"][0]
            inputs.add((data["selected"],p["task"],p["schema"],p["system"]))
            rows.append(dict(group=group,trial=trial,condition=condition,**summarize(data)))
    if len(inputs)!=1:
        raise ValueError("Unmatched task, system, tool schema or alias")
    writer = csv.DictWriter(sys.stdout,fieldnames=rows[0],lineterminator="\n")
    writer.writeheader()
    writer.writerows(rows)


if __name__=="__main__":
    main(list(map(Path,sys.argv[1:])))
