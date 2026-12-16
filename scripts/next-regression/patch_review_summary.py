"""Compare blind labels with isolated grades, keeping abstentions separate."""
import csv
import json
from pathlib import Path
import sys
from patch_review import candidates, messages, digest, validate

FIELDS=("rule","coordinate","select","toast")


def score(index,name,grade,response):
    labels=response["labels"] or {}
    verdict=labels.get("verdict","invalid")
    actual="approve" if grade["passed"] else "reject"
    errors=[k for k in FIELDS if labels.get(k)!=("yes" if grade["symptoms"][k] else "no")]
    return dict(trial=index,candidate=name,expected=actual,verdict=verdict,correct=actual==verdict,
                **{k:labels.get(k,"invalid") for k in FIELDS},errors=" ".join(errors),
                exact=not errors,model=response["selected"],finish=response["finish"],
                input=response.get("input"),output=response.get("output"))


def export(source,target):
    meta=json.loads((source/"manifest.json").read_text())
    validate(meta["grades"])
    pairs=candidates()
    order=meta["order"]
    if (sorted(order[:10])!=sorted(pairs) or order[10:]!=order[:10][::-1] or
            meta["hashes"]!={k:digest(messages(v,meta.get("context",False))) for k,v in pairs.items()}):
        raise ValueError("Unmatched candidate or order")
    rows=[]
    for i,k in enumerate(order,1):
        d=json.loads((source/f"{i:02}.json").read_text())
        if d["settings"]!=dict(temperature=0,max_tokens=1536,chat_template_kwargs=dict(enable_thinking=False)):
            raise ValueError("Unexpected model settings")
        rows.append(score(i,k,meta["grades"][k],d))
    if len({r["model"] for r in rows})!=1:
        raise ValueError("Model changed")
    target.mkdir(exist_ok=True,parents=True)
    meta["settings"]=d["settings"]
    (target/"manifest.json").write_text(json.dumps(meta,indent=2,ensure_ascii=False)+"\n")
    with (target/"scores.csv").open("w") as f:
        w=csv.DictWriter(f,fieldnames=rows[0],lineterminator="\n")
        w.writeheader()
        w.writerows(rows)


if __name__=="__main__":
    export(*map(Path,sys.argv[1:]))
