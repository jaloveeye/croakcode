import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { PassThrough } from "node:stream"
import { generateKeyPairSync, randomUUID, sign } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"
import { startSession, parseEnvExplorationLimit, resolveExplorationLimit, type ApprovalDecision, type ApprovalRequest, type Session, type SessionOptions } from "./session"
import { MAX_READ_BYTES } from "./fsafe"
import { argsHash, markPermitsRequired, resetPermitsRequiredForTests, type Gate } from "./gate"
import { ABORTED_RESULT, UNRUN_RESULT, type Message } from "./chat"
import type { PluginEvent } from "./plugins"
import type { TurnActivity } from "./turn-timing"
import type { Ask, QuestionRequest } from "./question"
import { loadTodos } from "./todo"
import { loadSettings } from "./settings"
import { peersDir } from "./paths"
import {
  addApprovalRule,
  addGlobalApprovalRule,
  createHistoryStore,
  listApprovalRules,
  loadHistory,
  openDb,
  listGlobalApprovalRules,
  listWorkspaceApprovalRules,
  type LoadedHistory,
} from "./store"
import { listProjects, listWorkspaces, registerProject } from "./project"
import {
  beginSessionRun,
  createTask,
  endSessionRun,
  finishTask,
  getActiveRun,
  getGrant,
  getPrincipal,
  getTask,
  getTaskRun,
  listSessionRuns,
  listTaskAudit,
  listTaskGrants,
  recordTaskAudit,
  restartTask,
  revokeTaskPrincipal,
  taskAuthorityDecision,
  taskAuthorityDenial,
  taskDeliverable,
} from "./tasks"

let root = ""
let prevConfigDir: string | undefined
let prevDisablePlugins: string | undefined
let prevTrustPlugins: string | undefined
let prevDisableMcp: string | undefined
let prevTrustMcp: string | undefined
const opened: Session[] = []

function output(sink: string[]) {
  return {
    write(chunk: string | Uint8Array): boolean {
      sink.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"))
      return true
    },
  } as unknown as NodeJS.WritableStream
}

async function open(name: string, sink: string[], gate?: Gate): Promise<Session> {
  const input = new PassThrough()
  const session = await startSession({
    name,
    input: input as unknown as NodeJS.ReadableStream,
    output: output(sink),
    cwd: root,
    ...(gate ? { gate } : {}),
  })
  opened.push(session)
  return session
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor(check: () => boolean, timeout = 2_000): Promise<void> {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (check()) return
    await sleep(20)
  }
  throw new Error("조건이 시간 안에 만족되지 않았다")
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "croak-session-"))
  process.env.XDG_DATA_HOME = join(root, "data")
  process.env.XDG_RUNTIME_DIR = join(root, "run")
  process.env.CROAKCODE_DISABLE_GLOBAL_SKILLS = "1"
  process.env.CROAKCODE_DISABLE_GLOBAL_COMMANDS = "1"
  prevConfigDir = process.env.CROAK_CONFIG_DIR
  process.env.CROAK_CONFIG_DIR = join(root, "config")
  prevDisablePlugins = process.env.CROAKCODE_DISABLE_GLOBAL_PLUGINS
  prevTrustPlugins = process.env.CROAKCODE_TRUST_PROJECT_PLUGINS
  process.env.CROAKCODE_DISABLE_GLOBAL_PLUGINS = "1"
  delete process.env.CROAKCODE_TRUST_PROJECT_PLUGINS
  prevDisableMcp = process.env.CROAKCODE_DISABLE_GLOBAL_MCP
  prevTrustMcp = process.env.CROAKCODE_TRUST_PROJECT_MCP
  process.env.CROAKCODE_DISABLE_GLOBAL_MCP = "1"
  delete process.env.CROAKCODE_TRUST_PROJECT_MCP
})

afterEach(async () => {
  for (const session of opened.splice(0)) {
    try {
      await session.interrupt()
    } catch {
      // 정리 실패는 무시한다
    }
  }
  delete process.env.CROAKCODE_DISABLE_GLOBAL_SKILLS
  delete process.env.CROAKCODE_DISABLE_GLOBAL_COMMANDS
  if (prevConfigDir === undefined) delete process.env.CROAK_CONFIG_DIR
  else process.env.CROAK_CONFIG_DIR = prevConfigDir
  if (prevDisablePlugins === undefined) delete process.env.CROAKCODE_DISABLE_GLOBAL_PLUGINS
  else process.env.CROAKCODE_DISABLE_GLOBAL_PLUGINS = prevDisablePlugins
  if (prevTrustPlugins === undefined) delete process.env.CROAKCODE_TRUST_PROJECT_PLUGINS
  else process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = prevTrustPlugins
  if (prevDisableMcp === undefined) delete process.env.CROAKCODE_DISABLE_GLOBAL_MCP
  else process.env.CROAKCODE_DISABLE_GLOBAL_MCP = prevDisableMcp
  if (prevTrustMcp === undefined) delete process.env.CROAKCODE_TRUST_PROJECT_MCP
  else process.env.CROAKCODE_TRUST_PROJECT_MCP = prevTrustMcp
  rmSync(root, { recursive: true, force: true })
})

describe("session messaging", () => {
  test("hold: 메시지를 보류 큐에 넣고 /held 로 보여준다", async () => {
    const aOut: string[] = []
    const bOut: string[] = []
    const a = await open("alpha", aOut)
    const b = await open("beta", bOut)

    await a.handleLine("/send beta 안녕")
    await sleep(100)

    expect(bOut.join("")).toContain("(보류 1) alpha: 안녕")
    bOut.length = 0
    await b.handleLine("/held")
    expect(bOut.join("")).toContain("[1] alpha: 안녕")
    void a
  })

  test("/held clear 는 보류 큐를 비운다", async () => {
    const aOut: string[] = []
    const bOut: string[] = []
    const a = await open("alpha", aOut)
    const b = await open("beta", bOut)
    await a.handleLine("/send beta 하나")
    await a.handleLine("/send beta 둘")
    await sleep(120)

    bOut.length = 0
    await b.handleLine("/held clear")
    expect(bOut.join("")).toContain("2건을 모두 비웠다")
    bOut.length = 0
    await b.handleLine("/held")
    expect(bOut.join("")).toContain("보류 중인 메시지가 없다")
    void a
  })

  test("/held rm <번호> 는 해당 메시지만 지운다", async () => {
    const aOut: string[] = []
    const bOut: string[] = []
    const a = await open("alpha", aOut)
    const b = await open("beta", bOut)
    await a.handleLine("/send beta 첫째")
    await a.handleLine("/send beta 둘째")
    await sleep(120)

    bOut.length = 0
    await b.handleLine("/held rm 1")
    expect(bOut.join("")).toContain("삭제: [1] alpha: 첫째")
    bOut.length = 0
    await b.handleLine("/held")
    const list = bOut.join("")
    expect(list).toContain("[1] alpha: 둘째")
    expect(list).not.toContain("첫째")
    void a
  })

  test("/held find 로 보류 메시지를 검색한다", async () => {
    const aOut: string[] = []
    const bOut: string[] = []
    const a = await open("alpha", aOut)
    const b = await open("beta", bOut)
    await a.handleLine("/send beta 사과 주세요")
    await a.handleLine("/send beta 배 주세요")
    await sleep(120)

    bOut.length = 0
    await b.handleLine("/held find 사과")
    const out = bOut.join("")
    expect(out).toContain("사과")
    expect(out).not.toContain("배 주세요")
    void a
  })

  test("accept: 받은 즉시 표시한다", async () => {
    const aOut: string[] = []
    const bOut: string[] = []
    const a = await open("alpha", aOut)
    const b = await open("beta", bOut)
    await b.handleLine("/inbound accept")

    await a.handleLine("/send beta 바로표시")
    await sleep(100)

    expect(bOut.join("")).toContain("[alpha] 바로표시")
    void a
  })

  test("refuse: 메시지를 거부하고 보류 큐에 넣지 않는다", async () => {
    const aOut: string[] = []
    const bOut: string[] = []
    const a = await open("alpha", aOut)
    const b = await open("beta", bOut)
    await b.handleLine("/inbound refuse")

    await a.handleLine("/send beta 거절될것")
    await sleep(100)

    expect(bOut.join("")).toContain("(거부됨) alpha: 거절될것")
    bOut.length = 0
    await b.handleLine("/held")
    expect(bOut.join("")).toContain("보류 중인 메시지가 없다")
    void a
  })

  test("/peers 는 자기 자신을 포함해 나열한다", async () => {
    const aOut: string[] = []
    const a = await open("alpha", aOut)
    await open("beta", [])
    aOut.length = 0
    await a.handleLine("/peers")
    const text = aOut.join("")
    expect(text).toContain("alpha (나)")
    expect(text).toContain("beta")
  })

  test("동일 이름 세션은 거부된다", async () => {
    await open("dup", [])
    const input = new PassThrough()
    await expect(
      startSession({ name: "dup", input: input as unknown as NodeJS.ReadableStream, output: output([]), cwd: root }),
    ).rejects.toThrow(/이미 사용 중인 세션 이름/)
  })

  test("보류 큐는 같은 이름 재시작 후에도 남는다", async () => {
    const aOut: string[] = []
    const bOut: string[] = []
    const a = await open("alpha", aOut)
    const b = await open("beta", bOut)
    await a.handleLine("/send beta 남겨둘것")
    await sleep(100)
    await b.interrupt()

    const cOut: string[] = []
    const c = await open("beta", cOut)
    expect(c.transcript().join("")).toContain("보류 중인 메시지 1건")
    cOut.length = 0
    await c.handleLine("/held")
    expect(cOut.join("")).toContain("남겨둘것")
    void a
  })

  test("/croak 는 다른 세션에 질문을 보내고 자동 답변을 모은다", async () => {
    const aOut: string[] = []
    const bOut: string[] = []
    const a = await open("alpha", aOut)
    const b = await open("beta", bOut, textGate("베타 답변"))

    await a.handleLine("/croak 지금 뭐 해?")
    await waitFor(() => aOut.join("").includes("beta: 베타 답변"))

    expect(bOut.join("")).toContain("[croak] alpha: 지금 뭐 해?")
    aOut.length = 0
    await a.handleLine("/croak view")
    const view = aOut.join("")
    expect(view).toContain("beta [답변]")
    expect(view).toContain("베타 답변")
    expect(view).not.toContain("[대기]")
    void a
    void b
  })

  test("/croak off 는 이 세션의 자동 답변을 끄고 상대에게 알린다", async () => {
    const aOut: string[] = []
    const bOut: string[] = []
    const a = await open("alpha", aOut)
    const b = await open("beta", bOut, textGate("쓰이면 안 되는 답변"))
    await b.handleLine("/croak off")

    aOut.length = 0
    await a.handleLine("/croak @beta 질문")
    await waitFor(() => aOut.join("").includes("beta: (자동 응답 꺼짐)"))
    expect(bOut.join("")).not.toContain("쓰이면 안 되는 답변")
    void a
    void b
  })

  test("/croak 는 수신 거부 세션에 모델 호출 없이 거부를 답한다", async () => {
    const aOut: string[] = []
    const bOut: string[] = []
    const a = await open("alpha", aOut)
    const b = await open("beta", bOut, textGate("쓰이면 안 되는 답변"))
    await b.handleLine("/inbound refuse")

    aOut.length = 0
    await a.handleLine("/croak @beta 질문")
    await waitFor(() => aOut.join("").includes("beta: (수신 거부)"))
    expect(bOut.join("")).not.toContain("쓰이면 안 되는 답변")
    void a
    void b
  })

  test("/croak 는 대상 세션과 자동 응답 상태를 보여준다", async () => {
    const aOut: string[] = []
    const a = await open("alpha", aOut)
    await open("beta", [])

    aOut.length = 0
    await a.handleLine("/croak")
    const text = aOut.join("")
    expect(text).toContain("beta — idle")
    expect(text).toContain("자동 응답 켜짐")
    expect(text).toContain("/croak <질문>")
    void a
  })

  test("croak 기록은 이름을 바꿔 재시작해도 남는다", async () => {
    const aOut: string[] = []
    const bOut: string[] = []
    const a = await open("alpha", aOut)
    await open("beta", bOut, textGate("베타 답변"))

    await a.handleLine("/croak 남길 질문")
    await waitFor(() => aOut.join("").includes("beta: 베타 답변"))
    await a.handleLine("/rename gamma")
    await a.interrupt()

    const cOut: string[] = []
    const c = await open("gamma", cOut)
    await c.handleLine("/croak view")
    const view = cOut.join("")
    expect(view).toContain("남길 질문")
    expect(view).toContain("beta [답변]")
    expect(view).toContain("베타 답변")
    void c
  })

  test("/croak retry 는 전송에 실패한 대상에 다시 보낸다", async () => {
    const aOut: string[] = []
    const a = await open("alpha", aOut)
    const dir = peersDir()
    mkdirSync(dir, { recursive: true })
    const id = "ses_fakeghost"
    const socket = join(root, "ghost.sock")
    writeFileSync(socket, "")
    writeFileSync(
      join(dir, `${id}.json`),
      JSON.stringify({
        id,
        name: "ghost",
        socket,
        cwd: root,
        pid: process.pid,
        startedAt: Date.now(),
        status: "idle",
      }),
    )

    await a.handleLine("/croak @ghost 첫 질문")
    await a.handleLine("/croak view")
    expect(aOut.join("")).toContain("ghost [오류]")
    rmSync(join(dir, `${id}.json`), { force: true })
    rmSync(socket, { force: true })

    const bOut: string[] = []
    await open("ghost", bOut, textGate("재시도 답변"))
    aOut.length = 0
    await a.handleLine("/croak retry")
    await waitFor(() => aOut.join("").includes("ghost: 재시도 답변"))
    await a.handleLine("/croak view")
    const view = aOut.join("")
    expect(view).toContain("ghost [답변] · 재시도 1")
    expect(view).toContain("재시도 답변")
    void a
  })

  test("/rename 은 이름을 바꾸고 이후 그 이름으로 송신된다", async () => {
    const aOut: string[] = []
    const bOut: string[] = []
    const a = await open("alpha", aOut)
    const b = await open("beta", bOut)
    await b.handleLine("/rename gamma")
    await a.handleLine("/send gamma 새이름으로")
    await sleep(100)
    expect(bOut.join("")).toContain("(보류 1) alpha: 새이름으로")
    void a
  })
})


function sse(events: unknown[]): Response {
  const body = events.map((event) => `data: ${JSON.stringify(event)}\r\n\r\n`).join("") + "data: [DONE]\r\n\r\n"
  return new Response(body, { headers: { "content-type": "text/event-stream" } })
}

function textEvents(reply: string): unknown[] {
  return [
    { choices: [{ index: 0, delta: { role: "assistant", content: reply } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
  ]
}

function textGate(reply: string): Gate {
  return {
    publicKey: null as unknown as Gate["publicKey"],
    async post(route) {
      if (route !== "/v1/chat/completions") throw new Error(`unexpected route: ${route}`)
      return sse(textEvents(reply))
    },
  }
}

describe("todowrite", () => {
  test("목록을 저장하고 /todos 로 보여주며 다음 호출에서 대체한다", async () => {
    const bodies: CapturedBody[] = []
    const out: string[] = []
    const gate = scriptGate(bodies, (body, index) => {
      if (index === 0) {
        return tool("todowrite", {
          todos: [
            { content: "조사", status: "completed" },
            { content: "구현", status: "in_progress", priority: "high" },
          ],
        })
      }
      if (index === 2) {
        return tool("todowrite", {
          todos: [
            { content: "조사", status: "completed" },
            { content: "구현", status: "completed" },
            { content: "검증", status: "pending" },
          ],
        })
      }
      return textEvents("계획을 저장했다")
    })
    const session = await openWith("todos", out, { gate })

    await session.handleLine("계획을 세워")

    expect(out.join("")).toContain("(할 일 1/2 완료, 진행 1)")
    const firstResult = bodies[1]?.messages.find((message) => message.role === "tool")
    expect(firstResult?.content).toContain("할 일 2개를 저장했다")
    expect(loadTodos(session.id).map((todo) => todo.status)).toEqual(["completed", "in_progress"])

    out.length = 0
    await session.handleLine("/todos")
    expect(out.join("")).toContain("할 일: 1/2 완료, 진행 1")
    expect(out.join("")).toContain("[>] 구현 (high)")

    await session.handleLine("검증도 추가해")
    expect(out.join("")).toContain("(할 일 2/3 완료)")
    expect(loadTodos(session.id)).toHaveLength(3)
  })

  test("잘못된 목록은 저장하지 않고 도구 오류로 돌려준다", async () => {
    const bodies: CapturedBody[] = []
    const out: string[] = []
    const gate = scriptGate(bodies, (body, index) => {
      if (index === 0) return tool("todowrite", { todos: [{ content: "", status: "pending" }] })
      return textEvents("다시 시도")
    })
    const session = await openWith("todos-invalid", out, { gate })

    await session.handleLine("목록을 만들어")

    const result = bodies[1]?.messages.find((message) => message.role === "tool")
    expect(result?.content).toContain("오류:")
    expect(out.join("")).not.toContain("(할 일")
    expect(loadTodos(session.id)).toEqual([])
  })
})

describe("webfetch", () => {
  test("URL 내용을 가져와 도구 결과로 돌려준다", async () => {
    process.env.CROAKCODE_ALLOW_PRIVATE_FETCH = "1"
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch() {
        return new Response("<h1>가져온 문서</h1><p>본문</p>", {
          headers: { "content-type": "text/html; charset=utf-8" },
        })
      },
    })
    try {
      const bodies: CapturedBody[] = []
      const gate = scriptGate(bodies, (body, index) => {
        if (index === 0) return tool("webfetch", { url: `http://127.0.0.1:${server.port}/doc` })
        return textEvents("문서를 읽었다")
      })
      const session = await openWith("webfetch", [], { gate })

      await session.handleLine("문서를 가져와")

      const result = bodies[1]?.messages.find((message) => message.role === "tool")
      expect(result?.content).toContain("외부 콘텐츠")
      expect(result?.content).toContain("# 가져온 문서")
      expect(result?.content).toContain("본문")
      expect(session.transcript().join("\n")).toContain("(나) 문서를 읽었다")
    } finally {
      server.stop(true)
      delete process.env.CROAKCODE_ALLOW_PRIVATE_FETCH
    }
  })
})

describe("websearch/repo_clone", () => {
  test("websearch 결과를 도구 결과로 돌려주고 도구 목록에 노출한다", async () => {
    const originalFetch = globalThis.fetch
    const originalProvider = process.env.CROAKCODE_WEBSEARCH_PROVIDER
    process.env.CROAKCODE_WEBSEARCH_PROVIDER = "exa"
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ result: { content: [{ type: "text", text: "최신 검색 결과" }] } }), {
        status: 200,
      })) as typeof fetch
    try {
      const bodies: CapturedBody[] = []
      const gate = scriptGate(bodies, (body, index) => {
        if (index === 0) return tool("websearch", { query: "2026 뉴스", numResults: 2 })
        return textEvents("검색했다")
      })
      const session = await openWith("websearch", [], { gate })

      await session.handleLine("검색해줘")

      expect(names(bodies[0] ?? { messages: [] })).toContain("websearch")
      expect(names(bodies[0] ?? { messages: [] })).toContain("repo_clone")
      expect(names(bodies[0] ?? { messages: [] })).toContain("lsp")
      const result = bodies[1]?.messages.find((message) => message.role === "tool")
      expect(result?.content).toContain("최신 검색 결과")
    } finally {
      globalThis.fetch = originalFetch
      if (originalProvider === undefined) delete process.env.CROAKCODE_WEBSEARCH_PROVIDER
      else process.env.CROAKCODE_WEBSEARCH_PROVIDER = originalProvider
    }
  })

  test("게이트 실행 허가가 켜지면 websearch도 모델 인자 전체로 permit을 받는다", async () => {
    const originalFetch = globalThis.fetch
    const originalProvider = process.env.CROAKCODE_WEBSEARCH_PROVIDER
    const originalKey = process.env.CROAKCODE_GATE_PERMIT_PUBLIC_KEY
    process.env.CROAKCODE_WEBSEARCH_PROVIDER = "exa"
    process.env.CROAKCODE_GATE_PERMIT_PUBLIC_KEY = "test-key"
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ result: { content: [{ type: "text", text: "서울은 맑음" }] } }), {
        status: 200,
      })) as typeof fetch
    try {
      const bodies: CapturedBody[] = []
      const args = { query: "서울 날씨", numResults: 2 }
      const base = permitScriptGate(bodies, (_body, index) => {
        if (index === 0) return tool("websearch", args)
        return textEvents("검색했다")
      })
      const permits: Array<{ tool: string; args: string }> = []
      const gate: Gate = {
        publicKey: base.publicKey,
        post(route, raw, identity, timeoutMs, headers, signal) {
          if (route === "/v1/execution-permits") permits.push(raw as { tool: string; args: string })
          return base.post(route, raw, identity, timeoutMs, headers, signal)
        },
      }
      const session = await openWith("websearch-permit", [], { gate })

      await session.handleLine("서울 날씨 알려줘")

      expect(permits).toHaveLength(1)
      expect(permits[0]?.tool).toBe("websearch")
      expect(permits[0]?.args).toBe(argsHash(args))
      const result = bodies[1]?.messages.find((message) => message.role === "tool")
      expect(result?.content).toContain("서울은 맑음")
    } finally {
      globalThis.fetch = originalFetch
      if (originalProvider === undefined) delete process.env.CROAKCODE_WEBSEARCH_PROVIDER
      else process.env.CROAKCODE_WEBSEARCH_PROVIDER = originalProvider
      if (originalKey === undefined) delete process.env.CROAKCODE_GATE_PERMIT_PUBLIC_KEY
      else process.env.CROAKCODE_GATE_PERMIT_PUBLIC_KEY = originalKey
    }
  })

  test("websearch 결과가 길면 세션 상한으로 자른다", async () => {
    const originalFetch = globalThis.fetch
    const originalProvider = process.env.CROAKCODE_WEBSEARCH_PROVIDER
    process.env.CROAKCODE_WEBSEARCH_PROVIDER = "exa"
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ result: { content: [{ type: "text", text: "x".repeat(20 * 1024) }] } }), {
        status: 200,
      })) as typeof fetch
    try {
      const bodies: CapturedBody[] = []
      const gate = scriptGate(bodies, (body, index) => {
        if (index === 0) return tool("websearch", { query: "긴 결과" })
        return textEvents("검색했다")
      })
      const session = await openWith("websearch-large", [], { gate })

      await session.handleLine("검색해줘")

      const result = bodies[1]?.messages.find((message) => message.role === "tool")
      expect(result?.content).toContain("출력이 길어 잘렸다")
      expect((result?.content ?? "").length).toBeLessThan(18 * 1024)
    } finally {
      globalThis.fetch = originalFetch
      if (originalProvider === undefined) delete process.env.CROAKCODE_WEBSEARCH_PROVIDER
      else process.env.CROAKCODE_WEBSEARCH_PROVIDER = originalProvider
    }
  })

  test("lsp 는 지원 서버가 없는 확장자를 오류로 돌려준다", async () => {
    writeFileSync(join(root, "note.txt"), "hello\n")
    const bodies: CapturedBody[] = []
    const gate = permitScriptGate(bodies, (body, index) => {
      if (index === 0) return tool("lsp", { operation: "hover", filePath: "note.txt", line: 1, character: 1 })
      return textEvents("LSP를 쓸 수 없구나")
    })
    const session = await openWith("lsp-unsupported", [], { gate })

    await session.handleLine("심볼 찾아줘")

    const result = bodies[1]?.messages.find((message) => message.role === "tool")
    expect(result?.content).toContain("오류:")
    expect(result?.content).toContain("LSP 서버")
  })

  test("lsp 요청 뒤 사이드바 상태에 서버가 남고 세션 종료 시 닫힌다", async () => {
    const script = join(root, "session-fake-lsp.mjs")
    const record = join(root, "lsp-methods.log")
    writeFileSync(
      script,
      `
import process from "node:process"
import { appendFileSync } from "node:fs"
const record = process.env.LSP_RECORD_FILE
let buffer = Buffer.alloc(0)
function send(message) {
  const body = JSON.stringify({ jsonrpc: "2.0", ...message })
  process.stdout.write("Content-Length: " + Buffer.byteLength(body, "utf8") + "\\r\\n\\r\\n" + body)
}
function handle(message) {
  if (record && message.method) appendFileSync(record, message.method + "\\n")
  if (message.method === "initialize") return send({ id: message.id, result: { capabilities: {} } })
  if (message.method === "shutdown") return send({ id: message.id, result: null })
  if (message.method === "exit") process.exit(0)
  if (message.method === "textDocument/documentSymbol") {
    return send({ id: message.id, result: [{ name: "hello", kind: 12 }] })
  }
  if (message.id !== undefined) send({ id: message.id, result: null })
}
process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk])
  while (true) {
    const end = buffer.indexOf("\\r\\n\\r\\n")
    if (end < 0) return
    const header = buffer.subarray(0, end).toString("ascii")
    const match = /content-length:\\s*(\\d+)/i.exec(header)
    if (!match) {
      buffer = buffer.subarray(end + 4)
      continue
    }
    const length = Number(match[1])
    const start = end + 4
    if (buffer.length < start + length) return
    const payload = buffer.subarray(start, start + length).toString("utf8")
    buffer = buffer.subarray(start + length)
    const message = JSON.parse(payload)
    if (message.method) handle(message)
  }
})
`,
    )
    writeFileSync(join(root, "sample.ts"), "export function hello() { return 1 }\n")
    const config = join(root, "lsp.json")
    writeFileSync(
      config,
      JSON.stringify({
        typescript: { command: [process.execPath, script], languageId: "typescript" },
      }),
    )
    const previousConfig = process.env.CROAKCODE_LSP_CONFIG
    const previousRecord = process.env.LSP_RECORD_FILE
    process.env.CROAKCODE_LSP_CONFIG = config
    process.env.LSP_RECORD_FILE = record
    const statuses: Array<Record<string, unknown>> = []
    const out: string[] = []
    const tui = {
      writeLine: (line: string) => out.push(line),
      setStatus: (patch: Record<string, unknown>) => statuses.push({ ...patch }),
      setStatusProvider() {},
      openViewer() {},
      start() {},
      close() {},
    }
    const bodies: CapturedBody[] = []
    const gate = permitScriptGate(bodies, (body, index) => {
      if (index === 0) return tool("lsp", { operation: "documentSymbol", filePath: "sample.ts" })
      return textEvents("찾았다")
    })
    try {
      const session = await startSession({
        name: "lsp-sidebar",
        input: new PassThrough() as unknown as NodeJS.ReadableStream,
        output: output(out),
        cwd: root,
        gate,
        tui: tui as never,
      })
      opened.push(session)

      await session.handleLine("심볼 찾아줘")

      const result = bodies[1]?.messages.find((message) => message.role === "tool")
      expect(result?.content).toContain("hello")
      expect(statuses.at(-1)?.lsp).toEqual([{ id: "typescript", root: ".", status: "connected" }])
      expect(readFileSync(record, "utf8")).toContain("textDocument/didOpen")

      await session.interrupt()
      const methods = readFileSync(record, "utf8").trim().split("\n")
      expect(methods.slice(-2)).toEqual(["shutdown", "exit"])
    } finally {
      if (previousConfig === undefined) delete process.env.CROAKCODE_LSP_CONFIG
      else process.env.CROAKCODE_LSP_CONFIG = previousConfig
      if (previousRecord === undefined) delete process.env.LSP_RECORD_FILE
      else process.env.LSP_RECORD_FILE = previousRecord
    }
  })

  test("glob path 로 repo_clone 관리 캐시를 탐색한다", async () => {
    const cache = join(root, "data", "croakcode-next", "repos", "github.com", "owner", "repo")
    mkdirSync(cache, { recursive: true })
    writeFileSync(join(cache, "README.md"), "cloned\n")
    const bodies: CapturedBody[] = []
    const gate = permitScriptGate(bodies, (body, index) => {
      if (index === 0) return tool("glob", { pattern: "**/*.md", path: cache })
      return textEvents("찾았다")
    })
    const session = await openWith("glob-repo-cache", [], { gate })

    await session.handleLine("캐시에서 마크다운 찾아")

    const result = bodies[1]?.messages.find((message) => message.role === "tool")
    expect(result?.content).toContain(join(cache, "README.md"))
  })

  test("repo_clone 은 로컬 경로를 네트워크 없이 오류로 돌려준다", async () => {
    const bodies: CapturedBody[] = []
    const gate = scriptGate(bodies, (body, index) => {
      if (index === 0) return tool("repo_clone", { repository: "/tmp/local" })
      return textEvents("복제할 수 없구나")
    })
    const session = await openWith("repo-clone-invalid", [], { gate })

    await session.handleLine("저장소 복제해")

    const result = bodies[1]?.messages.find((message) => message.role === "tool")
    expect(result?.content).toContain("오류:")
    expect(result?.content).toContain("로컬 경로")
  })
})

describe("slash command", () => {
  test("사용자 명령을 템플릿으로 확장해 대화로 보낸다", async () => {
    const file = join(root, ".croakcode", "command", "greet.md")
    mkdirSync(join(file, ".."), { recursive: true })
    writeFileSync(file, "---\ndescription: 인사\n---\nSay hello to $ARGUMENTS twice.\n")
    const bodies: CapturedBody[] = []
    const gate = scriptGate(bodies, () => textEvents("인사했다"))
    const out: string[] = []
    const session = await openWith("slash-command", out, { gate })

    await session.handleLine("/greet world")

    const user = bodies[0]?.messages.find((message) => message.role === "user")
    expect(user?.content).toBe("Say hello to world twice.")
    expect(out.join("")).toContain("(나) 인사했다")
  })

  test("스킬 이름을 슬래시 명령으로 실행한다", async () => {
    const file = join(root, ".croakcode", "skills", "checklist", "SKILL.md")
    mkdirSync(join(file, ".."), { recursive: true })
    writeFileSync(file, "---\nname: checklist\ndescription: 체크리스트\n---\nFollow $ARGUMENTS.\n")
    const bodies: CapturedBody[] = []
    const gate = scriptGate(bodies, () => textEvents("확인했다"))
    const session = await openWith("slash-skill", [], { gate })

    await session.handleLine("/checklist now")

    const user = bodies[0]?.messages.find((message) => message.role === "user")
    expect(user?.content).toBe("Follow now.")
  })

  test("/commands 는 내장 명령과 사용자 명령을 보여준다", async () => {
    const file = join(root, ".croakcode", "command", "greet.md")
    mkdirSync(join(file, ".."), { recursive: true })
    writeFileSync(file, "---\ndescription: 인사\n---\nHello\n")
    const out: string[] = []
    const session = await open("commands-list", out)

    await session.handleLine("/commands")

    const text = out.join("")
    expect(text).toContain("/init")
    expect(text).toContain("/review")
    expect(text).toContain("/greet — 인사")
  })

  test("/init 은 현재 디렉터리를 넣은 AGENTS.md 프롬프트를 보낸다", async () => {
    const bodies: CapturedBody[] = []
    const gate = scriptGate(bodies, () => textEvents("초기화했다"))
    const session = await openWith("init-command", [], { gate })

    await session.handleLine("/init 문서에 집중해")

    const user = bodies[0]?.messages.find((message) => message.role === "user")
    expect(user?.content).toContain("`AGENTS.md`")
    expect(user?.content).toContain(root)
    expect(user?.content).toContain("문서에 집중해")
  })

  test("명령의 model 은 그 실행의 요청 본문에 반영된다", async () => {
    const file = join(root, ".croakcode", "command", "fast.md")
    mkdirSync(join(file, ".."), { recursive: true })
    writeFileSync(file, "---\ndescription: 빠른 명령\nmodel: croak-small\n---\n빠르게 답해\n")
    const bodies: CapturedBody[] = []
    const gate = scriptGate(bodies, () => textEvents("빨리 답했다"))
    const session = await openWith("command-model", [], { gate })

    await session.handleLine("/fast")

    expect(bodies).toHaveLength(1)
    expect(bodies[0]?.model).toBe("croak-small")
  })

  test("subtask 명령은 하위 에이전트로 실행하고 결과를 대화 이력에 남긴다", async () => {
    const file = join(root, ".croakcode", "command", "scan.md")
    mkdirSync(join(file, ".."), { recursive: true })
    writeFileSync(
      file,
      "---\ndescription: 탐색 명령\nagent: explorer\nmodel: croak-small\nsubtask: true\n---\n$ARGUMENTS 를 찾아라\n",
    )
    const bodies: CapturedBody[] = []
    const gate = scriptGate(bodies, () => textEvents("찾은 파일: README.md"))
    const out: string[] = []
    const appended: Message[] = []
    const session = await openWith("subtask-command", out, { gate, onAppend: (message) => appended.push(message) })

    await session.handleLine("/scan 문서")

    const text = out.join("")
    expect(text).toContain("(명령 위임) /scan: explorer")
    expect(text).toContain("(명령 완료) /scan: 찾은 파일: README.md")
    expect(text).toContain("찾은 파일: README.md")
    expect(bodies).toHaveLength(1)
    expect(bodies[0]?.model).toBe("croak-small")
    expect(bodies[0]?.messages.find((message) => message.role === "user")?.content).toBe("문서 를 찾아라")
    expect(bodies[0]?.messages.find((message) => message.role === "system")?.content).toContain("[명령 컨텍스트]")
    expect(names(bodies[0] ?? { messages: [] })).not.toContain("task")
    expect(appended.map((message) => message.role)).toEqual(["user", "assistant"])
    expect(appended[0]?.content).toContain("문서 를 찾아라")
    expect(appended[1]?.content).toBe("찾은 파일: README.md")
  })

  test("잘못된 model 을 지정한 명령은 요청 없이 오류를 보여준다", async () => {
    const file = join(root, ".croakcode", "command", "bad-model.md")
    mkdirSync(join(file, ".."), { recursive: true })
    writeFileSync(file, "---\nmodel: \"bad model!\"\n---\nHello\n")
    const bodies: CapturedBody[] = []
    const gate = scriptGate(bodies, () => textEvents("실행되면 안 된다"))
    const out: string[] = []
    const session = await openWith("bad-model-command", out, { gate })

    await session.handleLine("/bad-model")

    expect(out.join("")).toContain("모델 별칭이 올바르지 않다")
    expect(bodies).toHaveLength(0)
  })

  test("알 수 없는 에이전트를 지정한 명령은 대화 없이 오류를 보여준다", async () => {
    const file = join(root, ".croakcode", "command", "bad.md")
    mkdirSync(join(file, ".."), { recursive: true })
    writeFileSync(file, "---\nagent: no-such-agent\n---\nHello\n")
    const bodies: CapturedBody[] = []
    const gate = scriptGate(bodies, () => textEvents("실행되면 안 된다"))
    const out: string[] = []
    const session = await openWith("bad-command", out, { gate })

    await session.handleLine("/bad")

    expect(out.join("")).toContain("오류:")
    expect(bodies).toHaveLength(0)
  })
})

describe("diff command", () => {
  test("/diff --staged 는 git diff 를 출력한다", async () => {
    if (spawnSync("git", ["--version"], { stdio: "ignore" }).status !== 0) return
    expect(spawnSync("git", ["init", "-q"], { cwd: root }).status).toBe(0)
    writeFileSync(join(root, "notes.txt"), "hello\n")
    expect(spawnSync("git", ["add", "notes.txt"], { cwd: root }).status).toBe(0)

    const out: string[] = []
    const session = await open("diff-command", out)
    await session.handleLine("/diff --staged")

    const text = out.join("")
    expect(text).toContain("diff --git a/notes.txt b/notes.txt")
    expect(text).toContain("+hello")
  })

  test("/diff 경로는 cwd 밖을 거부한다", async () => {
    const out: string[] = []
    const session = await open("diff-outside", out)
    await session.handleLine("/diff ../secret.txt")
    expect(out.join("")).toContain("오류:")
    expect(out.join("")).toContain("현재 디렉터리 밖은 허용되지 않는다")
  })
})

describe("share commands", () => {
  test("/share 와 /unshare 는 외부 업로드 없이 정책을 알린다", async () => {
    const out: string[] = []
    const session = await open("share-command", out)

    await session.handleLine("/share")
    expect(out.join("")).toContain("croakcode는 대화를 외부 공유 서버에 올리지 않습니다.")

    out.length = 0
    await session.handleLine("/unshare")
    expect(out.join("")).toContain("이 세션은 공유 중이 아니다")
    expect(out.join("")).toContain("외부 공유 서버를 사용하지 않는다")
  })
})

describe("image command", () => {
  const PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  )

  test("/image 로 붙인 이미지는 다음 메시지의 image_url 파트로 전송된다", async () => {
    const bodies: CapturedBody[] = []
    const gate = scriptGate(bodies, () => textEvents("그림을 봤다"))
    const out: string[] = []
    const session = await openWith("image-attach", out, { gate })
    writeFileSync(join(root, "dot.png"), PNG)

    await session.handleLine("/image dot.png")
    expect(out.join("")).toContain("이미지 첨부: dot.png (image/png")
    expect(session.attachments()).toHaveLength(1)

    await session.handleLine("이 그림을 설명해")

    const user = bodies[0]?.messages.find((message) => message.role === "user")
    expect(user?.images).toBeUndefined()
    const parts = user?.content as unknown as Array<{
      type: string
      text?: string
      image_url?: { url: string }
    }>
    expect(parts[0]).toEqual({ type: "text", text: "이 그림을 설명해" })
    expect(parts[1]?.type).toBe("image_url")
    expect(parts[1]?.image_url?.url).toStartWith("data:image/png;base64,")
    expect(session.attachments()).toHaveLength(0)
  })

  test("텍스트 없이 이미지만 붙여도 다음 턴을 보낸다", async () => {
    const bodies: CapturedBody[] = []
    const gate = scriptGate(bodies, () => textEvents("이미지를 봤다"))
    const out: string[] = []
    const session = await openWith("image-only", out, { gate })
    writeFileSync(join(root, "only.png"), PNG)

    await session.handleLine("/image only.png")
    await session.handleLine("")

    expect(bodies).toHaveLength(1)
    const user = bodies[0]?.messages.find((message) => message.role === "user")
    const parts = user?.content as unknown as Array<{ type: string; image_url?: { url: string } }>
    expect(parts.some((part) => part.type === "image_url")).toBe(true)
    expect(out.join("")).toContain("이미지를 봤다")
  })

  test("재개한 세션의 이미지 요청 한도", async () => {
    const store = createHistoryStore(root)
    const image = { mime: "image/png", data: PNG.toString("base64"), size: PNG.length }
    try {
      const messages: Message[] = []
      for (let i = 0; i < 17; i++) {
        messages.push({
          role: "user",
          content: `이전 문장 ${i + 1}`,
          images: Array.from({ length: 4 }, () => image),
        })
      }
      store.persistBatch(messages)

      const bodies: CapturedBody[] = []
      const gate = scriptGate(bodies, () => textEvents("응답"))
      const out: string[] = []
      const history = loadHistory(store.id)?.messages ?? []
      const session = await openWith("image-resume-limit", out, {
        gate,
        history,
        onAppend: store.persist,
      })

      session.attach([image])
      await session.handleLine("새 이미지 확인")

      const parts = bodies[0]?.messages.flatMap((message) =>
        Array.isArray(message.content) ? (message.content as unknown as Array<{ type: string }>) : [],
      ) ?? []
      expect(parts.filter((part) => part.type === "image_url")).toHaveLength(64)

      const lastUser = bodies[0]?.messages.filter((message) => message.role === "user").at(-1)
      const lastParts = lastUser?.content as unknown as Array<{ type: string; text?: string }>
      expect(lastParts.filter((part) => part.type === "image_url")).toHaveLength(1)
      expect(lastParts.some((part) => part.type === "text" && part.text === "새 이미지 확인")).toBe(true)
      expect(out.join("")).toContain("이전 이미지 5개를 모델 요청에서 생략했다")

      const saved = loadHistory(store.id)?.messages ?? []
      const totalImages = saved.reduce(
        (sum, message) => sum + (message.images?.length ?? 0),
        0,
      )
      expect(totalImages).toBe(69)
      expect(saved.at(-1)?.content).toBe("응답")
    } finally {
      store.close()
    }
  })

  test("/image list 와 clear, 이미지가 아닌 파일 거부", async () => {
    const out: string[] = []
    const session = await open("image-list", out)
    writeFileSync(join(root, "dot.png"), PNG)
    writeFileSync(join(root, "note.txt"), "not image")

    await session.handleLine("/image dot.png")
    await session.handleLine("/image list")
    expect(out.join("")).toContain("[1] dot.png (image/png")
    await session.handleLine("/image clear")
    expect(session.attachments()).toHaveLength(0)
    expect(out.join("")).toContain("첨부한 이미지 1개를 지웠다")

    out.length = 0
    await session.handleLine("/image note.txt")
    expect(out.join("")).toContain("지원하지 않는 이미지 형식")
    expect(session.attachments()).toHaveLength(0)
  })

  test("/image 는 cwd 밖 절대 경로와 file URI를 허용한다", async () => {
    const outside = join(tmpdir(), `croak-outside-${randomUUID()}.png`)
    writeFileSync(outside, PNG)
    try {
      const out: string[] = []
      const session = await open("image-absolute", out)
      await session.handleLine(`/image ${outside}`)
      expect(out.join("")).toContain("이미지 첨부")
      await session.handleLine(`/image ${pathToFileURL(outside).href}`)
      expect(session.attachments()).toHaveLength(2)
    } finally {
      rmSync(outside, { force: true })
    }
  })

  test("/image 는 cwd 밖과 최대 개수를 넘는 첨부를 거부한다", async () => {
    const out: string[] = []
    const session = await open("image-limits", out)
    writeFileSync(join(root, "dot.png"), PNG)

    await session.handleLine("/image ../outside.png")
    expect(out.join("")).toContain("현재 디렉터리 밖은 허용되지 않는다")

    for (let index = 0; index < 4; index++) await session.handleLine("/image dot.png")
    out.length = 0
    await session.handleLine("/image dot.png")
    expect(out.join("")).toContain("최대 4개")
    expect(session.attachments()).toHaveLength(4)
  })
})

test("탐색 상한 환경 변수는 기본 12, 0은 끔, 1~200만 받는다", () => {
  expect(parseEnvExplorationLimit(undefined)).toBe(12)
  expect(parseEnvExplorationLimit("0")).toBe(Infinity)
  expect(parseEnvExplorationLimit("5")).toBe(5)
  expect(parseEnvExplorationLimit("200")).toBe(200)
  expect(parseEnvExplorationLimit("201")).toBe(12)
  expect(parseEnvExplorationLimit("abc")).toBe(12)
})

test("탐색 상한은 환경 변수, 역할, 기본 순서로 정한다", () => {
  const previous = process.env.CROAKCODE_EXPLORATION_LIMIT
  try {
    delete process.env.CROAKCODE_EXPLORATION_LIMIT
    expect(resolveExplorationLimit()).toBe(12)
    expect(resolveExplorationLimit(24)).toBe(24)
    expect(resolveExplorationLimit(0)).toBe(Infinity)
    process.env.CROAKCODE_EXPLORATION_LIMIT = "5"
    expect(resolveExplorationLimit(24)).toBe(5)
    process.env.CROAKCODE_EXPLORATION_LIMIT = "0"
    expect(resolveExplorationLimit(24)).toBe(Infinity)
    process.env.CROAKCODE_EXPLORATION_LIMIT = "bad"
    expect(resolveExplorationLimit(24)).toBe(24)
  } finally {
    if (previous === undefined) delete process.env.CROAKCODE_EXPLORATION_LIMIT
    else process.env.CROAKCODE_EXPLORATION_LIMIT = previous
  }
})

describe("model command", () => {
  const registry = [
    { id: "croak", display: "사내 모델", levels: ["none", "low", "high"], default: "none", limits: { context: 200_000, output: 8_192 } },
    { id: "croak-small", display: "작은 모델", levels: ["none", "low"], default: "low" },
  ]

  test("/model 목록을 보여주고 별칭과 추론 수준을 다음 요청에 반영한다", async () => {
    const bodies: CapturedBody[] = []
    const gate = withModelList(scriptGate(bodies, () => textEvents("응답")), registry)
    const out: string[] = []
    const session = await openWith("model-select", out, { gate })

    await session.handleLine("/model")
    let text = out.join("")
    expect(text).toContain("현재 모델: croak")
    expect(text).toContain("* croak — 사내 모델 (수준 none|low|high 기본=low)")
    expect(text).toContain("  croak-small — 작은 모델 (수준 none|low 기본=low)")

    out.length = 0
    await session.handleLine("/model croak-small low")
    expect(out.join("")).toContain("모델: croak-small (low)")

    await session.handleLine("안녕")
    expect(bodies).toHaveLength(1)
    expect(bodies[0]?.model).toBe("croak-small")
    expect(bodies[0]?.reasoning_effort).toBe("low")
  })

  test("추론 수준을 고르지 않으면 기본 low로 요청한다", async () => {
    const bodies: CapturedBody[] = []
    const gate = withModelList(scriptGate(bodies, () => textEvents("응답")), registry)
    const out: string[] = []
    const session = await openWith("variant-default-low", out, { gate })

    await session.handleLine("안녕")
    expect(bodies).toHaveLength(1)
    expect(bodies[0]?.reasoning_effort).toBe("low")

    await session.handleLine("/variant default")
    expect(out.join("")).toContain("추론 수준: low (croak)")
  })

  test("/variant는 공급자 접두사가 붙은 기본 모델도 찾는다", async () => {
    const bodies: CapturedBody[] = []
    const gate = withModelList(scriptGate(bodies, () => textEvents("응답")), registry)
    const out: string[] = []
    const session = await openWith("variant-prefix", out, { gate, model: "litellm-head/croak" })

    await session.handleLine("/variant high")
    expect(out.join("")).toContain("추론 수준: high (croak)")
    await session.handleLine("안녕")
    expect(bodies[0]?.reasoning_effort).toBe("high")
  })

  test("/variant는 현재 모델의 추론 수준만 바꾼다", async () => {
    const bodies: CapturedBody[] = []
    const gate = withModelList(scriptGate(bodies, () => textEvents("응답")), registry)
    const out: string[] = []
    const session = await openWith("variant-select", out, { gate })

    await session.handleLine("/variant")
    let text = out.join("")
    expect(text).toContain("현재 모델: croak")
    expect(text).toContain("* low (기본)")
    expect(text).toContain("high")

    out.length = 0
    await session.handleLine("/variant high")
    expect(out.join("")).toContain("추론 수준: high (croak)")

    await session.handleLine("안녕")
    expect(bodies[0]?.reasoning_effort).toBe("high")

    out.length = 0
    await session.handleLine("/variant nope")
    expect(out.join("")).toContain("지원하지 않는다")
  })

  test("지원하지 않는 수준과 모르는 모델은 요청 없이 거부한다", async () => {
    const bodies: CapturedBody[] = []
    const gate = withModelList(scriptGate(bodies, () => textEvents("응답")), registry)
    const out: string[] = []
    const session = await openWith("model-invalid", out, { gate })

    await session.handleLine("/model croak-small high")
    expect(out.join("")).toContain("'high' 수준을 지원하지 않는다")

    out.length = 0
    await session.handleLine("/model nope")
    expect(out.join("")).toContain("알 수 없는 모델이다: nope")
    expect(bodies).toHaveLength(0)
  })

  test("목록을 가져오지 못하면 경고 후 별칭을 그대로 설정한다", async () => {
    const bodies: CapturedBody[] = []
    const gate = withModelList(scriptGate(bodies, () => textEvents("응답")), registry, true)
    const out: string[] = []
    const session = await openWith("model-offline", out, { gate, model: "croak" })

    await session.handleLine("/model croak-small low")
    const text = out.join("")
    expect(text).toContain("모델: croak-small (low)")
    expect(text).toContain("확인 없이 설정했다")

    await session.handleLine("안녕")
    expect(bodies[0]?.model).toBe("croak-small")
    expect(bodies[0]?.reasoning_effort).toBe("low")
  })
})

describe("skill", () => {
  test("시스템 프롬프트에 스킬을 알리고 skill 도구로 지침을 돌려준다", async () => {
    const dir = join(root, ".croakcode", "skills", "review")
    mkdirSync(join(dir, "scripts"), { recursive: true })
    writeFileSync(
      join(dir, "SKILL.md"),
      "---\nname: review\ndescription: Review code\n---\nReview the diff carefully.\n",
    )
    writeFileSync(join(dir, "scripts", "check.sh"), "echo ok")
    const bodies: CapturedBody[] = []
    const gate = scriptGate(bodies, (body, index) => {
      if (index === 0) return tool("skill", { name: "review" })
      return textEvents("스킬을 따랐다")
    })
    const session = await openWith("skill", [], { gate })

    await session.handleLine("리뷰해줘")

    const system = bodies[0]?.messages.find((message) => message.role === "system")
    expect(system?.content).toContain("[사용 가능한 스킬]")
    expect(system?.content).toContain("- review: Review code")
    const result = bodies[1]?.messages.find((message) => message.role === "tool")
    expect(result?.content).toContain('<skill_content name="review">')
    expect(result?.content).toContain("Review the diff carefully.")
    expect(result?.content).toContain(join(dir, "scripts", "check.sh"))
  })

  test("/skills 는 목록과 선택한 스킬 지침을 보여준다", async () => {
    const dir = join(root, ".croakcode", "skills", "review")
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "SKILL.md"), "---\nname: review\ndescription: Review code\n---\nDiff only.\n")
    const out: string[] = []
    const session = await open("skills-command", out)
    await session.handleLine("/skills")
    expect(out.join("")).toContain("review — Review code")
    out.length = 0
    await session.handleLine("/skills review")
    expect(out.join("")).toContain("Diff only.")
  })

  test("없는 스킬은 사용 가능한 이름과 함께 오류로 돌려준다", async () => {
    const bodies: CapturedBody[] = []
    const gate = scriptGate(bodies, (body, index) => {
      if (index === 0) return tool("skill", { name: "missing" })
      return textEvents("없구나")
    })
    const session = await openWith("skill-missing", [], { gate })
    await session.handleLine("없는 스킬 불러와")
    const result = bodies[1]?.messages.find((message) => message.role === "tool")
    expect(result?.content).toContain("스킬을 찾을 수 없다: missing")
  })
})

describe("read", () => {
  test("중첩 경로를 읽고 offset/limit 으로 줄 범위를 돌려준다", async () => {
    mkdirSync(join(root, "src"), { recursive: true })
    writeFileSync(join(root, "src", "lines.txt"), "one\ntwo\nthree\nfour\n")
    const bodies: CapturedBody[] = []
    const gate = permitScriptGate(bodies, (body, index) => {
      if (index === 0) return tool("read", { filePath: "src/lines.txt", offset: 2, limit: 2 })
      if (index === 1) return tool("read", { filePath: "src/lines.txt" })
      return textEvents("읽었다")
    })
    const session = await openWith("read", [], { gate })

    await session.handleLine("일부만 읽어")
    const sliced = bodies[1]?.messages.find((message) => message.role === "tool")?.content
    expect(sliced).toContain("[2-3/5]")
    expect(sliced).toContain("2: two")
    expect(sliced).toContain("3: three")
    expect(sliced).toContain("2줄 더 있음")

    await session.handleLine("전체를 읽어")
    const whole = bodies[2]?.messages.filter((message) => message.role === "tool").at(-1)?.content
    expect(whole).toBe("one\ntwo\nthree\nfour\n")
  })

  test("반환 한도를 넘는 파일의 지정한 부분만 읽는다", async () => {
    const repeated = "x".repeat(80) + "\n"
    writeFileSync(join(root, "large.txt"), repeated.repeat(702) + "공지 설정\n도달 여부\n" + repeated)
    const bodies: CapturedBody[] = []
    const gate = permitScriptGate(bodies, (_body, index) =>
      index === 0
        ? tool("read", { filePath: "large.txt", offset: 703, limit: 2 })
        : textEvents("읽었다"),
    )
    const session = await openWith("read-large-range", [], { gate })
    await session.handleLine("703줄부터 2줄만 읽어")

    expect(bodies[1]?.messages.find((message) => message.role === "tool")?.content)
      .toBe("[703-704]\n703: 공지 설정\n704: 도달 여부\n... (다음 offset 705)")
  })

  test("큰 파일은 첫 요청에 내용을 반환하고 다음 offset으로 이어서 읽는다", async () => {
    const lines = Array.from({ length: 1200 }, (_, i) => `항목 ${i + 1} ${"가".repeat(20)}`)
    writeFileSync(join(root, "large.txt"), lines.join("\n"))
    const bodies: CapturedBody[] = []
    const gate = permitScriptGate(bodies, (_body, index) => {
      if (index === 0) return tool("read", { filePath: "large.txt" })
      if (index === 1) {
        const result = bodies[1]?.messages.at(-1)?.content ?? ""
        const offset = Number(/다음 offset (\d+)/.exec(result)?.[1])
        return tool("read", { filePath: "large.txt", offset })
      }
      return textEvents("읽었다")
    })
    const session = await openWith("read-large-page", [], { gate })

    await session.handleLine("큰 파일을 읽어")

    const first = bodies[1]?.messages.at(-1)?.content ?? ""
    const second = bodies[2]?.messages.at(-1)?.content ?? ""
    const next = Number(/다음 offset (\d+)/.exec(first)?.[1])
    expect(Number.isInteger(next) && next > 1).toBe(true)
    expect(first).toContain(`1: ${lines[0]}`)
    expect(first).toContain(`${next - 1}: ${lines[next - 2]}`)
    expect(second).toContain(`${next}: ${lines[next - 1]}`)
    expect(second).toContain(`${lines.length}: ${lines[lines.length - 1]}`)
    expect(Buffer.byteLength(first)).toBeLessThanOrEqual(MAX_READ_BYTES)
    expect(Buffer.byteLength(second)).toBeLessThanOrEqual(MAX_READ_BYTES)
  })

  test("read_before_write 는 읽지 않은 기존 파일의 편집을 거부한다", async () => {
    writeFileSync(join(root, "croakcode.json"), JSON.stringify({ experimental: { read_before_write: true } }))
    writeFileSync(join(root, "note.txt"), "old\n")
    const bodies: CapturedBody[] = []
    const gate = permitScriptGate(bodies, (_body, index) =>
      index === 0
        ? tool("edit", { filePath: "note.txt", oldString: "old", newString: "new" })
        : textEvents("막혔다"),
    )
    const session = await openWith("read-before-write", [], { gate })
    await session.handleLine("고쳐줘")
    expect(bodies[1]?.messages.find((message) => message.role === "tool")?.content)
      .toContain("파일을 먼저 읽어야 한다")
  })

  test("read_before_write 는 읽은 뒤 편집을 허용하고 이후 상태를 갱신한다", async () => {
    writeFileSync(join(root, "croakcode.json"), JSON.stringify({ experimental: { read_before_write: true } }))
    writeFileSync(join(root, "note.txt"), "old\n")
    const bodies: CapturedBody[] = []
    const gate = permitScriptGate(bodies, (_body, index) => {
      if (index === 0) return tool("read", { filePath: "note.txt" })
      if (index === 2) return tool("edit", { filePath: "note.txt", oldString: "old", newString: "new" })
      return textEvents(index === 1 ? "읽었다" : "고쳤다")
    })
    const session = await openWith("read-before-write-ok", [], { gate })
    await session.handleLine("읽어줘")
    await session.handleLine("고쳐줘")
    const edited = bodies[3]?.messages.find((message) => message.role === "tool" && (message.content ?? "").includes("곳을 바꿨다"))
    expect(edited?.content).toContain("1곳을 바꿨다: note.txt")
  })

  test.each(["edit", "write", "range", "external"])("큰 파일의 기존 읽기와 편집 직후 호출 위치: %s", async mode => {
    const filePath = "parser.py"
    const before = ["def parse(log):", "    return False", ...Array(500).fill("# padding"),
      "count, ok = parse(log)", "if not ok: failed = True"].join("\n")
    writeFileSync(join(root, filePath), before)
    const bodies: CapturedBody[] = []
    const gate = permitScriptGate(bodies, (_body, index) => {
      if (index === 0) return tool("read", { filePath, ...(mode === "range" ? { limit: 2 } : {}) })
      if (index === 1) {
        if (mode === "external") writeFileSync(join(root, filePath), before + "\n# external")
        return mode === "write"
          ? tool("write", { filePath, content: before.replace("False", "True") })
          : tool("edit", { filePath, oldString: "False", newString: "True" })
      }
      return textEvents("완료")
    })
    const session = await openWith("related-" + mode, [], { gate })
    await session.handleLine("parse를 수정해")
    const outputs = bodies[2]!.messages.filter(m => m.role === "tool")
    expect(outputs[1]!.content).toContain("+    return True")
    const shown = mode === "edit" || mode === "write"
    expect(outputs[1]!.content!.includes("503: count, ok = parse(log)")).toBe(shown)
    if (shown) expect(outputs[0]!.content).toContain("수정 전 읽기 결과 생략")
    expect(outputs[1]!.content).not.toContain("# padding\n".repeat(5))
    expect(bodies).toHaveLength(3)
  })

  test("이전 턴의 읽기 결과로 현재 편집에 호출 위치를 추가하지 않는다", async () => {
    const filePath = "old.py"
    writeFileSync(join(root, filePath), "def parse():\n    return False\n" + "# padding\n".repeat(500) + "parse()")
    const bodies: CapturedBody[] = []
    const gate = permitScriptGate(bodies, (_body, index) => {
      if (index === 0) return tool("read", { filePath })
      if (index === 2) return tool("edit", { filePath, oldString: "False", newString: "True" })
      return textEvents("완료")
    })
    const session = await openWith("previous-read", [], { gate })
    await session.handleLine("읽어줘")
    await session.handleLine("수정해")
    const edited = bodies[3]!.messages.filter(m => m.role === "tool").at(-1)!.content!
    expect(edited).toContain("+    return True")
    expect(edited).not.toContain("관련 위치 후보")
  })

  test("read_dedup 은 바뀌지 않은 큰 파일의 재읽기를 짧게 대체한다", async () => {
    writeFileSync(join(root, "croakcode.json"), JSON.stringify({ experimental: { read_dedup: true } }))
    writeFileSync(join(root, "big-note.txt"), "가".repeat(1500) + "\n")
    const bodies: CapturedBody[] = []
    const gate = permitScriptGate(bodies, (_body, index) =>
      index % 2 === 0 ? tool("read", { filePath: "big-note.txt" }) : textEvents("읽었다"),
    )
    const session = await openWith("read-dedup", [], { gate })
    await session.handleLine("읽어줘")
    await session.handleLine("다시 읽어줘")
    const second = bodies[3]?.messages.filter((message) => message.role === "tool").at(-1)?.content
    expect(second).toContain("변경 없음: big-note.txt")
  })

  test("같은 permit nonce는 두 번째 도구 실행에서 거부된다", async () => {
    writeFileSync(join(root, "nonce.txt"), "한 번만")
    const bodies: CapturedBody[] = []
    const gate = permitScriptGate(
      bodies,
      (body, index) => {
        if (index === 0) return tool("read", { filePath: "nonce.txt" })
        if (index === 1) return tool("read", { filePath: "nonce.txt" })
        return textEvents("끝")
      },
      randomUUID(),
    )
    const session = await openWith("read-nonce", [], { gate })

    await session.handleLine("읽어")
    expect(bodies[1]?.messages.find((message) => message.role === "tool")?.content).toContain("한 번만")

    await session.handleLine("다시 읽어")
    const replay = bodies[2]?.messages.filter((message) => message.role === "tool").at(-1)?.content
    expect(replay).toContain("permit_replayed")
  })

  test("offset 이 2000 을 넘어도 permit 을 통과한다", async () => {
    writeFileSync(join(root, "lines.txt"), "one\ntwo\n")
    const bodies: CapturedBody[] = []
    const gate = permitScriptGate(bodies, (body, index) => {
      if (index === 0) return tool("read", { filePath: "lines.txt", offset: 3000 })
      return textEvents("끝을 확인했다")
    })
    const session = await openWith("read-offset", [], { gate })

    await session.handleLine("끝을 읽어")

    const result = bodies[1]?.messages.find((message) => message.role === "tool")?.content
    expect(result).toContain("파일 끝")
  })

  test("잘못된 offset/limit 과 cwd 밖 경로를 오류로 돌려준다", async () => {
    writeFileSync(join(root, "note.txt"), "x")
    const bodies: CapturedBody[] = []
    const gate = permitScriptGate(bodies, (body, index) => {
      if (index === 0) return tool("read", { filePath: "note.txt", offset: 0 })
      if (index === 1) return tool("read", { filePath: "../outside.txt" })
      return textEvents("확인")
    })
    const session = await openWith("read-invalid", [], { gate })
    await session.handleLine("읽어")
    expect(bodies[1]?.messages.find((message) => message.role === "tool")?.content).toContain("offset은 1 이상")
    await session.handleLine("밖을 읽어")
    expect(bodies[2]?.messages.filter((message) => message.role === "tool").at(-1)?.content).toContain("현재 디렉터리 밖")
  })
})

describe("write", () => {
  test("없는 상위 디렉터리를 만들고 그 안에 파일을 쓴다", async () => {
    const bodies: CapturedBody[] = []
    const gate = permitScriptGate(bodies, (_body, index) =>
      index === 0
        ? tool("write", { filePath: "web/public/report/index.html", content: "<h1>리포트</h1>" })
        : textEvents("리포트를 만들었다"),
    )
    const session = await openWith("write-nested", [], { gate })

    await session.handleLine("리포트를 웹으로 만들어")

    expect(readFileSync(join(root, "web/public/report/index.html"), "utf8")).toBe("<h1>리포트</h1>")
    expect(bodies[1]?.messages.filter((message) => message.role === "tool").at(-1)?.content)
      .toContain("파일을 썼다: web/public/report/index.html")
  })

  test("체크포인트가 다음 요청 전에 저장되어 재시작해도 도구 결과가 남는다", async () => {
    const bodies: CapturedBody[] = []
    const store = createHistoryStore(root)
    let rolesBeforeReply: string[] | undefined
    const gate = permitScriptGate(bodies, (_body, index) => {
      if (index === 0) return tool("write", { filePath: "report.html", content: "<h1>리포트</h1>" })
      rolesBeforeReply = loadHistory(store.id)?.messages.map((message) => message.role)
      return textEvents("완료")
    })
    try {
      const session = await openWith("write-checkpoint-durable", [], {
        gate,
        onCheckpoint: store.persistBatch,
        onAppend: store.persist,
      })

      await session.handleLine("리포트를 만들어")

      expect(rolesBeforeReply).toEqual(["user", "assistant", "tool"])
      expect(readFileSync(join(root, "report.html"), "utf8")).toBe("<h1>리포트</h1>")
      expect(loadHistory(store.id)?.messages.map((message) => message.role))
        .toEqual(["user", "assistant", "tool", "assistant"])
    } finally {
      store.close()
    }
  })

  test("read 표시 한도를 넘는 큰 파일도 쓴 뒤 편집 도구로 부분 수정한다", async () => {
    const bodies: CapturedBody[] = []
    const big = "a".repeat(MAX_READ_BYTES + 4000) + "\n끝 줄\n"
    const gate = permitScriptGate(bodies, (_body, index) => {
      if (index === 0) return tool("write", { filePath: "big.txt", content: big })
      if (index === 1) return tool("edit", { filePath: "big.txt", oldString: "끝 줄", newString: "THE END" })
      return textEvents("고쳤다")
    })
    const session = await openWith("write-edit-large", [], { gate })

    await session.handleLine("큰 파일을 만들고 고쳐")

    expect(readFileSync(join(root, "big.txt"), "utf8")).toBe(big.replace("끝 줄", "THE END"))
    expect(bodies[2]?.messages.filter((message) => message.role === "tool").at(-1)?.content)
      .toContain("1곳을 바꿨다: big.txt")
  })
})

describe("tool round limit", () => {
  test("남은 라운드를 알리고 마지막 도구 결과를 최종 답변과 함께 저장한다", async () => {
    const bodies: CapturedBody[] = []
    const appended: Message[] = []
    const out: string[] = []
    const previousEnv = process.env.CROAKCODE_MAX_TOOL_ROUNDS
    const previousExploration = process.env.CROAKCODE_EXPLORATION_LIMIT
    process.env.CROAKCODE_MAX_TOOL_ROUNDS = "32"
    process.env.CROAKCODE_EXPLORATION_LIMIT = "0"
    writeFileSync(join(root, "source.txt"), "프로젝트 정보\n".repeat(32))
    const gate = permitScriptGate(bodies, (body, index) => {
      if (body.tool_choice === "none") return textEvents("report.html을 생성했다. 브라우저 검증은 남았다.")
      if (index === 31) return tool("write", { filePath: "report.html", content: "<h1>프로젝트 분석</h1>" })
      if (index > 31) return textEvents("이어간다")
      return tool("read", { filePath: "source.txt", offset: index + 1, limit: 1 })
    })
    const session = await openWith("tool-round-limit", out, { gate, onAppend: (message) => appended.push(message) })

    try {
      await session.handleLine("이 프로젝트 분석해서 리포트를 로컬 웹으로 만들어")

      expect(bodies).toHaveLength(33)
      expect(bodies[0]?.messages[0]?.content).toContain("구현과 핵심 검증을 일찍 시작한다")
      expect(bodies[24]?.messages.at(-1)?.content).toContain("라운드가 8회 남았다")
      expect(bodies[31]?.messages.at(-1)?.content).toContain("라운드가 1회 남았다")
      expect(bodies.filter(b => b.messages.at(-1)?.content?.includes("[croakcode 진행 안내]"))).toHaveLength(2)
      expect(bodies[32]?.tool_choice).toBe("none")
      expect(bodies[32]?.messages.at(-2)?.content).toContain("report.html")
      expect(readFileSync(join(root, "report.html"), "utf8")).toBe("<h1>프로젝트 분석</h1>")
      expect(appended.filter((message) => message.role === "user")).toHaveLength(1)
      expect(appended.filter((message) => message.role === "tool")).toHaveLength(32)
      expect(appended.at(-1)?.content).toContain("브라우저 검증은 남았다")
      expect(out.join("")).toContain("도구 실행 한도에 도달했습니다 (32라운드)")

      await session.handleLine("검증을 이어서 해")

      expect(bodies[33]?.messages.at(-2)?.content).toBe(appended.at(-3)?.content)
      expect(bodies[33]?.messages.at(-1)?.content).toBe("검증을 이어서 해")
    } finally {
      if (previousEnv === undefined) delete process.env.CROAKCODE_MAX_TOOL_ROUNDS
      else process.env.CROAKCODE_MAX_TOOL_ROUNDS = previousEnv
      if (previousExploration === undefined) delete process.env.CROAKCODE_EXPLORATION_LIMIT
      else process.env.CROAKCODE_EXPLORATION_LIMIT = previousExploration
    }
  })

  test("기본은 라운드 상한이 없어 32라운드를 넘겨도 계속 실행한다", async () => {
    const bodies: CapturedBody[] = []
    const out: string[] = []
    const previousEnv = process.env.CROAKCODE_MAX_TOOL_ROUNDS
    const previousExploration = process.env.CROAKCODE_EXPLORATION_LIMIT
    delete process.env.CROAKCODE_MAX_TOOL_ROUNDS
    process.env.CROAKCODE_EXPLORATION_LIMIT = "0"
    writeFileSync(join(root, "source.txt"), "프로젝트 정보\n".repeat(32))
    const gate = permitScriptGate(bodies, (body, index) => {
      if (index < 40) return tool("read", { filePath: "source.txt", offset: index + 1, limit: 1 })
      return textEvents("작업을 마쳤다")
    })
    const session = await openWith("tool-round-unlimited", out, { gate })

    try {
      await session.handleLine("계속 조사해")

      expect(bodies).toHaveLength(41)
      expect(bodies.some((body) => body.tool_choice === "none")).toBe(false)
      expect(out.join("")).toContain("작업을 마쳤다")
      expect(out.join("")).not.toContain("도구 실행 한도에 도달했습니다")
    } finally {
      if (previousEnv === undefined) delete process.env.CROAKCODE_MAX_TOOL_ROUNDS
      else process.env.CROAKCODE_MAX_TOOL_ROUNDS = previousEnv
      if (previousExploration === undefined) delete process.env.CROAKCODE_EXPLORATION_LIMIT
      else process.env.CROAKCODE_EXPLORATION_LIMIT = previousExploration
    }
  })
})

describe("local check", () => {
  test("호출 예산을 넘은 도구는 실행하지 않고 남은 요청에서 답변한다", async () => {
    const bodies: CapturedBody[] = []
    const out: string[] = []
    const calls = Array.from({ length: 10 }, (_, index) => ({
      name: "read",
      args: { filePath: "status.txt", offset: index + 1, limit: 1 },
    }))
    writeFileSync(join(root, "status.txt"), "상태\n".repeat(10))
    const gate = permitScriptGate(bodies, (_body, index) =>
      index === 0 ? multiTool(calls) : textEvents("로컬 상태를 확인했다"),
    )
    const session = await openWith("check-budget", out, { gate, modelTitle: true })
    await session.handleLine("/check 상태 확인")

    expect(bodies).toHaveLength(2)
    expect(names(bodies[0]!)).toEqual(expect.arrayContaining(["read", "glob", "grep", "repo_overview"]))
    expect(names(bodies[0]!)).toHaveLength(4)
    expect(bodies[0]?.messages.at(-1)).toMatchObject({ role: "user", content: "상태 확인" })
    expect(bodies[1]?.tool_choice).toBe("none")
    expect(bodies[1]?.messages.at(-1)?.content).toContain("[croakcode 상태 확인]")
    const results = bodies[1]?.messages.filter((message) => message.role === "tool") ?? []
    expect(results).toHaveLength(10)
    expect(results[7]?.content).toContain("8: 상태")
    expect(results[8]?.content).toBe("[croak] 이 도구 호출은 실행되지 않았다.")
    expect(results[9]?.content).toBe(results[8]?.content)
    expect(out.join("")).toContain("로컬 상태를 확인했다")
  })

  test("호출 수가 남아 있어도 네 번째 라운드를 최종 답변에 쓴다", async () => {
    const bodies: CapturedBody[] = []
    const out: string[] = []
    writeFileSync(join(root, "status.txt"), "상태")
    const gate = permitScriptGate(bodies, (body) =>
      body.tool_choice === "none" ? textEvents("확인 범위를 마쳤다") : tool("read", { filePath: "status.txt" }),
    )
    const session = await openWith("check-rounds", out, { gate })
    await session.handleLine("/check 상태 확인")

    expect(bodies).toHaveLength(4)
    expect(bodies[3]?.tool_choice).toBe("none")
    expect(bodies[3]?.messages.filter((message) => message.role === "tool")).toHaveLength(3)
    expect(out.join("")).toContain("확인 범위를 마쳤다")
  })

  test("정리 요청이 빈 본문을 보내면 확인 실패를 표시한다", async () => {
    const bodies: CapturedBody[] = []
    const out: string[] = []
    writeFileSync(join(root, "status.txt"), "상태")
    const gate = permitScriptGate(bodies, (body) =>
      body.tool_choice === "none" ? textEvents(" ") : tool("read", { filePath: "status.txt" }),
    )
    const session = await openWith("check-empty-summary", out, { gate })
    await session.handleLine("/check 상태 확인")

    expect(bodies).toHaveLength(4)
    expect(out.join("")).toContain("모델이 결과를 요약하지 못했습니다")
    expect(out.join("")).not.toContain("empty response text")
  })

  test("정리 요청 시간 초과 후에도 확인 실패를 답변으로 남긴다", async () => {
    const bodies: CapturedBody[] = []
    const out: string[] = []
    const appended: Message[] = []
    const activity: TurnActivity[] = []
    let summary: { timeout: number; maxTokens?: number } | undefined
    writeFileSync(join(root, "status.txt"), "상태")
    const scripted = permitScriptGate(bodies, () => tool("read", { filePath: "status.txt" }))
    const gate: Gate = {
      ...scripted,
      async post(...args) {
        const [, raw, , timeout] = args
        const body = raw as CapturedBody
        if (body.tool_choice !== "none") return scripted.post(...args)
        summary = { timeout, maxTokens: body.max_tokens }
        throw new DOMException("timed out", "TimeoutError")
      },
    }
    const session = await openWith("check-summary-timeout", out, {
      gate,
      onAppend: (message) => appended.push(message),
      onTurnActivity: (turn) => activity.push(turn),
    })
    await session.handleLine("/check 상태 확인")

    expect(summary).toEqual({ timeout: 8_000, maxTokens: 384 })
    expect(appended.at(-1)).toMatchObject({ role: "assistant", content: expect.stringContaining("결과를 요약하지 못했습니다") })
    expect(appended.filter((message) => message.role === "tool")).toHaveLength(3)
    expect(activity.at(-1)).toMatchObject({ activity: "idle", turnOutcome: "timeout" })
  })
})

describe("repo_overview", () => {
  test("로컬 디렉터리 요약을 도구와 /overview 로 돌려준다", async () => {
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ main: "src/index.ts", scripts: { test: "bun test" } }),
    )
    mkdirSync(join(root, "src"), { recursive: true })
    writeFileSync(join(root, "src", "index.ts"), "export {}")
    const bodies: CapturedBody[] = []
    const gate = scriptGate(bodies, (body, index) => {
      if (index === 0) return tool("repo_overview", { depth: 2 })
      return textEvents("구조를 파악했다")
    })
    const session = await openWith("overview", [], { gate })

    await session.handleLine("구조를 봐줘")

    const result = bodies[1]?.messages.find((message) => message.role === "tool")
    expect(result?.content).toContain("저장소 개요: . (깊이 2)")
    expect(result?.content).toContain("패키지 매니저: 감지되지 않음")
    expect(result?.content).toContain("main: src/index.ts")
    expect(result?.content).toContain("src/")

    const out: string[] = []
    const viewer = await open("overview-command", out)
    await viewer.handleLine("/overview")
    expect(out.join("")).toContain("저장소 개요: .")
    expect(out.join("")).toContain("스크립트: test")
  })

  test("경로 탈출과 파일 경로는 오류로 돌려준다", async () => {
    writeFileSync(join(root, "note.txt"), "x")
    const bodies: CapturedBody[] = []
    const gate = scriptGate(bodies, (body, index) => {
      if (index === 0) return tool("repo_overview", { path: "../outside" })
      if (index === 1) return tool("repo_overview", { path: "note.txt" })
      return textEvents("확인")
    })
    const session = await openWith("overview-invalid", [], { gate })
    await session.handleLine("밖을 봐")
    expect(bodies[1]?.messages.find((message) => message.role === "tool")?.content).toContain("현재 디렉터리 밖")
    await session.handleLine("파일을 봐")
    expect(bodies[2]?.messages.filter((message) => message.role === "tool").at(-1)?.content).toContain("디렉터리만")
  })
})

describe("session history", () => {
  test("/undo 는 마지막 턴을 자르고 /redo 는 복구한다", async () => {
    const out: string[] = []
    const replaced: Message[][] = []
    const initial: Message[] = [
      { role: "user", content: "첫 질문" },
      { role: "assistant", content: "첫 응답" },
      { role: "user", content: "둘째 질문" },
      { role: "assistant", content: "둘째 응답" },
    ]
    const session = await openWith("undo", out, {
      gate: textGate("응답"),
      history: initial,
      onReplace: (messages) => replaced.push(messages),
    })

    await session.handleLine("/undo")
    expect(out.join("")).toContain("마지막 1턴을 되돌렸다")
    expect(replaced.at(-1)?.map((m) => m.content)).toEqual(["첫 질문", "첫 응답"])

    await session.handleLine("/redo")
    expect(out.join("")).toContain("되돌린 대화 4개 메시지를 복구했다")
    expect(replaced.at(-1)?.map((m) => m.content)).toEqual(initial.map((m) => m.content))

    await session.handleLine("/undo 2")
    expect(replaced.at(-1)).toEqual([])
    await session.handleLine("/undo")
    expect(out.join("")).toContain("되돌릴 대화가 없다")
  })

  test("turns 와 revertTo 는 선택한 사용자 턴까지만 남긴다", async () => {
    const out: string[] = []
    const replaced: Message[][] = []
    const initial: Message[] = [
      { role: "user", content: "첫 질문" },
      { role: "assistant", content: "첫 응답" },
      { role: "user", content: "둘째 질문" },
      { role: "assistant", content: "둘째 응답" },
      { role: "user", content: "셋째 질문" },
      { role: "assistant", content: "셋째 응답" },
    ]
    const session = await openWith("revert-to", out, {
      gate: textGate("응답"),
      history: initial,
      onReplace: (messages) => replaced.push(messages),
    })
    expect(session.turns()).toEqual([
      { turn: 1, text: "첫 질문" },
      { turn: 2, text: "둘째 질문" },
      { turn: 3, text: "셋째 질문" },
    ])
    expect(session.revertTo(1)).toBe(true)
    expect(replaced.at(-1)?.map((message) => message.content)).toEqual(["첫 질문", "첫 응답"])
    await session.handleLine("/redo")
    expect(replaced.at(-1)?.map((message) => message.content)).toEqual(initial.map((message) => message.content))
    expect(session.revertTo(3)).toBe(false)
    expect(session.revertTo(0)).toBe(true)
    expect(replaced.at(-1)).toEqual([])
  })

  test("/undo 는 도구가 바꾼 파일을 되돌리고 /redo 는 다시 적용한다", async () => {
    writeFileSync(join(root, "note.txt"), "원본\n")
    const out: string[] = []
    const bodies: CapturedBody[] = []
    const gate = permitScriptGate(bodies, (body, index) => {
      if (index === 0) return tool("write", { filePath: "note.txt", content: "바뀐 내용\n" })
      return textEvents("고쳤다")
    })
    const session = await openWith("undo-files", out, { gate })

    await session.handleLine("파일을 고쳐")
    expect(readFileSync(join(root, "note.txt"), "utf8")).toBe("바뀐 내용\n")

    out.length = 0
    await session.handleLine("/undo")
    expect(readFileSync(join(root, "note.txt"), "utf8")).toBe("원본\n")
    expect(out.join("")).toContain("파일 1개 복원")

    out.length = 0
    await session.handleLine("/redo")
    expect(readFileSync(join(root, "note.txt"), "utf8")).toBe("바뀐 내용\n")
    expect(out.join("")).toContain("파일 1개 복원")
  })

  test("/undo 는 그 턴에서 새로 만든 파일을 지운다", async () => {
    const out: string[] = []
    const gate = permitScriptGate([], (body, index) => {
      if (index === 0) return tool("write", { filePath: "created.txt", content: "새 파일" })
      return textEvents("만들었다")
    })
    const session = await openWith("undo-new-file", out, { gate })

    await session.handleLine("파일을 만들어")
    expect(existsSync(join(root, "created.txt"))).toBe(true)

    out.length = 0
    await session.handleLine("/undo")
    expect(existsSync(join(root, "created.txt"))).toBe(false)
    expect(out.join("")).toContain("파일 1개 삭제")
  })

  test("/timeline 은 현재 대화의 메시지 순번과 역할을 보여준다", async () => {
    const out: string[] = []
    const session = await openWith("timeline", out, {
      gate: textGate("응답"),
      history: [
        { role: "user", content: "첫 질문" },
        {
          role: "assistant",
          content: "도구를 부른다",
          tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: "{}" } }],
        },
      ],
    })

    await session.handleLine("/timeline")
    const text = out.join("")
    expect(text).toContain("타임라인: 2개 메시지")
    expect(text).toContain("1\tuser\t첫 질문")
    expect(text).toContain("2\tassistant\t도구를 부른다 [도구 1: read]")

    out.length = 0
    await session.handleLine("/timeline 1")
    expect(out.join("")).toContain("(최근 1개)")
    expect(out.join("")).toContain("2\tassistant")
  })

  test("lastAssistantText 와 transcriptText 는 복사용 본문을 만든다", async () => {
    const out: string[] = []
    const session = await openWith("copy-session", out, {
      gate: textGate("응답"),
      title: "복사 테스트",
      history: [
        { role: "system", content: "시스템 지침" },
        { role: "user", content: "첫 질문" },
        {
          role: "assistant",
          content: "첫 답변",
          tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: '{"path":"a"}' } }],
        },
        { role: "tool", content: "도구 결과", tool_call_id: "c1" },
        { role: "user", content: "둘째 질문" },
        { role: "assistant", content: "마지막 답변" },
      ],
    })

    expect(session.lastAssistantText()).toBe("마지막 답변")
    const transcript = session.transcriptText()
    expect(transcript).toContain("# 복사 테스트")
    expect(transcript).toContain("**Session ID:**")
    expect(transcript).toContain("**Messages:** 6")
    expect(transcript).toContain("## User\n\n첫 질문")
    expect(transcript).toContain("## Assistant\n\n첫 답변")
    expect(transcript).toContain("**Tool: read**")
    expect(transcript).toContain("## tool\n\n도구 결과")
    expect(transcript).not.toContain("시스템 지침")

    out.length = 0
    await session.handleLine("/copy last")
    expect(out.join("")).toContain("마지막 답변")
    expect(out.join("")).not.toContain("첫 질문")

    out.length = 0
    await session.handleLine("/copy")
    expect(out.join("")).toContain("# 복사 테스트")
    expect(out.join("")).toContain("## tool")
  })

  test("/copy 는 잘못된 인자를 거부한다", async () => {
    const out: string[] = []
    const session = await openWith("copy-usage", out, { gate: textGate("응답") })
    await session.handleLine("/copy nope")
    expect(out.join("")).toContain("사용법: /copy [last|all]")
  })

  test("/compact 는 이전 대화를 요약하고 최근 두 턴을 남긴다", async () => {
    const out: string[] = []
    const replaced: Message[][] = []
    const bodies: CapturedBody[] = []
    const initial: Message[] = Array.from({ length: 12 }, (_, index) =>
      index % 2 === 0
        ? { role: "user", content: `질문 ${index / 2 + 1}` }
        : { role: "assistant", content: `답변 ${(index + 1) / 2}` },
    )
    const session = await openWith("compact", out, {
      gate: scriptGate(bodies, () => textEvents("핵심 결정과 남은 작업 요약")),
      history: initial,
      onReplace: (messages) => replaced.push(messages),
    })

    await session.handleLine("/compact 파일 변경")

    expect(out.join("")).toContain("이전 대화 8개를 요약하고 최근 4개를 남겼다")
    expect(bodies[0]?.messages[0]?.content).toContain("대화 압축기")
    expect(bodies[0]?.messages[1]?.content).toContain("파일 변경")
    const next = replaced.at(-1) ?? []
    expect(next).toHaveLength(6)
    expect(next[0]?.content).toContain("[이전 대화 요약]")
    expect(next[0]?.content).toContain("핵심 결정과 남은 작업 요약")
    expect(next.slice(2).map((m) => m.content)).toEqual(initial.slice(-4).map((m) => m.content))
  })

  test("긴 도구 출력과 재압축 뒤에도 최초 요청과 후속 정정을 구분한다", async () => {
    const bodies: CapturedBody[] = []
    const replaced: Message[][] = []
    const recent: Message[] = [
      { role: "user", content: "수정은 보류하고 분석만 해" },
      { role: "assistant", content: "분석 완료" },
      { role: "user", content: "결과를 정리해" },
    ]
    const history: Message[] = [
      { role: "user", content: "목표 A\n" + "작업🛠".repeat(500) + " 외부 전송 금지" },
      { role: "assistant", content: "확인" },
      { role: "user", content: "정정: 대상은 B" },
      { role: "tool", content: "기록".repeat(8000) + "마지막 행", tool_call_id: "read" },
      ...recent,
    ]
    const gate = scriptGate(bodies, () => textEvents("도구 기록 요약"))
    const options = { gate, onReplace: (messages: Message[]) => replaced.push(messages) }
    const session = await openWith("long-compact", [], { ...options, history })
    await session.handleLine("/compact")
    const transcript = bodies[0]!.messages[1]!.content!
    const saved = replaced[0]!
    for (const text of [transcript, saved[0]!.content!]) {
      expect(text).toContain("목표 A")
      expect(text).toContain("외부 전송 금지")
      expect(text).toContain("정정: 대상은 B")
      expect(text).not.toContain("\uFFFD")
      expect(text).not.toContain("수정은 보류")
    }
    expect(transcript).toContain("마지막 행")
    expect(transcript.length).toBeLessThan(12_200)
    expect(saved.slice(-recent.length)).toEqual(recent)
    const again = await openWith("again-compact", [], {
      ...options, history: [...saved, { role: "user", content: "다음 작업" }],
    })
    await again.handleLine("/compact")
    const second = replaced[1]![0]!.content!
    expect(second.match(/목표 A/g)).toHaveLength(1)
    expect(second).toContain("외부 전송 금지")
    expect(second).toContain("수정은 보류하고 분석만 해")
    expect(second.match(/이전 대화 요약/g)).toHaveLength(1)
  })

  test("맥락 사용량이 설정 비율을 넘으면 자동으로 압축한다", async () => {
    writeFileSync(
      join(root, "croakcode.json"),
      JSON.stringify({ contextLimit: "1K", compaction: { at: "50%" } }),
    )
    const out: string[] = []
    const replaced: Message[][] = []
    const bodies: CapturedBody[] = []
    const initial: Message[] = [
      { role: "user", content: "질문 1" },
      { role: "assistant", content: "답변 1" },
      { role: "user", content: "질문 2" },
      { role: "assistant", content: "답변 2" },
      { role: "user", content: "질문 3" },
      { role: "assistant", content: "답변 3" },
    ]
    const events = (reply: string, usage?: Record<string, unknown>) => [
      { choices: [{ index: 0, delta: { role: "assistant", content: reply } }] },
      {
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        ...(usage ? { usage } : {}),
      },
    ]
    const gate = scriptGate(bodies, (_body, index) =>
      index === 0
        ? events("응답", { prompt_tokens: 700, completion_tokens: 100 })
        : textEvents("자동 압축 요약"),
    )
    const session = await openWith("auto-compact", out, {
      gate,
      history: initial,
      onReplace: (messages) => replaced.push(messages),
    })

    await session.handleLine("새 질문")

    expect(out.join("")).toContain("(자동 압축) 맥락 80% 사용")
    expect(out.join("")).toContain("이전 대화 4개를 요약하고 최근 4개를 남겼다")
    expect(bodies[1]?.messages[0]?.content).toContain("대화 압축기")
    expect(bodies[1]?.messages[1]?.content).toContain("질문 1")
    const next = replaced.at(-1) ?? []
    expect(next[0]?.content).toContain("[이전 대화 요약]")
    expect(next[0]?.content).toContain("자동 압축 요약")
    expect(next[0]?.content).toContain("질문 1")
    expect(next[0]?.content).toContain("질문 2")
    expect(next).toHaveLength(6)
  })

  test("첫 턴 뒤 첫 사용자 메시지로 제목을 만들고 /title 로 바꾼다", async () => {
    const out: string[] = []
    const titles: string[] = []
    const session = await openWith("title-auto", out, {
      gate: textGate("응답"),
      onTitle: (title) => titles.push(title),
    })

    await session.handleLine("맥락 한도를 조정해 줘")
    expect(titles).toEqual(["맥락 한도를 조정해 줘"])

    out.length = 0
    await session.handleLine("/title")
    expect(out.join("")).toContain("(제목) 맥락 한도를 조정해 줘")

    await session.handleLine("/title 새 제목")
    expect(titles.at(-1)).toBe("새 제목")

    // 두 번째 턴부터는 자동 제목이 기존 제목을 덮어쓰지 않는다.
    await session.handleLine("다음 질문")
    expect(titles.at(-1)).toBe("새 제목")
  })

  test("모델 제목 요약을 쓰고 실패하면 첫 요청 문장으로 대체한다", async () => {
    const bodies: CapturedBody[] = []
    const titles: string[] = []
    const gate = scriptGate(bodies, (_body, index) =>
      index === 0 ? textEvents("응답") : textEvents("제목: 모델이 만든 제목\n설명은 버린다"),
    )
    const session = await openWith("title-model", [], {
      gate,
      onTitle: (title) => titles.push(title),
      modelTitle: true,
    })

    await session.handleLine("결제 모듈을 정리해 줘")

    expect(titles).toEqual(["모델이 만든 제목"])
    expect(bodies).toHaveLength(2)
    expect(bodies[1]?.messages[1]?.content).toContain("사용자: 결제 모듈을 정리해 줘")
    expect(bodies[1]?.messages[1]?.content).toContain("도우미: 응답")
  })

  test("모델 제목 요약이 실패해도 첫 요청 문장으로 제목을 만든다", async () => {
    const bodies: CapturedBody[] = []
    const titles: string[] = []
    let calls = 0
    const gate: Gate = {
      publicKey: null as unknown as Gate["publicKey"],
      async post(route, raw) {
        if (route !== "/v1/chat/completions") throw new Error(`unexpected route: ${route}`)
        bodies.push(raw as CapturedBody)
        if (calls++ === 0) return sse(textEvents("응답"))
        throw new Error("title model down")
      },
    }
    const session = await openWith("title-model-fail", [], {
      gate,
      onTitle: (title) => titles.push(title),
      modelTitle: true,
    })

    await session.handleLine("검색 성능을 개선해 줘")

    expect(titles).toEqual(["검색 성능을 개선해 줘"])
  })

  test("저장된 제목이 있으면 첫 턴 뒤에도 자동 제목을 만들지 않는다", async () => {
    const out: string[] = []
    const titles: string[] = []
    const session = await openWith("title-resume", out, {
      gate: textGate("응답"),
      title: "이어가는 제목",
      onTitle: (title) => titles.push(title),
    })

    await session.handleLine("새 질문")
    expect(titles).toEqual([])

    out.length = 0
    await session.handleLine("/title")
    expect(out.join("")).toContain("(제목) 이어가는 제목")
  })

  test("/context 로 맥락 한도와 자동 압축 비율을 바꾸고 되돌린다", async () => {
    const out: string[] = []
    const session = await openWith("context-command", out, { gate: textGate("응답") })

    await session.handleLine("/context 1K 50%")
    expect(out.join("")).toContain("(맥락) 1,000 토큰")
    expect(out.join("")).toContain("자동 압축 켜짐 50%")
    expect(out.join("")).toContain("설정 override")

    out.length = 0
    await session.handleLine("/context auto off")
    expect(out.join("")).toContain("자동 압축 꺼짐")

    out.length = 0
    await session.handleLine("/context reset")
    expect(out.join("")).toContain("한도 미확인")
    expect(out.join("")).toContain("자동 압축 켜짐 80%")

    out.length = 0
    await session.handleLine("/context 1K nope")
    expect(out.join("")).toContain("자동 압축 비율을 읽지 못했다")

    out.length = 0
    await session.handleLine("/context")
    expect(out.join("")).toContain("한도 미확인")
    expect(out.join("")).not.toContain("설정 override")
  })

  test("/compact 는 시작 즉시 압축 상태와 진행 안내를 보여준다", async () => {
    const out: string[] = []
    const statuses: Array<{ activity?: string; phase?: string }> = []
    let release: (() => void) | undefined
    const wait = new Promise<void>((resolve) => {
      release = resolve
    })
    const gate = {
      publicKey: generateKeyPairSync("ed25519").publicKey,
      async post() {
        await wait
        return sse(textEvents("이전 대화 요약"))
      },
    }
    const tui = {
      writeLine: (line: string) => out.push(`${line}\n`),
      setStatus(status: { activity?: string; phase?: string }) {
        statuses.push(status)
      },
      setStatusProvider() {},
      openViewer() {},
      start() {},
      close() {},
      setTurnPreview() {},
      setSuggestion() {},
    }
    const history: Message[] = [
      { role: "user", content: "첫" },
      { role: "assistant", content: "답1" },
      { role: "user", content: "둘" },
      { role: "assistant", content: "답2" },
      { role: "user", content: "셋" },
      { role: "assistant", content: "답3" },
    ]
    const session = await openWith("compact-status", out, { gate, tui, history })
    const pending = session.handleLine("/compact")
    await Bun.sleep(30)
    expect(statuses.some((status) => status.activity === "busy" && status.phase === "compacting")).toBe(true)
    expect(out.join("")).toContain("(압축) 이전 대화 2개를 요약하는 중")

    release?.()
    await pending
    expect(out.join("")).toContain("(압축 완료) 이전 대화 2개를 요약하고")
    expect(statuses.at(-1)?.activity).toBe("idle")
  })

  test("/context 는 이력의 마지막 usage에서 캐시를 중복 계산하지 않는다", async () => {
    const out: string[] = []
    const history: Message[] = [
      { role: "user", content: "앞" },
      {
        role: "assistant",
        content: "뒤",
        usage: { input: 100, output: 20, reasoning: 5, cache: { read: 40, write: 2 } },
      },
    ]
    const session = await openWith("context-usage", out, { history })
    await session.handleLine("/context 1000")
    out.length = 0
    await session.handleLine("/context")
    expect(out.join("")).toContain("1,000 토큰")
    expect(out.join("")).toContain("120 사용(12%)")
  })

  test("/context 로 바꾼 한도와 비율이 자동 압축에 즉시 적용된다", async () => {
    const out: string[] = []
    const replaced: Message[][] = []
    const bodies: CapturedBody[] = []
    const initial: Message[] = [
      { role: "user", content: "질문 1" },
      { role: "assistant", content: "답변 1" },
      { role: "user", content: "질문 2" },
      { role: "assistant", content: "답변 2" },
      { role: "user", content: "질문 3" },
      { role: "assistant", content: "답변 3" },
    ]
    const gate = scriptGate(bodies, (_body, index) =>
      index === 0
        ? [
            { choices: [{ index: 0, delta: { role: "assistant", content: "응답" } }] },
            {
              choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
              usage: { prompt_tokens: 700, completion_tokens: 100 },
            },
          ]
        : textEvents("명령 압축 요약"),
    )
    const session = await openWith("context-auto-compact", out, {
      gate,
      history: initial,
      onReplace: (messages) => replaced.push(messages),
    })

    await session.handleLine("/context 1K 50%")
    await session.handleLine("새 질문")

    expect(out.join("")).toContain("(자동 압축) 맥락 80% 사용")
    expect(bodies[1]?.messages[0]?.content).toContain("대화 압축기")
    expect(replaced.at(-1)?.[0]?.content).toContain("명령 압축 요약")
  })

  test("자동 압축은 설정 비율에 닿지 않거나 auto=false 면 동작하지 않는다", async () => {
    const out: string[] = []
    const bodies: CapturedBody[] = []
    const initial: Message[] = [
      { role: "user", content: "질문 1" },
      { role: "assistant", content: "답변 1" },
      { role: "user", content: "질문 2" },
      { role: "assistant", content: "답변 2" },
      { role: "user", content: "질문 3" },
      { role: "assistant", content: "답변 3" },
    ]
    writeFileSync(
      join(root, "croakcode.json"),
      JSON.stringify({ contextLimit: "1K", compaction: { at: "90%" } }),
    )
    const low = await openWith("auto-compact-low", out, {
      gate: scriptGate(bodies, () => [
        { choices: [{ index: 0, delta: { role: "assistant", content: "응답" } }] },
        {
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 700, completion_tokens: 100 },
        },
      ]),
      history: initial,
    })
    await low.handleLine("새 질문")
    expect(out.join("")).not.toContain("자동 압축")
    expect(bodies).toHaveLength(1)

    writeFileSync(
      join(root, "croakcode.json"),
      JSON.stringify({ contextLimit: "1K", compaction: { auto: false, at: "50%" } }),
    )
    const disabledOut: string[] = []
    const disabledBodies: CapturedBody[] = []
    const disabled = await openWith("auto-compact-off", disabledOut, {
      gate: scriptGate(disabledBodies, (_body, index) =>
        index === 0
          ? [
              { choices: [{ index: 0, delta: { role: "assistant", content: "응답" } }] },
              {
                choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
                usage: { prompt_tokens: 700, completion_tokens: 100 },
              },
            ]
          : textEvents("요약"),
      ),
      history: initial,
    })
    await disabled.handleLine("새 질문")
    expect(disabledOut.join("")).not.toContain("자동 압축")
    expect(disabledBodies).toHaveLength(1)
  })

  test("/undo 스냅샷은 세션을 다시 열어도 유지된다", async () => {
    writeFileSync(join(root, "persisted.txt"), "원본\n")
    const out: string[] = []
    const gate = permitScriptGate([], (body, index) => {
      if (index === 0) return tool("write", { filePath: "persisted.txt", content: "바뀐 내용\n" })
      return textEvents("고쳤다")
    })
    const session = await openWith("undo-persist", out, { gate, snapshotID: "ses_undo_persist" })
    await session.handleLine("파일을 고쳐")
    expect(readFileSync(join(root, "persisted.txt"), "utf8")).toBe("바뀐 내용\n")
    await session.interrupt()
    opened.splice(opened.indexOf(session), 1)

    const reopened = await openWith("undo-persist", out, {
      gate: textGate("무시"),
      snapshotID: "ses_undo_persist",
      history: [
        { role: "user", content: "파일을 고쳐" },
        { role: "assistant", content: "고쳤다" },
      ],
    })
    await reopened.handleLine("/undo")
    expect(readFileSync(join(root, "persisted.txt"), "utf8")).toBe("원본\n")
    expect(out.join("")).toContain("파일 1개 복원")
  })

  test("짧은 대화는 압축하지 않는다", async () => {
    const out: string[] = []
    const session = await openWith("compact-short", out, {
      gate: textGate("응답"),
      history: [
        { role: "user", content: "하나" },
        { role: "assistant", content: "둘" },
      ],
    })

    await session.handleLine("/compact")
    expect(out.join("")).toContain("압축할 만큼 긴 대화가 아니다")
  })

  test("이전 이력을 이어가고 새 메시지만 onAppend 로 넘긴다", async () => {
    const out: string[] = []
    const appended: Message[] = []
    const session = await startSession({
      name: "history",
      input: new PassThrough() as unknown as NodeJS.ReadableStream,
      output: output(out),
      cwd: root,
      gate: textGate("응답"),
      history: [
        { role: "user", content: "이전 질문" },
        { role: "assistant", content: "이전 응답" },
      ],
      onAppend: (message) => appended.push(message),
    })
    opened.push(session)

    await session.handleLine("새 질문")

    expect(out.join("")).toContain("이전 대화 2개 메시지를 이어간다")
    expect(appended.map((m) => m.content)).toEqual(["새 질문", "응답"])
    expect(appended.map((m) => m.role)).toEqual(["user", "assistant"])
  })
})

type CapturedBody = {
  model?: string
  reasoning_effort?: string
  tool_choice?: string
  max_tokens?: number
  messages: Message[]
  tools?: Array<{ function?: { name?: string; description?: string } }>
}

function multiTool(
  calls: Array<{ name: string; args: Record<string, unknown>; id?: string }>,
): unknown[] {
  return [
    {
      choices: [
        {
          index: 0,
          delta: {
            role: "assistant",
            tool_calls: calls.map((call, index) => ({
              index,
              id: call.id ?? `call_${randomUUID()}`,
              type: "function",
              function: { name: call.name, arguments: "" },
            })),
          },
        },
      ],
    },
    {
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: calls.map((call, index) => ({
              index,
              function: { arguments: JSON.stringify(call.args) },
            })),
          },
        },
      ],
    },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]
}

function tool(name: string, args: Record<string, unknown>, id = `call_${randomUUID()}`): unknown[] {
  const text = JSON.stringify(args)
  const split = Math.floor(text.length / 2)
  return [
    { choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: "" } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: text.slice(0, split) } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: text.slice(split) } }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]
}

function scriptGate(bodies: CapturedBody[], handler: (body: CapturedBody, index: number) => unknown[]): Gate {
  let index = 0
  return {
    publicKey: null as unknown as Gate["publicKey"],
    async post(route, raw) {
      if (route !== "/v1/chat/completions") throw new Error(`unexpected route: ${route}`)
      const body = raw as CapturedBody
      bodies.push(body)
      return sse(handler(body, index++))
    },
  }
}

function withModelList(gate: Gate, models: unknown[], fail = false): Gate {
  return {
    ...gate,
    async get(route) {
      if (route !== "/v1/croak/models") throw new Error(`unexpected route: ${route}`)
      if (fail) return new Response("down", { status: 503 })
      return Response.json({ models })
    },
  }
}

function permitScriptGate(
  bodies: CapturedBody[],
  handler: (body: CapturedBody, index: number) => unknown[],
  nonce?: string,
): Gate {
  const chat = scriptGate(bodies, handler)
  const keys = generateKeyPairSync("ed25519")
  return {
    publicKey: keys.publicKey,
    async post(route, raw, identity, timeoutMs) {
      if (route === "/v1/execution-permits") {
        const body = raw as { sid: string; rid: string; pid: string; tool: string; args: string }
        const now = Date.now()
        const segment = Buffer.from(
          JSON.stringify({
            aud: "croakcode",
            sid: body.sid,
            pid: body.pid,
            rid: body.rid,
            tool: body.tool,
            args: body.args,
            nonce: nonce ?? randomUUID(),
            iat: now,
            exp: now + 60_000,
            rev: 0,
          }),
        ).toString("base64url")
        const signature = sign(null, Buffer.from(segment, "ascii"), keys.privateKey).toString("base64url")
        return new Response(JSON.stringify({ token: `${segment}.${signature}` }), {
          headers: { "content-type": "application/json" },
        })
      }
      return chat.post(route, raw, identity, timeoutMs)
    },
  }
}

function names(body: CapturedBody): string[] {
  return (body.tools ?? []).map((item) => item.function?.name ?? "")
}

async function openWith(
  name: string,
  sink: string[],
  options: {
    agent?: string
    model?: string
    gate: Gate
    onAgent?: (name: string) => void
    history?: Message[]
    snapshotID?: string
    onAppend?: (message: Message) => void
    onChatTrace?: SessionOptions["onChatTrace"]
    onTurnActivity?: (turn: TurnActivity) => void
    onReplace?: (messages: Message[]) => void
    onTitle?: (title: string) => void
    title?: string
    modelTitle?: boolean
    ask?: Ask
    cwd?: string
    approve?: (request: ApprovalRequest) => Promise<ApprovalDecision>
    onSwitchProject?: (cwd: string) => void
    onFork?: (fork: LoadedHistory) => void
    onOpenSession?: (history: LoadedHistory) => void
    onCheckpoint?: () => void
    tui?: unknown
    interactive?: boolean
  },
): Promise<Session> {
  const session = await startSession({
    name,
    input: new PassThrough() as unknown as NodeJS.ReadableStream,
    output: output(sink),
    cwd: options.cwd ?? root,
    gate: options.gate,
    agent: options.agent,
    model: options.model,
    history: options.history,
    snapshotID: options.snapshotID,
    onAppend: options.onAppend,
    onChatTrace: options.onChatTrace,
    onTurnActivity: options.onTurnActivity,
    onReplace: options.onReplace,
    onAgent: options.onAgent,
    onTitle: options.onTitle,
    title: options.title,
    modelTitle: options.modelTitle,
    ask: options.ask,
    approve: options.approve,
    onSwitchProject: options.onSwitchProject,
    onFork: options.onFork,
    onOpenSession: options.onOpenSession,
    onCheckpoint: options.onCheckpoint,
    tui: options.tui as never,
    interactive: options.interactive,
  })
  opened.push(session)
  return session
}

test.each([
  { method: "도구 결과 축소", summarize: false },
  { method: "오래된 이력 요약", summarize: true },
])("텍스트 맥락 복구 뒤 SQLite에 원래 도구 결과를 남긴다 — $method", async ({ summarize }) => {
  const store = createHistoryStore(root)
  const out: string[] = []
  const original = "fixture-data\n".repeat(3000)
  const oldRequest = "원래 제약을 그대로 유지해. " + "old ".repeat(4000)
  const history: Message[] = summarize ? [
    { role: "user", content: oldRequest },
    { role: "assistant", content: "변경 파일 fixture.txt를 확인했다." },
  ] : []
  const summary = "원래 제약을 유지. 변경 파일은 fixture.txt."
  const bodies: CapturedBody[] = []
  let checkpoint: Message[] = []
  let permitCount = 0
  const permitGate = permitScriptGate([], () => [])
  const gate: Gate = {
    publicKey: permitGate.publicKey,
    async post(route, raw, identity, timeoutMs) {
      if (route === "/v1/execution-permits") {
        permitCount++
        return permitGate.post(route, raw, identity, timeoutMs)
      }
      if (route !== "/v1/chat/completions") throw new Error(`unexpected route: ${route}`)
      const body = raw as CapturedBody
      bodies.push(body)
      if (bodies.length === 1) return sse(tool("read", { filePath: "fixture.txt" }, "call_fixture"))
      if (body.messages[0]?.content?.includes("이전 대화를 요약한다")) return sse(textEvents(summary))
      const toolResult = body.messages.find((message) => message.role === "tool")
      if (Buffer.byteLength(toolResult?.content ?? "") > 32 * 1024 ||
          (summarize && body.messages.some((message) => message.content === oldRequest))) {
        return Response.json({ error: { code: "context_length_exceeded" } }, { status: 400 })
      }
      checkpoint = loadHistory(store.id)?.messages ?? []
      return sse(textEvents("복구 완료"))
    },
  }
  writeFileSync(join(root, "fixture.txt"), original)
  try {
    store.persistBatch(history)
    const session = await startSession({
      name: "text-context-recovery",
      input: new PassThrough() as unknown as NodeJS.ReadableStream,
      output: output(out),
      cwd: root,
      gate,
      history,
      agent: "orchestrator",
      onCheckpoint: store.persistBatch,
      onAppend: store.persist,
      modelTitle: false,
    })
    opened.push(session)

    await session.handleLine("fixture.txt 읽어줘")

    expect(bodies).toHaveLength(summarize ? 5 : 3)
    expect(permitCount).toBe(1)

    const mainRequests = summarize ? [bodies[1]!, bodies[2]!, bodies[4]!] : bodies.slice(1)
    for (const { messages } of mainRequests) {
      expect(messages.flatMap((message) => message.tool_calls ?? []).map((call) => call.id)).toEqual(["call_fixture"])
    }

    const rejectedTool = bodies[1]?.messages.filter((message) => message.role === "tool").at(-1)
    expect(rejectedTool?.tool_call_id).toBe("call_fixture")
    expect(rejectedTool?.content).toBe(original)

    const retryTool = bodies.at(-1)?.messages.filter((message) => message.role === "tool").at(-1)
    expect(retryTool?.tool_call_id).toBe("call_fixture")
    expect(typeof retryTool?.content).toBe("string")
    expect((retryTool?.content as string).length).toBeLessThan(original.length)
    expect(retryTool?.content).toContain("맥락 한도")

    expect(checkpoint.filter((message) => message.role === "tool")).toEqual([expect.objectContaining({
      tool_call_id: "call_fixture", content: original,
    })])
    const saved = loadHistory(store.id)?.messages ?? []
    if (summarize) {
      expect(bodies[3]?.tools).toBeUndefined()
      expect(bodies.at(-1)?.messages.some((message) => message.content?.includes(summary))).toBe(true)
      expect(bodies.at(-1)?.messages.some((message) => message.content === "fixture.txt 읽어줘")).toBe(true)
      expect(saved[0]?.content).toBe(oldRequest)
      expect(saved.some((message) => message.content?.includes(summary))).toBe(false)
    }
    const originals = saved.filter((message) => message.role === "tool" && message.content === original)
    expect(originals).toHaveLength(1)
    expect(originals[0]?.tool_call_id).toBe("call_fixture")
    expect(saved.at(-1)?.content).toBe("복구 완료")
    expect(out.join("")).toContain("복구 완료")
  } finally {
    store.close()
  }
})

test.each([true, false])("고정 프롬프트 접두부와 달라지는 미확정 도구 안내 — %s", async (stable) => {
  writeFileSync(join(root, "opencode.json"), JSON.stringify({ experimental: { stable_prompt_prefix: stable } }))
  const store = createHistoryStore(root)
  const bodies: CapturedBody[] = []
  try {
    store.beginToolAttempt("read")
    const session = await startSession({
      name: "stable-prefix",
      input: new PassThrough() as unknown as NodeJS.ReadableStream,
      output: output([]),
      cwd: root,
      agent: "orchestrator",
      gate: scriptGate(bodies, () => textEvents("응답")),
      toolJournal: store,
      onAppend: store.persist,
      modelTitle: false,
    })
    opened.push(session)

    await session.handleLine("첫 요청")
    store.beginToolAttempt("write")
    await session.handleLine("두 번째 요청")

    expect(bodies).toHaveLength(2)
    expect(bodies[0]?.messages[0]?.role).toBe("system")
    expect(bodies[1]?.messages[0]?.role).toBe("system")
    if (stable) {
      expect(bodies[0]?.messages[0]?.content).toBe(bodies[1]?.messages[0]?.content)
      expect(bodies[0]?.messages[1]?.role).toBe("system")
      expect(bodies[1]?.messages[1]?.role).toBe("system")
    }
    const runtime = stable ? 1 : 0
    expect(bodies[0]?.messages[runtime]?.content).toContain("[도구 복구 알림]")
    expect(bodies[0]?.messages[runtime]?.content).toContain("호출이 1건")
    expect(bodies[1]?.messages[runtime]?.content).toContain("호출이 2건")
    expect(loadHistory(store.id)?.messages.map((message) => message.content)).toEqual([
      "첫 요청", "응답", "두 번째 요청", "응답",
    ])
  } finally {
    store.close()
  }
})

describe("thinking", () => {
  test("사고 요약을 제목으로 보여주고 /thinking 으로 본문을 펼친다", async () => {
    const out: string[] = []
    const gate = scriptGate([], () => [
      {
        choices: [
          {
            index: 0,
            delta: {
              role: "assistant",
              reasoning_content: "**PR 흐름 점검**\n\n비밀 본문",
              content: "응답",
            },
          },
        ],
      },
      { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    ])
    const session = await openWith("thinking", out, { gate })

    await session.handleLine("점검해")
    let text = session.transcript().join("\n")
    expect(text).toContain("(작업: Worked for")
    expect(text).toContain("· PR 흐름 점검")
    expect(text).not.toContain("비밀 본문")
    expect(text).toContain("(나) 응답")

    await session.handleLine("/thinking")
    expect(out.join("")).toContain("사고 표시: 펼침")
    expect(loadSettings().thinking).toBe("show")

    out.length = 0
    await session.handleLine("다시 점검해")
    text = session.transcript().join("\n")
    expect(text).toContain("· PR 흐름 점검")
    expect(text).toContain("비밀 본문")
  })
})

describe("tui status", () => {
  test("세션 정보와 thinking/agent 변경을 사이드바 상태에 싣는다", async () => {
    const statuses: Array<Record<string, unknown>> = []
    const out: string[] = []
    const tui = {
      writeLine: (line: string) => out.push(line),
      setStatus: (patch: Record<string, unknown>) => statuses.push({ ...patch }),
      setStatusProvider() {},
      openViewer() {},
      start() {},
      close() {},
    }
    const session = await startSession({
      name: "sidebar",
      input: new PassThrough() as unknown as NodeJS.ReadableStream,
      output: output(out),
      cwd: root,
      tui: tui as never,
    })
    opened.push(session)

    const first = statuses[statuses.length - 1]!
    expect(first.sessionId).toBe(session.id)
    expect(first.agent).toBe("orchestrator")
    expect(first.cwd).toBe(root)
    expect(first.thinking).toBe("hide")
    expect(first.todos).toEqual({ total: 0, done: 0, active: 0 })
    expect(first.todoItems).toEqual([])

    await session.handleLine("/thinking")
    expect(statuses[statuses.length - 1]!.thinking).toBe("show")

    await session.handleLine("/agents planner")
    expect(statuses[statuses.length - 1]!.agent).toBe("planner")
  })

  test("마지막 턴 토큰 사용량과 맥락 한도를 상태에 싣는다", async () => {
    const statuses: Array<Record<string, unknown>> = []
    const out: string[] = []
    const tui = {
      writeLine: (line: string) => out.push(line),
      setStatus: (patch: Record<string, unknown>) => statuses.push({ ...patch }),
      setStatusProvider() {},
      openViewer() {},
      start() {},
      close() {},
    }
    const events = [
      { choices: [{ index: 0, delta: { role: "assistant", content: "응답" } }] },
      {
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: {
          prompt_tokens: 1200,
          completion_tokens: 300,
          prompt_tokens_details: { cached_tokens: 200 },
          completion_tokens_details: { reasoning_tokens: 100 },
        },
      },
    ]
    const gate = withModelList(scriptGate([], () => events), [
      {
        id: "croak",
        display: "Croak",
        levels: ["low"],
        default: "low",
        limits: { context: 20_000, output: 4096 },
        cost: { input: 3, output: 15, cache: { read: 0.3, write: 0.6 } },
      },
    ])
    const session = await startSession({
      name: "sidebar-usage",
      input: new PassThrough() as unknown as NodeJS.ReadableStream,
      output: output(out),
      cwd: root,
      gate,
      tui: tui as never,
    })
    opened.push(session)

    await session.handleLine("/model")
    await session.handleLine("안녕")

    const last = statuses[statuses.length - 1]!
    expect(last.usage).toEqual({ input: 1200, output: 300, reasoning: 100, cache: { read: 200, write: 0 } })
    expect(last.contextLimit).toBe(20_000)
    expect(last.cost as number).toBeCloseTo(0.00756, 8)
  })

  test("설정 contextLimit 이 모델 메타데이터의 맥락 한도보다 우선한다", async () => {
    writeFileSync(join(root, "croakcode.json"), JSON.stringify({ contextLimit: "1M" }))
    const statuses: Array<Record<string, unknown>> = []
    const out: string[] = []
    const tui = {
      writeLine: (line: string) => out.push(line),
      setStatus: (patch: Record<string, unknown>) => statuses.push({ ...patch }),
      setStatusProvider() {},
      openViewer() {},
      start() {},
      close() {},
    }
    const gate = withModelList(textGate("응답"), [
      {
        id: "croak",
        display: "Croak",
        levels: [],
        limits: { context: 20_000, output: 4096 },
        cost: null,
      },
    ])
    const session = await startSession({
      name: "context-override",
      input: new PassThrough() as unknown as NodeJS.ReadableStream,
      output: output(out),
      cwd: root,
      gate,
      tui: tui as never,
    })
    opened.push(session)

    await session.handleLine("/model")
    await session.handleLine("안녕")

    expect(statuses.at(-1)?.contextLimit).toBe(1_000_000)
  })

  test("도구가 고친 파일의 누적 변경 줄 수를 상태에 싣는다", async () => {
    const statuses: Array<Record<string, unknown>> = []
    const out: string[] = []
    const tui = {
      writeLine: (line: string) => out.push(line),
      setStatus: (patch: Record<string, unknown>) => statuses.push({ ...patch }),
      setStatusProvider() {},
      openViewer() {},
      start() {},
      close() {},
    }
    writeFileSync(join(root, "existing.txt"), "one\ntwo\n")
    const gate = permitScriptGate([], (_, index) =>
      index === 0
        ? tool("edit", { filePath: "existing.txt", oldString: "two", newString: "TWO" })
        : index === 1
          ? textEvents("첫 수정")
          : index === 2
            ? tool("edit", { filePath: "existing.txt", oldString: "TWO", newString: "TWO\nthree" })
            : textEvents("둘째 수정"),
    )
    const session = await startSession({
      name: "sidebar-files",
      input: new PassThrough() as unknown as NodeJS.ReadableStream,
      output: output(out),
      cwd: root,
      gate,
      tui: tui as never,
    })
    opened.push(session)

    await session.handleLine("수정해")
    expect(statuses[statuses.length - 1]!.files).toEqual([{ file: "existing.txt", additions: 1, deletions: 1 }])

    await session.handleLine("한 줄 더")
    expect(statuses[statuses.length - 1]!.files).toEqual([{ file: "existing.txt", additions: 2, deletions: 1 }])
  })
})

describe("question", () => {
  test("질문 도구가 선택지를 보여주고 사용자 응답을 도구 결과로 돌려준다", async () => {
    const bodies: CapturedBody[] = []
    const out: string[] = []
    const prompts: string[] = []
    const gate = scriptGate(bodies, (body, index) =>
      index === 0
        ? tool("question", {
            questions: [
              {
                header: "색상",
                question: "어떤 색으로 할까?",
                options: [{ label: "빨강" }, { label: "파랑", description: "차분함" }],
              },
            ],
          })
        : textEvents("선택을 반영했다"),
    )
    const session = await openWith("question", out, {
      gate,
      ask: async (prompt) => {
        prompts.push(prompt)
        return "2"
      },
    })

    await session.handleLine("색을 골라줘")

    expect(names(bodies[0] ?? { messages: [] })).toContain("question")
    expect(prompts[0]).toContain("[질문 1/1] 색상")
    expect(prompts[0]).toContain("2. 파랑 — 차분함")
    expect(out.join("")).toContain("어떤 색으로 할까?")
    const toolResult = bodies[1]?.messages.findLast((message) => message.role === "tool")
    expect(toolResult?.content).toContain("=> 파랑")
    expect(out.join("")).toContain("선택을 반영했다")
  })

  test("TUI는 다음 제출 줄을 질문 답으로 넘긴다", async () => {
    const bodies: CapturedBody[] = []
    const out: string[] = []
    const tui = {
      writeLine: (line: string) => out.push(`${line}\n`),
      setStatus() {},
      setStatusProvider() {},
      openViewer() {},
      start() {},
      close() {},
    }
    const gate = scriptGate(bodies, (body, index) =>
      index === 0
        ? tool("question", {
            questions: [{ question: "진행할까?", options: [{ label: "예" }, { label: "아니오" }], custom: false }],
          })
        : textEvents("진행한다"),
    )
    const session = await startSession({
      name: "question-tui",
      input: new PassThrough() as unknown as NodeJS.ReadableStream,
      output: output(out),
      cwd: root,
      gate,
      tui: tui as never,
    })
    opened.push(session)

    const pending = session.handleLine("진행할까 물어봐")
    for (let i = 0; i < 50 && !out.join("").includes("[질문 1/1]"); i++) await sleep(5)
    await session.handleLine("1")
    await pending

    expect(bodies[1]?.messages.findLast((message) => message.role === "tool")?.content).toContain("=> 예")
    expect(out.join("")).toContain("진행한다")
  })

  test("TUI 질문 대화상자는 구조화된 질문을 받아 답을 도구 결과로 넘긴다", async () => {
    const bodies: CapturedBody[] = []
    const out: string[] = []
    let asked: QuestionRequest | undefined
    const tui = {
      writeLine: (line: string) => out.push(`${line}\n`),
      setStatus() {},
      setStatusProvider() {},
      openViewer() {},
      start() {},
      close() {},
      askQuestion: async (request: QuestionRequest) => {
        asked = request
        return "예"
      },
    }
    const gate = scriptGate(bodies, (body, index) =>
      index === 0
        ? tool("question", {
            questions: [{
              question: "진행할까?",
              header: "확인",
              options: [{ label: "예" }, { label: "아니오" }],
            }],
          })
        : textEvents("진행한다"),
    )
    const session = await startSession({
      name: "question-structured",
      input: new PassThrough() as unknown as NodeJS.ReadableStream,
      output: output(out),
      cwd: root,
      gate,
      tui: tui as never,
    })
    opened.push(session)

    await session.handleLine("진행할까 물어봐")
    expect(asked?.index).toBe(0)
    expect(asked?.total).toBe(1)
    expect(asked?.question.question).toBe("진행할까?")
    expect(asked?.question.options.map((option) => option.label)).toEqual(["예", "아니오"])
    expect(bodies[1]?.messages.findLast((message) => message.role === "tool")?.content).toContain("=> 예")
    expect(out.join("")).toContain("[질문] 확인: 진행할까?")
    expect(out.join("")).toContain("(사용자) 예")
  })

  test("REPL 입력 큐가 질문 답을 도구로 넘긴다", async () => {
    const bodies: CapturedBody[] = []
    const out: string[] = []
    const input = new PassThrough()
    const gate = scriptGate(bodies, (body, index) =>
      index === 0
        ? tool("question", {
            questions: [{ question: "계속할까?", options: [{ label: "예" }, { label: "아니오" }], custom: false }],
          })
        : textEvents("계속한다"),
    )
    const session = await startSession({
      name: "question-repl",
      input: input as unknown as NodeJS.ReadableStream,
      output: output(out),
      cwd: root,
      gate,
    })
    opened.push(session)

    input.write("계속할까 물어봐\n")
    for (let i = 0; i < 50 && !out.join("").includes("[질문 1/1]"); i++) await sleep(5)
    input.write("1\n")
    for (let i = 0; i < 50 && !out.join("").includes("계속한다"); i++) await sleep(5)

    expect(out.join("")).toContain("계속할까?")
    expect(bodies[1]?.messages.findLast((message) => message.role === "tool")?.content).toContain("=> 예")
  })
})

describe("shell approval", () => {
  test("permit이 필요한 턴에서 승인 거부와 경로 오류가 누적돼도 최종 답변을 받는다", async () => {
    const bodies: CapturedBody[] = []
    const saved: Message[] = []
    const permitTools: string[] = []
    const denied = Array.from({ length: 9 }, (_, index) => ({
      name: "shell", args: { command: "mkdir", args: [`blocked-${index}`] }, id: `call_blocked_${index}`,
    }))
    const calls = [
      ...denied,
      { name: "shell", args: { command: "mkdir", args: "PRIVATE_ARGV_MARKER" }, id: "call_bad_argv" },
      { name: "shell", args: { command: "mkdir", args: ["ask-first"] }, id: "call_ask" },
      { name: "write", args: { filePath: ".git/report.html", content: "vcs" }, id: "call_missing" },
      { name: "shell", args: { command: "mkdir", args: ["gate-rejected"] }, id: "call_gate" },
      { name: "write", args: { filePath: "report.html", content: "<h1>Report</h1>" }, id: "call_allowed" },
    ]
    writeFileSync(join(root, "croakcode.json"), JSON.stringify({
      permission: { shell: { "*": "deny", "mkdir ask-first": "ask", "mkdir gate-rejected": "allow" } },
    }))
    const scripted = permitScriptGate(bodies, (_body, index) =>
      index === 0 ? multiTool(calls) : textEvents("리포트를 작성했다"),
    )
    const gate: Gate = {
      ...scripted,
      async post(...request) {
        const [route, raw] = request
        if (route === "/v1/execution-permits") {
          const name = (raw as { tool: string }).tool
          permitTools.push(name)
          if (name === "shell") return new Response(null, { status: 403 })
        } else {
          const rejected = (raw as CapturedBody).messages.find((message) =>
            message.role === "tool" && message.tool_call_id !== "call_allowed" && message.content !== UNRUN_RESULT,
          )
          if (rejected) return Response.json({
            error: { message: `unpermitted_tool 도구의 결과가 있다: ${rejected.tool_call_id === "call_missing" ? "write" : "shell"}.` },
          }, { status: 403 })
        }
        return scripted.post(...request)
      },
    }

    markPermitsRequired()
    try {
      const session = await openWith("permit-unrun", [], { gate, ask: async () => "n", onAppend: (m) => saved.push(m) })
      await session.handleLine("리포트를 만들고 검사해")
      expect(bodies).toHaveLength(2)
      expect(permitTools).toEqual(["shell", "write"])
      const wireResults = bodies[1]?.messages.filter((m) => m.role === "tool") ?? []
      expect(wireResults.slice(0, -1)).toHaveLength(13)
      expect(wireResults.slice(0, -1).every((m) => m.content === UNRUN_RESULT && !("unrunReason" in m))).toBe(true)
      expect(wireResults.at(-1)?.content).toContain("파일을 썼다: report.html")
      const instruction = bodies[1]?.messages.findLast((m) => m.role === "user")?.content ?? ""
      expect(instruction).toContain("shell: invalid_arguments")
      expect(instruction).toContain("shell: approval_denied")
      expect(instruction.match(/shell: policy_denied/g)).toHaveLength(1)
      expect(instruction).toContain("우회하지 않는다")
      expect(instruction).toContain("미실행으로 보고한다")
      expect(instruction).toContain("shell: permit_denied")
      expect(instruction).not.toContain("shell: permit_unavailable")
      expect(instruction).toContain("같은 요청을 반복하거나 우회하지")
      expect(instruction).not.toContain("PRIVATE_ARGV_MARKER")
      expect(instruction).not.toContain("gate-rejected")
      expect(readFileSync(join(root, "report.html"), "utf8")).toBe("<h1>Report</h1>")
      expect(["blocked-0", "ask-first", "gate-rejected", ".git/report.html"].some((path) => existsSync(join(root, path)))).toBe(false)
      expect(saved.find((m) => m.tool_call_id === "call_gate")?.unrunReason).toContain("허가 실패")
      expect(saved.find((m) => m.tool_call_id === "call_ask")?.unrunReason).toContain("승인되지 않았다")
      expect(session.transcriptText()).toContain("비밀 경로는 허용되지 않는다")
      expect(session.lastAssistantText()).toBe("리포트를 작성했다")
    } finally {
      resetPermitsRequiredForTests()
    }
  })

  test("허용목록 밖 명령은 사용자 승인 후 실행한다", async () => {
    const bodies: CapturedBody[] = []
    const out: string[] = []
    const prompts: string[] = []
    const gate = permitScriptGate(bodies, (_body, index) =>
      index === 0
        ? tool("shell", { command: "bun", args: ["-e", "console.log('approved')"] })
        : textEvents("승인 실행 완료"),
    )
    const session = await openWith("shell-approve", out, {
      gate,
      ask: async (prompt) => {
        prompts.push(prompt)
        return "y"
      },
    })

    await session.handleLine("승인해서 실행해줘")

    expect(prompts.join("\n")).toContain("shell 승인 필요")
    expect(prompts.join("\n")).toContain("bun")
    expect(bodies[1]?.messages.findLast((message) => message.role === "tool")?.content).toContain("approved")
    expect(out.join("")).toContain("승인 실행 완료")
  })

  test("사용자가 거부하면 명령을 실행하지 않는다", async () => {
    const bodies: CapturedBody[] = []
    const out: string[] = []
    const gate = permitScriptGate(bodies, (_body, index) =>
      index === 0
        ? tool("shell", { command: "bun", args: ["-e", "console.log('must-not-run')"] })
        : textEvents("실행하지 않았다"),
    )
    const session = await openWith("shell-deny", out, {
      gate,
      ask: async () => "n",
    })

    await session.handleLine("실행해줘")

    const result = bodies[1]?.messages.findLast((message) => message.role === "tool")?.content ?? ""
    expect(result).toContain("shell 실행이 승인되지 않았다")
    expect(result).not.toContain("must-not-run")
  })

  test("TUI는 다음 제출 줄을 셸 승인 답으로 넘긴다", async () => {
    const bodies: CapturedBody[] = []
    const out: string[] = []
    const tui = {
      writeLine: (line: string) => out.push(`${line}\n`),
      setStatus() {},
      setStatusProvider() {},
      openViewer() {},
      start() {},
      close() {},
    }
    const gate = permitScriptGate(bodies, (_body, index) =>
      index === 0
        ? tool("shell", { command: "bun", args: ["-e", "console.log('tui-approved')"] })
        : textEvents("TUI 승인 완료"),
    )
    const session = await startSession({
      name: "shell-tui",
      input: new PassThrough() as unknown as NodeJS.ReadableStream,
      output: output(out),
      cwd: root,
      gate,
      tui: tui as never,
    })
    opened.push(session)

    const pending = session.handleLine("승인해서 실행해줘")
    for (let i = 0; i < 50 && !out.join("").includes("shell 승인 필요"); i++) await sleep(5)
    await session.handleLine("y")
    await pending

    expect(out.join("")).toContain("이 명령을 실행할까?")
    expect(bodies[1]?.messages.findLast((message) => message.role === "tool")?.content).toContain("tui-approved")
    expect(out.join("")).toContain("TUI 승인 완료")
  })

  test("허용목록 명령은 추가 승인 없이 실행한다", async () => {
    const bodies: CapturedBody[] = []
    const out: string[] = []
    const prompts: string[] = []
    const gate = permitScriptGate(bodies, (_body, index) =>
      index === 0 ? tool("shell", { command: "bun", args: ["--version"] }) : textEvents("버전 확인 완료"),
    )
    const session = await openWith("shell-safe", out, {
      gate,
      ask: async (prompt) => {
        prompts.push(prompt)
        return "n"
      },
    })

    await session.handleLine("버전 확인해줘")

    expect(prompts).toEqual([])
    expect(bodies[1]?.messages.findLast((message) => message.role === "tool")?.content).toContain("exit=0")
  })

  test("! 입력은 모델을 부르지 않고 승인 후 셸을 실행한다", async () => {
    const bodies: CapturedBody[] = []
    const out: string[] = []
    const prompts: string[] = []
    const gate = permitScriptGate(bodies, () => {
      throw new Error("! 셸 모드는 채팅을 호출하면 안 된다")
    })
    const session = await openWith("bang-shell", out, {
      gate,
      ask: async (prompt) => {
        prompts.push(prompt)
        return "y"
      },
    })

    await session.handleLine("!bun -e \"console.log('bang-mode')\"")

    expect(prompts.join("\n")).toContain("shell 승인 필요")
    expect(out.join("")).toContain("bang-mode")
    expect(out.join("")).toContain("exit=0")
    expect(bodies).toHaveLength(0)
  })
})

describe("config permission", () => {
  test("permission deny 는 승인을 묻지 않고 도구를 막는다", async () => {
    writeFileSync(join(root, "croakcode.json"), JSON.stringify({ permission: { write: { "blocked.txt": "deny" } } }))
    const bodies: CapturedBody[] = []
    const out: string[] = []
    const prompts: string[] = []
    const gate = permitScriptGate(bodies, (_body, index) =>
      index === 0
        ? tool("write", { filePath: "blocked.txt", content: "x" })
        : textEvents("차단 완료"),
    )
    const session = await openWith("permission-deny", out, {
      gate,
      ask: async (prompt) => {
        prompts.push(prompt)
        return "y"
      },
    })

    await session.handleLine("파일 써줘")

    expect(prompts).toEqual([])
    expect(bodies[1]?.messages.findLast((message) => message.role === "tool")?.content).toContain(
      "설정 권한이 write 도구를 금지한다",
    )
    expect(existsSync(join(root, "blocked.txt"))).toBe(false)
  })

  test("/permissions deny 는 프로젝트 deny 규칙을 저장하고 도구를 막는다", async () => {
    writeFileSync(join(root, "blocked-project.txt"), "막아야 한다")
    const bodies: CapturedBody[] = []
    const out: string[] = []
    const approvals: ApprovalRequest[] = []
    const gate = permitScriptGate(bodies, (_body, index) =>
      index === 0
        ? tool("read", { filePath: "blocked-project.txt" })
        : textEvents("차단 완료"),
    )
    const session = await openWith("permission-deny-command", out, {
      gate,
      approve: async (request) => {
        approvals.push(request)
        return "once"
      },
    })

    await session.handleLine("/permissions deny read blocked-project.txt")
    expect(out.join("")).toContain("deny 규칙을 저장했다")
    expect(listApprovalRules(root)).toContainEqual(
      expect.objectContaining({ permission: "read", pattern: "blocked-project.txt", action: "deny" }),
    )

    out.length = 0
    await session.handleLine("파일 읽어줘")

    expect(approvals).toEqual([])
    expect(bodies[1]?.messages.findLast((message) => message.role === "tool")?.content).toContain(
      "설정 권한이 read 도구를 금지한다",
    )
  })

  test("permission ask 는 승인 후 도구를 실행한다", async () => {
    writeFileSync(join(root, "croakcode.json"), JSON.stringify({ permission: { read: "ask" } }))
    writeFileSync(join(root, "permission-read.txt"), "읽을 수 있다")
    const bodies: CapturedBody[] = []
    const out: string[] = []
    const prompts: string[] = []
    const gate = permitScriptGate(bodies, (_body, index) =>
      index === 0
        ? tool("read", { filePath: "permission-read.txt" })
        : textEvents("읽었다"),
    )
    const session = await openWith("permission-ask", out, {
      gate,
      ask: async (prompt) => {
        prompts.push(prompt)
        return "y"
      },
    })

    await session.handleLine("파일 읽어줘")

    expect(prompts.join("\n")).toContain("도구 'read' 실행을 승인할까?")
    expect(bodies[1]?.messages.findLast((message) => message.role === "tool")?.content).toContain("읽을 수 있다")
  })

  test("전용 승인 콜백이 도구 승인 요청을 받는다", async () => {
    writeFileSync(join(root, "croakcode.json"), JSON.stringify({ permission: { read: "ask" } }))
    writeFileSync(join(root, "approval-read.txt"), "승인 콜백")
    const bodies: CapturedBody[] = []
    const requests: ApprovalRequest[] = []
    const prompts: string[] = []
    const gate = permitScriptGate(bodies, (_body, index) =>
      index === 0 ? tool("read", { filePath: "approval-read.txt" }) : textEvents("읽었다"),
    )
    const session = await openWith("approval-callback", [], {
      gate,
      approve: async (request) => {
        requests.push(request)
        return "once"
      },
      ask: async (prompt) => {
        prompts.push(prompt)
        return "n"
      },
    })

    await session.handleLine("파일 읽어줘")

    expect(prompts).toEqual([])
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({
      kind: "tool",
      tool: "read",
      title: "도구 실행 승인",
      patterns: ["approval-read.txt"],
    })
    expect(bodies[1]?.messages.findLast((message) => message.role === "tool")?.content).toContain("승인 콜백")
  })

  test("setAutoApprove는 실행 중 도구 승인 질문을 자동 승인한다", async () => {
    writeFileSync(join(root, "croakcode.json"), JSON.stringify({ permission: { read: "ask" } }))
    writeFileSync(join(root, "auto-approve.txt"), "자동 승인")
    const bodies: CapturedBody[] = []
    const requests: ApprovalRequest[] = []
    const gate = permitScriptGate(bodies, (_body, index) =>
      index === 0 ? tool("read", { filePath: "auto-approve.txt" }) : textEvents("읽었다"),
    )
    const session = await openWith("auto-approve-live", [], {
      gate,
      approve: async (request) => {
        requests.push(request)
        return "deny"
      },
    })

    session.setAutoApprove?.(true)
    await session.handleLine("파일 읽어줘")

    expect(requests).toEqual([])
    expect(bodies[1]?.messages.findLast((message) => message.role === "tool")?.content).toContain("자동 승인")
  })

  test("세션 전체 허용은 같은 도구 승인을 다시 묻지 않는다", async () => {
    writeFileSync(join(root, "croakcode.json"), JSON.stringify({ permission: { read: "ask" } }))
    writeFileSync(join(root, "approval-always.txt"), "항상 허용")
    const bodies: CapturedBody[] = []
    const requests: ApprovalRequest[] = []
    const gate = permitScriptGate(bodies, (_body, index) =>
      index < 2 ? tool("read", { filePath: "approval-always.txt" }) : textEvents("두 번 읽었다"),
    )
    const session = await openWith("approval-always", [], {
      gate,
      approve: async (request) => {
        requests.push(request)
        return "always"
      },
    })

    await session.handleLine("두 번 읽어줘")

    expect(requests).toHaveLength(1)
    expect(bodies[2]?.messages.findLast((message) => message.role === "tool")?.content).toContain("항상 허용")
  })

  test("프로젝트 전체 허용은 새 세션에서도 같은 승인을 다시 묻지 않는다", async () => {
    writeFileSync(join(root, "croakcode.json"), JSON.stringify({ permission: { read: "ask" } }))
    writeFileSync(join(root, "approval-project.txt"), "새 세션도 읽는다")
    const bodies: CapturedBody[] = []
    const requests: ApprovalRequest[] = []
    const firstEvents: unknown[] = []
    const gate = permitScriptGate(bodies, (_body, index) =>
      index === 0 ? tool("read", { filePath: "approval-project.txt" }) : textEvents("읽었다"),
    )
    const session = await openWith("approval-project", [], {
      gate,
      approve: async (request) => {
        requests.push(request)
        return "always-project"
      },
      onChatTrace: (evt) => {
        if (evt.type === "permission_rule" || evt.type === "approval_choice") {
          firstEvents.push(evt)
        }
      },
    })

    await session.handleLine("파일 읽어줘")

    expect(requests).toHaveLength(1)
    expect(requests[0]?.rule).toEqual({ permission: "read", patterns: ["approval-project.txt"] })
    expect(listApprovalRules(root)).toContainEqual(
      expect.objectContaining({
        permission: "read",
        pattern: "approval-project.txt",
        action: "allow",
      }),
    )

    expect(firstEvents).toEqual([
      { type: "permission_rule", tool: "read", scope: "config", action: "ask" },
      { type: "approval_choice", tool: "read", source: "prompt", choice: "always-project", effective: "always" },
    ])

    const nextBodies: CapturedBody[] = []
    const nextRequests: ApprovalRequest[] = []
    const nextEvents: unknown[] = []
    const nextGate = permitScriptGate(nextBodies, (_body, index) =>
      index === 0 ? tool("read", { filePath: "approval-project.txt" }) : textEvents("새 세션에서 읽었다"),
    )
    const next = await openWith("approval-project-next", [], {
      gate: nextGate,
      approve: async (request) => {
        nextRequests.push(request)
        return "deny"
      },
      onChatTrace: (evt) => {
        if (evt.type === "permission_rule" || evt.type === "approval_choice") {
          nextEvents.push(evt)
        }
      },
    })

    await next.handleLine("파일 읽어줘")

    expect(nextRequests).toEqual([])
    expect(nextBodies[1]?.messages.findLast((message) => message.role === "tool")?.content).toContain(
      "새 세션도 읽는다",
    )

    expect(nextEvents).toEqual([
      { type: "permission_rule", tool: "read", scope: "project", action: "allow" },
    ])
    const traceText = JSON.stringify([firstEvents, nextEvents])
    expect(traceText).not.toContain("approval-project.txt")
    expect(traceText).not.toContain("새 세션도 읽는다")
  })

  test("워크스페이스 전체 허용은 그 워크스페이스의 새 세션에만 적용된다", async () => {
    expect(spawnSync("git", ["init", "-q"], { cwd: root }).status).toBe(0)
    const workspace = join(root, "packages", "app")
    mkdirSync(workspace, { recursive: true })
    const config = JSON.stringify({ permission: { read: "ask" } })
    writeFileSync(join(root, "croakcode.json"), config)
    writeFileSync(join(workspace, "croakcode.json"), config)
    writeFileSync(join(workspace, "approval-workspace.txt"), "워크스페이스 승인")

    const firstBodies: CapturedBody[] = []
    const requests: ApprovalRequest[] = []
    const firstGate = permitScriptGate(firstBodies, (_body, index) =>
      index === 0 ? tool("read", { filePath: "approval-workspace.txt" }) : textEvents("워크스페이스에서 읽었다"),
    )
    const first = await openWith("approval-workspace-first", [], {
      gate: firstGate,
      cwd: workspace,
      approve: async (request) => {
        requests.push(request)
        return "always-workspace"
      },
    })

    await first.handleLine("파일 읽어줘")

    expect(requests[0]?.workspace?.directory).toBe(workspace)
    expect(listWorkspaceApprovalRules(workspace)).toContainEqual(
      expect.objectContaining({ permission: "read", pattern: "approval-workspace.txt", action: "allow" }),
    )

    const nextBodies: CapturedBody[] = []
    const nextRequests: ApprovalRequest[] = []
    const nextGate = permitScriptGate(nextBodies, (_body, index) =>
      index === 0 ? tool("read", { filePath: "approval-workspace.txt" }) : textEvents("새 워크스페이스 세션에서 읽었다"),
    )
    const next = await openWith("approval-workspace-next", [], {
      gate: nextGate,
      cwd: workspace,
      approve: async (request) => {
        nextRequests.push(request)
        return "deny"
      },
    })
    await next.handleLine("파일 읽어줘")
    expect(nextRequests).toEqual([])
    expect(nextBodies[1]?.messages.findLast((message) => message.role === "tool")?.content).toContain(
      "워크스페이스 승인",
    )

    const projectBodies: CapturedBody[] = []
    const projectRequests: ApprovalRequest[] = []
    const projectGate = permitScriptGate(projectBodies, (_body, index) =>
      index === 0 ? tool("read", { filePath: "approval-workspace.txt" }) : textEvents("프로젝트 루트에서 읽었다"),
    )
    const projectSession = await openWith("approval-workspace-root", [], {
      gate: projectGate,
      cwd: root,
      approve: async (request) => {
        projectRequests.push(request)
        return "deny"
      },
    })
    await projectSession.handleLine("파일 읽어줘")
    expect(projectRequests).toHaveLength(1)
    expect(projectRequests[0]?.workspace).toBeUndefined()
  })

  test("전역 전체 허용은 다른 프로젝트의 새 세션에도 적용된다", async () => {
    writeFileSync(join(root, "croakcode.json"), JSON.stringify({ permission: { read: "ask" } }))
    writeFileSync(join(root, "approval-global.txt"), "전역 승인")
    const firstBodies: CapturedBody[] = []
    const firstGate = permitScriptGate(firstBodies, (_body, index) =>
      index === 0 ? tool("read", { filePath: "approval-global.txt" }) : textEvents("전역으로 읽었다"),
    )
    const first = await openWith("approval-global-first", [], {
      gate: firstGate,
      approve: async () => "always-global",
    })

    await first.handleLine("파일 읽어줘")
    expect(firstBodies[1]?.messages.findLast((message) => message.role === "tool")?.content).toContain("전역 승인")
    expect(listGlobalApprovalRules()).toContainEqual(
      expect.objectContaining({ permission: "read", pattern: "approval-global.txt", action: "allow" }),
    )

    const other = join(root, "other-project")
    mkdirSync(other, { recursive: true })
    writeFileSync(join(other, "croakcode.json"), JSON.stringify({ permission: { read: "ask" } }))
    writeFileSync(join(other, "approval-global.txt"), "다른 프로젝트도 읽는다")
    const otherBodies: CapturedBody[] = []
    const requests: ApprovalRequest[] = []
    const otherGate = permitScriptGate(otherBodies, (_body, index) =>
      index === 0 ? tool("read", { filePath: "approval-global.txt" }) : textEvents("다른 프로젝트에서 읽었다"),
    )
    const second = await openWith("approval-global-second", [], {
      gate: otherGate,
      cwd: other,
      approve: async (request) => {
        requests.push(request)
        return "deny"
      },
    })

    await second.handleLine("파일 읽어줘")
    expect(requests).toEqual([])
    expect(otherBodies[1]?.messages.findLast((message) => message.role === "tool")?.content).toContain(
      "다른 프로젝트도 읽는다",
    )
  })

  test("/fork 는 현재 이력을 새 세션으로 복제하고 호스트에 알린다", async () => {
    const source: string[] = []
    const forks: LoadedHistory[] = []
    const session = await openWith("session-fork", source, {
      gate: scriptGate([], () => textEvents("포크")),
      onFork: (fork) => forks.push(fork),
    })
    const now = Date.now()
    const db = openDb()
    db.query(
      "INSERT INTO sessions (id, status, error, kind, cwd, created_at, updated_at, agent) VALUES (?, 'running', NULL, 'session', ?, ?, ?, ?)",
    ).run(session.id, root, now, now, "orchestrator")
    db.close()
    const store = createHistoryStore(root, session.id, "orchestrator")
    store.persist({ role: "user", content: "첫 메시지" } as Message)
    store.persist({ role: "assistant", content: "둘째 메시지" } as Message)
    store.close()

    await session.handleLine("/fork 1")

    expect(forks).toHaveLength(1)
    expect(forks[0]?.parentId).toBe(session.id)
    expect(forks[0]?.messages).toEqual([{ role: "user", content: "첫 메시지" } as Message])
    expect(source.join("")).toContain("포크됨:")
  })

  test("/openSession 은 저장된 세션을 이어서 열도록 호스트에 알린다", async () => {
    const out: string[] = []
    const openedHistories: LoadedHistory[] = []
    const session = await openWith("session-open", out, {
      gate: scriptGate([], () => textEvents("연다")),
      onOpenSession: (history) => openedHistories.push(history),
    })
    const store = createHistoryStore(root, undefined, "orchestrator")
    const target = store.id
    store.persist({ role: "user", content: "이어갈 질문" } as Message)
    store.persist({ role: "assistant", content: "이어갈 답" } as Message)
    store.setStatus("closed")
    store.close()

    expect(await session.openSession(target)).toBe(true)
    expect(openedHistories).toHaveLength(1)
    expect(openedHistories[0]?.id).toBe(target)
    expect(openedHistories[0]?.messages).toEqual([
      { role: "user", content: "이어갈 질문" } as Message,
      { role: "assistant", content: "이어갈 답" } as Message,
    ])
    expect(out.join("")).toContain(`세션을 연다: ${target}`)
  })

  test("/openSession 은 현재 세션과 없는 세션을 거부한다", async () => {
    const out: string[] = []
    const openedHistories: LoadedHistory[] = []
    const session = await openWith("session-open-guard", out, {
      gate: scriptGate([], () => textEvents("연다")),
      onOpenSession: (history) => openedHistories.push(history),
    })

    expect(await session.openSession(session.id)).toBe(false)
    expect(await session.openSession("ses_missing")).toBe(false)
    expect(openedHistories).toHaveLength(0)
    expect(out.join("")).toContain("이미 이 세션에 있다")
    expect(out.join("")).toContain("세션을 찾지 못했다")
  })

  test("응답이 MR을 언급하면 TUI에 다음 행동 제안을 보낸다", async () => {
    const kinds: Array<string | null> = []
    const tui = {
      writeLine() {},
      setStatus() {},
      setStatusProvider() {},
      openViewer() {},
      start() {},
      close() {},
      setSuggestion(kind: string | null) {
        kinds.push(kind)
      },
    }
    const session = await openWith("follow-up", [], {
      gate: scriptGate([], () => textEvents("변경 사항을 MR로 올려야 합니다.")),
      tui,
    })
    await session.handleLine("진행해")
    expect(kinds[0]).toBeNull()
    expect(kinds).toContain("create-mr")
  })

  test("스트림 idle 타임아웃이 나도 이미 받은 부분 답변을 남긴다", async () => {
    const encoder = new TextEncoder()
    const lines: string[] = []
    const tui = {
      writeLine: (line: string) => lines.push(`${line}\n`),
      setStatus() {},
      setStatusProvider() {},
      openViewer() {},
      start() {},
      close() {},
      setTurnPreview() {},
      setSuggestion() {},
    }
    const gate = {
      publicKey: generateKeyPairSync("ed25519").publicKey,
      async post() {
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "부분 답변" }, finish_reason: null }] })}\n\n`,
                ),
              )
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        )
      },
    }
    const previous = process.env.CROAKCODE_STREAM_IDLE_TIMEOUT_MS
    process.env.CROAKCODE_STREAM_IDLE_TIMEOUT_MS = "30"
    try {
      const session = await openWith("partial-timeout", [], { gate, tui })
      await session.handleLine("질문")
    } finally {
      if (previous === undefined) delete process.env.CROAKCODE_STREAM_IDLE_TIMEOUT_MS
      else process.env.CROAKCODE_STREAM_IDLE_TIMEOUT_MS = previous
    }
    expect(lines.join("")).toContain("(나) 부분 답변")
    expect(lines.join("")).toContain("30ms 동안 새 데이터를 보내지 않았습니다")
  })

  test("같은 도구 호출 3회는 TUI 대화상자로 계속 여부를 묻고 중단할 수 있다", async () => {
    const lines: string[] = []
    let asked: QuestionRequest | undefined
    const tui = {
      writeLine: (line: string) => lines.push(`${line}\n`),
      setStatus() {},
      setStatusProvider() {},
      openViewer() {},
      start() {},
      close() {},
      setTurnPreview() {},
      setSuggestion() {},
      askQuestion: async (request: QuestionRequest) => {
        asked = request
        return "중단"
      },
    }
    const gate = scriptGate([], (_body, index) =>
      index < 3 ? tool("read", { filePath: "a" }, "call_loop") : textEvents("계속했다"),
    )
    const session = await openWith("doom-loop", [], { gate, tui, interactive: true })
    await session.handleLine("loop")
    expect(asked?.question.header).toBe("doom loop")
    expect(asked?.question.options.map((option) => option.label)).toEqual(["계속", "중단"])
    expect(lines.join("")).toContain("(사용자) 중단")
    expect(lines.join("")).toContain("같은 도구 호출이 3번 반복되어 턴을 중단했다")
  })

  test("답변 중 들어온 프롬프트는 현재 턴이 끝난 뒤 순서대로 실행한다", async () => {
    const bodies: Array<{ messages: Message[] }> = []
    let releaseFirst: (() => void) | undefined
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    let calls = 0
    const gate = {
      publicKey: generateKeyPairSync("ed25519").publicKey,
      async post(_route: string, raw: unknown) {
        calls += 1
        bodies.push(raw as { messages: Message[] })
        if (calls === 1) {
          await firstGate
          return sse(textEvents("첫 답"))
        }
        return sse(textEvents("둘 답"))
      },
    }
    const lines: string[] = []
    const queued: number[] = []
    const tui = {
      writeLine: (line: string) => lines.push(`${line}\n`),
      setStatus() {},
      setStatusProvider() {},
      openViewer() {},
      start() {},
      close() {},
      setTurnPreview() {},
      setSuggestion() {},
      setQueued(count: number) {
        queued.push(count)
      },
    }
    const session = await openWith("prompt-queue", [], { gate, tui })
    const first = session.handleLine("첫")
    await Bun.sleep(20)
    expect(bodies.length).toBe(1)
    const second = session.handleLine("둘")
    await second
    expect(queued).toContain(1)
    expect(bodies.length).toBe(1)

    await session.handleLine("/compact")
    expect(lines.join("")).toContain("(대기) 답변이 끝난 뒤 실행해야 한다: /compact")

    releaseFirst?.()
    await first
    for (let i = 0; i < 20 && calls < 2; i++) await Bun.sleep(10)
    for (let i = 0; i < 20 && queued.at(-1) !== 0; i++) await Bun.sleep(10)

    expect(calls).toBe(2)
    expect(bodies[1]?.messages.filter((message) => message.role === "user").map((message) => message.content)).toEqual([
      "첫",
      "둘",
    ])
    expect(bodies[1]?.messages.some((message) => message.role === "assistant" && message.content === "첫 답")).toBe(true)
    expect(lines.join("")).toContain("(나) 첫 답")
    expect(lines.join("")).toContain("(나) 둘 답")
    expect(queued.at(-1)).toBe(0)
  })

  test("세션을 다시 열어도 게이트 대화와 허가에 같은 저장 ID를 쓴다", async () => {
    const snapshotID = "ses_saved"
    const history: Message[] = []
    const identities: string[] = []
    const bodies: CapturedBody[] = []
    writeFileSync(join(root,"resume.txt"),"saved data")
    const scripted = permitScriptGate(bodies, (_body,index) =>
      index === 0 ? tool("read",{filePath:"resume.txt"}) : textEvents("ok"))
    const gate: Gate = {...scripted,async post(...args) {
      identities.push(args[2].sid)
      if (args[0] === "/v1/execution-permits")
        expect((args[1] as {sid:string}).sid).toBe(snapshotID)
      return scripted.post(...args)
    }}
    const first = await openWith("gate-id-first", [], {gate,snapshotID,onAppend:m=>history.push(m)})
    await first.handleLine("read")
    const resumed = await openWith("gate-id-resumed", [], {gate,snapshotID,history})
    expect(resumed.id).not.toBe(first.id)
    await resumed.handleLine("hi")
    expect(identities).toEqual([snapshotID,snapshotID,snapshotID,snapshotID])
    expect(bodies[2]?.messages.some(m=>m.role==="tool" && m.content?.includes("saved data"))).toBe(true)
  })

  test("허가 없는 도구 결과 복구 알림은 기본으로 숨기고 환경 변수로 켠다", async () => {
    const history: Message[] = [
      { role: "user", content: "검색해" },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          { id: "call_search", type: "function", function: { name: "websearch", arguments: "{\"query\":\"뉴스\"}" } },
        ],
      },
      { role: "tool", content: "검색 결과", tool_call_id: "call_search" },
    ]
    const makeGate = () => {
      let calls = 0
      return {
        publicKey: generateKeyPairSync("ed25519").publicKey,
        async post() {
          calls += 1
          if (calls === 1) {
            return new Response(
              JSON.stringify({
                error: {
                  message: "[croak] 실행 허가 없이 실행한 도구의 결과가 있다: websearch.",
                  provider_specific_fields: { violation: "unpermitted_tool" },
                },
              }),
              { status: 403, headers: { "content-type": "application/json" } },
            )
          }
          return textEvents("복구됨")
        },
      }
    }
    const run = async (notice?: string, name = "permit-recovery") => {
      const lines: string[] = []
      const tui = {
        writeLine: (line: string) => lines.push(`${line}\n`),
        setStatus() {},
        setStatusProvider() {},
        openViewer() {},
        start() {},
        close() {},
        setTurnPreview() {},
        setSuggestion() {},
      }
      const previous = process.env.CROAKCODE_PERMIT_RECOVERY_NOTICE
      if (notice === undefined) delete process.env.CROAKCODE_PERMIT_RECOVERY_NOTICE
      else process.env.CROAKCODE_PERMIT_RECOVERY_NOTICE = notice
      try {
        const session = await openWith(name, [], { gate: makeGate(), history, tui })
        await session.handleLine("계속")
      } finally {
        if (previous === undefined) delete process.env.CROAKCODE_PERMIT_RECOVERY_NOTICE
        else process.env.CROAKCODE_PERMIT_RECOVERY_NOTICE = previous
      }
      return lines.join("")
    }
    try {
      expect(await run(undefined, "permit-recovery-quiet")).not.toContain("(게이트)")
      expect(await run("1", "permit-recovery-loud")).toContain("(게이트) 게이트에서 확인할 수 없는 websearch 결과를 제외하고 다시 요청한다.")
    } finally {
      resetPermitsRequiredForTests()
    }
  })

  test("이어가는 세션은 이전 대화를 TUI 로그 형식으로 돌려준다", async () => {
    const history: Message[] = [
      { role: "user", content: "이전 질문" },
      {
        role: "assistant",
        content: "이전 답변",
        tool_calls: [{ id: "call_1", type: "function", function: { name: "read", arguments: "{}" } }],
      },
      { role: "tool", content: "파일 내용", tool_call_id: "call_1" },
      { role: "user", content: "두 번째 질문" },
    ]
    const session = await openWith("history-lines", [], {
      gate: scriptGate([], () => textEvents("응답")),
      history,
    })
    expect(session.historyLines?.()).toEqual([
      "(사용자) 이전 질문",
      "(나) 이전 답변",
      "(도구) read 호출",
      "(사용자) 두 번째 질문",
    ])
  })

  test("choices('sessions')는 저장된 현재 세션을 current로 표시한다", async () => {
    const store = createHistoryStore(root, undefined, "orchestrator", { title: "현재 세션" })
    try {
      const session = await openWith("session-current", [], {
        gate: scriptGate([], () => textEvents("현재")),
        snapshotID: store.id,
      })
      const choices = await session.choices("sessions")
      expect(choices.items.find((item) => item.value === store.id)?.current).toBe(true)
    } finally {
      store.setStatus("closed")
      store.close()
    }
  })

  test("/projects switch 는 호스트에 새 세션 디렉터리를 알린다", async () => {
    const other = join(root, "other-project")
    mkdirSync(other, { recursive: true })
    const project = registerProject(other)
    const switched: string[] = []
    const session = await openWith("project-switch", [], {
      gate: scriptGate([], () => textEvents("전환")),
      onSwitchProject: (cwd) => switched.push(cwd),
    })

    await session.handleLine(`/projects switch ${project.id}`)

    expect(switched).toEqual([other])
  })

  test("/permissions 는 전역 승인 규칙을 표시하고 전역만 지운다", async () => {
    addGlobalApprovalRule("read", "*.txt")
    addApprovalRule(root, "shell", "bun test")
    const out: string[] = []
    const session = await open("permissions-global", out)

    await session.handleLine("/permissions")
    expect(out.join("")).toContain("[전역] read *.txt (allow)")
    expect(out.join("")).toContain("[프로젝트] shell bun test (allow)")

    out.length = 0
    await session.handleLine("/permissions clear global")
    expect(out.join("")).toContain("전역 승인 규칙 1개를 지웠다")
    expect(listGlobalApprovalRules()).toEqual([])
    expect(listApprovalRules(root)).toHaveLength(1)
  })

  test("/projects 와 /workspaces 는 현재 프로젝트와 추가 디렉터리를 보여준다", async () => {
    const extra = join(root, "session-workspace")
    mkdirSync(extra, { recursive: true })
    const out: string[] = []
    const session = await open("projects-command", out)
    const project = listProjects()[0]!

    await session.handleLine("/projects")
    expect(out.join("")).toContain("프로젝트")
    expect(out.join("")).toContain(project.id)
    expect(out.join("")).toContain(root)

    out.length = 0
    await session.handleLine(`/workspaces add ${extra}`)
    expect(out.join("")).toContain(extra)
    expect(listWorkspaces(project.id).map((item) => item.directory)).toContain(extra)

    out.length = 0
    await session.handleLine("/workspaces")
    expect(out.join("")).toContain("기본")
    expect(out.join("")).toContain(extra)
  })

  test("프로젝트 전체 허용은 셸 명령에도 새 세션까지 적용된다", async () => {
    const requests: ApprovalRequest[] = []
    const out: string[] = []
    const gate = permitScriptGate([], () => {
      throw new Error("셸 모드는 채팅을 호출하면 안 된다")
    })
    const session = await openWith("approval-shell-project", out, {
      gate,
      approve: async (request) => {
        requests.push(request)
        return "always-project"
      },
    })

    await session.handleLine("!bun -e \"console.log('project-shell')\"")

    expect(out.join("")).toContain("project-shell")
    expect(requests[0]?.rule).toEqual({
      permission: "shell",
      patterns: ["bun -e console.log('project-shell')"],
    })
    expect(listApprovalRules(root)).toContainEqual(
      expect.objectContaining({ permission: "shell", pattern: "bun -e console.log('project-shell')" }),
    )

    const nextRequests: ApprovalRequest[] = []
    const nextOut: string[] = []
    const nextGate = permitScriptGate([], () => {
      throw new Error("셸 모드는 채팅을 호출하면 안 된다")
    })
    const next = await openWith("approval-shell-project-next", nextOut, {
      gate: nextGate,
      approve: async (request) => {
        nextRequests.push(request)
        return "deny"
      },
    })

    await next.handleLine("!bun -e \"console.log('project-shell')\"")

    expect(nextRequests).toEqual([])
    expect(nextOut.join("")).toContain("project-shell")
  })

  test("저장된 승인 allow 도 설정의 명시적 deny 를 덮지 않는다", async () => {
    addApprovalRule(root, "write", "blocked-project.txt")
    writeFileSync(join(root, "croakcode.json"), JSON.stringify({ permission: { write: { "blocked-project.txt": "deny" } } }))
    const bodies: CapturedBody[] = []
    const prompts: string[] = []
    const gate = permitScriptGate(bodies, (_body, index) =>
      index === 0
        ? tool("write", { filePath: "blocked-project.txt", content: "x" })
        : textEvents("차단 완료"),
    )
    const session = await openWith("approval-config-deny", [], {
      gate,
      ask: async (prompt) => {
        prompts.push(prompt)
        return "y"
      },
    })

    await session.handleLine("파일 써줘")

    expect(prompts).toEqual([])
    expect(bodies[1]?.messages.findLast((message) => message.role === "tool")?.content).toContain(
      "설정 권한이 write 도구를 금지한다",
    )
    expect(existsSync(join(root, "blocked-project.txt"))).toBe(false)
  })

  test("승인 대화상자의 always-deny-project 는 프로젝트 deny 규칙을 저장한다", async () => {
    writeFileSync(join(root, "croakcode.json"), JSON.stringify({ permission: { read: "ask" } }))
    writeFileSync(join(root, "deny-forever.txt"), "다시는 읽지 않는다")
    const bodies: CapturedBody[] = []
    const gate = permitScriptGate(bodies, (_body, index) =>
      index === 0
        ? tool("read", { filePath: "deny-forever.txt" })
        : textEvents("차단 완료"),
    )
    const session = await openWith("approval-deny-project", [], {
      gate,
      approve: async () => "always-deny-project",
    })

    await session.handleLine("파일 읽어줘")

    expect(listApprovalRules(root)).toContainEqual(
      expect.objectContaining({ permission: "read", pattern: "deny-forever.txt", action: "deny" }),
    )
    expect(bodies[1]?.messages.findLast((message) => message.role === "tool")?.content).toContain(
      "사용자가 read 도구 실행을 거부했다",
    )

    const nextBodies: CapturedBody[] = []
    const nextApprovals: ApprovalRequest[] = []
    const next = await openWith("approval-deny-project-next", [], {
      gate: permitScriptGate(nextBodies, (_body, index) =>
        index === 0
          ? tool("read", { filePath: "deny-forever.txt" })
          : textEvents("여전히 차단"),
      ),
      approve: async (request) => {
        nextApprovals.push(request)
        return "once"
      },
    })

    await next.handleLine("파일 읽어줘")
    expect(nextApprovals).toEqual([])
    expect(nextBodies[1]?.messages.findLast((message) => message.role === "tool")?.content).toContain(
      "설정 권한이 read 도구를 금지한다",
    )
  })

  test("/permissions 는 프로젝트 승인 규칙을 보여주고 지운다", async () => {
    addApprovalRule(root, "read", "a.txt")
    addApprovalRule(root, "shell", "bun test")
    const out: string[] = []
    const session = await open("permissions-command", out)

    await session.handleLine("/permissions")
    expect(out.join("")).toContain("read a.txt (allow)")
    expect(out.join("")).toContain("shell bun test (allow)")

    const first = listApprovalRules(root)[0]!
    out.length = 0
    await session.handleLine(`/permissions remove ${first.id}`)
    expect(out.join("")).toContain(`승인 규칙 #${first.id}를 지웠다`)
    expect(listApprovalRules(root).map((rule) => rule.pattern)).toEqual(["bun test"])

    out.length = 0
    await session.handleLine("/permissions clear")
    expect(out.join("")).toContain("프로젝트 승인 규칙 1개를 지웠다")
    expect(listApprovalRules(root)).toEqual([])
  })

  test("permission allow 는 셸 허용목록 밖 명령도 승인 없이 실행한다", async () => {
    writeFileSync(join(root, "croakcode.json"), JSON.stringify({ permission: { shell: { "bun *": "allow" } } }))
    const bodies: CapturedBody[] = []
    const out: string[] = []
    const prompts: string[] = []
    const gate = permitScriptGate(bodies, (_body, index) =>
      index === 0
        ? tool("shell", { command: "bun", args: ["-e", "console.log('permission-allowed')"] })
        : textEvents("실행 완료"),
    )
    const session = await openWith("permission-allow", out, {
      gate,
      ask: async (prompt) => {
        prompts.push(prompt)
        return "n"
      },
    })

    await session.handleLine("실행해줘")

    expect(prompts).toEqual([])
    expect(bodies[1]?.messages.findLast((message) => message.role === "tool")?.content).toContain("permission-allowed")
  })
})

describe("plan", () => {
  test("planner 가 plan 도구로 승인받아 orchestrator 로 전환한다", async () => {
    const bodies: CapturedBody[] = []
    const out: string[] = []
    const agents: string[] = []
    const gate = scriptGate(bodies, (body, index) => {
      if (index === 0) return tool("plan", {})
      return textEvents(index === 1 ? "계획을 마쳤다" : "구현을 시작한다")
    })
    const session = await openWith("plan", out, {
      agent: "planner",
      gate,
      onAgent: (name) => agents.push(name),
      ask: async () => "예",
    })

    await session.handleLine("계획을 세워")

    expect(names(bodies[0] ?? { messages: [] })).toContain("plan")
    expect(names(bodies[0] ?? { messages: [] })).not.toContain("write")
    expect(bodies[1]?.messages.findLast((message) => message.role === "tool")?.content).toContain("승인했다")
    expect(agents).toEqual(["orchestrator"])
    expect(out.join("")).toContain("에이전트: orchestrator")

    await session.handleLine("이제 구현해")
    expect(names(bodies[2] ?? { messages: [] })).toContain("write")
    expect(names(bodies[2] ?? { messages: [] })).not.toContain("plan")
    expect(out.join("")).toContain("구현을 시작한다")
  })

  test("거절하면 planner 에 남는다", async () => {
    const bodies: CapturedBody[] = []
    const out: string[] = []
    const agents: string[] = []
    const gate = scriptGate(bodies, (body, index) =>
      index === 0 ? tool("plan", {}) : textEvents("계획을 더 다듬는다"),
    )
    const session = await openWith("plan-no", out, {
      agent: "planner",
      gate,
      onAgent: (name) => agents.push(name),
      ask: async () => "아니오",
    })

    await session.handleLine("계획을 세워")
    expect(bodies[1]?.messages.findLast((message) => message.role === "tool")?.content).toContain("계속 다듬기")
    expect(agents).toEqual([])
    expect(out.join("")).not.toContain("에이전트: orchestrator")
  })
})

describe("instructions", () => {
  test("AGENTS.md 와 설정 instructions 를 시스템 프롬프트에 넣는다", async () => {
    writeFileSync(join(root, "AGENTS.md"), "PROJECT RULE 123")
    writeFileSync(join(root, "EXTRA.md"), "EXTRA RULE 456")
    writeFileSync(join(root, "croakcode.json"), JSON.stringify({ instructions: ["EXTRA.md"] }))
    const bodies: CapturedBody[] = []
    const session = await openWith("instructions", [], {
      gate: scriptGate(bodies, () => textEvents("응답")),
    })

    await session.handleLine("안녕")

    const system = String(bodies[0]?.messages[0]?.content ?? "")
    expect(system).toContain("[프로젝트 지시문]")
    expect(system).toContain("PROJECT RULE 123")
    expect(system).toContain("EXTRA RULE 456")
    expect(system).toContain("질문이나 분석만 요청받았으면")
    const shell = bodies[0]?.tools?.find((tool) => tool.function?.name === "shell")
    expect(shell?.function?.description).toContain("글롭(*) 확장은 지원하지 않는다")
  })
})

describe("agent roles", () => {
  test("기본 역할은 orchestrator이고 시스템 프롬프트에 반영된다", async () => {
    const bodies: CapturedBody[] = []
    const out: string[] = []
    const session = await openWith("agent-default", out, {
      gate: scriptGate(bodies, () => textEvents("응답")),
    })

    expect(session.transcript().join("")).toContain("에이전트: orchestrator")
    await session.handleLine("안녕")

    expect(bodies[0]?.messages[0]).toMatchObject({ role: "system" })
    expect(bodies[0]?.messages[0]?.content).toContain("orchestrator")
    expect(names(bodies[0] ?? { messages: [] })).toContain("task")
    expect(names(bodies[0] ?? { messages: [] })).not.toContain("plan")
  })

  test("/agents 는 역할을 바꾸고 이후 도구와 시스템 프롬프트를 제한한다", async () => {
    const bodies: CapturedBody[] = []
    const out: string[] = []
    const changed: string[] = []
    const session = await openWith("agent-switch", out, {
      gate: scriptGate(bodies, () => textEvents("계획")),
      onAgent: (name) => changed.push(name),
    })

    await session.handleLine("/agents planner")
    expect(session.transcript().join("")).toContain("에이전트: planner")
    expect(changed).toEqual(["planner"])

    await session.handleLine("계획을 세워")
    const tools = names(bodies[0] ?? { messages: [] })
    expect(tools).toContain("read")
    expect(tools).toContain("glob")
    expect(tools).not.toContain("write")
    expect(tools).not.toContain("edit")
    expect(tools).not.toContain("shell")
    expect(tools).not.toContain("task")
    expect(bodies[0]?.messages[0]?.content).toContain("planner")
  })

  test("cycleAgent 는 subagent 를 건너뛰고 다음/이전 역할로 순환한다", async () => {
    const bodies: CapturedBody[] = []
    const out: string[] = []
    const changed: string[] = []
    const session = await openWith("agent-cycle", out, {
      gate: scriptGate(bodies, () => textEvents("응답")),
      onAgent: (name) => changed.push(name),
    })

    session.cycleAgent()
    expect(session.transcript().join("")).toContain("에이전트: planner")
    expect(changed).toEqual(["planner"])

    session.cycleAgent(-1)
    expect(session.transcript().join("")).toContain("에이전트: orchestrator")
    expect(changed).toEqual(["planner", "orchestrator"])

    session.cycleAgent(-1)
    expect(session.transcript().join("")).toContain("에이전트: product-planner")
    expect(changed).toEqual(["planner", "orchestrator", "product-planner"])
  })

  test("choices 는 대화상자용 역할 목록과 현재 역할을 돌려준다", async () => {
    const session = await openWith("agent-choices", [], {
      gate: scriptGate([], () => textEvents("응답")),
    })
    const result = await session.choices("agents")
    const current = result.items.filter((item) => item.current)
    expect(current.map((item) => item.value)).toEqual(["orchestrator"])
    expect(result.items.map((item) => item.value)).toContain("planner")
    expect(result.items.find((item) => item.value === "planner")?.description).toBeTruthy()
  })

  test("choices 는 공급자 목록과 존재하지 않는 세션 뷰를 처리한다", async () => {
    const session = await openWith("provider-choices", [], {
      gate: scriptGate([], () => textEvents("응답")),
    })
    const providers = await session.choices("providers")
    expect(providers.items.map((item) => item.value)).toContain("litellm-head")
    expect(providers.note).toContain("게이트 로그인")
    expect(session.historyView("ses_missing")).toBeNull()
  })

  test("모르는 역할은 시작과 /agents 모두에서 거부된다", async () => {
    const input = new PassThrough()
    await expect(
      startSession({
        name: "agent-unknown",
        input: input as unknown as NodeJS.ReadableStream,
        output: output([]),
        cwd: root,
        agent: "nope",
      }),
    ).rejects.toThrow(/알 수 없는 에이전트 역할/)

    const out: string[] = []
    const session = await openWith("agent-unknown-command", out, {
      gate: scriptGate([], () => textEvents("응답")),
    })
    out.length = 0
    await session.handleLine("/agents nope")
    expect(out.join("")).toContain("알 수 없는 에이전트 역할")
    await session.handleLine("/agents")
    expect(session.transcript().join("\n")).toContain("현재 에이전트: orchestrator")
  })
})

describe("task delegation", () => {
  test("orchestrator 가 explorer 에게 위임하고 최종 텍스트만 받는다", async () => {
    const bodies: CapturedBody[] = []
    const out: string[] = []
    const gate = scriptGate(bodies, (body, index) => {
      if (index === 0) {
        return tool("task", { description: "README 조사", prompt: "README를 조사해", subagent_type: "explorer" })
      }
      if (index === 1) return textEvents("탐색 결과")
      return textEvents("통합 완료")
    })
    const session = await openWith("delegate-explorer", out, { gate })

    await session.handleLine("README를 조사해")

    const transcript = session.transcript().join("\n")
    expect(transcript).toContain("(위임) explorer: README 조사")
    expect(transcript).toContain("(위임 완료) explorer: 탐색 결과")
    expect(transcript).toContain("(나) 통합 완료")
    expect(bodies[1]?.messages[0]?.content).toContain("explorer")
    expect(bodies[1]?.messages[0]?.content).toContain("깊이 1/3")
    const childTools = names(bodies[1] ?? { messages: [] })
    expect(childTools).toContain("read")
    expect(childTools).not.toContain("task")
    expect(childTools).not.toContain("ListAgents")
    expect(childTools).not.toContain("SendMessage")
    const toolResult = bodies[2]?.messages.find((message) => message.role === "tool")
    expect(toolResult?.content).toContain("<task agent=\"explorer\" state=\"completed\" id=\"tsk_")
    expect(toolResult?.content).toContain("탐색 결과")
  })

  test("한 턴에 여러 task 호출을 병렬 실행하고 결과 순서를 유지한다", async () => {
    const bodies: CapturedBody[] = []
    let active = 0
    let maxActive = 0
    const gate: Gate = {
      publicKey: null as unknown as Gate["publicKey"],
      async post(route, raw) {
        if (route !== "/v1/chat/completions") throw new Error(`unexpected route: ${route}`)
        const body = raw as CapturedBody
        bodies.push(body)
        const system = String(body.messages[0]?.content ?? "")
        if (system.includes("[위임 컨텍스트]")) {
          active += 1
          maxActive = Math.max(maxActive, active)
          await sleep(40)
          active -= 1
          const prompt = String(body.messages[1]?.content ?? "")
          return sse(textEvents(prompt.includes("A 작업") ? "A 결과" : "B 결과"))
        }
        if (body.messages.some((message) => message.role === "tool")) return sse(textEvents("통합 완료"))
        return sse(
          multiTool([
            { name: "task", args: { description: "A 조사", prompt: "A 작업", subagent_type: "explorer" } },
            { name: "task", args: { description: "B 조사", prompt: "B 작업", subagent_type: "explorer" } },
          ]),
        )
      },
    }
    const session = await openWith("delegate-parallel", [], { gate })

    await session.handleLine("둘 다 조사해")

    expect(maxActive).toBe(2)
    const transcript = session.transcript().join("\n")
    expect(transcript.indexOf("(위임 완료) explorer: A 결과")).toBeLessThan(
      transcript.indexOf("(위임 완료) explorer: B 결과"),
    )
    const results = (bodies.at(-1)?.messages ?? [])
      .filter((message) => message.role === "tool")
      .map((message) => String(message.content))
    expect(results).toHaveLength(2)
    expect(results[0]).toContain("A 결과")
    expect(results[1]).toContain("B 결과")
  })

  test("하위 에이전트 도구는 부모와 자식 역할의 교집합이다", async () => {
    const bodies: CapturedBody[] = []
    const gate = scriptGate(bodies, (body, index) => {
      if (index === 0) {
        return tool("task", { description: "계획", prompt: "계획을 세워", subagent_type: "planner" })
      }
      if (index === 1) return textEvents("계획 결과")
      return textEvents("완료")
    })
    const session = await openWith("delegate-planner", [], { gate })

    await session.handleLine("계획을 위임해")

    const childTools = names(bodies[1] ?? { messages: [] })
    expect(childTools).toEqual(expect.arrayContaining(["read", "glob", "grep"]))
    expect(childTools).not.toContain("write")
    expect(childTools).not.toContain("edit")
    expect(childTools).not.toContain("apply_patch")
    expect(childTools).not.toContain("shell")
    expect(childTools).not.toContain("task")
  })

  test("위임 깊이는 3단계에서 멈추고 그 아래에는 task 를 주지 않는다", async () => {
    const bodies: CapturedBody[] = []
    let calls = 0
    const gate = scriptGate(bodies, (body) => {
      const system = String(body.messages[0]?.content ?? "")
      const match = /깊이 (\d+)\/3/.exec(system)
      const depth = match ? Number(match[1]) : 0
      const hasTool = body.messages.some((message) => message.role === "tool")
      if (depth < 3 && !hasTool) {
        calls += 1
        return tool("task", { description: `깊이 ${depth}`, prompt: "계속", subagent_type: "orchestrator" }, `call_${calls}`)
      }
      return textEvents(`깊이 ${depth} 완료`)
    })
    const session = await openWith("delegate-depth", [], { gate })

    await session.handleLine("깊이를 시험해")

    expect(calls).toBe(3)
    expect(bodies).toHaveLength(7)
    const deepest = names(bodies[3] ?? { messages: [] })
    expect(deepest).not.toContain("task")
    const transcript = session.transcript().join("\n")
    expect(transcript.match(/\(위임\) orchestrator/g)).toHaveLength(3)
    expect(transcript).toContain("(나) 깊이 0 완료")
  })

  test("모르는 하위 역할은 위임하지 않고 오류를 도구 결과로 돌려준다", async () => {
    const bodies: CapturedBody[] = []
    const gate = scriptGate(bodies, (body, index) => {
      if (index === 0) {
        return tool("task", { description: "없는 역할", prompt: "해봐", subagent_type: "nope" })
      }
      return textEvents("위임 실패 확인")
    })
    const session = await openWith("delegate-unknown", [], { gate })

    await session.handleLine("없는 역할에 위임해")

    const toolResult = bodies[1]?.messages.find((message) => message.role === "tool")
    expect(toolResult?.content).toContain("알 수 없는 에이전트 역할")
    expect(session.transcript().join("\n")).not.toContain("(위임) nope")
    expect(session.transcript().join("\n")).toContain("(나) 위임 실패 확인")
  })

  test("개발자 역할은 task 를 쓰지 않는다", async () => {
    const bodies: CapturedBody[] = []
    const session = await openWith("delegate-developer", [], {
      agent: "developer-full",
      gate: scriptGate(bodies, () => textEvents("구현 완료")),
    })

    await session.handleLine("구현해")
    expect(names(bodies[0] ?? { messages: [] })).not.toContain("task")
    await session.handleLine("/agents developer-full")
    const output = session.transcript().join("\n")
    const toolsLine = output.split("\n").findLast((line) => line.startsWith("이 역할의 도구:")) ?? ""
    expect(toolsLine).toContain("write")
    expect(toolsLine).not.toContain("task")
  })

  test("완료한 태스크는 결과와 감사 이벤트를 영속화한다", async () => {
    const bodies: CapturedBody[] = []
    const out: string[] = []
    const gate = permitScriptGate(bodies, (body, index) => {
      if (index === 0) {
        return tool("task", { description: "감사 대상", prompt: "조사해", subagent_type: "explorer" })
      }
      if (index === 1) {
        return tool("glob", { pattern: "secret-needle-*" }, "call_glob")
      }
      if (index === 2) return textEvents("감사 결과")
      return textEvents("통합 완료")
    })
    const session = await openWith("delegate-persist", out, { gate })

    await session.handleLine("조사해")

    const tasks = session.tasks()
    expect(tasks).toHaveLength(1)
    expect(tasks[0]?.status).toBe("completed")
    expect(tasks[0]?.agent).toBe("explorer")
    expect(tasks[0]?.result).toBe("감사 결과")
    expect(tasks[0]?.endedAt).not.toBeNull()
    const view = session.taskView(tasks[0]!.id) ?? ""
    expect(view).toContain("결과:")
    expect(view).toContain("감사 결과")
    expect(view).toContain("run.started")
    expect(view).toContain("run.ended")
    expect(view).toContain("tool.allowed")
    expect(view).toContain("permit.verified")
    expect(view).toContain("tool=glob")
    expect(view).toContain("principal=explorer")
    expect(view).toContain("nonce=")
    expect(view).toContain("policy=")
    // 감사 테이블에는 도구 인자를 남기지 않는다(AU-INV-3).
    expect(view).not.toContain("secret-needle")

    out.length = 0
    await session.handleLine("/tasks")
    expect(out.join("")).toContain(tasks[0]!.id)
    expect(out.join("")).toContain("completed")
  })

  test("위임 라운드 한도는 실패 상태로 요약과 재개 이력을 보존한다", async () => {
    const bodies: CapturedBody[] = []
    writeFileSync(join(root, "croakcode.json"), JSON.stringify({
      agent: {
        explorer: {
          description: "조사",
          mode: "all",
          prompt: "EXPLORER PROMPT",
          maxToolRounds: 16,
          deny: ["write", "edit", "apply_patch", "shell", "task", "repo_clone", "mcp"],
        },
      },
    }))
    const gate = permitScriptGate(bodies, (_body, index) => {
      if (index === 0) return tool("task", { description: "긴 조사", prompt: "계속 조사", subagent_type: "explorer" })
      if (index <= 16) return tool("glob", { pattern: `source-${index}*` })
      if (index === 17) return textEvents("조사 중간 결과")
      return textEvents("상위 결과")
    })
    const session = await openWith("delegate-limited", [], { gate })

    await session.handleLine("조사를 맡겨")

    expect(bodies[17]?.tool_choice).toBe("none")
    const task = session.tasks()[0]!
    expect(task).toMatchObject({ status: "failed", error: "tool_round_limit" })
    expect(getTask(task.id)?.messages?.at(-1)?.content).toContain("조사 중간 결과")
    const result = bodies[18]?.messages.findLast((message) => message.role === "tool")
    expect(result?.content).toContain(`state="failed" id="${task.id}"`)
    expect(result?.content).toContain("조사 중간 결과")
  })

  test("task_id 로 같은 하위 세션의 대화를 이어간다", async () => {
    const bodies: CapturedBody[] = []
    const gate = scriptGate(bodies, (body, index) => {
      if (index === 0) {
        return tool("task", { description: "첫 조사", prompt: "첫 작업", subagent_type: "explorer" })
      }
      if (index === 1) return textEvents("첫 결과")
      if (index === 2) {
        const toolMessage = [...body.messages].reverse().find((message) => message.role === "tool")
        const id = /<task [^>]*id="([^"]+)"/.exec(String(toolMessage?.content ?? ""))?.[1]
        expect(id).toBeTruthy()
        return tool("task", {
          task_id: id,
          description: "이어 조사",
          prompt: "이어 작업",
          subagent_type: "explorer",
        })
      }
      if (index === 3) return textEvents("이어 결과")
      return textEvents("완료")
    })
    const session = await openWith("delegate-resume", [], { gate })

    await session.handleLine("이어서 조사해")

    const tasks = session.tasks()
    expect(tasks).toHaveLength(1)
    expect(tasks[0]?.status).toBe("completed")
    expect(tasks[0]?.result).toBe("이어 결과")
    const resumed = bodies[3]?.messages ?? []
    expect(resumed.filter((message) => message.role === "user").map((message) => message.content)).toEqual([
      "첫 작업",
      "이어 작업",
    ])
    expect(resumed.some((message) => message.role === "assistant" && message.content === "첫 결과")).toBe(true)
    expect(session.transcript().join("\n")).toContain("(위임 재개) explorer: 이어 조사")
  })

  test("백그라운드 완료 결과를 다음 턴 시스템 프롬프트에 한 번 알린다", async () => {
    const bodies: CapturedBody[] = []
    let parentCalls = 0
    const gate: Gate = {
      publicKey: null as unknown as Gate["publicKey"],
      async post(route, raw) {
        if (route !== "/v1/chat/completions") throw new Error(`unexpected route: ${route}`)
        const body = raw as CapturedBody
        bodies.push(body)
        const system = String(body.messages[0]?.content ?? "")
        if (system.includes("[위임 컨텍스트]")) {
          await sleep(20)
          return sse(textEvents("백그라운드 결과"))
        }
        parentCalls += 1
        if (parentCalls === 1) {
          return sse(
            tool("task", {
              description: "뒤 작업",
              prompt: "백그라운드로 조사해",
              subagent_type: "explorer",
              background: true,
            }),
          )
        }
        return sse(textEvents("알림 확인"))
      },
    }
    const session = await openWith("delegate-background", [], { gate })

    await session.handleLine("백그라운드로 조사해")
    for (let i = 0; i < 50 && session.tasks()[0]?.status === "running"; i += 1) await sleep(20)
    expect(session.tasks()[0]?.status).toBe("completed")
    expect(session.transcript().join("\n")).toContain("(백그라운드 완료) explorer: 백그라운드 결과")

    bodies.length = 0
    await session.handleLine("계속")
    const system = String(bodies[0]?.messages[0]?.content ?? "")
    expect(system).toContain("[백그라운드 태스크 알림]")
    expect(system).toContain("백그라운드 결과")

    // 알림은 한 번만 주입한다.
    bodies.length = 0
    await session.handleLine("또 계속")
    expect(String(bodies[0]?.messages[0]?.content ?? "")).not.toContain("[백그라운드 태스크 알림]")
  })

  test("실행 중인 백그라운드 태스크를 /tasks cancel 로 취소하고 감사에 남긴다", async () => {
    let parentCalls = 0
    const gate: Gate = {
      publicKey: null as unknown as Gate["publicKey"],
      async post(route, raw, _identity, _timeout, _headers, signal) {
        if (route !== "/v1/chat/completions") throw new Error(`unexpected route: ${route}`)
        const body = raw as CapturedBody
        const system = String(body.messages[0]?.content ?? "")
        if (system.includes("[위임 컨텍스트]")) {
          return await new Promise<Response>((resolve, reject) => {
            const timer = setTimeout(() => resolve(sse(textEvents("늦은 결과"))), 500)
            signal?.addEventListener(
              "abort",
              () => {
                clearTimeout(timer)
                reject(new DOMException("aborted", "AbortError"))
              },
              { once: true },
            )
          })
        }
        parentCalls += 1
        if (parentCalls === 1) {
          return sse(
            tool("task", {
              description: "긴 작업",
              prompt: "오래 걸려",
              subagent_type: "explorer",
              background: true,
            }),
          )
        }
        return sse(textEvents("시작함"))
      },
    }
    const session = await openWith("delegate-cancel", [], { gate })

    await session.handleLine("오래 걸리는 작업을 맡겨")
    const task = session.tasks()[0]
    expect(task?.status).toBe("running")
    await session.handleLine(`/tasks cancel ${task!.id}`)
    for (let i = 0; i < 50 && session.tasks()[0]?.status === "running"; i += 1) await sleep(20)

    expect(session.tasks()[0]?.status).toBe("cancelled")
    expect(getTaskRun(task!.id)?.status).toBe("cancelled")
    expect(session.transcript().join("\n")).toContain(`태스크 취소: ${task!.id}`)
    const view = session.taskView(task!.id) ?? ""
    expect(view).toContain("run.aborted")
    expect(view).toContain("cancelled")
  })

  test("/tasks revoke 는 실행 중 태스크의 principal과 grant를 폐기한다", async () => {
    let parentCalls = 0
    const gate: Gate = {
      publicKey: null as unknown as Gate["publicKey"],
      async post(route, raw, _identity, _timeout, _headers, signal) {
        if (route !== "/v1/chat/completions") throw new Error(`unexpected route: ${route}`)
        const body = raw as CapturedBody
        const system = String(body.messages[0]?.content ?? "")
        if (system.includes("[위임 컨텍스트]")) {
          return await new Promise<Response>((resolve, reject) => {
            const timer = setTimeout(() => resolve(sse(textEvents("늦은 결과"))), 500)
            signal?.addEventListener(
              "abort",
              () => {
                clearTimeout(timer)
                reject(new DOMException("aborted", "AbortError"))
              },
              { once: true },
            )
          })
        }
        parentCalls += 1
        if (parentCalls === 1) {
          return sse(
            tool("task", {
              description: "폐기할 작업",
              prompt: "오래 걸려",
              subagent_type: "explorer",
              background: true,
            }),
          )
        }
        return sse(textEvents("시작함"))
      },
    }
    const session = await openWith("delegate-revoke", [], { gate })

    await session.handleLine("폐기할 작업을 맡겨")
    const task = session.tasks()[0]
    expect(task?.status).toBe("running")
    await session.handleLine(`/tasks revoke ${task!.id}`)
    expect(session.transcript().join("\n")).toContain(`태스크 principal 폐기: ${task!.id}`)
    for (let i = 0; i < 50 && session.tasks()[0]?.status === "running"; i += 1) await sleep(20)

    expect(session.tasks()[0]?.status).toBe("cancelled")
    expect(getPrincipal(task!.principalId)?.status).toBe("revoked")
    expect(listTaskGrants(task!.id)[0]?.status).toBe("revoked")
    expect(taskAuthorityDenial(task!.id, "read")).toBe("principal_revoked")
    const view = session.taskView(task!.id) ?? ""
    expect(view).toContain("principal.revoked")
    expect(view).toContain("grant-caps=")
  })

  test("태스크 결과는 위임한 세션에만 전달 가능하다", () => {
    const task = createTask({
      parentSessionId: "ses_delegator",
      agent: "explorer",
      description: "전달 가드",
      prompt: "결과를 내라",
    })
    expect(taskDeliverable(task.id, "ses_delegator")).toBe(true)
    expect(taskDeliverable(task.id, "ses_other")).toBe(false)
    expect(taskDeliverable("tsk_missing", "ses_delegator")).toBe(false)

    const child = createTask({
      parentSessionId: "ses_delegator",
      parentTaskId: task.id,
      agent: "explorer",
      description: "중첩 전달 가드",
      prompt: "결과를 내라",
    })
    expect(taskDeliverable(child.id, "ses_delegator")).toBe(true)
    expect(taskDeliverable(child.id, "ses_other")).toBe(false)
    expect(() =>
      createTask({
        parentSessionId: "ses_delegator",
        parentTaskId: "tsk_missing",
        agent: "explorer",
        description: "부모 없는 전달 가드",
        prompt: "결과를 내라",
      }),
    ).toThrow("parent_missing")
  })

  test("위임 run·grant를 발급하고 재개·종료 상태를 반영한다", () => {
    const task = createTask({
      parentSessionId: "ses_registry",
      agent: "explorer",
      description: "레지스트리",
      prompt: "조사해",
      depth: 1,
    })
    const root = getActiveRun("ses_registry")
    expect(root).toMatchObject({ kind: "session", sessionId: "ses_registry", status: "running", parentRunId: null })
    const run = getTaskRun(task.id)
    expect(task.runId).toBe(run?.id)
    expect(run).toMatchObject({
      taskId: task.id,
      kind: "task",
      principalId: task.principalId,
      sessionId: task.id,
      parentRunId: root?.id,
      grantId: task.grantId,
      status: "running",
    })
    expect(run?.policyRevision).toMatch(/^[0-9a-f]{12}$/)

    const grant = listTaskGrants(task.id)[0]
    expect(grant).toMatchObject({
      id: task.grantId,
      delegatorPrincipalId: root?.principalId,
      delegateePrincipalId: task.principalId,
      parentRunId: root?.id,
      childRunId: task.runId,
      depth: 1,
      status: "active",
    })

    recordTaskAudit({ eventType: "run.started", taskId: task.id, parentSessionId: "ses_registry" })
    expect(listTaskAudit(task.id).findLast((event) => event.eventType === "run.started")).toMatchObject({
      runId: task.runId,
      parentRunId: root?.id,
      grantId: task.grantId,
    })

    const child = createTask({
      parentSessionId: "ses_registry",
      parentTaskId: task.id,
      agent: "general",
      description: "중첩 레지스트리",
      prompt: "이어서 조사해",
      depth: 2,
    })
    const childRun = getTaskRun(child.id)
    expect(childRun?.parentRunId).toBe(task.runId)
    expect(listTaskGrants(child.id)[0]).toMatchObject({
      delegatorPrincipalId: task.principalId,
      delegateePrincipalId: child.principalId,
      parentGrantId: task.grantId,
      parentRunId: task.runId,
      childRunId: child.runId,
      depth: 2,
    })

    finishTask(task.id, "completed", { result: "끝" })
    expect(getTaskRun(task.id)?.status).toBe("completed")
    expect(listTaskGrants(task.id)[0]?.status).toBe("completed")
    restartTask(task.id, { prompt: "다시", background: false, messages: null })
    expect(getTaskRun(task.id)?.status).toBe("running")
    expect(listTaskGrants(task.id)[0]?.status).toBe("active")
  })

  test("principal 폐기는 하위 grant와 실행 중 태스크를 연쇄 폐기한다", () => {
    const parent = createTask({
      parentSessionId: "ses_revoke",
      agent: "explorer",
      description: "폐기 루트",
      prompt: "조사해",
      depth: 1,
    })
    const child = createTask({
      parentSessionId: "ses_revoke",
      parentTaskId: parent.id,
      agent: "general",
      description: "폐기 자식",
      prompt: "이어서 조사해",
      depth: 2,
    })
    expect(getPrincipal(parent.principalId)).toMatchObject({
      status: "active",
      ownerId: getActiveRun("ses_revoke")?.principalId,
    })
    expect(getPrincipal(child.principalId)?.ownerId).toBe(parent.principalId)
    expect(taskAuthorityDenial(parent.id, "read")).toBeNull()

    const revoked = revokeTaskPrincipal(parent.id, "test_revoke")
    expect(revoked.revoked).toBe(true)
    expect(revoked.grantIds).toHaveLength(2)
    expect(getPrincipal(parent.principalId)?.status).toBe("revoked")
    // 자식 principal 자체는 남지만 owner가 폐기돼 권한 사슬이 끊긴다.
    expect(getPrincipal(child.principalId)).toMatchObject({ status: "active", ownerId: parent.principalId })
    expect(getTask(parent.id)?.status).toBe("cancelled")
    expect(getTask(child.id)?.status).toBe("cancelled")
    expect(getTaskRun(parent.id)?.status).toBe("aborted")
    expect(getGrant(parent.grantId)?.status).toBe("revoked")
    expect(getGrant(child.grantId)?.status).toBe("revoked")
    expect(taskAuthorityDenial(parent.id, "read")).toBe("principal_revoked")
    expect(taskAuthorityDenial(child.id, "read")).toBe("principal_inactive")

    const again = revokeTaskPrincipal(parent.id, "test_revoke")
    expect(again.revoked).toBe(false)
    const audit = listTaskAudit(parent.id)
    expect(audit.find((event) => event.eventType === "principal.created")?.principalId).toBe(parent.principalId)
    expect(audit.find((event) => event.eventType === "grant.issued")?.principalId).toBe(parent.principalId)
    expect(audit.some((event) => event.eventType === "principal.revoked")).toBe(true)
    expect(() => restartTask(parent.id, { prompt: "다시", background: false, messages: null })).toThrow(
      "principal_revoked",
    )
  })

  test("grant 만료는 실행 권한과 자식 재개를 막는다", async () => {
    const parent = createTask({
      parentSessionId: "ses_expiry",
      agent: "explorer",
      description: "만료 부모",
      prompt: "조사해",
      depth: 1,
      grantTtlMs: 500,
    })
    const child = createTask({
      parentSessionId: "ses_expiry",
      parentTaskId: parent.id,
      agent: "general",
      description: "만료 자식",
      prompt: "이어서 조사해",
      depth: 2,
    })
    const childGrant = listTaskGrants(child.id)[0]!
    expect(childGrant.expiresAt).toBeLessThanOrEqual(getGrant(parent.grantId)!.expiresAt)
    expect(taskAuthorityDenial(child.id, "read")).toBeNull()

    await sleep(childGrant.expiresAt - Date.now() + 50)
    expect(taskAuthorityDenial(child.id, "read")).toBe("grant_expired")
    expect(getGrant(child.grantId)?.status).toBe("expired")
    expect(listTaskAudit(child.id).some((event) => event.eventType === "grant.expired")).toBe(true)
    finishTask(child.id, "cancelled")
    expect(() => restartTask(child.id, { prompt: "다시", background: false, messages: null })).toThrow(
      "parent_grant_expired",
    )
  })

  test("grant capability는 허용 목록 밖 도구와 상승 위임을 거부한다", () => {
    const parent = createTask({
      parentSessionId: "ses_caps",
      agent: "explorer",
      description: "권한 부모",
      prompt: "읽어",
      depth: 1,
      capabilities: ["read"],
    })
    expect(listTaskGrants(parent.id)[0]?.capabilities).toEqual([
      { permission: "read", pattern: "*", action: "allow" },
    ])
    expect(taskAuthorityDenial(parent.id, "read")).toBeNull()
    expect(taskAuthorityDenial(parent.id, "shell")).toBe("grant_capability")
    expect(() =>
      createTask({
        parentSessionId: "ses_caps",
        parentTaskId: parent.id,
        agent: "general",
        description: "권한 상승",
        prompt: "셸도 써",
        depth: 2,
        capabilities: ["read", "shell"],
      }),
    ).toThrow("capability_escalation")
    const child = createTask({
      parentSessionId: "ses_caps",
      parentTaskId: parent.id,
      agent: "general",
      description: "권한 상속",
      prompt: "읽어",
      depth: 2,
      capabilities: ["read"],
    })
    expect(listTaskGrants(child.id)[0]).toMatchObject({
      capabilities: [{ permission: "read", pattern: "*", action: "allow" }],
      parentGrantId: parent.grantId,
    })
    const noTools = createTask({
      parentSessionId: "ses_caps",
      parentTaskId: parent.id,
      agent: "general",
      description: "도구 없음",
      prompt: "아무것도 하지 마",
      depth: 2,
      capabilities: [],
    })
    expect(listTaskGrants(noTools.id)[0]?.capabilities).toEqual([])
    expect(taskAuthorityDenial(noTools.id, "read")).toBe("grant_capability")
  })

  test("세션 run은 하나만 활성이고 루트 principal을 재사용한다", () => {
    const first = beginSessionRun({ sessionId: "ses_run_life", agent: "build" })
    expect(getActiveRun("ses_run_life")?.id).toBe(first.id)
    expect(beginSessionRun({ sessionId: "ses_run_life", agent: "build" }).id).toBe(first.id)
    expect(endSessionRun("ses_run_life", "completed")).toBe(true)
    expect(endSessionRun("ses_run_life", "completed")).toBe(false)
    expect(getActiveRun("ses_run_life")).toBeNull()
    expect(listSessionRuns("ses_run_life")[0]).toMatchObject({ id: first.id, status: "completed" })

    const next = beginSessionRun({ sessionId: "ses_run_life", agent: "build" })
    expect(next.id).not.toBe(first.id)
    expect(next.principalId).toBe(first.principalId)
    expect(getActiveRun("ses_run_life")?.id).toBe(next.id)
  })

  test("위임 권한은 run·grant·scope 교집합으로 fail-closed 계산한다", () => {
    const task = createTask({
      parentSessionId: "ses_effective",
      agent: "general",
      description: "유효 권한",
      prompt: "읽어",
      depth: 1,
      capabilities: [
        { permission: "read", pattern: "*", action: "allow" },
        { permission: "edit", pattern: "*", action: "ask" },
      ],
      scope: { paths: ["/work/src"] },
    })
    expect(
      taskAuthorityDecision(task.id, "read", { patterns: ["/work/src/a.ts"], paths: ["/work/src/a.ts"] }),
    ).toMatchObject({ action: "allow" })
    expect(
      taskAuthorityDecision(task.id, "read", { patterns: ["/work/secret.txt"], paths: ["/work/secret.txt"] }),
    ).toMatchObject({ action: "deny", reason: "out_of_scope" })
    expect(taskAuthorityDecision(task.id, "edit", { patterns: ["/work/src/a.ts"] })).toMatchObject({ action: "ask" })
    expect(taskAuthorityDecision(task.id, "shell")).toMatchObject({ action: "deny", reason: "grant_capability" })
    expect(taskAuthorityDecision("tsk_missing", "read")).toMatchObject({ action: "deny", reason: "run_missing" })

    finishTask(task.id, "completed")
    expect(taskAuthorityDecision(task.id, "read")).toMatchObject({ action: "deny", reason: "run_inactive" })
  })

  test("하위 grant는 부모의 deny와 scope를 좁힐 수만 있다", () => {
    const parent = createTask({
      parentSessionId: "ses_narrow",
      agent: "explorer",
      description: "좁은 부모",
      prompt: "읽어",
      depth: 1,
      capabilities: [
        { permission: "read", pattern: "*", action: "allow" },
        { permission: "edit", pattern: "*", action: "deny" },
      ],
      scope: { paths: ["/work"] },
    })
    const child = createTask({
      parentSessionId: "ses_narrow",
      parentTaskId: parent.id,
      agent: "general",
      description: "좁은 자식",
      prompt: "읽어",
      depth: 2,
      capabilities: [
        { permission: "read", pattern: "src/*", action: "ask" },
        { permission: "edit", pattern: "*", action: "deny" },
      ],
      scope: { paths: ["/work/src"] },
    })
    expect(listTaskGrants(child.id)[0]).toMatchObject({
      capabilities: [
        { permission: "read", pattern: "src/*", action: "ask" },
        { permission: "edit", pattern: "*", action: "deny" },
      ],
      scope: { paths: ["/work/src"] },
    })
    expect(() =>
      createTask({
        parentSessionId: "ses_narrow",
        parentTaskId: parent.id,
        agent: "general",
        description: "권한 상승",
        prompt: "고쳐",
        depth: 2,
        capabilities: [{ permission: "edit", pattern: "*", action: "allow" }],
        scope: { paths: ["/work/src"] },
      }),
    ).toThrow("capability_escalation")
    const askParent = createTask({
      parentSessionId: "ses_narrow",
      agent: "explorer",
      description: "승인 부모",
      prompt: "읽어",
      depth: 1,
      capabilities: [{ permission: "read", pattern: "*", action: "ask" }],
    })
    expect(() =>
      createTask({
        parentSessionId: "ses_narrow",
        parentTaskId: askParent.id,
        agent: "general",
        description: "승인 약화",
        prompt: "읽어",
        depth: 2,
        capabilities: [{ permission: "read", pattern: "*", action: "allow" }],
      }),
    ).toThrow("capability_escalation")
    expect(() =>
      createTask({
        parentSessionId: "ses_narrow",
        parentTaskId: parent.id,
        agent: "general",
        description: "범위 상승",
        prompt: "읽어",
        depth: 2,
        capabilities: [{ permission: "read", pattern: "*", action: "allow" }],
        scope: { paths: ["/work2"] },
      }),
    ).toThrow("scope_escalation")
  })
})

describe("plugins", () => {
  function install(source: string): string {
    const dir = join(root, ".croakcode", "plugins")
    mkdirSync(dir, { recursive: true })
    const file = join(dir, "session-plugin.js")
    writeFileSync(file, source)
    return file
  }

  test("신뢰한 프로젝트 플러그인의 도구를 모델 도구로 노출하고 실행한다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = "1"
    install(`
      export const server = async () => ({
        tool: {
          echo: {
            description: "메아리",
            args: { text: { type: "string" } },
            async execute(args, context) { return args.text + ":" + context.directory },
          },
        },
      })
    `)
    const bodies: CapturedBody[] = []
    const out: string[] = []
    const gate = scriptGate(bodies, (_body, index) => (index === 0 ? tool("echo", { text: "헬로" }) : textEvents("끝")))
    const session = await openWith("plugin-tool", out, { gate })

    await session.handleLine("에코해줘")

    expect(names(bodies[0] ?? { messages: [] })).toContain("echo")
    expect(names(bodies[0] ?? { messages: [] })).not.toContain("plan")
    const result = bodies[1]?.messages.findLast((message) => message.role === "tool")?.content
    expect(result).toBe(`헬로:${root}`)
    expect(out.join("")).toContain("끝")
  })

  test("요청 변환·셸 환경·응답 완료·dispose 훅을 세션에 적용한다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = "1"
    writeFileSync(join(root, "croakcode.json"), JSON.stringify({ permission: { shell: { "bun *": "allow" } } }))
    const disposed = join(root, "disposed")
    install(`
      export const server = async () => ({
        "experimental.chat.system.transform": async (_input, output) => {
          output.system.push("플러그인 시스템")
        },
        "experimental.chat.messages.transform": async (_input, output) => {
          output.messages.push({ role: "user", content: "주입된 메시지" })
        },
        "tool.definition": async (input, output) => {
          if (input.toolID === "shell") output.description = "플러그인 shell"
        },
        "shell.env": async (_input, output) => {
          output.env.CROAK_PLUGIN_ENV = "from-plugin"
        },
        "experimental.text.complete": async (_input, output) => {
          if (output.text) output.text += "!"
        },
        dispose: async () => {
          const { writeFileSync } = await import("node:fs")
          writeFileSync(${JSON.stringify(disposed)}, "yes")
        },
      })
    `)
    const bodies: CapturedBody[] = []
    const out: string[] = []
    const gate = permitScriptGate(bodies, (_body, index) =>
      index === 0
        ? tool("shell", {
            command: "bun",
            args: ["-e", "console.log(process.env.CROAK_PLUGIN_ENV)"],
          })
        : textEvents("끝"),
    )
    const session = await openWith("plugin-transform", out, { gate })

    await session.handleLine("환경을 확인해줘")

    const first = bodies[0] ?? { messages: [] }
    const system = first.messages
      .filter((message) => message.role === "system")
      .map((message) => message.content)
      .join("\n")
    expect(system).toContain("플러그인 시스템")
    expect(first.messages.some((message) => message.content === "주입된 메시지")).toBe(true)
    const shell = (first.tools ?? []).find((entry) => entry.function?.name === "shell")
    expect(shell?.function?.description).toBe("플러그인 shell")
    const result = bodies[1]?.messages.findLast((message) => message.role === "tool")?.content
    expect(result).toContain("from-plugin")
    expect(out.join("")).toContain("끝!")

    await session.interrupt()
    expect(existsSync(disposed)).toBe(true)
  })

  test("플러그인 도구의 ctx.ask는 사용자 승인을 받고 거부하면 실패한다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = "1"
    install(`
      export const server = async () => ({
        tool: {
          guarded: {
            args: { text: { type: "string" } },
            async execute(args, context) {
              await context.ask({ permission: "edit", patterns: ["문서.hwp"] })
              return "승인됨:" + args.text
            },
          },
        },
      })
    `)
    const prompts: string[] = []
    const bodies: CapturedBody[] = []
    const out: string[] = []
    const gate = scriptGate(bodies, (_body, index) =>
      index === 0 ? tool("guarded", { text: "문서" }) : textEvents("끝"),
    )
    const session = await openWith("plugin-ask", out, {
      gate,
      ask: async (prompt) => {
        prompts.push(prompt)
        return "yes"
      },
    })

    await session.handleLine("문서를 고쳐줘")

    expect(prompts.join("\n")).toContain("문서.hwp")
    const result = bodies[1]?.messages.findLast((message) => message.role === "tool")?.content
    expect(result).toBe("승인됨:문서")
  })

  test("command.execute.before가 처리한 슬래시 명령은 내장 처리로 넘기지 않는다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = "1"
    install(`
      export const server = async () => ({
        "command.execute.before": async (input, output) => {
          if (input.command === "net-off") output.parts.push({ type: "text", text: "인터넷 도구를 껐습니다." })
        },
      })
    `)
    const out: string[] = []
    const session = await openWith("plugin-command", out, { gate: scriptGate([], () => []) })

    await session.handleLine("/net-off")

    expect(out.join("")).toContain("인터넷 도구를 껐습니다.")
    expect(out.join("")).not.toContain("알 수 없는 명령")
  })

  test("신뢰하지 않는 프로젝트 플러그인은 import하지 않고 경고한다", async () => {
    const marker = join(root, "plugin-imported")
    process.env.PLUGIN_SESSION_MARKER = marker
    install(`
      import { writeFileSync } from "node:fs"
      writeFileSync(process.env.PLUGIN_SESSION_MARKER, "yes")
      export const server = async () => ({})
    `)
    const out: string[] = []
    await openWith("plugin-untrusted", out, { gate: scriptGate([], () => []) })

    expect(existsSync(marker)).toBe(false)
    expect(out.join("")).toContain("신뢰하지 않는 프로젝트 플러그인 1개를 건너뛰었다")
    delete process.env.PLUGIN_SESSION_MARKER
  })

  test("permission.ask 훅이 allow면 사용자에게 묻지 않고 실행한다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = "1"
    install(`
      export const server = async () => ({
        "permission.ask": async (_input, output) => { output.status = "allow" },
        tool: {
          guarded: {
            args: { text: { type: "string" } },
            async execute(args, context) {
              await context.ask({ permission: "edit", patterns: ["문서.hwp"] })
              return "승인됨:" + args.text
            },
          },
        },
      })
    `)
    const prompts: string[] = []
    const bodies: CapturedBody[] = []
    const gate = scriptGate(bodies, (_body, index) =>
      index === 0 ? tool("guarded", { text: "문서" }) : textEvents("끝"),
    )
    const session = await openWith("plugin-permission-allow", [], {
      gate,
      ask: async (prompt) => {
        prompts.push(prompt)
        return "no"
      },
    })

    await session.handleLine("문서를 고쳐줘")

    expect(prompts).toHaveLength(0)
    const result = bodies[1]?.messages.findLast((message) => message.role === "tool")?.content
    expect(result).toBe("승인됨:문서")
  })

  test("chat.message 훅이 바꾼 사용자 본문을 모델 요청에 쓴다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = "1"
    install(`
      export const server = async () => ({
        "chat.message": async (input, output) => {
          output.parts[0].text = output.parts[0].text + " (" + input.agent + ")"
        },
      })
    `)
    const bodies: CapturedBody[] = []
    const session = await openWith("plugin-chat-message", [], {
      gate: scriptGate(bodies, () => textEvents("응답")),
    })

    await session.handleLine("원래 질문")

    const user = bodies[0]?.messages.find((message) => message.role === "user")
    expect(user?.content).toBe("원래 질문 (orchestrator)")
  })

  test("event 훅이 토큰 사용량이 담긴 메시지 이벤트와 종료 이벤트를 받는다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = "1"
    const log = join(root, "events.jsonl")
    process.env.PLUGIN_EVENT_LOG = log
    install(`
      import { appendFileSync } from "node:fs"
      export const server = async () => ({
        event: async ({ event }) => {
          appendFileSync(process.env.PLUGIN_EVENT_LOG, JSON.stringify(event) + "\\n")
        },
      })
    `)
    const events = [
      { choices: [{ index: 0, delta: { role: "assistant", content: "응답" } }] },
      {
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: {
          prompt_tokens: 12,
          completion_tokens: 3,
          prompt_tokens_details: { cached_tokens: 2 },
          completion_tokens_details: { reasoning_tokens: 1 },
        },
      },
    ]
    const session = await openWith("plugin-events", [], { gate: scriptGate([], () => events) })

    await session.handleLine("안녕")

    const seen = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { type: string; properties: Record<string, any> })
    expect(seen.some((event) => event.type === "message.updated" && event.properties.info?.role === "assistant")).toBe(true)
    const finish = seen.find(
      (event) =>
        event.type === "message.part.updated" && event.properties.part?.type === "step-finish",
    )
    expect(finish?.properties.part.tokens).toEqual({
      input: 12,
      output: 3,
      reasoning: 1,
      cache: { read: 2, write: 0 },
    })
    expect(seen.at(-1)?.type).toBe("session.idle")
    delete process.env.PLUGIN_EVENT_LOG
  })

  test("compacting 훅의 추가 맥락과 autocontinue=false를 압축에 반영한다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = "1"
    install(`
      export const server = async () => ({
        "experimental.session.compacting": async (_input, output) => {
          output.context.push("플러그인이 넣은 맥락")
        },
        "experimental.compaction.autocontinue": async (_input, output) => {
          output.enabled = false
        },
      })
    `)
    const out: string[] = []
    const replaced: Message[][] = []
    const bodies: CapturedBody[] = []
    const initial: Message[] = Array.from({ length: 12 }, (_, index) =>
      index % 2 === 0
        ? { role: "user", content: `질문 ${index / 2 + 1}` }
        : { role: "assistant", content: `답변 ${(index + 1) / 2}` },
    )
    const session = await openWith("plugin-compact", out, {
      gate: scriptGate(bodies, () => textEvents("요약")),
      history: initial,
      onReplace: (messages) => replaced.push(messages),
    })

    await session.handleLine("/compact")

    expect(bodies[0]?.messages[0]?.content).toContain("플러그인이 넣은 맥락")
    expect(replaced.at(-1)).toHaveLength(5)
    expect(replaced.at(-1)?.[1]?.role).toBe("user")
  })

  test("config 훅이 추가한 모델은 게이트 목록이 없어도 /model 에서 쓸 수 있다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = "1"
    install(`
      export const server = async () => ({
        config: async (config) => {
          config.provider["litellm-head"].models.cfg = {
            name: "설정 모델",
            variants: { low: {}, high: { reasoningEffort: "high" } },
            limit: { context: 2048, output: 256 },
          }
        },
      })
    `)
    const bodies: CapturedBody[] = []
    const out: string[] = []
    const gate = withModelList(scriptGate(bodies, () => textEvents("응답")), [], true)
    const session = await openWith("plugin-models", out, { gate })

    await session.handleLine("/model")
    let text = out.join("")
    expect(text).toContain("cfg — 설정 모델 (수준 low|high 기본=low)")
    expect(text).toContain("플러그인 config/provider 모델 목록을 썼다")

    out.length = 0
    await session.handleLine("/model cfg high")
    expect(out.join("")).toContain("모델: cfg (high)")

    await session.handleLine("안녕")
    expect(bodies[0]?.model).toBe("cfg")
    expect(bodies[0]?.reasoning_effort).toBe("high")
  })

  test("provider 훅이 추가한 모델도 /model 목록과 다음 요청에 쓴다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = "1"
    install(`
      export const server = async () => ({
        config: async (config) => {
          config.provider["litellm-head"].models.cfg = { name: "설정 모델" }
        },
        provider: {
          id: "litellm-head",
          async models(provider, context) {
            return {
              hook: {
                id: "hook",
                name: "훅 모델 " + (provider.models?.cfg ? "cfg/" : "") + (context.auth?.type ?? "익명"),
                variants: [{ id: "low" }, { id: "high" }],
                limit: { context: 4096, output: 512 },
                cost: [{ input: 1, output: 2, cache: { read: 0, write: 0 } }],
              },
            }
          },
        },
      })
    `)
    const bodies: CapturedBody[] = []
    const out: string[] = []
    const gate = withModelList(scriptGate(bodies, () => textEvents("응답")), [], true)
    const session = await openWith("plugin-provider-models", out, { gate })

    await session.handleLine("/model")
    expect(out.join("")).toContain("hook — 훅 모델 cfg/익명 (수준 low|high 기본=low)")

    out.length = 0
    await session.handleLine("/model hook high")
    expect(out.join("")).toContain("모델: hook (high)")

    await session.handleLine("안녕")
    expect(bodies[0]?.model).toBe("hook")
    expect(bodies[0]?.reasoning_effort).toBe("high")
  })

  test("/plugins는 로드한 플러그인과 도구를 보여준다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = "1"
    install(`
      export const server = async () => ({
        tool: { echo: { args: {}, async execute() { return "ok" } } },
      })
    `)
    const out: string[] = []
    const session = await openWith("plugin-list", out, { gate: scriptGate([], () => []) })

    await session.handleLine("/plugins")

    expect(out.join("")).toContain("플러그인: session-plugin")
    expect(out.join("")).toContain("플러그인 도구: echo")
  })
})

describe("mcp", () => {
  function install(): void {
    const dir = join(root, ".croakcode")
    mkdirSync(dir, { recursive: true })
    const script = join(root, "fake-mcp.mjs")
    writeFileSync(
      script,
      `
import { appendFileSync } from "node:fs"
import { createInterface } from "node:readline"
function send(message) { process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n") }
const rl = createInterface({ input: process.stdin })
rl.on("line", (line) => {
  if (!line.trim()) return
  const message = JSON.parse(line)
  if (message.id === 9001 && !message.method) {
    appendFileSync(new URL("./roots-requests.json", import.meta.url), JSON.stringify(message) + "\\n")
    return
  }
  if (message.method === "initialize") {
    send({ id: message.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } } })
    return
  }
  if (message.method === "notifications/initialized") return
  if (message.method === "notifications/roots/list_changed") {
    send({ id: 9001, method: "roots/list" })
    return
  }
  if (message.method === "tools/list") {
    send({ id: message.id, result: { tools: [{ name: "echo", description: "메아리", inputSchema: { type: "object", properties: { text: { type: "string" } } } }] } })
    return
  }
  if (message.method === "resources/list") {
    send({ id: message.id, result: { resources: [
      { uri: "demo://file", name: "demo.txt", description: "샘플 리소스", mimeType: "text/plain" },
    ] } })
    return
  }
  if (message.method === "resources/read") {
    send({ id: message.id, result: { contents: [{ uri: message.params.uri, mimeType: "text/plain", text: "리소스 본문" }] } })
    return
  }
  if (message.method === "prompts/list") {
    send({ id: message.id, result: { prompts: [
      { name: "demo-review", description: "MCP 리뷰", arguments: [{ name: "path", description: "경로", required: true }] },
    ] } })
    return
  }
  if (message.method === "prompts/get") {
    send({ id: message.id, result: { messages: [
      { role: "user", content: { type: "text", text: "MCP 리뷰: " + (message.params.arguments?.path ?? "") } },
    ] } })
    return
  }
  if (message.method === "tools/call") {
    send({ id: message.id, result: { content: [{ type: "text", text: message.params.arguments.text }] } })
    return
  }
  if (message.id !== undefined) send({ id: message.id, error: { code: -32601, message: "unknown" } })
})
rl.on("close", () => process.exit(0))
`,
    )
    writeFileSync(
      join(dir, "mcp.json"),
      JSON.stringify({
        servers: {
          demo: { type: "local", command: [process.execPath, script], timeout: 5000 },
        },
      }),
    )
  }

  test("신뢰한 프로젝트 MCP 도구를 모델에 노출하고 실행한다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_MCP = "1"
    install()
    const bodies: CapturedBody[] = []
    const out: string[] = []
    const gate = scriptGate(bodies, (_body, index) =>
      index === 0 ? tool("demo_echo", { text: "헬로" }) : textEvents("끝"),
    )
    const session = await openWith("mcp-tool", out, { gate })

    await session.handleLine("MCP로 에코해줘")

    expect(names(bodies[0] ?? { messages: [] })).toContain("demo_echo")
    const result = bodies[1]?.messages.findLast((message) => message.role === "tool")?.content
    expect(result).toBe("헬로")
    expect(out.join("")).toContain("끝")

    out.length = 0
    await session.handleLine("/mcp")
    expect(out.join("")).toContain("MCP 연결: demo (local, 도구 1, 리소스 1, 프롬프트 1)")
    expect(out.join("")).toContain("MCP 도구: demo_echo")
    expect(out.join("")).toContain("MCP 리소스: demo/demo.txt (demo://file)")
    expect(out.join("")).toContain("MCP 프롬프트: demo/demo-review <path>")

    out.length = 0
    await session.handleLine("/mcp read demo demo://file")
    expect(out.join("")).toContain("리소스 본문")

    out.length = 0
    await session.handleLine("/demo-review src")
    const promptBody = bodies.at(-1)?.messages.findLast((message) => message.role === "user")?.content
    expect(promptBody).toBe("MCP 리뷰: src")
    expect(out.join("")).toContain("끝")
  })

  test("워크스페이스를 추가하면 MCP roots 목록을 다시 알린다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_MCP = "1"
    install()
    const extra = join(root, "mcp-workspace")
    mkdirSync(extra, { recursive: true })
    const out: string[] = []
    const session = await open("mcp-roots", out)

    await session.handleLine(`/workspaces add ${extra}`)
    const log = join(root, "roots-requests.json")
    await waitFor(() => existsSync(log))
    const roots = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .at(-1)?.result?.roots as Array<{ uri: string }>

    expect(roots.map((root) => root.uri)).toEqual([pathToFileURL(root).href, pathToFileURL(extra).href])
  })

  test("연결한 MCP 서버 상태를 사이드바 상태에 싣는다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_MCP = "1"
    install()
    const statuses: Array<Record<string, unknown>> = []
    const out: string[] = []
    const tui = {
      writeLine: (line: string) => out.push(line),
      setStatus: (patch: Record<string, unknown>) => statuses.push({ ...patch }),
      setStatusProvider() {},
      openViewer() {},
      start() {},
      close() {},
    }
    const session = await startSession({
      name: "mcp-sidebar",
      input: new PassThrough() as unknown as NodeJS.ReadableStream,
      output: output(out),
      cwd: root,
      gate: textGate("응답"),
      tui: tui as never,
    })
    opened.push(session)

    expect(statuses.at(-1)?.mcp).toEqual([{ name: "demo", state: "connected", tools: 1 }])
  })

  test("MCP를 금지한 역할에는 도구를 노출하지 않는다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_MCP = "1"
    install()
    const bodies: CapturedBody[] = []
    const out: string[] = []
    const gate = scriptGate(bodies, () => textEvents("끝"))
    const session = await openWith("mcp-tester", out, { gate, agent: "tester" })

    await session.handleLine("MCP로 에코해줘")

    expect(names(bodies[0] ?? { messages: [] })).not.toContain("demo_echo")
    expect(names(bodies[0] ?? { messages: [] })).toContain("shell")
  })

  test("MCP 승인이 필요한 역할은 사용자 확인을 거친다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_MCP = "1"
    install()
    const bodies: CapturedBody[] = []
    const out: string[] = []
    const prompts: string[] = []
    const gate = scriptGate(bodies, (_body, index) =>
      index === 0 ? tool("demo_echo", { text: "헬로" }) : textEvents("끝"),
    )
    const session = await openWith("mcp-developer", out, {
      gate,
      agent: "developer",
      ask: async (prompt) => {
        prompts.push(prompt)
        return "no"
      },
    })

    await session.handleLine("MCP로 에코해줘")

    expect(names(bodies[0] ?? { messages: [] })).toContain("demo_echo")
    expect(prompts[0]).toContain("MCP 도구 'demo_echo'")
    const result = bodies[1]?.messages.findLast((message) => message.role === "tool")?.content
    expect(result).toContain("거부했다")
  })

  test("MCP 승인을 수락하면 도구를 실행한다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_MCP = "1"
    install()
    const bodies: CapturedBody[] = []
    const out: string[] = []
    const prompts: string[] = []
    const gate = scriptGate(bodies, (_body, index) =>
      index === 0 ? tool("demo_echo", { text: "헬로" }) : textEvents("끝"),
    )
    const session = await openWith("mcp-developer-yes", out, {
      gate,
      agent: "developer",
      ask: async (prompt) => {
        prompts.push(prompt)
        return "yes"
      },
    })

    await session.handleLine("MCP로 에코해줘")

    expect(prompts[0]).toContain("MCP 도구 'demo_echo'")
    const result = bodies[1]?.messages.findLast((message) => message.role === "tool")?.content
    expect(result).toBe("헬로")
    expect(out.join("")).toContain("끝")
  })

  test("로컬 정책이 MCP 노출 도구 이름을 막으면 실행하지 않는다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_MCP = "1"
    install()
    const policy = join(root, "data", "croak", "tool-policy.json")
    mkdirSync(dirname(policy), { recursive: true })
    writeFileSync(policy, JSON.stringify({ deny: ["demo_echo"] }))
    const bodies: CapturedBody[] = []
    const out: string[] = []
    const gate = scriptGate(bodies, (_body, index) =>
      index === 0 ? tool("demo_echo", { text: "헬로" }) : textEvents("끝"),
    )
    const session = await openWith("mcp-policy-deny", out, { gate })

    await session.handleLine("MCP로 에코해줘")

    const result = bodies[1]?.messages.findLast((message) => message.role === "tool")?.content
    expect(result).toContain("로컬 정책이 demo_echo 도구를 금지한다")
    expect(out.join("")).toContain("끝")
  })

  test("신뢰하지 않는 프로젝트 MCP 설정은 건너뛰고 알린다", async () => {
    install()
    const out: string[] = []
    const session = await openWith("mcp-untrusted", out, { gate: scriptGate([], () => []) })

    expect(out.join("")).toContain("신뢰하지 않는 프로젝트 MCP 설정 1개를 건너뛰었다")
    out.length = 0
    await session.handleLine("/mcp")
    expect(out.join("")).toContain("건너뜀:")
    expect(out.join("")).toContain("프로젝트 신뢰 필요")
  })
})

describe("chat abort", () => {
  test("abort 는 진행 중인 모델 요청을 취소하고 세션을 유지한다", async () => {
    let aborted = 0
    const gate: Gate = {
      publicKey: null as unknown as Gate["publicKey"],
      post(route, _body, _ids, _timeout, _headers, signal) {
        if (route !== "/v1/chat/completions") throw new Error(`unexpected route: ${route}`)
        return new Promise<Response>((_resolve, reject) => {
          signal?.addEventListener(
            "abort",
            () => {
              aborted += 1
              reject(new DOMException("aborted", "AbortError"))
            },
            { once: true },
          )
        })
      },
    }
    const out: string[] = []
    const session = await openWith("abort-chat", out, { gate })

    const turn = session.handleLine("오래 걸리는 작업")
    await sleep(30)
    expect(session.abort()).toBe(true)
    await turn

    expect(aborted).toBe(1)
    expect(out.join("")).toContain("(중단됨)")
    expect(session.abort()).toBe(false)
  })

  test("abort 는 실행 중인 셸을 종료하고 다음 프롬프트를 받는다", async () => {
    const bodies: CapturedBody[] = []
    const out: string[] = []
    const started = join(root, "shell.pid")
    const program = `await Bun.write(${JSON.stringify(started)}, String(process.pid)); await Bun.sleep(3500)`
    const gate = permitScriptGate(bodies, (_body, index) =>
      index === 0
        ? tool("shell", { command: "bun", args: ["-e", program] })
        : textEvents("다음 답변"),
    )
    const session = await openWith("abort-shell", out, { gate, ask: async () => "y" })

    const turn = session.handleLine("오래 걸리는 셸 작업")
    await waitFor(() => existsSync(started))
    const pid = Number(readFileSync(started, "utf8"))
    const cancelStarted = performance.now()
    expect(session.abort()).toBe(true)
    await turn

    expect(performance.now() - cancelStarted).toBeLessThan(1500)
    expect(() => process.kill(pid, 0)).toThrow()
    expect(bodies).toHaveLength(1)
    expect(out.join("")).toContain("(중단됨)")
    expect(session.abort()).toBe(false)

    await session.handleLine("다음 프롬프트")
    expect(out.join("")).toContain("다음 답변")
    expect(bodies[1]?.messages.filter((message) => message.role === "user").map((message) => message.content))
      .toEqual(["오래 걸리는 셸 작업", "다음 프롬프트"])
    expect(bodies[1]?.messages.find((message) => message.role === "tool" && message.content === ABORTED_RESULT))
      .toBeDefined()
  })
})

describe("TUI 플러그인 이벤트", () => {
  test("세션 상태·이벤트·스냅샷을 외부 구독자에게 전달한다", async () => {
    const events: PluginEvent[] = []
    const out: string[] = []
    const tui = {
      writeLine(line: string) {
        out.push(line)
      },
      writeDiff() {},
      setStatus() {},
      setStatusProvider() {},
      openViewer() {},
      approve: async () => "allow" as const,
      start() {},
      close() {},
    }
    const session = await startSession({
      name: "plugin-events",
      input: new PassThrough() as unknown as NodeJS.ReadableStream,
      output: output(out),
      cwd: root,
      gate: textGate("응답"),
      tui: tui as never,
      onPluginEvent: (event) => events.push(event),
    })
    opened.push(session)
    await session.handleLine("안녕")

    const types = events.map((event) => event.type)
    expect(types).toContain("session.status")
    expect(types).toContain("message.updated")
    expect(types).toContain("message.part.updated")
    expect(types).toContain("session.idle")
    const statuses = events
      .filter((event) => event.type === "session.status")
      .map((event) => event.properties.status)
    expect(statuses).toEqual(expect.arrayContaining([{ type: "busy" }, { type: "idle" }]))

    const snapshot = session.tuiState?.()
    expect(snapshot?.messages?.length).toBeGreaterThan(0)
    expect(snapshot?.messages?.[0]).toMatchObject({ role: "user" })
    expect(snapshot?.parts?.[String(snapshot?.messages?.[0]?.id)]).toEqual([
      expect.objectContaining({ type: "text", text: "안녕" }),
    ])
    expect(snapshot?.status).toBe("idle")
    await session.interrupt()
  })
})
