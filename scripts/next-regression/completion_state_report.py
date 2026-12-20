"""Publish verified outcome, signed-command observations and cost without request text."""
import json
from pathlib import Path
import sys

from product_summary import rows


def report(folder):
    meta = json.loads((folder/"manifest.json").read_text())
    score, = rows(folder, meta["tasks"])
    data = json.loads((folder/f"next-{score['task']}.json").read_text())
    if score["verified"] != (data["finalVerification"] == "passed"):
        raise ValueError(folder)
    return dict(trial=folder.name, binary=meta["binary"], workload=meta["evaluator"]["workload.py"],
                evaluator=meta["evaluator"]["live-cli.ts"], score=score, trigger=data.get("trigger"),
                statusAtTrigger=data.get("statusAtTrigger"), finalVerification=data["finalVerification"],
                legacyVerified=data["legacyVerified"], judge=data["judge"], receipts=data["observed"],
                outcome=data["report"]["outcome"], forkHistory=data.get("forkHistory"),
                replayedRequests=data.get("replayedRequests",0),
                limitReached=data["limitReached"], finalState=data["finalState"], changedStateRequests=[
                    i for i, state in enumerate(data["states"], 1) if state and state["changed"]],
                applied=[i for i,t in enumerate(data["timings"],1) if "검증 근거 안내" in t["hints"]])


if __name__ == "__main__":
    trial_folders = [p for p in Path(sys.argv[1]).iterdir() if p.is_dir()]
    results = [report(p) for p in sorted(trial_folders)]
    if len({r["binary"] for r in results}) != 1:
        raise ValueError("Next binaries differ")
    for task in {r["score"]["task"] for r in results}:
        if len({r["workload"] for r in results if r["score"]["task"] == task}) != 1:
            raise ValueError("Workload changed")
    paired = [r for r in results if r["replayedRequests"]]
    if paired:
        base, = (r for r in results if not r["replayedRequests"])
        variant, = paired
        if (not base["forkHistory"] or base["forkHistory"] != variant["forkHistory"]
                or base["trigger"] != variant["trigger"]
                or variant["replayedRequests"] + 1 != variant["trigger"]
                or len([r for r in (base,variant) if r["applied"] == [r["trigger"]]]) != 1):
            raise ValueError("Unexpected paired initiation")
    print(json.dumps(results,ensure_ascii=False,indent=2))
