"""Compare tool-round ceilings in isolated Next builds, with no task hints."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory

from requirements import HERE, OLD, FIX, check, configure, image, replace, sha

ORDER = (32,64,64,32)


def setup(root):
    bridge = configure(root)
    worker = root/"cli-worker.py"
    replace(bridge,"requestLimit > 48","requestLimit > 80")
    replace(bridge,"Expected request limit 1..48","Expected request limit 1..80")
    replace(bridge,'"timeout", "220"', '"timeout", "460"')
    replace(worker,"timeout=180","timeout=420")
    replace(worker,'    report["errors"] =', '''    report["rounds"] = [e.get("maxToolRounds") for e in events if e.get("type")=="turn_config"]
    report["errors"] =''')
    return bridge


def build(folder):
    src = HERE.parent.parent/"next"
    with TemporaryDirectory() as temp:
        path = Path(temp)
        for f in src.glob("*.ts"):
            shutil.copyfile(f,path/f.name)
        shutil.copytree(src/"templates",path/"templates")
        binary = folder/"next"
        subprocess.run(["bun","build","--compile",str(path/"cli.ts"),"--outfile",str(binary)],check=True)
        return binary


def run(folder):
    folder.mkdir(mode=0o700)
    binary = build(folder)
    rg = Path(shutil.which("rg")).resolve()
    base = image("node:22-bookworm")
    with TemporaryDirectory(dir=HERE.parent) as tmp:
        root = Path(tmp)
        bridge = setup(root)
        preflight = {}
        for rev in (OLD,FIX):
            result = check(root,rev,rev)
            if not result["baseline"] or not result["tests"] or result["passed"] != (rev==FIX) or any(
                    v != (rev==FIX) for v in result["symptoms"].values()):
                raise ValueError(rev)
            preflight[rev]=result
        meta=dict(binary=sha(binary),image=base,rg=sha(rg),order=ORDER,preflight=preflight,
                  evaluator={p.name:sha(p) for p in root.iterdir()},request_limit=80,seconds=420)
        (folder/"manifest.json").write_text(json.dumps(meta,indent=2,ensure_ascii=False)+"\n")
        env = {k:v for k,v in os.environ.items() if not k.startswith(("CROAKCODE_", "CROAK_EVAL_", "EVAL_"))}
        env.update(CROAK_EVAL_OPENCODE_ORIGIN=os.environ["CROAK_EVAL_OPENCODE_ORIGIN"], EVAL_RG=str(rg),
                   CROAK_EVAL_IMAGE=base, CROAK_EVAL_WORKLOAD="repository", CROAK_EVAL_PROFILE="1",
                   CROAK_EVAL_FIXED_PATH="A", CROAK_EVAL_THINKING="off", CROAKCODE_TURN_BUDGET_MS="0",
                   CROAK_EVAL_REQUEST_LIMIT="80")
        for i, cap in enumerate(ORDER,1):
            trial=subprocess.run(["bun",str(bridge),"next",str(binary.resolve())],
                                 env=dict(env,EVAL_ROUNDS=str(cap),CROAKCODE_MAX_TOOL_ROUNDS=str(cap)),
                                 text=True,stdout=subprocess.PIPE)
            data=json.loads(trial.stdout)
            (folder/f"{i}-{cap}.json").write_text(trial.stdout)
            print(i,cap,data["report"]["rounds"],data["passed"],data["requests"],data["judge"],flush=True)
            if (data["report"]["rounds"] != [cap] or trial.returncode!=int(not data["passed"]) or
                    data["report"]["sandbox_error"] or data["tracking"] or not data["requests"]):
                raise ValueError(i)


if __name__=="__main__":
    run(Path(sys.argv[1]).resolve())
