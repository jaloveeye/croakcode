"""Report independent evidence and execution eligibility without model or tool text."""
import csv
import json
from pathlib import Path
import shutil
import sys


def row(path):
    data = json.loads(path.read_text())
    report = data["report"]
    grade = data["judge"] or {}
    index, client, condition = path.stem.split("-")
    if (report["kind"], report["scenario"], report["path_variant"], data["requestLimit"], data["maxTokens"],
        data["thinking"]) != (client, "repository", "A", 32, 1536, "off"):
        raise ValueError(path.name)
    profiles = data.get("profiles") or []
    main = next((p for p in profiles if p["tools"]), {})
    edits = [i for i, p in enumerate(profiles) if any(a["tool"] in {"write","edit","apply_patch"} for a in p["actions"])]
    complete = data["requests"] == data["usage"]["reported"]
    return dict(trial=index, client=client, condition=condition, model=data["selected"],
                task=main.get("task"), system=main.get("system"), schema=main.get("schema"),
                requests=data["requests"], reported=data["usage"]["reported"], limit=int(data["limitReached"]),
                timeout=int(report["timeout"]), sandbox_error=int(report["sandbox_error"]),
                first_edit=edits[0] if edits else None, first_change=(report["first_change"] or {}).get("seconds"),
                read_calls=sum(a["tool"]=="read" for p in profiles for a in p["actions"]) if profiles else None,
                changed=len(report["changed"]), scope=int(report["scope"]), test_runs=len(report["test_runs"]),
                added=grade.get("added"), catches=grade.get("catches"), hidden=grade.get("hidden"),
                passed=int(data["passed"]) if client in ("next","opencode") else None,
                input=data["usage"]["input"] if complete else None, output=data["usage"]["output"] if complete else None)


def export(source, target):
    records = [row(f) for f in sorted(source.glob("[1-8]-*.json"))]
    external = "dsh" in json.loads((source/"manifest.json").read_text())
    if not external:
        if len(records) != 8 or len({r["model"] for r in records}) != 1:
            raise ValueError("Missing trial or model change")
        for client in ("next","opencode"):
            group = [r for r in records if r["client"] == client]
            if [r["condition"] for r in group] != ["base","focus","focus","base"]:
                raise ValueError("Order mismatch")
            if len({(r["system"],r["schema"]) for r in group}) != 1:
                raise ValueError("System or tool schema changed")
            if len({r["task"] for r in group}) != 2 or group[0]["task"] != group[-1]["task"] or group[1]["task"] != group[2]["task"]:
                raise ValueError("User input mismatch")
    target.mkdir(parents=True,exist_ok=True)
    shutil.copyfile(source/"manifest.json", target/"manifest.json")
    with (target/"scores.csv").open("w") as stream:
        writer = csv.DictWriter(stream, fieldnames=records[0], lineterminator="\n")
        writer.writeheader()
        writer.writerows(records)


if __name__ == "__main__":
    export(Path(sys.argv[1]),Path(sys.argv[2]))
