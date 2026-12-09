import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { generateKeyPairSync, randomUUID, sign } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PassThrough } from "node:stream"
import type { Gate } from "./gate"
import { createRemoteSession } from "./attach"
import { listPeers } from "./peers"
import { startServer, type ServeHandle, type ServeOptions } from "./server"
import { startSession } from "./session"
import { createTask } from "./tasks"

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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function textEvents(reply: string): unknown[] {
  return [
    { choices: [{ index: 0, delta: { role: "assistant", content: reply } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
  ]
}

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

type Json = Record<string, unknown>

let root = ""
let saved: Record<string, string | undefined> = {}
let servers: ServeHandle[] = []

function setEnv(key: string, value: string | undefined): void {
  if (!(key in saved)) saved[key] = process.env[key]
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
}

async function serve(options: Partial<ServeOptions> = {}): Promise<ServeHandle> {
  const handle = await startServer({
    version: "test",
    port: 0,
    cwd: root,
    gate: textGate("원격 응답"),
    password: "",
    ...options,
  })
  servers.push(handle)
  return handle
}

async function request(
  server: ServeHandle,
  path: string,
  method = "GET",
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(server.url + path, {
    method,
    headers: body === undefined ? headers : { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  })
}

async function newSession(server: ServeHandle, body: Json = {}, auth?: string): Promise<Json> {
  const response = await request(server, "/session", "POST", body, auth ? { authorization: auth } : {})
  expect(response.status).toBe(201)
  return (await response.json()) as Json
}

function basic(password: string): string {
  return `Basic ${Buffer.from(`croakcode:${password}`).toString("base64")}`
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "croak-attach-"))
  saved = {}
  servers = []
  setEnv("XDG_DATA_HOME", join(root, "data"))
  setEnv("XDG_RUNTIME_DIR", join(root, "run"))
  setEnv("CROAK_CONFIG_DIR", join(root, "config"))
  setEnv("CROAKCODE_DISABLE_GLOBAL_SKILLS", "1")
  setEnv("CROAKCODE_DISABLE_GLOBAL_COMMANDS", "1")
  setEnv("CROAKCODE_DISABLE_GLOBAL_PLUGINS", "1")
  setEnv("CROAKCODE_TRUST_PROJECT_PLUGINS", undefined)
  setEnv("CROAKCODE_DISABLE_GLOBAL_MCP", "1")
  setEnv("CROAKCODE_TRUST_PROJECT_MCP", undefined)
})

afterEach(async () => {
  for (const server of servers.reverse()) {
    try {
      await server.stop()
    } catch {
      // 정리 실패는 무시한다.
    }
  }
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  rmSync(root, { recursive: true, force: true })
})

describe("attach", () => {
  test("세션에 붙어 이력을 읽고 프롬프트를 보낸다", async () => {
    const server = await serve()
    const created = await newSession(server, { title: "원격 세션" })
    const lines: string[] = []
    const statuses: string[] = []
    const remote = await createRemoteSession({
      url: server.url,
      session: created.id as string,
      output: (line) => lines.push(line),
      onStatus: (patch) => {
        if (patch.sessionId) statuses.push(patch.sessionId)
      },
    })

    expect(remote.info()?.id).toBe(created.id)
    expect(remote.name).toBe(created.title as string)
    await remote.loadHistory()
    expect(lines).toContain(`세션에 연결됨: ${created.title} (${created.id})`)

    await remote.handleLine("안녕")
    expect(lines.some((line) => line === "[user] 안녕")).toBe(true)
    expect(lines.some((line) => line === "[assistant] 원격 응답")).toBe(true)
    expect(remote.status()).toMatchObject({ inbound: "remote", sessionId: created.id, activity: "idle" })
    expect(statuses).toContain(created.id as string)
  })

  test("attach 로컬 받은편지함이 /croak 질문에 원격 이력으로 답한다", async () => {
    const server = await serve({ gate: textGate("원격 croak 답변") })
    const created = await newSession(server, { title: "원격 대상" })
    const lines: string[] = []
    const remote = await createRemoteSession({
      url: server.url,
      session: created.id as string,
      output: (line) => lines.push(line),
    })
    await remote.loadHistory()

    let attachPeer = listPeers().find((peer) => peer.info.name.startsWith("attach:"))
    for (let i = 0; i < 200 && !attachPeer; i++) {
      await sleep(10)
      attachPeer = listPeers().find((peer) => peer.info.name.startsWith("attach:"))
    }
    expect(attachPeer).toBeDefined()

    const senderOut: string[] = []
    const input = new PassThrough()
    const sender = await startSession({
      name: "sender",
      input: input as unknown as NodeJS.ReadableStream,
      output: {
        write(chunk: string | Uint8Array): boolean {
          senderOut.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"))
          return true
        },
      } as unknown as NodeJS.WritableStream,
      cwd: root,
    })
    await sender.handleLine(`/croak @${attachPeer!.info.name} 원격에 질문`)
    for (let i = 0; i < 300 && !senderOut.join("").includes("원격 croak 답변"); i++) await sleep(10)
    expect(senderOut.join("")).toContain("원격 croak 답변")

    await sender.interrupt()
    await remote.interrupt()
    await remote.stop()
  })

  test("세션 전환·포크·목록·상태 명령을 처리한다", async () => {
    const server = await serve()
    const first = await newSession(server, { title: "첫 세션" })
    await request(server, `/session/${first.id}/message`, "POST", { parts: [{ type: "text", text: "기록" }] })
    const second = await newSession(server, { title: "둘째 세션" })
    await request(server, `/session/${second.id}/message`, "POST", { parts: [{ type: "text", text: "둘째 기록" }] })
    const lines: string[] = []
    const remote = await createRemoteSession({
      url: server.url,
      session: first.id as string,
      output: (line) => lines.push(line),
    })
    await remote.loadHistory()

    await remote.handleLine("/sessions")
    expect(lines.some((line) => line.includes(first.id as string))).toBe(true)
    expect(lines.some((line) => line.includes(second.id as string))).toBe(true)

    await remote.handleLine(`/session ${second.id}`)
    expect(remote.info()?.id).toBe(second.id)

    await remote.handleLine("/fork")
    expect(remote.info()?.id).not.toBe(second.id)

    await remote.handleLine("/status")
    expect(lines).toContain(`id: ${remote.info()?.id}`)
    expect(lines.some((line) => line.startsWith("상태: "))).toBe(true)

    await remote.handleLine("/help")
    expect(lines).toContain("원격 세션 명령:")
    await remote.handleLine("/quit")
    expect(remote.closed).toBe(true)
  })

  test("태스크 목록과 상세를 원격에서 조회한다", async () => {
    const server = await serve()
    const created = await newSession(server, { title: "태스크 세션" })
    const task = createTask({
      parentSessionId: created.id as string,
      agent: "general",
      description: "원격 태스크",
      prompt: "비밀",
    })
    const lines: string[] = []
    const remote = await createRemoteSession({
      url: server.url,
      session: created.id as string,
      output: (line) => lines.push(line),
    })

    await remote.handleLine("/tasks")
    expect(lines.some((line) => line.includes(task.id) && line.includes("원격 태스크"))).toBe(true)

    await remote.handleLine(`/tasks show ${task.id}`)
    expect(lines.some((line) => line.includes(task.id) && line.includes("[running]"))).toBe(true)

    await remote.handleLine(`/tasks cancel ${task.id}`)
    expect(lines.some((line) => line.includes("실행 중인 세션만"))).toBe(true)
  })

  test("--continue 는 가장 최근 세션을 이어간다", async () => {
    const server = await serve()
    const first = await newSession(server, { title: "이전 세션" })
    await request(server, `/session/${first.id}/message`, "POST", { parts: [{ type: "text", text: "이전 기록" }] })
    const second = await newSession(server, { title: "최근 세션" })
    await request(server, `/session/${second.id}/message`, "POST", { parts: [{ type: "text", text: "최근 기록" }] })

    const remote = await createRemoteSession({
      url: server.url,
      continue: true,
      output: () => {},
    })
    expect(remote.info()?.id).toBe(second.id)
    await remote.loadHistory()
    expect(remote.transcript().some((line) => line === "[user] 최근 기록")).toBe(true)
  })

  test("Basic 인증을 적용하고 --fork 로 원본을 보존한다", async () => {
    const server = await serve({ password: "secret" })
    const created = await newSession(server, { title: "보호된 세션" }, basic("secret"))
    await request(
      server,
      `/session/${created.id}/message`,
      "POST",
      { parts: [{ type: "text", text: "남길 기록" }] },
      { authorization: basic("secret") },
    )

    await expect(
      createRemoteSession({ url: server.url, session: created.id as string, password: "wrong" }),
    ).rejects.toMatchObject({ code: "http_401" })

    const lines: string[] = []
    const remote = await createRemoteSession({
      url: server.url,
      session: created.id as string,
      password: "secret",
      fork: true,
      output: (line) => lines.push(line),
    })
    expect(remote.info()?.id).not.toBe(created.id)
    await remote.loadHistory()
    expect(lines.some((line) => line === "[user] 남길 기록")).toBe(true)
    expect(remote.info()?.title).toBe("보호된 세션")
  })

  test("원격에서 /compact 로 이력을 요약한다", async () => {
    const server = await serve()
    const created = await newSession(server, { title: "압축 세션" })
    const id = created.id as string
    for (const text of ["첫 번째", "두 번째", "세 번째"]) {
      const response = await request(server, `/session/${id}/message`, "POST", {
        parts: [{ type: "text", text }],
      })
      expect(response.status).toBe(200)
    }

    const lines: string[] = []
    const remote = await createRemoteSession({
      url: server.url,
      session: id,
      output: (line: string) => lines.push(line),
    })
    await remote.handleLine("/compact 파일 변경")
    const history = (await (await request(server, `/session/${id}/message`)).json()) as Array<{
      parts?: Array<{ type?: string; text?: string }>
    }>
    const userTexts = history
      .flatMap((item) => item.parts ?? [])
      .filter((part) => part.type === "text")
      .map((part) => part.text ?? "")
    expect(userTexts.some((text) => text.startsWith("[이전 대화 요약]"))).toBe(true)
    expect(lines.some((line) => line.startsWith("[user] [이전 대화 요약]"))).toBe(true)
  })

  test("원격 세션에 이미지를 첨부해 다음 프롬프트로 보낸다", async () => {
    const server = await serve()
    const created = await newSession(server, { title: "이미지 세션" })
    const id = created.id as string
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII="
    const lines: string[] = []
    const remote = await createRemoteSession({
      url: server.url,
      session: id,
      output: (line: string) => lines.push(line),
    })

    remote.attach([{ mime: "image/png", data: png, size: 68, filename: "dot.png" }])
    expect(remote.attachments()).toHaveLength(1)
    expect(lines.some((line) => line.includes("[이미지 첨부] dot.png"))).toBe(true)

    await remote.handleLine("이미지를 확인해 줘")
    expect(remote.attachments()).toHaveLength(0)
    const history = (await (await request(server, `/session/${id}/message`)).json()) as Array<{
      info?: { role?: string }
      parts?: Array<Record<string, unknown>>
    }>
    const user = history.find((item) => item.info?.role === "user")
    expect(user?.parts?.some((part) => part.type === "file" && part.url === `data:image/png;base64,${png}`)).toBe(true)
    expect(history.at(-1)?.info?.role).toBe("assistant")

    remote.attach(Array.from({ length: 5 }, () => ({ mime: "image/png", data: png, size: 68 })))
    expect(remote.attachments()).toHaveLength(0)
    expect(lines.some((line) => line.includes("최대 4개"))).toBe(true)
  })


  test("SSE로 다른 클라이언트의 새 메시지를 실시간 반영한다", async () => {
    const server = await serve()
    const created = await newSession(server, { title: "실시간 세션" })
    const id = created.id as string
    const lines: string[] = []
    const progress: string[] = []
    const remote = await createRemoteSession({
      url: server.url,
      session: id,
      output: (line: string) => lines.push(line),
      onStatus: (status) => { if (status.phase) progress.push(status.phase) },
    })
    await remote.connected
    lines.length = 0

    const response = await request(server, `/session/${id}/message`, "POST", {
      parts: [{ type: "text", text: "다른 창에서 보낸 말" }],
    })
    expect(response.status).toBe(200)
    for (let i = 0; i < 100 && !lines.some((line) => line === "[assistant] 원격 응답"); i++) await sleep(10)
    expect(lines).toContain("[user] 다른 창에서 보낸 말")
    expect(lines).toContain("[assistant] 원격 응답")
    expect(progress).toContain("requesting")
    expect(progress).toContain("responding")
  })

  test("승인 콜백으로 서버의 셸 승인을 처리한다", async () => {
    const gate = permitScriptGate((index) =>
      index === 0
        ? tool("shell", { command: "bun", args: ["-e", "console.log('attach-approved')"] })
        : textEvents("승인 실행 완료"),
    )
    const server = await serve({ gate })
    const created = await newSession(server, { title: "승인 세션" })
    const id = created.id as string
    const asked: string[] = []
    const lines: string[] = []
    const remote = await createRemoteSession({
      url: server.url,
      session: id,
      output: (line: string) => lines.push(line),
      approve: async (request) => {
        asked.push(request.prompt)
        return "once"
      },
    })
    await remote.connected

    const started = await request(server, `/session/${id}/prompt_async`, "POST", {
      parts: [{ type: "text", text: "승인해서 실행해줘" }],
    })
    expect(started.status).toBe(204)
    for (let i = 0; i < 200 && gate.bodies.length < 2; i++) await sleep(10)
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain("shell 승인 필요")
    expect(gate.bodies[1]?.messages.findLast((message) => message.role === "tool")?.content).toContain(
      "attach-approved",
    )
    for (let i = 0; i < 100 && !lines.some((line) => line.includes("승인 실행 완료")); i++) await sleep(10)
    expect(lines.some((line) => line.includes("승인 실행 완료"))).toBe(true)
  })

  test("/permissions 와 /approve 로 대기 중인 승인을 응답한다", async () => {
    const gate = permitScriptGate((index) =>
      index === 0
        ? tool("shell", { command: "bun", args: ["-e", "console.log('manual-approved')"] })
        : textEvents("수동 승인 완료"),
    )
    const server = await serve({ gate })
    const created = await newSession(server, { title: "수동 승인 세션" })
    const id = created.id as string
    const lines: string[] = []
    const remote = await createRemoteSession({
      url: server.url,
      session: id,
      output: (line: string) => lines.push(line),
    })
    await remote.connected

    await request(server, `/session/${id}/prompt_async`, "POST", {
      parts: [{ type: "text", text: "승인해서 실행해줘" }],
    })
    let pending: Json[] = []
    for (let i = 0; i < 100 && pending.length === 0; i++) {
      await sleep(10)
      pending = (await (await request(server, `/permission?sessionID=${id}`)).json()) as Json[]
    }
    expect(pending).toHaveLength(1)
    const requestID = pending[0]?.id as string

    await remote.handleLine("/permissions")
    expect(lines.some((line) => line.includes(requestID))).toBe(true)
    await remote.handleLine(`/approve ${requestID}`)
    for (let i = 0; i < 200 && gate.bodies.length < 2; i++) await sleep(10)
    expect(gate.bodies[1]?.messages.findLast((message) => message.role === "tool")?.content).toContain(
      "manual-approved",
    )
    expect(lines.some((line) => line.includes("승인 완료"))).toBe(true)
  })

  test("원격 /undo 와 /redo 로 대화를 되돌리고 복구한다", async () => {
    const server = await serve()
    const created = await newSession(server, { title: "되돌리기 세션" })
    const id = created.id as string
    const lines: string[] = []
    const remote = await createRemoteSession({
      url: server.url,
      session: id,
      output: (line: string) => lines.push(line),
    })
    await remote.connected
    await remote.handleLine("첫 번째")
    await remote.handleLine("두 번째")
    expect((await (await request(server, `/session/${id}/message`)).json()) as Json[]).toHaveLength(4)

    await remote.handleLine("/undo")
    const undone = (await (await request(server, `/session/${id}/message`)).json()) as Json[]
    expect(undone).toHaveLength(2)
    expect(lines.some((line) => line.includes("되돌렸다"))).toBe(true)

    await remote.handleLine("/redo")
    const redone = (await (await request(server, `/session/${id}/message`)).json()) as Json[]
    expect(redone).toHaveLength(4)
    expect(lines.some((line) => line.includes("복구했다"))).toBe(true)
  })

  test("비TTY에서 attach CLI가 라인 REPL로 동작한다", async () => {
    const server = await serve()
    const created = await newSession(server, { title: "CLI 세션" })
    const child = Bun.spawn(
      [process.execPath, "next/cli.ts", "attach", server.url, "--session", created.id as string],
      {
        cwd: process.cwd(),
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        env: { ...process.env },
      },
    )
    child.stdin.write("안녕\n/quit\n")
    child.stdin.end()
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    expect(code).toBe(0)
    expect(stderr).toBe("")
    expect(stdout).toContain(`세션에 연결됨: ${created.title} (${created.id})`)
    expect(stdout).toContain("[user] 안녕")
    expect(stdout).toContain("[assistant] 원격 응답")
  })
})
