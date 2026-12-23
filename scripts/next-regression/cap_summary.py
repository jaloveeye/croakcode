"""Compare matched output caps using the posted model settings, not just CLI flags."""
import csv
import json
from pathlib import Path
import shutil
import sys


def row(path):
    i, client, cap = path.stem.split("-")
    cap = int(cap)
    data = json.loads(path.read_text())
    report = data["report"]
    judge = data["judge"] or {}
    usage = data["usage"]
    profiles = data["profiles"]
    if (report["kind"], report["scenario"], report["path_variant"], data["requestLimit"],
        data["maxTokens"], data["thinking"]) != (client, "repository", "A", 32, cap, "off"):
        raise ValueError(path.name)
    if report["sandbox_error"] or not profiles or any(len(data[k]) != data["requests"] for k in
                                                       ("profiles", "finishes", "timings")):
        raise ValueError("Incomplete request trace: " + path.name)
    main = [j for j,p in enumerate(profiles) if p["tools"]]
    first = profiles[main[0]]
    if any((p["settings"]["max_tokens"], p["settings"]["temperature"]) != (cap,0) for p in profiles):
        raise ValueError("Unexpected wire settings")
    if not all(t["enableThinking"] is False for t in data["timings"]):
        raise ValueError("Unexpected thinking setting")
    edits = [j for j,p in enumerate(profiles) if any(
        a["tool"] in {"edit","write","apply_patch"} for a in p["actions"])]
    change = report["first_change"] or {}
    first_file = change.get("file")
    if first_file and first_file not in {"tui.ts", "tui.test.ts", "test_screen.py"}:
        first_file = "other"
    complete = usage["reported"] == data["requests"]
    return dict(trial=int(i), client=client, cap=cap, model=data["selected"], task=first["task"],
                system=first["system"], schema=first["schema"], requests=data["requests"],
                lengths=sum(data["finishes"][j]=="length" for j in main),
                last_main=data["finishes"][main[-1]],
                max_main_output=max(data["timings"][j]["output"] for j in main) if complete else None,
                retry=sum("도구 호출 안내" in t["hints"] for t in data["timings"]),
                first_edit=edits[0] if edits else None, first_change_s=change.get("seconds"),
                first_file=first_file, extras=int(report["extras"]), public=judge.get("tests"), added=judge.get("added"),
                over1536=sum(data["timings"][j]["output"] > 1536 for j in main) if complete else None,
                implementation=int("tui.ts" in report["changed"]), test_file=int("tui.test.ts" in report["changed"]),
                scope=int(report["scope"]), checks=len(report["test_runs"]), catches=judge.get("catches"),
                hidden=judge.get("hidden"), passed=int(data["passed"]), limit=int(data["limitReached"]),
                timeout=int(report["timeout"]), seconds=report["seconds"], reported=usage["reported"],
                input=usage["input"] if complete else None, output=usage["output"] if complete else None)


def export(source, target):
    rows = [row(f) for f in sorted(source.glob("[1-8]-*.json"))]
    if [r["trial"] for r in rows] != list(range(1,9)) or len({r["model"] for r in rows}) != 1:
        raise ValueError("Unmatched runs")
    for client in ("next","opencode"):
        group = [r for r in rows if r["client"] == client]
        if [r["cap"] for r in group] != [1536,4096,4096,1536]:
            raise ValueError("Unexpected cap order")
        if len({(r["task"],r["system"],r["schema"]) for r in group}) != 1:
            raise ValueError("Model input mismatch")
    target.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source/"manifest.json",target/"manifest.json")
    with (target/"scores.csv").open("w") as stream:
        writer = csv.DictWriter(stream,fieldnames=rows[0],lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)


if __name__ == "__main__":
    export(Path(sys.argv[1]), Path(sys.argv[2]))
