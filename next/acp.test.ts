import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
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

function textGate(reply: string): Gate {
  return {
    publicKey: null as unknown as Gate["publicKey"],
    async post(route) {
      if (route !== "/v1/chat/completions") throw new Error(`unexpected route: ${route}`)
      return sse([
        { choices: [{ index: 0, delta: { role: "assistant", content: reply } }] },
        { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
      ])
    },
  }
}

type Json = Record<string, unknown>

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
