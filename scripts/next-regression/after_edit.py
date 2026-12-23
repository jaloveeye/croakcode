"""One transient verification hint after a target actually changes, in offline fixtures."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory

from explore import sha
from focus import image
from replay import BASE, HERE
from repository import prepare, replace
import rule

HINT = "[croakcode 변경 후 검사 안내] 지금 지정된 검사를 실행해 결과를 확인하라. 검사가 통과해도 남은 요구사항은 계속 수행하라."
ORDER = ("base", "hint", "hint", "base")


def setup(root, task):
    if task in ("plain","repository"):
        prepare(root)
        if task == "plain":
            rule.configure(root)
    else:
        for src in BASE.iterdir():
            if src.suffix in (".ts", ".py"):
                shutil.copyfile(src, root/src.name)
    if task == "multi-file":
        replace(root/"workload.py", "TARGETS, PROMPT + STATUS, 4",
                'TARGETS, PROMPT + " 먼저 events.py만 수정하고 그 결과를 확인한 후 나머지 세 파일을 수정해." + STATUS, 4')
    worker = root/"cli-worker.py"
    replace(worker, 'packet = {"route": self.path, "body": body}', '''files = task_files(output / "next-1" / "project")
            changed = sum(content != source[name] for name,content in files.items())
            packet = {"route": self.path, "body": body, "changed": changed}''')
    bridge = root/"live-cli.ts"
    replace(bridge, '"--pids-limit", "160"', '"-v", process.env.EVAL_RG + ":/usr/local/bin/rg:ro", "--pids-limit", "160"')
    replace(bridge, "requestLimit > 32", "requestLimit > 48")
    replace(bridge, "Expected request limit 1..32", "Expected request limit 1..48")
    replace(bridge, "maxTokens === 1536 ? 60000 : 120000", "120000")
    replace(bridge, "let applied = 0", """let applied = 0
const changes: number[] = []
const checks: {request:number,changed:number}[] = []
let trigger: number | null = null""")
    replace(bridge, 'route, body, snapshot }', 'route, body, snapshot, changed }')
    replace(bridge, 'if (permit) permits.push(body.tool)', '''if (permit && body.tool === "shell") checks.push({request:requests, changed})
    if (permit) permits.push(body.tool)''')
    replace(bridge, 'const last = body.messages?.at(-1)', '''if (!permit) {
      changes.push(changed)
      if (trigger === null && changed > 0 && body.tools?.length) {
        trigger = requests + 1
        if (process.env.EVAL_AFTER) body.messages.push({role:"user",content:process.env.EVAL_AFTER})
      }
    }
    const last = body.messages?.at(-1)''')
    replace(bridge, '{ verified, intervention,', '{ verified, changes, checks, trigger, intervention,')
    return bridge


def run(binary, folder, staged=False):
    folder.mkdir(mode=0o700)
    rg = Path(shutil.which("rg")).resolve()
    base = image("node:22-bookworm")
    env = {k:v for k,v in os.environ.items() if not k.startswith(("CROAKCODE_", "CROAK_EVAL_", "EVAL_"))}
    env.update(CROAK_EVAL_OPENCODE_ORIGIN=os.environ["CROAK_EVAL_OPENCODE_ORIGIN"], EVAL_RG=str(rg),
               CROAK_EVAL_IMAGE=base, CROAK_EVAL_PROFILE="1", CROAK_EVAL_FIXED_PATH="A",
               CROAK_EVAL_THINKING="off", CROAKCODE_TURN_BUDGET_MS="0", CROAK_EVAL_REQUEST_LIMIT="48",
               CROAKCODE_MAX_TOOL_ROUNDS="32")
    for task in (("multi-file",) if staged else ("plain","chain")):
        with TemporaryDirectory(dir=HERE.parent) as tmp:
            root = Path(tmp)
            bridge = setup(root,task)
            if task == "plain":
                rule.preflight(root)
            meta = dict(binary=sha(binary),rg=sha(rg),image=base,task=task,order=ORDER,hint=HINT,
                        evaluator={p.name:sha(p) for p in root.iterdir()})
            (folder/f"{task}.json").write_text(json.dumps(meta,ensure_ascii=False,indent=2)+"\n")
            for i, condition in enumerate(ORDER,1):
                options = dict(env,CROAK_EVAL_WORKLOAD=task)
                if condition == "hint":
                    options["EVAL_AFTER"] = HINT
                trial = subprocess.run(["bun",str(bridge),"next",str(binary.resolve())],
                                       env=options,stdout=subprocess.PIPE,text=True)
                data = json.loads(trial.stdout)
                key = f"{task}-{i}-{condition}"
                (folder/(key+".json")).write_text(trial.stdout)
                print(key,data["passed"],data["requests"],data["trigger"],data["checks"],flush=True)
                if trial.returncode != int(not data["passed"]) or data["report"]["sandbox_error"] or not data["requests"]:
                    raise ValueError(key)


if __name__ == "__main__":
    run(*map(Path,sys.argv[1:3]), staged=sys.argv[3:] == ["--staged"])
