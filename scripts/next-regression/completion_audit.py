"""Audit final-state signals, never use hidden grades as a runtime input."""
import csv
import json
from pathlib import Path
import sys
from phases import KEY

SETS={"after-edit":8,"after-edit-staged":4,"novelty-valid":4,"state":4,"evidence-compare":4,"warnings":4}
POLICIES=("exit_ok","last_test","fresh","fresh_claim","claim_only")


def facts(d,reference):
    r=d["report"]
    tests=r["test_runs"]
    if r["kind"]!="next" or r["timeout"] or r["sandbox_error"] or d["limitReached"] or not d["judge"]:
        raise ValueError("Missing grade or interrupted run")
    if "states" in d:
        if d["fork"]!=reference["fork"]:
            raise ValueError("Different fork")
        profiles=d["profiles"]
        if len(profiles)!=d["requests"]:
            profiles=reference["profiles"][:d["fork"]["at"]]+profiles
        checks=[i for i,p in enumerate(profiles) for a in p["actions"]
                if a["tool"]=="shell" and a.get("key")==KEY]
        snapshots=d["states"]
        method="pair_hash"
    else:
        profiles=d["profiles"]
        checks=[c["request"] for c in d["checks"]]
        snapshots=d.get("snapshots")
        method="target_hash" if snapshots else "edit_attempt"
    if (len(checks)!=len(tests) or len(profiles)!=d["requests"] or
            (snapshots is not None and len(snapshots)!=len(profiles))):
        raise ValueError("Unmatched observations")
    if snapshots is not None:
        changes=[i for i in range(1,len(snapshots)) if snapshots[i]!=snapshots[i-1]]
    else:
        changes=[i for i,p in enumerate(profiles) if any(a["tool"] in ("edit","write","apply_patch")
                                                        for a in p["actions"])]
    return dict(task=r["scenario"],method=method,exit_ok=r["exit"]==0 and r["outcome"]=="completed",
                outcome=r["outcome"],last_edit=max(changes,default=0),last_check=max(checks,default=0),
                last_test=bool(tests and (tests[-1] or 0)>=r["minimum"]),claim=r["claim"] or "",
                independent=d["judge"]["passed"],scope=r["scope"])


def classify(row):
    fresh=row["last_test"] and 0<row["last_edit"]<row["last_check"]
    return dict(**row,claim_only=row["claim"]=="RESULT=PASS",fresh=fresh,fresh_claim=fresh and row["claim"]=="RESULT=PASS",
                correct=row["independent"] and row["scope"])


def confusion(rows,key):
    return dict(policy=key,**{label:sum(r["correct"]==truth and r[key]==prediction for r in rows)
            for label,truth,prediction in (("tp",True,True),("fn",True,False),("fp",False,True),("tn",False,False))})


def write(path,rows):
    with path.open("w") as f:
        out=csv.DictWriter(f,fieldnames=rows[0],lineterminator="\n")
        out.writeheader()
        out.writerows(rows)


def collect(parent):
    rows=[]
    for group,expected in SETS.items():
        files=sorted((parent/("croak-"+group)).glob("*.json"))
        docs={p.stem:json.loads(p.read_text()) for p in files}
        runs={k:v for k,v in docs.items() if "report" in v}
        if len(runs)!=expected:
            raise ValueError(group)
        ref=next(iter(runs.values()))
        if "states" in ref and len(ref["profiles"])!=ref["requests"]:
            raise ValueError("Missing reference prefix")
        for name,d in runs.items():
            rows.append(dict(group=group,trial=name,**facts(d,ref)))
    return rows


def export(rows,target):
    target.mkdir(parents=True,exist_ok=True)
    results=[classify(r) for r in rows]
    write(target/"signals.csv",results)
    write(target/"confusion.csv",[confusion(results,k) for k in POLICIES])


if __name__=="__main__":
    source,target=map(Path,sys.argv[1:])
    if source.is_file():
        rows=json.loads(source.read_text())
    else:
        rows=collect(source)
        target.mkdir(parents=True,exist_ok=True)
        (target/"facts.json").write_text(json.dumps(rows,indent=2)+"\n")
    export(rows,target)
