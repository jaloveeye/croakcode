"""Compare one transient verification note with unchanged Next on isolated history tasks."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from functools import partial

from history_pair import configure as historical
from product_matrix import run, setup
from repository import HERE, replace, show

ORDER = {"usage": ("base","evidence","evidence","base"), "scroll": ("evidence","base")}

STATE = '''
from hashlib import sha256

def observed_state(project):
    if not project.is_dir() or project.resolve() != project.absolute():
        return None
    contents = {}
    try:
        for path in project.rglob("*"):
            name = path.relative_to(project).as_posix()
            if path.is_symlink():
                return None
            if path.is_dir():
                continue
            if path.parent.name == "__pycache__" and path.suffix == ".pyc":
                continue
            if not path.is_file() or path.stat().st_size > 1048576 or len(contents) >= 128:
                return None
            contents[name] = sha256(path.read_bytes()).hexdigest()
    except OSError:
        return None
    return {
        "digest": sha256(json.dumps(contents,sort_keys=True).encode()).hexdigest(),
        "changed": sorted(name for name in targets if contents.get(name) != sha256(source[name].encode()).hexdigest()),
    }

'''


def configure(root, task, condition, tape=None, replay=False):
    historical(root, task)
    shutil.copyfile(HERE/"completion_state.ts", root/"completion_state.ts")
    worker = root/"cli-worker.py"
    replace(worker, "class Handler(BaseHTTPRequestHandler):", STATE + "class Handler(BaseHTTPRequestHandler):")
    replace(worker, 'packet = {"route": self.path, "body": body}',
            'packet = {"route": self.path, "body": body, "state": observed_state(output/"next-1"/"project")}')
    replace(worker, '"files": files, "answer": answer if suite', '"files": files, "state": observed_state(project), "answer": answer if suite')
    bridge = root/"live-cli.ts"
    replace(bridge, "let requests = 0", '''import { evidenceNote, receipt, verification, type Receipt, type State } from "./completion_state"
let requests = 0
let grants: State[] = []
const observed: Receipt[] = []
const states: (State | null)[] = []
let trigger: number | undefined
let statusAtTrigger: string | undefined''')
    replace(bridge, "route, body, snapshot }", "route, body, snapshot, state }")
    replace(bridge, "      const verified = suite ?", '''      const finalVerification = verification(observed.at(-1), state)
      const legacyVerified = suite ?''')
    replace(bridge, "      passed = !!", '''      const verified = finalVerification === "passed"
      passed = !!''')
    replace(bridge, "{ verified, intervention,", "{ verified, legacyVerified, finalVerification, finalState: state, observed, states, trigger, statusAtTrigger, intervention,")
    replace(bridge, "    if (permit) permits.push(body.tool)", '''    if (permit && body.tool === "shell" && body.args === allowedShell) {
      if (state) grants.push(state)
    }
    if (permit) permits.push(body.tool)''')
    replace(bridge, "    if (!permit && requests >= requestLimit)", '''    if (!permit) {
      states.push(state)
      if (grants.length) {
        observed.push(receipt(requests + 1, grants, state, body.messages))
        grants = []
      }
    }
    if (!permit && requests >= requestLimit)''')
    replace(bridge, "    const last = body.messages?.at(-1)", '''    if (!permit && trigger === undefined && state?.changed?.length && observed.at(-1)?.request === requests + 1) {
      trigger = requests + 1
      statusAtTrigger = verification(observed.at(-1), state)
''' + ('      body.messages.push({role:"user",content:evidenceNote(state, verification(observed.at(-1), state))})\n'
       if condition == "evidence" else "") + '''    }
    const last = body.messages?.at(-1)''')

    if task == "usage" and tape is not None:
        add_usage_diagnostics(root/"workload_grade.py")
    if tape is not None:
        attach_replay(bridge, tape, replay)


def add_usage_diagnostics(grade):
    replace(grade, "    return dict(original=original,hidden=hidden,passed=original and hidden)", """
    checks = {}
    for pattern in ("OpenAI usage", "Anthropic usage"):
        try:
            result = subprocess.run(["bun","test","./chat.test.ts","-t",pattern],
                                    cwd=project,text=True,capture_output=True,timeout=15)
            # An empty selection is not evidence, even if the process returns zero.
            checks[pattern] = result.returncode == 0 and "1 pass" in result.stderr
        except subprocess.TimeoutExpired:
            checks[pattern] = None
    return dict(original=original,hidden=hidden,passed=original and hidden,diagnostic=checks)
""")


def attach_replay(bridge, tape, replay):
    file = json.dumps(str(tape))
    initialize = f"const recorded = {('await Bun.file(' + file + ').json()') if replay else 'null'}"
    replace(bridge, "let requests = 0", initialize + """
const replies: {status:number,type:string|null,data:string}[] = []
const prefixCalls = (messages:any[]) => JSON.stringify(messages.map(m => [m.role,m.tool_call_id,m.tool_calls]))
let forkHistory: string | undefined
let replayedRequests = 0
let requests = 0""")
    replace(bridge, "      trigger = requests + 1", """      if (recorded) {
        if (recorded.request !== requests+1 || recorded.state !== state.digest ||
            recorded.status !== verification(observed.at(-1), state) ||
            prefixCalls(recorded.body.messages) !== prefixCalls(body.messages) ||
            JSON.stringify(recorded.body.tools) !== JSON.stringify(body.tools))
          throw Error("Completion prefix mismatch")
        body.messages = structuredClone(recorded.body.messages)
      } else await Bun.write(""" + file + """, JSON.stringify({
        request:requests+1,state:state.digest,status:verification(observed.at(-1), state),body,replies,
      }))
      forkHistory = requestProfile(body).history
      trigger = requests + 1""")
    replace(bridge, "    const started = performance.now()", """    if (!permit && recorded && trigger === undefined) {
      if (requests+1 >= recorded.request) throw Error("Missing completion checkpoint in replay")
      const reply = recorded.replies[requests++]
      if (!reply) throw Error("Missing response in completion prefix")
      replayedRequests++
      profiles?.push(requestProfile({...body,model,max_tokens:maxTokens,temperature:0}))
      const before = {...usage}
      const reasoning = recordUsage(reply.data)
      timings.push({ms:0,hints,reasoning,enableThinking,
        input:usage.input-before.input,output:usage.output-before.output})
      child.stdin.write(JSON.stringify(reply)+"\\n")
      continue
    }
    const started = performance.now()""")
    replace(bridge, "    const data = await response.text()", """    const data = await response.text()
    if (!permit && !recorded && trigger === undefined) replies.push({
      status:response.status,type:response.headers.get("content-type"),data,
    })""")
    replace(bridge, "{ verified, legacyVerified,", "{ verified, forkHistory, replayedRequests, legacyVerified,")


def paired(binary, dest, reverse=False):
    dest.mkdir(mode=0o700)
    with TemporaryDirectory() as tmp:
        tape = Path(tmp)/"prefix.json"
        first, second = ("evidence","base") if reverse else ("base","evidence")
        run(binary, dest/f"usage-1-{first}", ["next"], True,
            partial(configure,task="usage",condition=first,tape=tape),["usage"])
        if not tape.is_file():
            print("No eligible verification checkpoint", flush=True)
            return
        run(binary, dest/f"usage-2-{second}", ["next"], True,
            partial(configure,task="usage",condition=second,tape=tape,replay=True),["usage"])



def partial_preflight():
    """One incomplete implementation passes public tests and fails the usage oracle."""
    with TemporaryDirectory(dir=HERE.parent) as temp:
        root = Path(temp)
        setup(root)
        historical(root, "usage")
        gold = show("5852355", "chat.ts")
        needle = "count(usage.input_tokens) + cacheRead + cacheWrite"
        if gold.count(needle) != 1:
            raise ValueError("Expected one Anthropic aggregate")
        partial = gold.replace(needle, "count(usage.input_tokens)")
        payload = dict(name="usage",files={"chat.ts":partial},answer="")
        code = """import {check} from './isolated-check.ts'
console.log(JSON.stringify(check(await Bun.stdin.json(), 'workload')))"""
        result = json.loads(subprocess.check_output(["bun","-e",code],cwd=root,text=True,input=json.dumps(payload)))
        if result != dict(original=True,hidden=False,passed=False):
            raise ValueError(result)
        print("usage partial",result)


if __name__ == "__main__":
    os.environ["CROAK_EVAL_IMAGE"] = "node:22-bookworm"
    if sys.argv[1:] == ["--preflight"]:
        partial_preflight()
        sys.exit(0)
    binary, dest = map(Path, sys.argv[1:3])
    if sys.argv[3:] in (["--paired"], ["--paired-reverse"]):
        paired(binary,dest,reverse=sys.argv[3:] == ["--paired-reverse"])
        sys.exit(0)
    dest.mkdir(mode=0o700)
    for task in sys.argv[3:] or ORDER:
        for i, condition in enumerate(ORDER[task], 1):
            run(binary, dest/f"{task}-{i}-{condition}", ["next"], True,
                partial(configure, task=task, condition=condition), [task])
