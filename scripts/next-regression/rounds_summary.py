"""Score paired ceiling trials. Count observed tool batches separately from HTTP requests."""
import csv
import json
from pathlib import Path
import shutil
import sys

from requirements_summary import row, exploration
from rounds import ORDER
from transitions import batches as tool_batches


def score(path):
    result = row(path,request_limit=80,tracking=0)
    cap = int(result["condition"])
    data = json.loads(path.read_text())
    report = data["report"]
    usage = data["usage"]
    if report["rounds"] != [cap] or usage["reported"] != data["requests"]:
        raise ValueError("Unverified cap or token usage")
    batches = tool_batches(data)
    if len(batches)>cap:
        raise ValueError("Exceeded cap")
    result.update(exploration(batches))
    result["reads"] = sum(a["tool"]=="read" for p in batches for a in p["actions"])
    result["searches"] = sum(a["tool"]=="grep" for p in batches for a in p["actions"])
    result["edit_tools"] = " ".join(a["tool"] for p in batches for a in p["actions"]
                                    if a["tool"] in ("edit","apply_patch","write"))
    result.update(first_change_seconds=(report.get("first_change") or {}).get("seconds"),
                  input_tokens=usage["input"],output_tokens=usage["output"],batches=len(batches))
    for field,tools in dict(edit=("edit","apply_patch","write"),shell=("shell","bash"),
                            lookup=("read","grep","glob","repo_overview","list")).items():
        indices = [i for i,p in enumerate(batches,1) for a in p["actions"] if a["tool"] in tools]
        if field=="edit":
            result["first_edit"] = indices[0] if indices else None
        result[field+"_batches"] = " ".join(map(str,sorted(set(indices))))
        result[field+"_after32"] = sum(i>32 for i in indices)
    return result


def export(source,target):
    meta = json.loads((source/"manifest.json").read_text())
    rows = [score(p) for p in sorted(source.glob("[1-4]-*.json"))]
    if (meta["order"] != list(ORDER) or [(int(r["trial"]),int(r["condition"])) for r in rows]!=list(enumerate(ORDER,1))
            or len({(r["model"],r["task"],r["system"],r["schema"]) for r in rows})!=1):
        raise ValueError("Unmatched trial order or input")
    target.mkdir(parents=True,exist_ok=True)
    shutil.copyfile(source/"manifest.json",target/"manifest.json")
    with (target/"scores.csv").open("w") as stream:
        writer=csv.DictWriter(stream,fieldnames=rows[0],lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)


if __name__=="__main__":
    export(*map(Path,sys.argv[1:]))
