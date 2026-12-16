"""Six existing tasks, default agents, fresh isolated workers and independent judges."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from after_edit import HERE, BASE, replace, sha, image

TASKS=("bug","feature","refactor","tests","multi-file","parser")
CLIENTS=("next","opencode","dsh","codex")


def setup(root,adapter=False):
    for f in BASE.iterdir():
        if f.suffix in (".ts",".py"):
            shutil.copyfile(f,root/f.name)
    bridge=root/"live-cli.ts"
    replace(bridge,"requestLimit > 32","requestLimit > 48")
    replace(bridge,"Expected request limit 1..32","Expected request limit 1..48")
    replace(bridge,'"--pids-limit", "160"', '"-v", process.env.EVAL_RG + ":/usr/local/bin/rg:ro", "--pids-limit", "160"')
    bridge.write_text(bridge.read_text().replace('["next", "opencode"].includes(client)','["next", "opencode", "dsh", "codex"].includes(client)'))
    replace(bridge,'const allowed = ["read",','const allowed = ["todowrite","repo_overview","read",')
    replace(root/"run.py",'"--agent", "repeat-eval", "--variant", "low", args.prompt','args.prompt')
    replace(root/"workload.py","def final_text(out, client, events):",'''def final_text(out, client, events):
    if client=="dsh":
        return (events[-1].get("text") or "").strip()[:8192] if events else ""
    if client=="codex":
        return next((e["item"]["text"].strip()[:8192] for e in reversed(events)
            if e.get("type")=="item.completed" and e.get("item",{}).get("type")=="agent_message"),"")''')
    if adapter:
        from matrix_adapter import attach
        attach(root,bridge)
    return bridge


def run(binary,folder,clients,product=False,configure=None,tasks=TASKS):
    folder.mkdir(mode=0o700)
    rg=Path(shutil.which("rg")).resolve()
    oc=Path(shutil.which("opencode")).resolve()
    codex=Path(os.environ["CROAK_EVAL_CODEX_BIN"]).resolve()
    base=image("node:22-bookworm")
    dsh=image("croak-dsh-eval:ready")
    with TemporaryDirectory(dir=HERE.parent) as tmp:
        root=Path(tmp)
        bridge=setup(root,"codex" in clients)
        if configure:
            configure(root)
        meta=dict(product=product,tasks=tasks,clients=clients,binary=sha(binary),rg=sha(rg),opencode=sha(oc),codex=sha(codex),
                  image=base,dsh=dsh,evaluator={p.name:sha(p) for p in root.iterdir()})
        (folder/"manifest.json").write_text(json.dumps(meta,indent=2)+"\n")
        env={k:v for k,v in os.environ.items() if not k.startswith(("CROAKCODE_","CROAK_EVAL_","EVAL_"))}
        env.update(CROAK_EVAL_OPENCODE_ORIGIN=os.environ["CROAK_EVAL_OPENCODE_ORIGIN"],EVAL_RG=str(rg),
                   CROAK_EVAL_OPENCODE_BIN=str(oc),CROAK_EVAL_CODEX_BIN=str(codex),CROAK_EVAL_PROFILE="1",
                   CROAK_EVAL_FIXED_PATH="A",CROAK_EVAL_THINKING="off",CROAKCODE_TURN_BUDGET_MS="0",
                   CROAK_EVAL_REQUEST_LIMIT="48",CROAK_EVAL_MAX_TOKENS="1536",CROAKCODE_MAX_TOOL_ROUNDS="32")
        if product:
            env.pop("CROAKCODE_MAX_TOOL_ROUNDS")
        for i,task in enumerate(tasks):
            offset=i%len(clients)
            for client in clients[offset:]+clients[:offset]:
                opts=dict(env,CROAK_EVAL_WORKLOAD=task,CROAK_EVAL_IMAGE=dsh if client=="dsh" else base)
                trial=subprocess.run(["bun",str(bridge),client,str(binary.resolve())],env=opts,text=True,stdout=subprocess.PIPE)
                if not trial.stdout.strip():
                    raise ValueError(("NO REPORT",task,client))
                d=json.loads(trial.stdout)
                (folder/f"{client}-{task}.json").write_text(trial.stdout)
                print(task,client,d["passed"],d["requests"],d["report"]["outcome"],d["report"]["test_runs"],flush=True)
                if trial.returncode!=int(not d["passed"]) or d["report"]["sandbox_error"] or not d["requests"]:
                    raise ValueError((client,task))


if __name__=="__main__":
    run(Path(sys.argv[1]),Path(sys.argv[2]),[c for c in sys.argv[3:] if c!="--product"] or list(CLIENTS[:3]),"--product" in sys.argv[3:])
