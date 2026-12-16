"""Compare request metadata only. Shadow choices never enter execution counts."""
import json
from pathlib import Path
import sys

from location_report import report
from peer_paths import summarize


def snapshot(folder, client, number, classified=True):
    data = json.loads((folder / f"{client}-hangul.json").read_text())
    frames = data["profiles"][:number]
    frame = frames[-1]
    seen, prior = set(), []
    for p in frames:
        current = set()
        for step in p["observation"]["steps"]:
            if step.get("file") == "tui.ts" and step.get("start"):
                current.update(range(step["start"], step["end"]+1))
            current.update(step.get("tuiLines", []))
        prior.append(len(current - seen))
        seen.update(current)
    return dict(client=client, request=number, input_tokens=data["timings"][number-1]["input"],
                system_bytes=frame["systemBytes"], tool_count=len(frame["tools"]),
                previous_five=[[s["kind"] for s in p["observation"]["steps"]] for p in frames[-5:]],
                new_tui_lines=prior[-5:] if classified else None,
                next_actions=[s["tool"] for s in data["profiles"][number]["actions"]])


def paired(folder):
    run = report(folder)
    data = json.loads((folder / "next-hangul.json").read_text())
    pair = data["pair"]
    if pair["request"] != 23 or pair["actual"]["input"] != data["timings"][22]["input"]:
        raise ValueError("Unexpected decision point")
    if any(s["kind"] in ("edit","write","apply_patch") for t in run["trace"][:23] for s in t["previous"]):
        raise ValueError("Already editing at decision point")
    return dict(pair=pair, snapshot=snapshot(folder,"next",23), score=run["score"],
                first_visible=run["first_visible"], limit=run["limit"], binary=run["binary"],
                workload=run["workload"], **summarize(run))


if __name__ == "__main__":
    baseline, dsh1, dsh2, guide, control = map(Path,sys.argv[1:])
    comparison = [snapshot(baseline,"next",n) for n in (23,35)] + [
        snapshot(dsh1,"dsh",35,False),snapshot(dsh2,"dsh",23)]
    trials = [paired(guide),paired(control)]
    if [r["pair"]["live"] for r in trials] != ["guide","control"]:
        raise ValueError("Probe order")
    if any(len({r[k] for r in trials + [report(baseline)]}) != 1 for k in ("binary","workload")):
        raise ValueError("Changed build or workload")
    print(json.dumps(dict(comparison=comparison, trials=trials), ensure_ascii=False, indent=2))
