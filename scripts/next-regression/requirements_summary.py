"""Report todo adoption, symptom coverage, regression quality and CLI completion separately."""
import csv
import json
from pathlib import Path
import shutil
import sys
from requirements import ORDER, REVIEW_ORDER, REVIEW


def row(path, *, request_limit=48, tracking=None):
    i, condition = path.stem.split("-")
    data = json.loads(path.read_text())
    report = data["report"]
    grade = data["judge"] or {}
    profiles = data["profiles"]
    if (report["kind"],report["scenario"],report["path_variant"],data["requestLimit"],
        data["thinking"],data["tracking"]) != ("next","repository","A",request_limit,"off",int(condition!="base") if tracking is None else tracking):
        raise ValueError(path)
    if "todowrite" in data["denied"]:
        raise ValueError("Todo permission denied: "+path.name)
    if (not profiles or report["sandbox_error"] or
            any(len(data[key])!=data["requests"] for key in ("profiles","timings","finishes")) or
            any(t["enableThinking"] is not False for t in data["timings"]) or
            any((p["settings"]["max_tokens"],p["settings"]["temperature"])!=(1536,0) for p in profiles)):
        raise ValueError("Incomplete run: "+path.name)
    if "reviews" in data or condition=="review":
        expected = [n for n in (8,16,24) if n<len(profiles) and profiles[n]["tools"]] if condition=="review" else []
        if data.get("reviews") != expected or any(not profiles[n]["roles"].endswith("u") for n in expected):
            raise ValueError("Unexpected review delivery: "+path.name)
    first = profiles[0]
    actions = [(j,a["tool"]) for j,p in enumerate(profiles) for a in p["actions"]]
    edits = [j for j,name in actions if name in ("edit","apply_patch","write")]
    todos = data["todos"]
    symptoms = grade.get("symptoms",{})
    result = dict(trial=i,condition=condition,model=data["selected"],task=first["task"],system=first["system"],
                schema=first["schema"],requests=data["requests"],first_edit=edits[0] if edits else None,
                edit_tools=" ".join(name for _,name in actions if name in ("edit","apply_patch","write")),
                reads=sum(name=="read" for _,name in actions),searches=sum(name=="grep" for _,name in actions),
                tool_errors=report["tool_errors"],todo_calls=len(todos),todo_states=" ".join(str(t["request"])+"@"+
                ("/".join(map(str,t["counts"])) if t["counts"] else "?") for t in todos),
                implementation="tui.ts" in report["changed"],test_file="tui.test.ts" in report["changed"],
                rule=symptoms.get("rule"),select=symptoms.get("select"),toast=symptoms.get("toast"),
                hidden=grade.get("hidden"),preserved=grade.get("preserved"),added=grade.get("added"),
                catches=grade.get("catches"),tests=grade.get("tests"),checks=len(report["test_runs"]),
                scope=report["scope"],extras=report["extras"],claim=report["claim"],outcome=report["outcome"],
                passed=data["passed"],lengths=data["finishes"].count("length"),
                limit=data["limitReached"],timeout=report["timeout"],seconds=report["seconds"])

    if "reviews" in data:
        result["reviews"] = " ".join(map(str,data["reviews"]))
        result["first_change_seconds"] = (report.get("first_change") or {}).get("seconds")
        result.update(exploration(profiles))
    return result


def exploration(profiles):
    seen = set()
    lookups = 0
    for profile in profiles:
        if any(a["tool"] in ("edit","apply_patch","write") for a in profile["actions"]):
            break
        for a in profile["actions"]:
            if a["tool"] in ("read","grep") and "key" in a:
                lookups += 1
                seen.add((a["tool"],a["key"]))
    return dict(before_edit=lookups, repeated=lookups-len(seen))


def export(source,target):
    rows = [row(p) for p in sorted(source.glob("[1-4]-*.json"))]
    meta = json.loads((source/"manifest.json").read_text())
    order = REVIEW_ORDER if "review" in meta else ORDER
    if order == REVIEW_ORDER and (meta["review"] != REVIEW or meta["checkpoints"] != [8,16,24]
                                  or any("reviews" not in r for r in rows)):
        raise ValueError("Inconsistent review configuration")
    if meta["order"] != list(order) or ([(r["trial"],r["condition"]) for r in rows]!=list(zip("1234",order)) or
            len({(r["model"],r["task"],r["system"],r["schema"]) for r in rows})!=1):
        raise ValueError("Unmatched trial order or input")
    target.mkdir(parents=True,exist_ok=True)
    shutil.copyfile(source/"manifest.json",target/"manifest.json")
    with (target/"scores.csv").open("w") as stream:
        writer=csv.DictWriter(stream,fieldnames=rows[0],lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)


if __name__=="__main__":
    export(*map(Path,sys.argv[1:]))
