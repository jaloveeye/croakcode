"""Replay the first verification notice on one immutable post-test history per task."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory

from after_edit import HINT, HERE, setup, image, replace, sha


def instrument(root,task):
    bridge = setup(root,task)
    replace(root/"cli-worker.py", 'report.update(scope=scope,', '''done = next((e for e in reversed(events) if e["type"]=="done"),{})
    report.update(verification=done.get("verification"),requirements=done.get("requirements"))
    report.update(scope=scope,''')
    replace(bridge,"let applied = 0","let capture: any\nlet applied = 0")
    replace(bridge,"    const started = performance.now()",'''    if (!permit && !capture && hints.includes("검증 안내") && changed && body.tools?.length) {
      const index = last.content.indexOf("[croakcode 검증 안내]")
      const preceding = last.content.slice(0,index).trimEnd()
      const prev = body.messages.at(-2)
      if (prev?.role === "tool" && /^exit=0\\n/.test(prev.content) && /Ran \\d+ tests? in /.test(prev.content)
          && checks.at(-1)?.request === requests) {
        const messages = body.messages.slice(0,-1)
        if (preceding) messages.push({...last,content:preceding})
        capture = {request:requests+1, changed, variants:[body,{...body,messages}]}
      }
    }
    const started = performance.now()''')
    replace(bridge,"} else if (!passed) process.exitCode = 1",''' } else {
  if (!capture) throw new Error("Missing successful check with notice")
  for (const condition of [0,1,1,0]) {
    const payload = {...capture.variants[condition], model, max_tokens:maxTokens, temperature:0}
    const response = await fetch(base.href.replace(/\\/$/,"")+"/chat/completions", {
      method:"POST", headers:inferenceHeaders(), redirect:"error", signal:AbortSignal.timeout(120000),
      body:JSON.stringify(payload),
    })
    if (!response.ok) throw new Error("Replay HTTP "+response.status)
    const action = firstAction(await response.text())
    console.log(JSON.stringify({notice:condition===0, request:capture.request, changed:capture.changed,
      hash:createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0,16),
      tools:action.actions.map(a=>a.tool), finish:action.finish, input:action.input, output:action.output}))
  }
}''')
    return bridge


def run(binary,folder,tasks):
    folder.mkdir(mode=0o700)
    rg = Path(shutil.which("rg")).resolve()
    base = image("node:22-bookworm")
    env = {k:v for k,v in os.environ.items() if not k.startswith(("CROAKCODE_", "CROAK_EVAL_", "EVAL_"))}
    env.update(CROAK_EVAL_OPENCODE_ORIGIN=os.environ["CROAK_EVAL_OPENCODE_ORIGIN"], EVAL_RG=str(rg),
               CROAK_EVAL_IMAGE=base, CROAK_EVAL_PROFILE="1", CROAK_EVAL_FIXED_PATH="A",
               CROAK_EVAL_THINKING="off", CROAKCODE_TURN_BUDGET_MS="0", CROAK_EVAL_REQUEST_LIMIT="48", EVAL_AFTER=HINT,
               CROAKCODE_MAX_TOOL_ROUNDS="32")
    for task in tasks:
        if task not in ("plain","multi-file"):
            raise ValueError(task)
        with TemporaryDirectory(dir=HERE.parent) as tmp:
            bridge = instrument(Path(tmp),task)
            trial = subprocess.run(["bun",str(bridge),"next",str(binary.resolve())],
                                   env=dict(env,CROAK_EVAL_WORKLOAD=task),stdout=subprocess.PIPE,text=True)
            data,*rows = map(json.loads,trial.stdout.splitlines())
            report = data["report"]
            if (trial.returncode or [r["notice"] for r in rows]!=[True,False,False,True]
                    or len({r["hash"] for r in rows})!=2 or rows[0]["hash"]!=rows[3]["hash"]
                    or rows[1]["hash"]!=rows[2]["hash"] or report["sandbox_error"]):
                raise ValueError("Invalid replay: "+task)
            record = dict(task=task,binary=sha(binary),model=data["selected"],image=base,
                          original_passed=data["passed"],verification=report["verification"],
                          requirements=report["requirements"],checks=data["checks"],runs=report["test_runs"],rows=rows)
            (folder/(task+".json")).write_text(json.dumps(record,indent=2)+"\n")
            print(record,flush=True)


if __name__=="__main__":
    run(Path(sys.argv[1]),Path(sys.argv[2]),sys.argv[3:] or ["plain","multi-file"])
