"""Separate the changed-file snapshot, command permits, session checks and hidden grades."""
import csv
import json
from pathlib import Path
import shutil
import sys

from after_edit import ORDER


def row(path):
    task, index, condition = path.stem.rsplit("-",2)
    d = json.loads(path.read_text())
    r = d["report"]
    grade = d["judge"] or {}
    profiles = d["profiles"]
    changes = d["changes"]
    if (r["scenario"],r["kind"],r["path_variant"],d["requestLimit"],d["thinking"]) != (task,"next","A",48,"off"):
        raise ValueError(path)
    if (r["sandbox_error"] or not d["requests"] or
            any(len(d[k]) != d["requests"] for k in ("profiles","timings","changes","finishes")) or
            any(t["enableThinking"] is not False for t in d["timings"]) or
            any((p["settings"]["max_tokens"],p["settings"]["temperature"]) != (1536,0) for p in profiles)):
        raise ValueError("Incomplete or unmatched run: "+path.name)
    trigger = next((i for i,(p,n) in enumerate(zip(profiles,changes),1) if n and p["tools"]),None)
    hints = [i for i,t in enumerate(d["timings"],1) if "변경 후 검사 안내" in t["hints"]]
    if trigger != d["trigger"] or hints != ([trigger] if trigger and condition=="hint" else []):
        raise ValueError("Hint mismatch: "+path.name)
    checks = d["checks"]
    runs = r["test_runs"]
    matched = len(checks)==len(runs)
    first = next((k for k in checks if trigger and k["request"]>=trigger and k["changed"]),None)
    full = r["required"]
    complete = d["usage"]["reported"] == d["requests"]
    reads = [i for i,p in enumerate(profiles) for a in p["actions"]
             if a["tool"]=="read" and trigger and i>=trigger]
    edits = [i for i,p in enumerate(profiles) for a in p["actions"]
             if a["tool"] in ("edit","write","apply_patch")]
    full_pass = any((n or 0)>=r.get("minimum",1) and c["changed"]==full for c,n in zip(checks,runs)) if matched else None
    evidence = bool(full_pass and r["scope"] and grade.get("passed") and r["claim"]=="RESULT=PASS")
    return dict(task=task,trial=index,condition=condition,model=d["selected"],
                prompt=profiles[0]["task"],system=profiles[0]["system"],schema=profiles[0]["schema"],
                trigger=trigger,hint=hints[0] if hints else None,at_trigger=changes[trigger-1] if trigger else None,
                first_check=first["request"] if first else None,
                intervening=first["request"]-trigger if first else None,
                reads_after_change=len(reads),
                reads_after_check=sum(i>first["request"] for i in reads) if first else None,
                last_edit=max(edits,default=None),
                permits=" ".join(f'{c["request"]}@{c["changed"]}' for c in checks),
                counts=" ".join(str(n) if n is not None else "?" for n in runs),
                runs=" ".join("pass" if n else "unconfirmed" for n in runs),aligned=matched,
                partial_pass=any(n and 0<c["changed"]<full for c,n in zip(checks,runs)) if matched else None,
                full_pass=full_pass,evidence=evidence,exit=r["exit"],
                required=full,changed=len(r["changed"]),scope=r["scope"],independent=grade.get("passed"),
                claim=r["claim"],passed=d["passed"],outcome=r["outcome"],requests=d["requests"],
                limit=d["limitReached"],timeout=r["timeout"],seconds=r["seconds"],
                input=d["usage"]["input"] if complete else None,output=d["usage"]["output"] if complete else None)


def export(source, target):
    tasks = ("multi-file",) if (source/"multi-file.json").exists() else ("plain","chain")
    rows = []
    for task in tasks:
        group = [row(p) for p in sorted(source.glob(task+"-*.json"))]
        if ([(r["trial"],r["condition"]) for r in group] != list(zip("1234",ORDER))
                or len({(r["prompt"],r["system"],r["schema"]) for r in group})!=1):
            raise ValueError(task)
        rows.extend(group)
    if len({r["model"] for r in rows})!=1:
        raise ValueError("Model mismatch")
    target.mkdir(parents=True,exist_ok=True)
    for task in tasks:
        shutil.copyfile(source/f"{task}.json",target/f"{task}.json")
    with (target/"scores.csv").open("w") as stream:
        writer = csv.DictWriter(stream,fieldnames=rows[0],lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)


if __name__ == "__main__":
    export(*map(Path,sys.argv[1:]))
