"""Measure model-visible read and grep positions against per-file snapshots."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from after_edit import HERE, setup, replace, sha, image, HINT
from repository import OLD
from requirements import cases
from coordinate_check import coordinate_case

ORDER=("plain","repository","repository","plain")


def instrument(root,task):
    bridge=setup(root,task)
    if task=="repository":
        checks=dict(cases(),coordinate=coordinate_case())
        grade=root/"workload_grade.py"
        replace(grade,'    current.write_text(REFERENCE)', '    symptoms = {}\n    for k,code in '+repr(checks)+'.items():\n        current.write_text(code)\n        symptoms[k]=run()[0]\n    current.write_text(REFERENCE)')
        replace(grade,'return dict(tests=tests, hidden=', 'return dict(symptoms=symptoms, tests=tests, hidden=')
    worker=root/"cli-worker.py"
    replace(worker,'packet = {"route": self.path, "body": body, "changed": changed}', '''import hashlib
            versions = {name:hashlib.sha256(value.encode()).hexdigest()[:16] if value!=source[name] else "original"
                        for name,value in files.items()}
            packet = {"route": self.path, "body": body, "changed": changed, "versions": versions}''')
    names=subprocess.check_output(["git","ls-tree","--full-tree","--name-only",OLD+":next"],cwd=HERE,text=True).splitlines()
    known=[n for n in names if n.endswith(".ts") and not n.endswith(".test.ts")]+["tui.test.ts","test_screen.py"]
    if "tui.ts" not in known:
        raise ValueError("Missing implementation in file catalog")
    shutil.copyfile(HERE/"range-profile.ts",root/"range-profile.ts")
    replace(bridge,'import { requestProfile }','import { rangeProfile } from "./range-profile"\nimport { requestProfile }')
    replace(bridge,'profiles.push(requestProfile(payload))','profiles.push({...requestProfile(payload), observed:rangeProfile(payload,'+json.dumps(known)+')})')
    replace(bridge,'route, body, snapshot, changed }','route, body, snapshot, changed, versions }')
    replace(bridge,'let applied = 0','let applied = 0\nconst snapshots:any[]=[]')
    replace(bridge,'changes.push(changed)','changes.push(changed)\n      snapshots.push(versions)')
    replace(bridge,'{ verified, changes,','{ verified, snapshots, changes,')
    return bridge


def run(binary,folder):
    folder.mkdir(mode=0o700)
    base=image("node:22-bookworm")
    rg=Path(shutil.which("rg")).resolve()
    meta=dict(binary=sha(binary),image=base,source=OLD,rg=sha(rg),hint=HINT,order=ORDER,evaluator={})
    env={k:v for k,v in os.environ.items() if not k.startswith(("CROAKCODE_","CROAK_EVAL_","EVAL_"))}
    env.update(CROAK_EVAL_OPENCODE_ORIGIN=os.environ["CROAK_EVAL_OPENCODE_ORIGIN"],EVAL_RG=str(rg),
               CROAK_EVAL_IMAGE=base,CROAK_EVAL_PROFILE="1",CROAK_EVAL_FIXED_PATH="A",
               CROAK_EVAL_THINKING="off",CROAKCODE_TURN_BUDGET_MS="0",CROAK_EVAL_REQUEST_LIMIT="48",EVAL_AFTER=HINT,
               CROAKCODE_MAX_TOOL_ROUNDS="32")
    for i,task in enumerate(ORDER,1):
        with TemporaryDirectory(dir=HERE.parent) as tmp:
            root=Path(tmp)
            bridge=instrument(root,task)
            hashes={p.name:sha(p) for p in root.iterdir()}
            if hashes!=meta["evaluator"].setdefault(task,hashes):
                raise ValueError("Evaluator changed")
            (folder/"manifest.json").write_text(json.dumps(meta,indent=2,ensure_ascii=False)+"\n")
            trial=subprocess.run(["bun",str(bridge),"next",str(binary.resolve())],env=dict(env,CROAK_EVAL_WORKLOAD=task),
                                 text=True,stdout=subprocess.PIPE)
            d=json.loads(trial.stdout)
            (folder/f"{i}-{task}.json").write_text(trial.stdout)
            print(i,task,d["requests"],d["passed"],d["judge"],flush=True)
            if trial.returncode!=int(not d["passed"]) or d["report"]["sandbox_error"] or not d["requests"]:
                raise ValueError(i)


if __name__=="__main__":
    run(*map(Path,sys.argv[1:]))
