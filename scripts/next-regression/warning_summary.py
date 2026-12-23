"""Count observed actions and file changes after the shared 28-round prefix."""
import csv
import json
from pathlib import Path
import sys
from phases import KEY
from warning_timing import ORDER


def score(d,i,condition):
    report=d["report"]
    fork=d["fork"]
    if (fork["at"]!=28 or fork["changed"]!=["tui.ts"] or not fork["fileHash"] or
        report["rounds"]!=[32] or report["timeout"] or report["sandbox_error"] or
        d["limitReached"] or d["tracking"]!=1 or len(d["states"])!=d["requests"]):
        raise ValueError("Bad prefix or budget")
    states=d["states"][28:]
    n=len(states)
    if (states[0]["fileHash"]!=fork["fileHash"] or not report["test_runs"] or
            not report["test_runs"][0] or n<1 or
            any(len(d[k])!=n+(28 if i==1 else 0) for k in ("profiles","timings","finishes"))):
        raise ValueError("Incomplete run")
    times=d["timings"][-n:]
    profiles=d["profiles"][-n:]
    finishes=d["finishes"][-n:]
    if (any(t["enableThinking"] is not False for t in times) or
        any((p["settings"]["temperature"],p["settings"]["max_tokens"])!=(0,1536) for p in profiles)
        or finishes.count("tool_calls")>4 or "length" in finishes):
        raise ValueError("Unexpected settings or truncated reply")
    expected=[4] if condition=="early" else ([1] if any(p["tools"] for p in profiles[3:]) else [])
    actual=[4-j for j,t in enumerate(times) if "진행 안내" in t["hints"]]
    if actual!=expected or d["warnings"]!=[8]+expected:
        raise ValueError("Incorrect notice timing")
    actions=[(28+j,a) for j,p in enumerate(profiles[1:],1) for a in p["actions"]]
    if len({k for k,_ in actions})!=finishes.count("tool_calls"):
        raise ValueError("Missing tool actions")
    changes=[28+j for j in range(1,n) if states[j]["fileHash"]!=states[j-1]["fileHash"]]
    attempts=sorted({k for k,a in actions if a["tool"] in ("edit","apply_patch","write")})
    tests=[k for k,a in actions if a["tool"]=="shell" and a.get("key")==KEY]
    if len(tests)!=len(report["test_runs"])-1:
        raise ValueError("Unmatched tests")
    after=[r for k,r in zip(tests,report["test_runs"][1:]) if changes and k>changes[-1]]
    grade=d["judge"]
    return dict(trial=i,condition=condition,model=d["selected"],history=profiles[0]["history"],
                warnings=" ".join(map(str,d["warnings"])),first_action=" ".join(a["tool"] for k,a in actions if k==29),
                reads=sum(a["tool"]=="read" for _,a in actions),
                searches=sum(a["tool"]=="grep" for _,a in actions),
                attempted=" ".join(map(str,attempts)),changed=" ".join(map(str,changes)),
                checks=" ".join(map(str,tests)),rechecked=bool(after),verified=bool(after and after[-1]),
                **grade["symptoms"],added=grade["added"],tests=grade["tests"],catches=grade["catches"],
                outcome=report["outcome"],passed=d["passed"],input_tokens=sum(t["input"] for t in times),
                output_tokens=sum(t["output"] for t in times),model_ms=sum(t["ms"] for t in times))


def export(source,target):
    meta=json.loads((source/"manifest.json").read_text())
    docs=[json.loads((source/f"{i}-{c}.json").read_text()) for i,c in enumerate(ORDER,1)]
    if meta["order"]!=list(ORDER) or any(d["fork"]!=docs[0]["fork"] for d in docs):
        raise ValueError("Unmatched fork")
    rows=[score(d,i,c) for i,(d,c) in enumerate(zip(docs,ORDER),1)]
    hashes=[r["history"] for r in rows]
    if len({r["model"] for r in rows})!=1 or hashes!=hashes[::-1] or len(set(hashes))!=2:
        raise ValueError("Unexpected intervention inputs")
    target.mkdir(parents=True,exist_ok=True)
    meta["fork"]=docs[0]["fork"]
    (target/"manifest.json").write_text(json.dumps(meta,ensure_ascii=False,indent=2)+"\n")
    with (target/"scores.csv").open("w") as stream:
        writer=csv.DictWriter(stream,fieldnames=rows[0],lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)


if __name__=="__main__":
    export(*map(Path,sys.argv[1:]))
