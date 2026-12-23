"""Count distinct observed (path, content version, line) positions without storing code."""
from collections import Counter
import csv
import json
from pathlib import Path
import sys
from novelty import ORDER
from transitions import batches

ANCHORS = {"rule":3886,"select":3989,"toast":1212}


def measure(data,task,trial):
    profiles=data["profiles"]
    if len(profiles)!=len(data["snapshots"]) or len(profiles)!=data["requests"]:
        raise ValueError("Missing snapshots")
    active={id(p) for p in batches(data)}
    # Secondary comparison with rule-reads/reads.csv uses numbered tui.ts reads only.
    tui=set()
    tui_count=0
    rule_block=None
    seen=set()
    by_number=set()
    read_seen=set()
    first={}
    rows=[]
    edit=change=None
    n=0
    for j,p in enumerate(profiles):
        if id(p) not in active:
            continue
        n+=1
        snap=data["snapshots"][j]
        if len(p["observed"])!=len(p["actions"]):
            raise ValueError("Missing observed calls")
        if edit is None and any(a["kind"] in ("edit","write","apply_patch") for a in p["observed"]):
            edit=n
        changed=snap!=data["snapshots"][j-1]
        if changed and change is None:
            change=n
        for a in p["observed"]:
            k=a["kind"]
            if k not in ("read","grep"):
                continue
            if k=="read":
                positions=[(a["file"],i) for i in range(a["start"],a["end"]+1)] if a.get("file") and a.get("start") else []
            else:
                positions=a.get("locations",[])
            unknown=a.get("hits",0)-len(positions) if k=="grep" else int(not positions)
            counts=Counter()
            for path,line in positions:
                version=snap.get(path,"original")
                if edit is None and path=="tui.ts" and k=="read" and a.get("status")=="range":
                    tui_count+=1
                    tui.add(line)
                    if rule_block is None and set(range(3886,3890))<=tui:
                        rule_block=n
                pos=(path,version,line)
                if (path,line) not in by_number:
                    counts["new_number"]+=1
                by_number.add((path,line))
                if pos not in seen:
                    counts["new"]+=1
                if k=="read" and pos in read_seen:
                    counts["reread"]+=1
                if k=="read":
                    read_seen.add(pos)
                seen.add(pos)
                if path=="tui.ts" and version=="original":
                    for key,anchor in ANCHORS.items():
                        if anchor==line:
                            first.setdefault(key,n)
                            if k=="read":
                                first.setdefault(key+"_read",n)
            rows.append(dict(trial=trial,batch=n,kind=k,status=a.get("status"),file=a.get("file"),
                phase="mixed" if changed else "after" if change else "before",
                positions=len(positions),new_number=counts["new_number"],fresh=counts["new"],reread=counts["reread"],unmapped=unknown))
    if any(r["kind"]=="read" and r["status"] in ("range","whole") and not r["file"] for r in rows):
        raise ValueError("Unmapped file in read results")
    keys=list(ANCHORS) if task=="repository" else ["rule"]
    covered=max(first[k] for k in keys) if all(k in first for k in keys) else None
    report=data["report"]
    metrics=dict(exit=report.get("exit"),scope=report.get("scope"),
                 check_requests=" ".join(str(s["request"]) for s in data.get("checks",[])),
                 test_runs=" ".join(str(r) for r in report.get("test_runs",[])),
                 coordinate=data["judge"].get("symptoms",{}).get("coordinate"),
                 **{k+"_ok":data["judge"].get("symptoms",{}).get(k) for k in ANCHORS},
                 after_new_number=sum(r["new_number"] for r in rows if r["phase"]=="after"),
                 tui_before=tui_count,tui_repeat=tui_count-len(tui),rule_block=rule_block,
                 checks=len(data["report"].get("test_runs",[])),
                 claim=data["report"].get("claim"),tokens=data.get("usage",{}).get("input"))
    following=[r for r in rows if covered and covered<r["batch"]<(edit or n+1)]
    metrics["later_positions"]=sum(r["positions"] for r in following) if covered else None
    metrics["later_fresh"]=sum(r["fresh"] for r in following) if covered else None
    metrics["mixed_lookups"]=sum(r["phase"]=="mixed" for r in rows)
    for phase in ("before","after"):
        subset=[r for r in rows if r["phase"]==phase]
        for k in ("read","grep"):
            items=[r for r in subset if r["kind"]==k]
            for col in ("positions","fresh","unmapped"):
                metrics[f"{phase}_{k}_{col}"]=sum(r[col] for r in items)
        metrics[phase+"_reread"]=sum(r["reread"] for r in subset)
        metrics[phase+"_no_new"]=sum(r["positions"]>0 and not r["fresh"] for r in subset)
    return dict(trial=trial,task=task,passed=data["passed"],outcome=data["report"]["outcome"],
        independent=data["judge"]["passed"],first_edit=edit,first_change=change,covered=covered,
        **{k:first.get(k) for name in ANCHORS for k in (name,name+"_read")},
        later_lookups=len({r["batch"] for r in following}) if covered else None,
        **metrics), rows


def export(source,target):
    meta=json.loads((source/"manifest.json").read_text())
    runs,steps=[],[]
    inputs=set()
    for i,task in enumerate(ORDER,1):
        d=json.loads((source/f"{i}-{task}.json").read_text())
        if d["limitReached"] or d["report"]["timeout"] or d["report"]["scenario"]!=task or any(
            t["enableThinking"] is not False for t in d["timings"]):
            raise ValueError("Unexpected execution conditions")
        if (d["requestLimit"]!=48 or len(d["timings"])!=d["requests"] or
            any((p["settings"]["temperature"],p["settings"]["max_tokens"])!=(0,1536) for p in d["profiles"])):
            raise ValueError("Unexpected model configuration")
        inputs.add((d["selected"],d["profiles"][0]["system"],d["profiles"][0]["schema"]))
        run,rows=measure(d,task,i)
        runs.append(run)
        steps.extend(rows)
    if len(inputs)!=1 or list(ORDER)!=meta["order"]:
        raise ValueError("Unmatched input")
    target.mkdir(exist_ok=True,parents=True)
    for name,records in (("runs",runs),("steps",steps)):
        with (target/(name+".csv")).open("w") as stream:
            w=csv.DictWriter(stream,fieldnames=records[0],lineterminator="\n")
            w.writeheader()
            w.writerows(records)
    (target/"manifest.json").write_bytes((source/"manifest.json").read_bytes())


if __name__=="__main__":
    export(*map(Path,sys.argv[1:]))
