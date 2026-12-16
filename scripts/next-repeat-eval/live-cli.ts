import { parserIntervention } from "./shell-history"
import { shellVariants } from "./shell-history"
import { firstAction, variants, order } from "./first-action"
import { requestProfile } from "./request-profile"
// Host bridge: never execute generated code here. The CLI and judge run in separate offline containers.
import { spawn } from "node:child_process"
import { createInterface } from "node:readline"
import { resolve } from "node:path"
import { liveGate } from "./live-gate"
import { selected, base, model, inferenceHeaders } from "./live-model"
import { parseReview, reviewHint, reviewRequest, type Snapshot, type Verdict } from "./independent-review"
import { check } from "./isolated-check"
import { createHash } from "node:crypto"
import { canonicalJson } from "../../next/gate"

const parser = Bun.argv.includes("--parser")
const suite = process.env.CROAK_EVAL_WORKLOAD
if (suite && (parser || !/^[a-z-]+$/.test(suite))) throw new Error("Invalid workload")
const counterexample = process.env.CROAK_EVAL_COUNTEREXAMPLE === "1"
if (counterexample && !parser) throw new Error("Public counterexample requires --parser")
const maxTokens = Number(process.env.CROAK_EVAL_MAX_TOKENS ?? 1536)
if (![1536, 4096].includes(maxTokens)) throw new Error("Expected 1536 or 4096 for CROAK_EVAL_MAX_TOKENS")
const [client, binary] = Bun.argv.slice(2).filter(arg => arg !== "--parser")
if (!client || !["opencode", "dsh", "codex", "next"].includes(client) || (client === "next" && !binary))
  throw new Error("Usage: live-cli.ts opencode|dsh|codex|next [linux-binary] [--parser]")
const codexBin = process.env.CROAK_EVAL_CODEX_BIN
if (client === "codex" && !codexBin) throw new Error("Set CROAK_EVAL_CODEX_BIN to the native Linux CLI")
const thinking = process.env.CROAK_EVAL_THINKING ?? "default"
if (!["default", "on", "off", "review"].includes(thinking)) throw new Error("Expected default, on, off or review for CROAK_EVAL_THINKING")
if (thinking === "review" && client !== "next") throw new Error("review requires Next verification hints")
let reviewUsed = false
const requestLimit = Number(process.env.CROAK_EVAL_REQUEST_LIMIT ?? 32)
if (!Number.isInteger(requestLimit) || requestLimit < 1 || requestLimit > 32) throw new Error("Expected request limit 1..32")
let limitReached = false
let requests = 0
const usage = { reported: 0, input: 0, output: 0 }
const finishes: string[] = []
const timings: { enableThinking: boolean | null; reasoning: boolean; ms: number; input: number | null; output: number | null; hints: string[] }[] = []
const budgetMs = Number(process.env.CROAKCODE_TURN_BUDGET_MS || 0)
if (!Number.isSafeInteger(budgetMs) || budgetMs < 0) throw new Error("Invalid progress budget")
function recordUsage(data: string) {
  let reasoning = false
  for (const line of data.split("\n")) {
    if (!line.startsWith("data:")) continue
    let chunk
    try { chunk = JSON.parse(line.slice(5)) } catch { continue }
    const delta = chunk?.choices?.[0]?.delta
    if (delta?.reasoning || delta?.reasoning_content) reasoning = true
    const finish = chunk?.choices?.[0]?.finish_reason
    if (finish) finishes.push(finish)
    if (chunk?.type === "response.completed") {
      const u = chunk.response?.usage
      if (Number.isInteger(u?.input_tokens) && Number.isInteger(u?.output_tokens)) {
        usage.reported++
        usage.input += u.input_tokens
        usage.output += u.output_tokens
      }
      break
    }
    const stats = chunk?.usage
    if (Number.isInteger(stats?.prompt_tokens) && Number.isInteger(stats?.completion_tokens)) {
      usage.reported++
      usage.input += stats.prompt_tokens
      usage.output += stats.completion_tokens
      break
    }
  }
  return reasoning
}
const permits: string[] = []
const allowed = ["read", "edit", "write", "apply_patch", "glob", "grep", "shell"]
const denied: string[] = []
const fixedPath = (parser || suite) && ["next", "opencode"].includes(client) ? process.env.CROAK_EVAL_FIXED_PATH || "0" : "0"
if (!["0", "1", "A", "B", "C"].includes(fixedPath)) throw new Error("Unknown evaluation path")
const filterTools = parser && client === "next" && process.env.CROAK_EVAL_FILTER_TOOLS === "1"
const intervention = parser && client === "next" ? process.env.CROAK_EVAL_INTERVENTION : undefined
let applied = 0
const profiles = (suite || (parser && process.env.CROAK_EVAL_PROFILE === "1")) && ["next", "opencode"].includes(client)
  ? [] as ReturnType<typeof requestProfile>[] : undefined
const gate = liveGate(allowed, () => requests++, maxTokens, profiles ? payload => profiles.push(requestProfile(payload)) : undefined)
const requirementReview = client === "next" && process.env.CROAKCODE_REQUIREMENT_REVIEW === "1"
const phaseHints = client === "next" && process.env.CROAKCODE_PHASE_HINTS === "1"
const independent = process.env.CROAK_EVAL_INDEPENDENT_REVIEW === "1"
if (independent && (!parser || client !== "next" || requirementReview || thinking !== "off")) {
  throw new Error("Independent review requires Next parser, thinking off and requirement review disabled")
}
const secondProbe = process.env.CROAK_EVAL_SHELL_HISTORY === "second"
const shellProbe = secondProbe || process.env.CROAK_EVAL_SHELL_HISTORY === "1"
const replayOrder = secondProbe ? [0, 4, 2, 3, 1, 5, 5, 1, 3, 2, 4, 0] : order
const firstProbe = process.env.CROAK_EVAL_FIRST_ACTION === "1"
if (shellProbe && firstProbe) throw new Error("Select only one replay probe")
const probe = shellProbe || firstProbe
const warmup = secondProbe ? 1 : shellProbe ? 3 : 0
if (probe && (!parser || client !== "next" || counterexample || filterTools || independent || thinking !== "off" || requestLimit < replayOrder.length + warmup))
  throw new Error("Replay probe requires plain Next parser, thinking off and enough requests")
let replayInputs: ReturnType<typeof variants> | undefined
const auditThinking = independent && process.env.CROAK_EVAL_AUDIT_THINKING === "1"
const auth = client === "next" && process.env.CROAKAGENT_AUTH_DIR
const signer = auth ? spawn("python3", ["-B", import.meta.dir + "/permit-bridge.py", resolve(auth)],
  { stdio: ["pipe", "pipe", "inherit"] }) : undefined
const lines = signer && createInterface({ input: signer.stdout })[Symbol.asyncIterator]()
async function signedLine(): Promise<string> {
  const line = await lines!.next()
  if (line.done || !line.value) throw new Error("croakagent signer unavailable")
  return line.value
}
const publicKey = signer ? await signedLine() : gate.publicKey.export({ type: "spki", format: "der" }).subarray(-32).toString("base64")
const allowedShell = createHash("sha256").update(canonicalJson({command: "python3", args: ["-m", "unittest", "-q"]})).digest("hex")
let original: Snapshot | undefined
let audit: { reasoning: boolean; verdict: Verdict; ms: number; input: number; output: number } | undefined
const child = spawn("docker", [
  "run", "--rm", "-i", "--network", "none", "--read-only", "--user", "node",
  "--tmpfs", "/tmp:rw,nosuid,nodev,size=512m", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
  ...(suite ? ["-e", "CROAK_EVAL_WORKLOAD=" + suite] : []),
  ...(fixedPath !== "0" ? ["-e", `CROAK_EVAL_FIXED_PATH=${fixedPath}`] : []),
  ...(counterexample ? ["-e", "CROAK_EVAL_COUNTEREXAMPLE=1"] : []),
  ...(independent ? ["-e", "CROAK_EVAL_INDEPENDENT_REVIEW=1"] : []),
  ...(requirementReview ? ["-e", "CROAKCODE_REQUIREMENT_REVIEW=1"] : []),
  ...(phaseHints ? ["-e", "CROAKCODE_PHASE_HINTS=1"] : []),
  ...(process.env.CROAKCODE_MAX_TOOL_ROUNDS ? ["-e", "CROAKCODE_MAX_TOOL_ROUNDS=" + process.env.CROAKCODE_MAX_TOOL_ROUNDS] : []),
  "--pids-limit", "160", "--memory", "2g", "--cpus", "2",
  ...["workload.py", "run.py", "judge.py", "summarize.py", "cli-worker.py", "parser_task.py"].flatMap(name =>
    ["-v", import.meta.dir + "/" + name + ":/eval/" + name + ":ro"]),
  ...(client === "next" ? ["-v", resolve(binary!) + ":/eval/croakcode:ro"] : []),
  ...(client === "codex" ? ["-v", resolve(codexBin!) + ":/usr/local/bin/codex:ro"] : []),
  ...(client === "dsh" ? ["--tmpfs", "/native:rw,exec,nosuid,nodev,size=64m"] : []),
  ...(client === "opencode" && process.env.CROAK_EVAL_OPENCODE_BIN ?
    ["-v", resolve(process.env.CROAK_EVAL_OPENCODE_BIN) + ":/usr/local/bin/opencode:ro"] : []),
  process.env.CROAK_EVAL_IMAGE || "croak-live:1", "timeout", "220", "python3", "-B", "/eval/cli-worker.py", client, publicKey, parser ? "parser" : "multi-file", String(maxTokens), String(budgetMs),
], { stdio: ["pipe", "pipe", "inherit"] })
const exited = new Promise<number | null>(resolve => child.once("exit", resolve))
let passed = false
try {
  for await (const line of createInterface({ input: child.stdout })) {
    const { report, files, answer, route, body, snapshot } = JSON.parse(line)
    if (report) {
      if (probe) break
      const beforeReview = original ? check(original.files, "parser") : undefined
      const judge = suite ? (Object.keys(files).length === report.required
        ? check({ name: suite, files, answer }, "workload") : null)
        : Object.keys(files).length === (parser ? 3 : 4) ? check(files, parser ? "parser" : "judge") : null
      const verified = suite ? (report.minimum === 0
        ? !report.test_runs.length && !profiles?.some(p => p.actions.some(a => ["shell", "bash", "write", "edit", "apply_patch"].includes(a.tool)))
        : report.test_runs.at(-1) >= report.minimum && (client !== "next" || permits.includes("shell"))
          && (suite !== "parser" || (report.test_runs.length >= 2 && report.test_runs[0] === null)))
        : (parser ? report.test_runs.at(-1) >= 5 : report.test_runs.some((n: number) => n >= 4)) && (client !== "next" || permits.includes("shell"))
      passed = !!(!limitReached && requests && report.exit === 0 && !report.timeout && report.answer && report.scope &&
        report.outcome === (client === "opencode" ? "stop" : "completed") &&
        verified && judge?.passed)
      console.log(JSON.stringify({ verified, intervention, applied: intervention ? applied : undefined, filterTools: filterTools || undefined, profiles, selected, counterexample, maxTokens, thinking, budgetMs, independent, auditThinking, audit, beforeReview, phaseHints, requirementReview, requestLimit, limitReached, requests, usage, finishes, timings, permits, denied, croakagentSigner: !!signer, report, judge, passed }))
      break
    }
    const permit = route === "/v1/execution-permits"
    if (permit && shellProbe && ["edit", "write", "apply_patch"].includes(body.tool)) throw new Error("Unexpected edit during history capture")
    if (permit && (client !== "next" || !allowed.includes(body.tool) || (body.tool === "shell" && body.args !== allowedShell))) {
      denied.push(body.tool)
      child.stdin.write(JSON.stringify({status: 403, type: "application/json", data: "{}"}) + "\n")
      continue
    }
    if (permit) permits.push(body.tool)
    if (permit && signer) {
      signer.stdin.write(JSON.stringify(body) + "\n")
      const token = await signedLine()
      child.stdin.write(JSON.stringify({status: 200, type: "application/json", data: JSON.stringify({token})}) + "\n")
      continue
    }
    if (!permit && requests >= requestLimit) {
      // Keep the worker channel alive for its report without issuing another inference.
      limitReached = true
      const data = JSON.stringify({ error: { message: "Model request limit", code: "eval_request_limit" } })
      child.stdin.write(JSON.stringify({ status: 400, type: "application/json", data }) + "\n")
      continue
    }
    // Avoid client-specific inference settings when comparing the same model.
    delete body.reasoning_effort
    if (filterTools && !permit && Array.isArray(body.tools)) {
      body.tools = body.tools.filter((t: { function: { name: string } }) => allowed.includes(t.function.name))
    }
    if (intervention && !permit && parserIntervention(body, intervention)) applied++
    const last = body.messages?.at(-1)
    const hints = last?.role === "user" ? [...String(last.content).matchAll(/\[croakcode ([^\]]{1,20} 안내)\]/g)].map(m => m[1]!) : []
    if (last?.role === "user" && String(last.content).includes("[croakcode 요구사항 대조]")) hints.push("요구사항 대조")
    if (independent && !permit && !audit && hints.includes("검증 안내") && requests + 1 < requestLimit) {
      const t = performance.now()
      let reasoning = false
      let verdict: Verdict = { kind: "unavailable" }
      const before = { ...usage }
      try {
        const result = body.messages.findLast((m: { role: string }) => m.role === "tool")
        const payload = reviewRequest(snapshot, String(result?.content ?? ""), auditThinking)
        original = snapshot
        const timeout = auditThinking ? 60000 : 30000
        const response = await gate.post(route, payload, { sid: "review", rid: "review" }, timeout,
          undefined, AbortSignal.timeout(timeout))
        if (response.ok) {
          const answer = await response.json()
          recordUsage("data: " + JSON.stringify({ usage: answer.usage }))
          const message = answer.choices?.[0]?.message
          reasoning = !!(message?.reasoning || message?.reasoning_content)
          verdict = parseReview(message?.content ?? "", snapshot)
        }
      } catch {
        // A missing snapshot, timeout or transport failure is not a clean review.
      }
      audit = { reasoning, verdict, ms: Math.round(performance.now() - t), input: usage.input - before.input, output: usage.output - before.output }
      const hint = reviewHint(verdict)
      if (hint) last.content += "\n" + hint
    }
    // Synthetic benchmark only: spend one thinking request at the first verification hint.
    const review = !permit && thinking === "review" && !reviewUsed && (hints.includes("검증 안내") || hints.includes("요구사항 대조"))
    if (review) reviewUsed = true
    const enableThinking = thinking === "default" ? null : thinking === "on" || review
    if (!permit && enableThinking !== null) {
      body.chat_template_kwargs = { ...body.chat_template_kwargs, enable_thinking: enableThinking }
    }
    if (!permit && body.stream) body.stream_options = { ...body.stream_options, include_usage: true }
    if (probe && !permit && requests >= warmup) {
      if ((replayInputs && body.tools?.length) || route !== "/v1/chat/completions") throw new Error("Unexpected probe request")
      replayInputs ??= shellProbe ? shellVariants(body, secondProbe ? "second" : "fourth") : variants(body)
      // Finish the offline worker with a synthetic answer before replaying the fixed input.
      const data = 'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"done"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
      child.stdin.write(JSON.stringify({ status: 200, type: "text/event-stream", data }) + "\n")
      continue
    }
    const started = performance.now()
    const responses = client === "codex" && route === "/v1/responses"
    if (responses) requests++
    const response = responses ? await fetch(base.href.replace(/\/$/, "") + "/responses", {
      method: "POST", headers: inferenceHeaders(), redirect: "error", signal: AbortSignal.timeout(60000),
      body: JSON.stringify({ ...body, model, store: false, max_output_tokens: maxTokens, temperature: 0 }),
    }) : await gate.post(route, body, {sid: "fixture", rid: "fixture"}, 60000,
      undefined, AbortSignal.timeout(maxTokens === 1536 ? 60000 : 120000))
    const data = await response.text()
    if (responses && !response.ok) console.error("Responses HTTP", response.status)
    if (!permit) {
      const before = { ...usage }
      const reasoning = recordUsage(data)
      const reported = usage.reported > before.reported
      timings.push({
        ms: Math.round(performance.now() - started), hints, reasoning, enableThinking,
        input: reported ? usage.input - before.input : null,
        output: reported ? usage.output - before.output : null,
      })
    }
    child.stdin.write(JSON.stringify({status: response.status, type: response.headers.get("content-type"), data}) + "\n")
  }
} finally {
  signer?.stdin.end()
  child.stdin.end()
}
if (await exited !== 0) process.exitCode = 1
else if (probe) {
  if (!replayInputs) throw new Error("Missing replay inputs")
  for (const condition of replayOrder) {
    const payload = replayInputs[condition]!
    const response = await gate.post("/v1/chat/completions", payload, {sid: "fixture", rid: "fixture"}, 60000,
      undefined, AbortSignal.timeout(60000))
    if (!response.ok) throw new Error("First-action HTTP " + response.status)
    console.log(JSON.stringify({ selected, condition, request: requests, history: secondProbe ? "second" : shellProbe ? "shell" : undefined,
      requestHash: createHash("sha256").update(JSON.stringify({ ...payload, model, max_tokens: maxTokens, temperature: 0 })).digest("hex").slice(0,16),
      ...firstAction(await response.text()) }))
  }
} else if (!passed) process.exitCode = 1
