"""Compare live continuations only, excluding replayed inference."""
import csv
import json
from pathlib import Path
import sys
from change_state import ORDER
from phases import KEY


def score(d,trial,condition):
    fork = d["fork"]
    post_check = condition in ("list","evidence")
    start = fork["at"]
    report = d["report"]
    judge = d["judge"]
    n = d["requests"]-start
    if (not 0<start<d["requests"] or report["rounds"]!=[32] or d["limitReached"] or report["timeout"]
            or report["sandbox_error"] or d["tracking"]!=1 or len(d["states"])!=d["requests"]
            or (not post_check and any(s["changed"] for s in d["states"][:start]))
            or (post_check and d["states"][start-1].get("fileHash")!=fork["fileHash"])
            or fork["changed"]!=["tui.ts"] or d["states"][start]["fileHash"]!=fork["fileHash"]):
        raise ValueError("Invalid fork")
    offset = start if trial==1 else 0
    if any(len(d[k])!=n+offset for k in ("profiles","timings","finishes")):
        raise ValueError("Incomplete continuation")
    profiles = d["profiles"][offset:]
    timing = d["timings"][offset:]
    if post_check:
        observed = profiles[0]["actions"]
        if (not report["test_runs"] or not report["test_runs"][0] or
            not any(a["tool"]=="shell" and a.get("key")==KEY for a in observed)):
            raise ValueError("Unverified starting check")
    if ((not post_check and "변경 후 검사 안내" not in timing[0]["hints"]) or
        any(t["enableThinking"] is not False for t in timing) or
        any((p["settings"]["temperature"],p["settings"]["max_tokens"])!=(0,1536) for p in profiles)):
        raise ValueError("Unexpected model settings or hint")
    actions = [(i,a) for i,p in enumerate(profiles[1:],1) for a in p["actions"]]
    checks = [i for i,a in actions if a["tool"]=="shell" and a.get("key")==KEY]
    results = report["test_runs"][int(post_check):]
    if len(checks)!=len(results):
        raise ValueError("Cannot align post-fork tests")
    changed = [i for i in range(1,n) if d["states"][start+i]["fileHash"]!=d["states"][start+i-1]["fileHash"]]
    return dict(trial=trial,condition=condition,model=d["selected"],history=profiles[0]["history"],
                requests=n,first_action=" ".join(a["tool"] for i,a in actions if i==1),
                checks=" ".join(f"{i}={'ok' if c else 'unconfirmed'}" for i,c in zip(checks,results)),
                changed_after=" ".join(map(str,changed)),test_file="tui.test.ts" in report["changed"],
                **judge["symptoms"],tests=judge["tests"],added=judge["added"],catches=judge["catches"],
                probes=json.dumps(judge["probes"],sort_keys=True),passed=d["passed"],outcome=report["outcome"],
                input_tokens=sum(t["input"] for t in timing),output_tokens=sum(t["output"] for t in timing),
                model_ms=sum(t["ms"] for t in timing))


def export(source,target):
    meta = json.loads((source/"manifest.json").read_text())
    order = ("list","evidence","evidence","list") if "evidence" in meta else ORDER
    if meta["order"]!=list(order):
        raise ValueError("Unexpected order")
    documents = [json.loads((source/f"{i}-{c}.json").read_text()) for i,c in enumerate(order,1)]
    if any(d["fork"]!=documents[0]["fork"] for d in documents):
        raise ValueError("Mismatched workspace or model input")
    rows = [score(d,i,c) for i,(d,c) in enumerate(zip(documents,order),1)]
    if (len({r["model"] for r in rows})!=1 or rows[0]["history"]!=rows[3]["history"]
            or rows[1]["history"]!=rows[2]["history"] or rows[0]["history"]==rows[1]["history"]):
        raise ValueError("Unexpected intervention inputs")
    target.mkdir(parents=True,exist_ok=True)
    meta["fork"] = documents[0]["fork"]
    (target/"manifest.json").write_text(json.dumps(meta,indent=2,ensure_ascii=False)+"\n")
    with (target/"scores.csv").open("w") as stream:
        writer=csv.DictWriter(stream,fieldnames=rows[0],lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)


if __name__=="__main__":
    export(*map(Path,sys.argv[1:]))
