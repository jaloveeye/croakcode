"""Run the historical DRS Vision report request in three isolated CLI harnesses."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

import pi_trial
from focus import image, sha
from product_matrix import run
from repository import HERE, replace


REVISION = "000e320d92e3"
PATHS = ("README.md", "Dockerfile", "Makefile", "requirements.txt", "config", "docs",
         "examples", "scripts", "src", "tests", "web", "docker-compose.yml", "docker-compose.infra.yml")
PROMPT = "이 프로젝트 분석해서 리포트를 로컬 웹으로 만들어"
DRAFT_NOTICE = (
    "[croakcode 웹 리포트 작성 안내] 기존 프로젝트 테스트가 끝났다. "
    "지금까지 직접 확인한 사실로 먼저 브라우저에서 열리는 짧은 HTML 초안 한 파일을 write 도구로 저장한다. "
    "근거가 부족한 내용은 미확인으로 남긴다. 초안을 실제로 연 뒤 필요한 내용만 작은 변경으로 보완한다."
)


def configure(root):
    pi_trial.configure(root)
    shutil.copyfile(HERE / "report_worker.py", root / "report_worker.py")
    bridge, worker, runner = (root / name for name in ("live-cli.ts", "cli-worker.py", "run.py"))
    replace(bridge, 'const maxTokens = Number(process.env.CROAK_EVAL_MAX_TOKENS ?? 1536)', 'const maxTokens = 4096')
    replace(bridge, 'const allowed = ["todowrite",', 'const allowed = ["question", "todowrite",')
    replace(bridge, ' || (body.tool === "shell" && body.args !== allowedShell)', '')
    replace(bridge, 'process.env.CROAK_EVAL_IMAGE || "croak-live:1", "timeout", "220"',
            'process.env.REPORT_EVAL_IMAGE!, "timeout", "710"')
    replace(bridge, '  ...(client === "next" ? ["-v", resolve(binary!)', '''  "-v", process.env.REPORT_EVAL_SOURCE + ":/eval/report-source.tar:ro",
  "-v", import.meta.dir + "/report_worker.py:/eval/report_worker.py:ro",
  ...(client === "next" ? ["-v", resolve(binary!)''')
    text = bridge.read_text()
    start = text.index("    if (report) {")
    finish = text.index('    const permit = route === "/v1/execution-permits"', start)
    report_branch = '''    if (report) {
      report.observedVerification = [...verification.values()]
      report.clarificationRequests = clarificationRequests
      const output = process.env.REPORT_EVAL_OUTPUT!
      await Bun.write(output + "/" + client + "-artifact.json", JSON.stringify({ files, answer }))
      const completed = report.outcome === (client === "opencode" ? "stop" : "completed")
      passed = !!(requests && !limitReached && completed && report.answer && report.exit === 0 && !report.timeout)
      console.log(JSON.stringify({ selected, maxTokens, thinking, requestLimit, limitReached, requests,
        usage, profiles, timings, finishes, report, passed }))
      break
    }
    '''
    # Preserve Pi's request-shape guard before the common permit handling.
    guard = text.index('    if (client === "pi" && (route', start, finish)
    bridge.write_text(text[:start] + report_branch.rstrip() + "\n" + text[guard:])
    # The host observes actual tool results only; no command text is persisted.
    replace(bridge, 'let passed = false', '''let passed = false
let draftWriteRequested = false
const verification = new Map<string, { kind: string, evidence: boolean, count?: number }>()
let clarificationRequests = 0''')
    if os.environ.get("REPORT_EVAL_COMPARE_PEERS") == "1":
        compare_peer_draft(bridge, worker)
    if os.environ.get("REPORT_EVAL_DRAFT_FACTORIAL") == "1":
        compare_draft_factors(root, bridge, worker)
    replace(bridge, '      report.clarificationRequests = clarificationRequests',
            '''      report.clarificationRequests = clarificationRequests
      report.draftWriteRequested = draftWriteRequested''')
    replace(bridge, '    const started = performance.now()', '''    if (!permit && !draftWriteRequested &&
        process.env.REPORT_EVAL_FORCE_DRAFT_WRITE === "1" && hints.includes("웹 리포트 작성 안내")) {
      body.tool_choice = { type: "function", function: { name: "write" } }
      draftWriteRequested = true
    }
    const started = performance.now()''')
    replace(bridge, '    const last = body.messages?.at(-1)', '''    if (!permit) {
      const messages = body.messages ?? []
      const commands = new Map<string, string>()
      const questions = new Set<string>()
      for (const m of messages) for (const c of m.tool_calls ?? []) {
        const name = c.function.name
        if (name === "question" || name === "ask_user") questions.add(c.id)
        if (name !== "bash" && name !== "shell") continue
        try {
          const input = JSON.parse(c.function.arguments)
          commands.set(c.id, [input.command, ...(input.args ?? [])].join(" "))
        } catch {}
      }
      clarificationRequests = Math.max(clarificationRequests, questions.size)
      for (const m of messages) {
        const command = commands.get(m.tool_call_id)
        if (m.role !== "tool" || !command) continue
        const text = String(m.content ?? "")
        const count = text.match(/(\\d+) passed\\b/)
        if (/\\bpytest\\b/.test(command)) {
          verification.set(m.tool_call_id, { kind:"pytest", evidence:!!count && !/\\b\\d+ failed\\b/.test(text),
            ...(count ? { count:Number(count[1]) } : {}) })
        } else if (/\\b(curl|wget)\\b|HTTPConnection|urlopen/.test(command) && /localhost|127\\.0\\.0\\.1/.test(command)) {
          verification.set(m.tool_call_id, { kind:"loopback", evidence:
            /HTTP\\/[^\\s]+\\s+200\\b|\\bstatus\\s*[:=]?\\s*200\\b|^200\\b/m.test(text) })
        }
      }
    }
    const last = body.messages?.at(-1)''')
    # Python consumes the same project tree for each client.
    replace(runner, '    setup(project, experiment, source)', '''    from report_worker import unpack, first_page
    baseline = unpack(project)
    args.baseline = baseline
    setup(project, experiment, {})''')
    replace(runner, '"bash": {"*": "deny", "python3 -m unittest -q": "allow"},', '"bash": "allow",')
    replace(runner, '    first_change = None', '    first_change = None\n    first_html = None')
    replace(runner, '            for name, content in source.items():', '''            if first_html is None:
                page = first_page(project, baseline)
                if page:
                    first_html = {"seconds": round(elapsed, 2), "file": page}
            for name, content in source.items():''')
    replace(runner, '"start_ms": start_ms, "first_change": first_change}', '"start_ms": start_ms, "first_change": first_change, "first_html": first_html}')
    replace(worker, 'source=source, timeout=180,', 'source=source, timeout=660,')
    replace(worker, '    run_pair(args, client, 1, provider)', '    args.source = {}\n    args.prompt = ' + repr(PROMPT) + '\n    run_pair(args, client, 1, provider)')
    replace(worker, '    send({"report": report, "files": files, "answer": answer if suite and not minimum else ""})',
            '''    from report_worker import export, local_links
    bundle, pages, modified, error = export(project, args.baseline)
    report.update(pages=pages, modified_sources=modified, artifact_error=error, local_links=local_links(answer),
                  scope=not modified, changed=sorted(bundle), extras=None)
    send({"report": report, "files": bundle, "answer": answer})''')
    with (root / "workload.py").open("a") as file:
        file.write('''
original_task = task

def task(name):
    if name == "report":
        return {}, (), "", 0
    return original_task(name)
''')
    # Retain native Pi tools under the common network and filesystem isolation.
    replace(root / "pi_worker.py", '"--no-prompt-templates", "--no-context-files", "--extension", "/eval/pi-eval.ts", prompt,',
            '"--no-prompt-templates", "--no-context-files", prompt,')


def observe_html_checkpoint(bridge, worker):
    replace(bridge, 'route, body, snapshot }', 'route, body, snapshot, reportHasHtml }')
    replace(bridge, '"-v", process.env.REPORT_EVAL_SOURCE', '''"-e", "REPORT_EVAL_COMPARE_PEERS=1",
  "-v", process.env.REPORT_EVAL_SOURCE''')
    replace(worker, '            send(packet)', '''            if os.getenv("REPORT_EVAL_COMPARE_PEERS") and self.path == "/v1/chat/completions":
                from report_worker import first_page
                project = output / getattr(args, "fixed_label", client + "-1") / "project"
                packet["reportHasHtml"] = bool(first_page(project, args.baseline))
            send(packet)''')


def compare_peer_draft(bridge, worker):
    observe_html_checkpoint(bridge, worker)
    replace(bridge, 'let clarificationRequests = 0', '''let clarificationRequests = 0
type DraftResponse = { status: number | null; ms: number; reply?: ReturnType<typeof firstAction> }
let peerDraft: { request: number; order: string[]; control?: DraftResponse; treated?: DraftResponse } | undefined
let reportHasBeenWritten = false
const draftControlGate = liveGate([], () => {}, maxTokens)
async function observeDraftControl(route: string, body: Record<string, unknown>): Promise<DraftResponse> {
  const started = performance.now()
  try {
    const response = await draftControlGate.post(route, body, { sid: "fixture", rid: "fixture" }, 60000,
      undefined, AbortSignal.timeout(60000))
    const data = await response.text()
    return readDraftResponse(response.status, data, started)
  } catch {
    return { status: null, ms: Math.round(performance.now() - started) }
  }
}
function readDraftResponse(status: number, data: string, started: number): DraftResponse {
  const observed: DraftResponse = { status, ms: Math.round(performance.now() - started) }
  if (status === 200) {
    try { observed.reply = firstAction(data) } catch {}
  }
  return observed
}''')
    replace(bridge, '      report.observedVerification =', '''      report.peerDraft = peerDraft
      report.observedVerification =''')
    replace(bridge, '    const started = performance.now()\n    const responses =', '''    let draftControl: Record<string, unknown> | undefined
    if (!permit) {
      reportHasBeenWritten ||= reportHasHtml === true
      if (!reportHasBeenWritten && !peerDraft &&
          [...verification.values()].some(v => v.kind === "pytest" && v.evidence) &&
          body.tools?.some((tool: { function?: { name?: string } }) => tool.function?.name === "write")) {
        draftControl = structuredClone(body)
        peerDraft = { request: requests + 1, order: client === "opencode" ? ["control", "treated"] : ["treated", "control"] }
        body.messages.push({ role: "user", content: ''' + json.dumps(DRAFT_NOTICE, ensure_ascii=False) + ''' })
        body.tool_choice = { type: "function", function: { name: "write" } }
        draftWriteRequested = true
        hints.push("웹 리포트 작성 안내")
        if (peerDraft.order[0] === "control") peerDraft.control = await observeDraftControl(route, draftControl)
      }
    }
    const started = performance.now()
    const responses =''')
    replace(bridge, '    const data = await response.text()\n    if (responses',
            '''    const data = await response.text()
    if (draftControl && peerDraft) {
      peerDraft.treated = readDraftResponse(response.status, data, started)
      peerDraft.control ??= await observeDraftControl(route, draftControl)
    }
    if (responses''')


def compare_draft_factors(root, bridge, worker):
    observe_html_checkpoint(bridge, worker)
    shutil.copyfile(HERE / "report_factorial.ts", root / "report_factorial.ts")
    replace(bridge, 'import { requestProfile } from "./request-profile"',
            'import { requestProfile } from "./request-profile"\nimport { compareDraftInputs } from "./report_factorial"')
    replace(bridge, 'let clarificationRequests = 0', '''let clarificationRequests = 0
let reportHasBeenWritten = false
let factorialInput: Parameters<typeof compareDraftInputs>[0] | undefined
let factorialRequest: number | undefined''')
    replace(bridge, '      console.log(JSON.stringify({ selected, maxTokens,',
            '''      if (factorialInput) {
        report.syntheticReply = true
        report.draftFactorial = { request: factorialRequest,
          ...await compareDraftInputs(factorialInput, client, ''' + json.dumps(DRAFT_NOTICE, ensure_ascii=False) + ''', maxTokens) }
      }
      passed = report.draftFactorial?.results.length === 8
      console.log(JSON.stringify({ selected, maxTokens,''')
    replace(bridge, '    const started = performance.now()', '''    if (!permit) {
      reportHasBeenWritten ||= reportHasHtml === true
      if (!reportHasBeenWritten && !factorialInput &&
          [...verification.values()].some(v => v.kind === "pytest" && v.evidence) &&
          body.tools?.some((tool: { function?: { name?: string } }) => tool.function?.name === "write")) {
        factorialRequest = requests + 1
        factorialInput = structuredClone(body)
        // End the worker without executing any sampled response at this checkpoint.
        const data = 'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"Evaluation checkpoint."},"finish_reason":"stop"}]}\\n\\ndata: [DONE]\\n\\n'
        child.stdin.write(JSON.stringify({ status: 200, type: "text/event-stream", data }) + "\\n")
        continue
      }
    }
    const started = performance.now()''')


def main():
    binary, repo, destination = (Path(p).resolve() for p in sys.argv[1:4])
    clients = sys.argv[4:] or ["next", "opencode", "pi"]
    if len(set(clients)) != len(clients) or any(c not in ("next", "opencode", "pi") for c in clients):
        raise ValueError("Expected distinct clients: next, opencode, pi")
    peer_comparison = os.environ.get("REPORT_EVAL_COMPARE_PEERS") == "1"
    factorial = os.environ.get("REPORT_EVAL_DRAFT_FACTORIAL") == "1"
    if factorial and (peer_comparison or os.environ.get("REPORT_EVAL_FORCE_DRAFT_WRITE") == "1"):
        raise ValueError("Use the draft factorial without other draft interventions")
    if peer_comparison and "next" in clients:
        raise ValueError("Peer draft comparison requires OpenCode or Pi")
    destination.parent.mkdir(parents=True, exist_ok=True)
    source = destination.parent / (destination.name + "-source.tar")
    subprocess.run(["git", "-C", str(repo), "archive", "--format=tar", "--output", str(source),
                    REVISION, *PATHS], check=True)
    package = Path(shutil.which("pi")).resolve().parent.parent
    os.environ.update(REPORT_EVAL_SOURCE=str(source), REPORT_EVAL_OUTPUT=str(destination), PI_EVAL_PACKAGE=str(package))
    report_image = os.environ.get("REPORT_EVAL_IMAGE", "croak-report-eval:20261218")
    os.environ["REPORT_EVAL_IMAGE"] = report_image
    report_image_id = image(report_image)
    run(binary, destination, clients, True, configure, ["report"])
    manifest = destination / "manifest.json"
    metadata = json.loads(manifest.read_text())
    metadata["report"] = {"revision": REVISION, "source_sha256": sha(source), "paths": PATHS,
                          "image": report_image_id, "pi_version": json.loads((package / "package.json").read_text())["version"],
                          "force_draft_write": os.environ.get("REPORT_EVAL_FORCE_DRAFT_WRITE") == "1",
                          "peer_draft_comparison": peer_comparison, "draft_factorial": factorial}
    manifest.write_text(json.dumps(metadata, indent=2) + "\n")


if __name__ == "__main__":
    main()
