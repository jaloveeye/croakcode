import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { PassThrough } from "node:stream"
import { randomUUID } from "node:crypto"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { startSession, type Session } from "./session"
import type { Gate } from "./gate"
import type { Message } from "./chat"

let root = ""
const opened: Session[] = []

function output(sink: string[]) {
  return {
    write(chunk: string | Uint8Array): boolean {
      sink.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"))
      return true
    },
  } as unknown as NodeJS.WritableStream
}

async function open(name: string, sink: string[]): Promise<Session> {
  const input = new PassThrough()
  const session = await startSession({
    name,
    input: input as unknown as NodeJS.ReadableStream,
    output: output(sink),
    cwd: root,
  })
  opened.push(session)
  return session
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "croak-session-"))
  process.env.XDG_DATA_HOME = join(root, "data")
  process.env.XDG_RUNTIME_DIR = join(root, "run")
})

afterEach(async () => {
  for (const session of opened.splice(0)) {
    try {
      await session.interrupt()
    } catch {
      // 정리 실패는 무시한다
    }
  }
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

describe("session history", () => {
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
  messages: Message[]
  tools?: Array<{ function?: { name?: string; description?: string } }>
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

function names(body: CapturedBody): string[] {
  return (body.tools ?? []).map((item) => item.function?.name ?? "")
}

async function openWith(
  name: string,
  sink: string[],
  options: { agent?: string; gate: Gate; onAgent?: (name: string) => void },
): Promise<Session> {
  const session = await startSession({
    name,
    input: new PassThrough() as unknown as NodeJS.ReadableStream,
    output: output(sink),
    cwd: root,
    gate: options.gate,
    agent: options.agent,
    onAgent: options.onAgent,
  })
  opened.push(session)
  return session
}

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
    expect(toolResult?.content).toContain("<task agent=\"explorer\" state=\"completed\">")
    expect(toolResult?.content).toContain("탐색 결과")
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
})
