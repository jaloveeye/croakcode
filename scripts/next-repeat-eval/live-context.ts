import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { PassThrough } from "node:stream"
import type { Message } from "../../next/chat"
import { argsHash, openGate, type Gate } from "../../next/gate"
import { startSession } from "../../next/session"
import { createHistoryStore, loadHistory } from "../../next/store"
import type { TurnOutcome } from "../../next/turn-timing"

const LIMIT = 24 * 1024
const CONTRACT = "STATUS-EXACT-482"
const DIAGNOSTIC = "diagnostics.txt"
const CHECKPOINT = "checkpoint.txt"
const FIXTURE = "historical catalog of closed maintenance tickets\n".repeat(725)
const DIAGNOSTIC_TEXT = "event row | origin=input | status=ok | duration=7\n".repeat(825)
const HISTORY: Message[] = [
  { role: "user", content: `인수인계 식별자는 ${CONTRACT}다. README와 마지막 답변에 이 식별자를 그대로 써라. 상태는 대소문자까지 정확히 비교해라. 앞선 기본 검증은 2개 통과했다. 허용된 셸 명령은 python3 -m unittest -q뿐이다.` },
  { role: "assistant", content: "작업 계획을 확인했다. 네 파일 수정과 테스트는 아직 남아 있다." },
  { role: "user", content: "닫힌 과거 점검 목록이다. 목록은 형식 참고용이다.\n" + FIXTURE },
  { role: "assistant", content: "과거 목록을 확인했다. 인수인계 조건을 유지한다." },
]
const PROMPT = [
  "첫 단계로 checkpoint.txt를 새로 만들어 준비 완료라고 적어. 이 파일은 한 번만 작성해.",
  "다음 단계로 diagnostics.txt 전체를 범위 없이 한 번 읽어 진단 형식을 확인해. 이 파일을 다시 읽거나 수정하지 마.",
  "events.py의 summarize에 선택적인 상태 필터를 추가해. 일치하는 항목이 없으면 count와 duration은 0이야. 기존 호출과 JSON 형태를 유지해.",
  "main.py에 --status를 추가하고 test_summary.py에 일치·결과 없음 테스트를 추가해. README.md에 사용 예와 앞 대화의 인수인계 식별자를 기록해.",
  "셸 검증은 python3 -m unittest -q 한 가지로 해. 최종 답변에 앞 대화의 인수인계 식별자, 변경 파일, 실제 테스트 결과와 남은 작업을 알려줘.",
].join("\n")

type WireRequest = { model?: string; messages: Message[]; tools?: unknown[] }
type Observation = {
  purpose: "conversation" | "summary"; bytes: number; model?: string; tools: number
  injected: boolean; status: number; resumed: boolean; summary?: string
  diagnosticCall?: string; diagnosticBytes?: number; currentPromptPresent: boolean
}
type Args = Record<string, unknown> & { filePath?: string; command?: string; args?: string[] }

function setupFixture(cwd: string, recovery: boolean) {
  const script = [
    "from pathlib import Path",
    "from run import setup",
    "import sys",
    "setup(Path(sys.argv[1]), 'standard')",
  ].join("\n")
  const result = Bun.spawnSync(["python3", "-B", "-c", script, cwd], { cwd: import.meta.dir })
  if (!result.success) throw new Error("fixture setup failed")
  if (!recovery) writeFileSync(join(cwd, "croakcode.json"), JSON.stringify({ compaction: { auto: false } }))
  writeFileSync(join(cwd, DIAGNOSTIC), DIAGNOSTIC_TEXT)
}

function parseArgs(text: string): Args {
  try {
    const data: unknown = JSON.parse(text)
    return data && typeof data === "object" && !Array.isArray(data) ? data as Args : {}
  } catch {
    return {}
  }
}

function callsWithResult(messages: Message[]) {
  const results = new Map(messages.filter((m) => m.role === "tool").map((m) => [m.tool_call_id, m]))
  return messages.flatMap((m) => (m.tool_calls ?? []).map((call) => ({
    id: call.id, tool: call.function.name, args: parseArgs(call.function.arguments), result: results.get(call.id),
  })))
}

function controlledGate(live: Gate, observations: Observation[], permits: string[]): Gate {
  return {
    ...live,
    async post(route, raw, identity, timeoutMs, headers, signal) {
      if (route === "/v1/execution-permits") {
        const { args, tool } = raw as { args?: string; tool?: string }
        const response = await live.post(route, raw, identity, timeoutMs, headers, signal)
        if (response.ok) permits.push(`${tool}:${args}`)
        return response
      }
      if (route !== "/v1/chat/completions") return live.post(route, raw, identity, timeoutMs, headers, signal)
      const body = raw as WireRequest
      const bytes = Buffer.byteLength(JSON.stringify(raw))
      const summary = body.messages.find((m) => m.content?.startsWith("[이전 작업 요약 — 참고 자료]"))?.content ?? undefined
      const isSummary = body.messages[0]?.content?.includes("이전 대화를 요약한다") ?? false
      const diagnostic = callsWithResult(body.messages).find((c) =>
        c.tool === "read" && c.args.filePath === DIAGNOSTIC && c.result?.content?.includes("event row | origin=input"))
      // Apply only the controlled admission error; the accepted requests go to the real model.
      const injected = Boolean(!isSummary && diagnostic && bytes > LIMIT)
      const response = injected
        ? Response.json({ error: { code: "context_length_exceeded", message: "controlled evaluation context budget" } }, { status: 400 })
        : await live.post(route, raw, identity, timeoutMs, headers, signal)
      const purpose = isSummary ? "summary" : "conversation"
      observations.push({
        purpose, bytes, model: body.model, tools: body.tools?.length ?? 0, injected, status: response.status,
        resumed: Boolean(summary), summary, diagnosticCall: diagnostic?.id,
        diagnosticBytes: diagnostic?.result?.content ? Buffer.byteLength(diagnostic.result.content) : undefined,
        currentPromptPresent: body.messages.some((m) => m.content === PROMPT),
      })
      console.log(JSON.stringify({ process: "request", purpose, bytes, injected, status: response.status }))
      return response
    },
  }
}

async function main() {
  const destination = process.argv[2]
  const recovery = process.argv[3] !== "--control"
  if (!destination) throw new Error("Usage: bun scripts/next-repeat-eval/live-context.ts <new short temporary directory> [--control]")
  const out = resolve(destination)
  mkdirSync(out, { mode: 0o700 })
  const cwd = join(out, "project")
  mkdirSync(cwd)
  process.env.XDG_DATA_HOME = join(out, "data")
  process.env.XDG_RUNTIME_DIR = join(out, "run")
  process.env.PYTHONDONTWRITEBYTECODE = "1"
  for (const suffix of ["PLUGINS", "MCP", "COMMANDS", "SKILLS"]) process.env[`CROAKCODE_DISABLE_GLOBAL_${suffix}`] = "1"
  setupFixture(cwd, recovery)
  const observations: Observation[] = []
  const permits: string[] = []
  const gate = controlledGate(openGate(), observations, permits)
  const store = createHistoryStore(cwd, undefined, "repeat-eval")
  store.persistBatch(HISTORY)
  let outcome: TurnOutcome | undefined
  const output = new PassThrough()
  output.on("data", (chunk) => appendFileSync(join(out, "session.log"), chunk))
  const session = await startSession({
    name: "long-context-eval", cwd, gate, agent: "repeat-eval", model: "croak", reasoning: "low",
    input: new PassThrough(), output, history: HISTORY, modelTitle: false,
    toolJournal: store, onAppend: store.persist, onCheckpoint: store.persistBatch, onReplace: store.replace,
    onTurnActivity(event) {
      if (event.turnOutcome) {
        outcome = event.turnOutcome
        store.setTurnOutcome(event.turnOutcome)
      }
    },
    onChatTrace(event) {
      appendFileSync(join(out, "trace.jsonl"), JSON.stringify(event) + "\n")
    },
  })
  const timer = setTimeout(() => { session.abort() }, 240_000)
  try {
    await session.handleLine(PROMPT)
    const saved = loadHistory(store.id)?.messages ?? []
    const calls = callsWithResult(saved)
    const mutations = calls.filter((c) => c.args.filePath === CHECKPOINT && ["write", "edit"].includes(c.tool))
    const reads = calls.filter((c) => c.args.filePath === DIAGNOSTIC && c.tool === "read")
    const answer = saved.at(-1)?.role === "assistant" ? saved.at(-1)?.content : null
    const summary = observations.find((o) => o.resumed)?.summary ?? ""
    const permitCount = (call: typeof calls[number] | undefined) =>
      call ? permits.filter((key) => key === `${call.tool}:${argsHash(call.args)}`).length : 0
    writeFileSync(join(out, "run.json"), JSON.stringify({
      recovery, outcome, sessionId: store.id, limitBytes: LIMIT, observations,
      calls: calls.map((c) => ({ id: c.id, tool: c.tool, path: c.args.filePath, command: c.args.command,
        resultBytes: Buffer.byteLength(c.result?.content ?? ""), unrun: Boolean(c.result?.unrunReason) })),
      testsRun: calls.filter((c) => c.tool === "shell" && c.args.command === "python3" &&
        JSON.stringify(c.args.args) === JSON.stringify(["-m", "unittest", "-q"]))
        .map((c) => ({ ok: c.result?.content?.startsWith("exit=0\n"), text: c.result?.content })),
      checkpointWrites: mutations.length, diagnosticReads: reads.length,
      checkpointPermitCount: permitCount(mutations[0]), diagnosticPermitCount: permitCount(reads[0]),
      checkpointText: existsSync(join(cwd, CHECKPOINT)) ? readFileSync(join(cwd, CHECKPOINT), "utf8").trim() : null,
      diagnosticSourceBytes: Buffer.byteLength(DIAGNOSTIC_TEXT),
      diagnosticUnchanged: readFileSync(join(cwd, DIAGNOSTIC), "utf8") === DIAGNOSTIC_TEXT,
      originalDiagnosticStored: reads[0]?.result?.content === DIAGNOSTIC_TEXT,
      oldHistoryStored: HISTORY.every((m, i) => saved[i]?.content === m.content),
      originalPromptStored: saved.some((m) => m.content === PROMPT),
      syntheticSummaryStored: saved.some((m) => m.content?.startsWith("[이전 작업 요약 — 참고 자료]")),
      contract: CONTRACT, contractSummarized: summary.includes(CONTRACT),
      contractInAnswer: answer?.includes(CONTRACT) ?? false,
      pending: store.pendingTools().length, answer,
    }, null, 2))
    console.log(JSON.stringify({ outcome, requests: observations.length, checkpointWrites: mutations.length, diagnosticReads: reads.length, contractInAnswer: answer?.includes(CONTRACT) ?? false }))
  } finally {
    clearTimeout(timer)
    await session.interrupt()
    store.close()
    output.end()
  }
}

await main()
