"""Replay the same offline tool prefix before a transient file-state hint."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory

from after_edit import HINT, image, sha
from requirements import HERE, GUIDE, REVIEW, configure, replace, FIX
from requirements_check import variants, show

ORDER = ("hint","state","state","hint")


def setup(root):
    bridge = configure(root)
    worker = root/"cli-worker.py"
    replace(worker,'packet = {"route": self.path, "body": body}', '''project = output / "next-1" / "project"
            files = task_files(project)
            changed = [n for n in targets if files.get(n)!=source[n]]
            packet = {"route": self.path, "body": body, "changed": changed}
            if changed and self.path.endswith("completions"):
                import hashlib
                packet["fileHash"] = hashlib.sha256(json.dumps(files,sort_keys=True).encode()).hexdigest()
                packet["extra"] = check_scope(project,None,source,targets)[2]''')
    replace(worker,'    report["errors"] =', '''    report["rounds"] = [e.get("maxToolRounds") for e in events if e.get("type")=="turn_config"]
    report["errors"] =''')
    grade = root/"workload_grade.py"
    with grade.open("a") as f:
        f.write("\nPARTIAL = "+repr(dict(variants(),reference=show(FIX,"tui.ts")))+"\n")
    replace(grade,'    current.write_text(original)','''    probes = {}
    if candidate != original:
        for key, impl in PARTIAL.items():
            (project / "tui.ts").write_text(impl)
            probes[key] = run()[0]
        (project / "tui.ts").write_text(REPO["tui.ts"])
    current.write_text(original)''')
    replace(grade,'return dict(symptoms=symptoms,','return dict(probes=probes, symptoms=symptoms,')
    replace(bridge,'route, body, snapshot }','route, body, snapshot, changed, fileHash, extra }')
    replace(bridge,'let applied = 0','''let applied = 0
const tape = process.env.EVAL_TAPE!
const saved = process.env.EVAL_REPLAY ? await Bun.file(tape).json() : null
const replies:any[] = []
const states:any[] = []
let fork:any = null
const hash = (x:any)=>createHash("sha256").update(JSON.stringify(x)).digest("hex")''')
    replace(bridge,'    const last = body.messages?.at(-1)', '''    if (!permit) {
      states.push({changed, fileHash})
      if (!fork && changed.length && body.tools?.length) {
        if (extra || !fileHash) throw new Error("Invalid workspace")
        const prefix = saved?.body ?? structuredClone(body)
        fork = {at:requests, fileHash, changed, input:hash(prefix)}
        if (saved) {
          if (JSON.stringify(fork)!==JSON.stringify(saved.fork) ||
              hash(body.tools)!==hash(prefix.tools) ||
              hash(body.messages.map((m:any)=>m.role))!==hash(prefix.messages.map((m:any)=>m.role)))
            throw new Error("Prefix mismatch")
          body.messages = structuredClone(prefix.messages)
          if (hash(body)!==fork.input) throw new Error("Settings mismatch")
        } else await Bun.write(tape, JSON.stringify({body:prefix,replies,fork}))
        const status = ["tui.ts","tui.test.ts"].map(n=>n+" "+(changed.includes(n)?"변경됨":"변경 없음")).join(", ")
        body.messages.push({role:"user",content:process.env.EVAL_HINT+
            (process.env.EVAL_STATE ? " 현재 원본 대비 "+status+"." : "")})
      } else if (!fork && [8,16].includes(requests) && body.tools?.length) {
        body.messages.push({role:"user",content:process.env.EVAL_REVIEW})
      }
      if (!fork && saved) {
        const replay = saved.replies[requests++]
        if (!replay) throw new Error("No recorded reply")
        child.stdin.write(JSON.stringify(replay)+"\\n")
        continue
      }
    }
    const last = body.messages?.at(-1)''')
    replace(bridge,'    const data = await response.text()', '''    const data = await response.text()
    if (!permit && !fork) replies.push({status:response.status,type:response.headers.get("content-type"),data})''')
    replace(bridge,'{ verified, todos,','{ verified, fork, states, todos,')
    return bridge


def run(binary, folder, *, instrument=setup, order=ORDER, hint=HINT, evidence=None):
    folder.mkdir(mode=0o700)
    with TemporaryDirectory(dir=HERE.parent) as tmp, TemporaryDirectory() as temp:
        root = Path(tmp)
        bridge = instrument(root)
        base = image("node:22-bookworm")
        meta = dict(binary=sha(binary),image=base,order=order,hint=hint,guide=GUIDE,review=REVIEW,
                    evaluator={p.name:sha(p) for p in root.iterdir()})
        if evidence:
            meta["evidence"]=evidence
        (folder/"manifest.json").write_text(json.dumps(meta,ensure_ascii=False,indent=2)+"\n")
        env = {k:v for k,v in os.environ.items() if not k.startswith(("CROAKCODE_","CROAK_EVAL_","EVAL_"))}
        env.update(CROAK_EVAL_OPENCODE_ORIGIN=os.environ["CROAK_EVAL_OPENCODE_ORIGIN"],EVAL_RG=shutil.which("rg"),
                   CROAK_EVAL_IMAGE=base,CROAK_EVAL_WORKLOAD="repository",CROAK_EVAL_PROFILE="1",
                   CROAK_EVAL_FIXED_PATH="A",CROAK_EVAL_THINKING="off",CROAKCODE_TURN_BUDGET_MS="0",
                   CROAKCODE_MAX_TOOL_ROUNDS="32",
                   CROAK_EVAL_REQUEST_LIMIT="48",EVAL_TRACK=GUIDE,EVAL_REVIEW=REVIEW,EVAL_HINT=hint,
                   EVAL_TAPE=str(Path(temp)/"tape.json"))
        for i,condition in enumerate(order,1):
            options=env.copy()
            if i>1:
                options["EVAL_REPLAY"]="1"
            if condition in ("state","evidence","early"):
                options["EVAL_STATE"]=evidence or "1"
            trial=subprocess.run(["bun",str(bridge),"next",str(binary.resolve())],env=options,
                                 text=True,stdout=subprocess.PIPE)
            data=json.loads(trial.stdout)
            (folder/f"{i}-{condition}.json").write_text(trial.stdout)
            print(i,condition,data["fork"],data["requests"],data["judge"],flush=True)
            if (trial.returncode!=int(not data["passed"]) or data["report"]["sandbox_error"] or
                data["report"]["rounds"]!=[32] or data["tracking"]!=1 or "todowrite" in data["denied"]):
                raise ValueError(i)
            if not data["fork"]:
                print("No eligible change")
                return


if __name__=="__main__":
    run(*map(Path,sys.argv[1:]))
