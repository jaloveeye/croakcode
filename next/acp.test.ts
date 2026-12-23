import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { generateKeyPairSync, randomUUID, sign } from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PassThrough, Writable } from "node:stream"
import { AcpServer } from "./acp"
import type { Gate } from "./gate"
import { loadHistory } from "./store"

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

type Json = Record<string, unknown>

type CapturedBody = { messages: Array<{ role: string; content: string }> }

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

function permitScriptGate(handler: (index: number) => unknown[]): Gate & { bodies: CapturedBody[] } {
  const bodies: CapturedBody[] = []
  const keys = generateKeyPairSync("ed25519")
  const gate: Gate = {
    publicKey: keys.publicKey,
    async post(route, raw) {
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
            nonce: randomUUID(),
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
      if (route !== "/v1/chat/completions") throw new Error(`unexpected route: ${route}`)
      bodies.push(raw as CapturedBody)
      return sse(handler(bodies.length - 1))
    },
  }
  return Object.assign(gate, { bodies })
}

class Capture extends Writable {
  messages: Json[] = []
  _write(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    for (const line of chunk.toString("utf8").split("\n")) {
      if (!line.trim()) continue
      this.messages.push(JSON.parse(line) as Json)
    }
    callback()
  }
}

let root = ""
let saved: Record<string, string | undefined> = {}
let output: Capture
let server: AcpServer

function setEnv(key: string, value: string | undefined): void {
  if (!(key in saved)) saved[key] = process.env[key]
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "croak-acp-"))
  saved = {}
  setEnv("XDG_DATA_HOME", join(root, "data"))
  setEnv("XDG_RUNTIME_DIR", join(root, "run"))
  setEnv("CROAK_CONFIG_DIR", join(root, "config"))
  setEnv("CROAKCODE_DISABLE_GLOBAL_SKILLS", "1")
  setEnv("CROAKCODE_DISABLE_GLOBAL_COMMANDS", "1")
  setEnv("CROAKCODE_DISABLE_GLOBAL_PLUGINS", "1")
  setEnv("CROAKCODE_TRUST_PROJECT_PLUGINS", undefined)
  setEnv("CROAKCODE_DISABLE_GLOBAL_MCP", "1")
  setEnv("CROAKCODE_TRUST_PROJECT_MCP", undefined)
  output = new Capture()
  server = new AcpServer({ cwd: root, version: "test", output, gate: textGate("ACP 응답입니다.") })
})

afterEach(async () => {
  await server.close()
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  rmSync(root, { recursive: true, force: true })
})

describe("acp", () => {
  test("initialize 는 프로토콜 버전과 세션 기능을 알린다", async () => {
    const result = (await server.request("initialize", { protocolVersion: 1 })) as Json
    expect(result.protocolVersion).toBe(1)
    expect(result.agentInfo).toEqual({ name: "CroakCode", version: "test" })
    const capabilities = result.agentCapabilities as Json
    expect(capabilities.loadSession).toBe(true)
    expect(capabilities.sessionCapabilities).toEqual({ close: {}, fork: {}, list: {}, resume: {} })
  })

  test("새 세션에 프롬프트를 보내고 assistant 청크를 알린다", async () => {
    await server.request("initialize", { protocolVersion: 1 })
    const created = (await server.request("session/new", { cwd: root, mcpServers: [] })) as Json
    const sessionId = created.sessionId as string
    const result = (await server.request("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: "안녕" }],
    })) as Json
    expect(result.stopReason).toBe("end_turn")

    const update = output.messages.find(
      (message) =>
        message.method === "session/update" &&
        (message.params as Json).sessionId === sessionId &&
        ((message.params as Json).update as Json).sessionUpdate === "agent_message_chunk",
    )
    expect(update).toBeDefined()
    expect((((update?.params as Json).update as Json).content as Json).text).toBe("ACP 응답입니다.")

    const saved = loadHistory(sessionId)
    expect(saved?.messages.some((message) => message.role === "assistant" && message.content === "ACP 응답입니다.")).toBe(true)
  })

  test("다음 모델 요청이 대기하는 동안 ACP 도구 결과가 저장된다", async () => {
    const scripted = permitScriptGate((index) =>
      index === 0
        ? tool("write", { filePath: "checkpoint.txt", content: "checkpoint" })
        : textEvents("체크포인트를 썼다"),
    )
    let enteredResolve: () => void = () => {}
    const entered = new Promise<void>((resolve) => { enteredResolve = resolve })
    let releaseResolve: () => void = () => {}
    const releasePromise = new Promise<void>((resolve) => { releaseResolve = resolve })
    const gate: Gate = {
      ...scripted,
      async post(...args) {
        if (args[0] === "/v1/chat/completions" && scripted.bodies.length === 1) {
          enteredResolve()
          await releasePromise
        }
        return scripted.post(...args)
      },
    }
    const acp = new AcpServer({ cwd: root, gate, version: "test" })
    try {
      await acp.request("initialize", { protocolVersion: 1 })
      const created = (await acp.request("session/new", { cwd: root, mcpServers: [] })) as Json
      const sessionId = created.sessionId as string
      const pending = acp.request("session/prompt", {
        sessionId,
        prompt: [{ type: "text", text: "체크포인트를 써라" }],
      })
      await entered
      try {
        const held = loadHistory(sessionId)
        expect(held?.messages.map((message) => message.role)).toEqual(["user", "assistant", "tool"])
        const call = held?.messages[1]?.tool_calls?.[0]
        expect(call?.function.name).toBe("write")
        expect(held?.messages[2]).toMatchObject({
          tool_call_id: call?.id,
          content: expect.stringContaining("checkpoint.txt"),
        })
      } finally {
        releaseResolve()
      }
      const result = (await pending) as Json
      expect(result.stopReason).toBe("end_turn")
      const saved = loadHistory(sessionId)
      expect(saved?.messages.map((message) => message.role)).toEqual(["user", "assistant", "tool", "assistant"])
      expect(saved?.messages.at(-1)?.content).toBe("체크포인트를 썼다")
    } finally {
      await acp.close()
    }
  })

  test("이미지 프롬프트를 첨부로 바꾸고 resource 텍스트를 포함한다", async () => {
    const created = (await server.request("session/new", { cwd: root, mcpServers: [] })) as Json
    const sessionId = created.sessionId as string
    const result = (await server.request("session/prompt", {
      sessionId,
      prompt: [
        { type: "text", text: "이미지를 봐라" },
        {
          type: "image",
          mimeType: "image/png",
          data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
        },
        { type: "resource", resource: { uri: "file:///ctx.txt", mimeType: "text/plain", text: "내장 문맥" } },
      ],
    })) as Json
    expect(result.stopReason).toBe("end_turn")
    const saved = loadHistory(sessionId)
    const user = saved?.messages.find((message) => message.role === "user")
    expect(user?.content).toContain("내장 문맥")
    expect(user?.images?.length).toBe(1)
  })

  test("도구 라운드 한도에 닿으면 ACP 응답에 max_turn_requests를 보낸다", async () => {
    setEnv("CROAKCODE_MAX_TOOL_ROUNDS", "32")
    setEnv("CROAKCODE_EXPLORATION_LIMIT", "0")
    writeFileSync(join(root, "report.txt"), "근거\n".repeat(32))
    const gate = permitScriptGate((index) => index < 32
      ? tool("read", { filePath: "report.txt", offset: index + 1, limit: 1 })
      : textEvents("현재까지의 결과"))
    const limited = new AcpServer({ cwd: root, version: "test", output, gate })
    try {
      const { sessionId } = (await limited.request("session/new", { cwd: root, mcpServers: [] })) as { sessionId: string }
      const result = (await limited.request("session/prompt", {
        sessionId,
        prompt: [{ type: "text", text: "근거 확인" }],
      })) as Json
      expect(result.stopReason).toBe("max_turn_requests")
      expect(loadHistory(sessionId)?.messages.at(-1)?.content).toContain("현재까지의 결과")
    } finally {
      await limited.close()
    }
  })

  test("이미지만 있는 프롬프트에도 사용자 턴을 만든다", async () => {
    const created = (await server.request("session/new", { cwd: root, mcpServers: [] })) as Json
    const sessionId = created.sessionId as string
    const result = (await server.request("session/prompt", {
      sessionId,
      prompt: [
        {
          type: "image",
          mimeType: "image/png",
          data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
        },
      ],
    })) as Json
    expect(result.stopReason).toBe("end_turn")
    const user = loadHistory(sessionId)?.messages.find((message) => message.role === "user")
    expect(user?.images?.length).toBe(1)
    expect(user?.content).toContain("첨부한 이미지")
  })

  test("세션 목록·불러오기·포크가 이력을 다룬다", async () => {
    const created = (await server.request("session/new", { cwd: root, mcpServers: [] })) as Json
    const sessionId = created.sessionId as string
    await server.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "기록" }] })

    const listed = (await server.request("session/list", { cwd: root })) as Json
    expect((listed.sessions as Json[]).some((item) => item.sessionId === sessionId)).toBe(true)

    output.messages.length = 0
    await server.request("session/load", { sessionId, cwd: root, mcpServers: [] })
    const kinds = output.messages
      .filter((message) => message.method === "session/update")
      .map((message) => ((message.params as Json).update as Json).sessionUpdate)
    expect(kinds).toContain("user_message_chunk")
    expect(kinds).toContain("agent_message_chunk")

    const forked = (await server.request("session/fork", { sessionId, cwd: root })) as Json
    expect(forked.sessionId).not.toBe(sessionId)
    expect(loadHistory(forked.sessionId as string)?.parentId).toBe(sessionId)
    await server.request("session/close", { sessionId: forked.sessionId })
  })

  test("JSON-RPC 오류를 응답하고 알 수 없는 알림은 무시한다", async () => {
    await server.receive(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "session/prompt", params: {} }))
    const error = output.messages.find((message) => message.id === 7)
    expect((error?.error as Json).code).toBe(-32602)

    output.messages.length = 0
    await server.receive(JSON.stringify({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: "nope" } }))
    expect(output.messages).toEqual([])
  })

  test("session/cancel 은 진행 중인 프롬프트를 cancelled 로 끝낸다", async () => {
    const hanging = new AcpServer({
      cwd: root,
      version: "test",
      output,
      gate: {
        publicKey: null as unknown as Gate["publicKey"],
        post(route, _body, _ids, _timeout, _headers, signal) {
          if (route !== "/v1/chat/completions") throw new Error(`unexpected route: ${route}`)
          return new Promise<Response>((_resolve, reject) => {
            signal?.addEventListener(
              "abort",
              () => reject(new DOMException("aborted", "AbortError")),
              { once: true },
            )
          })
        },
      },
    })
    const created = (await hanging.request("session/new", { cwd: root, mcpServers: [] })) as Json
    const sessionId = created.sessionId as string
    const pending = hanging.request("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: "멈추지 않는 작업" }],
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    await hanging.request("session/cancel", { sessionId })
    const result = (await pending) as Json
    expect(result.stopReason).toBe("cancelled")
    await hanging.close()
  })

  test("허용목록 밖 셸 명령은 ACP 클라이언트 승인 뒤 실행한다", async () => {
    const gate = permitScriptGate((index) =>
      index === 0
        ? tool("shell", { command: "bun", args: ["-e", "console.log('acp-approved')"] })
        : textEvents("승인 실행 완료"),
    )
    const approving = new AcpServer({ cwd: root, version: "test", output, gate })
    try {
      const created = (await approving.request("session/new", { cwd: root, mcpServers: [] })) as Json
      const sessionId = created.sessionId as string
      const pending = approving.request("session/prompt", {
        sessionId,
        prompt: [{ type: "text", text: "승인해서 실행해줘" }],
      }) as Promise<Json>

      let request: Json | undefined
      for (let i = 0; i < 100 && !request; i++) {
        await new Promise((resolve) => setTimeout(resolve, 5))
        request = output.messages.find((message) => message.method === "session/request_permission")
      }
      expect(request).toBeDefined()
      expect((request?.params as Json).sessionId).toBe(sessionId)
      expect(JSON.stringify((request?.params as Json).toolCall)).toContain("shell 승인 필요")

      await approving.receive(
        JSON.stringify({
          jsonrpc: "2.0",
          id: request?.id,
          result: { outcome: { outcome: "selected", optionId: "allow_once" } },
        }),
      )
      const result = await pending
      expect(result.stopReason).toBe("end_turn")
      expect(gate.bodies[1]?.messages.findLast((message) => message.role === "tool")?.content).toContain(
        "acp-approved",
      )
    } finally {
      await approving.close()
    }
  })

  test("ACP 승인은 프로젝트/전역 범위 선택지를 제공하고 저장한다", async () => {
    const args = { command: "bun", args: ["-e", "console.log('acp-scope')"] }
    const gate = permitScriptGate((index) => (index === 0 ? tool("shell", args) : textEvents("범위 승인 완료")))
    const first = new AcpServer({ cwd: root, version: "test", output, gate })
    try {
      const created = (await first.request("session/new", { cwd: root, mcpServers: [] })) as Json
      const pending = first.request("session/prompt", {
        sessionId: created.sessionId,
        prompt: [{ type: "text", text: "프로젝트 범위로 승인해줘" }],
      }) as Promise<Json>
      let request: Json | undefined
      for (let i = 0; i < 100 && !request; i++) {
        await new Promise((resolve) => setTimeout(resolve, 5))
        request = output.messages.find((message) => message.method === "session/request_permission")
      }
      expect(request).toBeDefined()
      const options = ((request?.params as Json).options ?? []) as Array<{ optionId: string }>
      const ids = options.map((option) => option.optionId)
      expect(ids).toContain("allow_once")
      expect(ids).toContain("allow_always")
      expect(ids).toContain("allow_project")
      expect(ids).toContain("allow_global")
      expect(ids).not.toContain("allow_workspace")
      await first.receive(
        JSON.stringify({
          jsonrpc: "2.0",
          id: request?.id,
          result: { outcome: { outcome: "selected", optionId: "allow_project" } },
        }),
      )
      expect((await pending).stopReason).toBe("end_turn")
    } finally {
      await first.close()
    }

    output.messages.length = 0
    const secondGate = permitScriptGate((index) => (index === 0 ? tool("shell", args) : textEvents("저장된 승인")))
    const second = new AcpServer({ cwd: root, version: "test", output, gate: secondGate })
    try {
      const created = (await second.request("session/new", { cwd: root, mcpServers: [] })) as Json
      const result = (await second.request("session/prompt", {
        sessionId: created.sessionId,
        prompt: [{ type: "text", text: "같은 명령을 다시 실행해줘" }],
      })) as Json
      expect(result.stopReason).toBe("end_turn")
      expect(output.messages.some((message) => message.method === "session/request_permission")).toBe(false)
      expect(secondGate.bodies[1]?.messages.findLast((message) => message.role === "tool")?.content).toContain(
        "acp-scope",
      )
    } finally {
      await second.close()
    }
  })

  test("stdin 이 닫히면 runAcp 가 정리되고 끝난다", async () => {
    const { runAcp } = await import("./acp")
    const input = new PassThrough()
    const sink = new Capture()
    const done = runAcp({ cwd: root, version: "test", input, output: sink, gate: textGate("ok") })
    input.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1 } }) + "\n")
    input.end()
    await done
    expect(sink.messages.some((message) => message.id === 1)).toBe(true)
  })
})
