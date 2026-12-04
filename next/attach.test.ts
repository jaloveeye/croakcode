import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Gate } from "./gate"
import { createRemoteSession } from "./attach"
import { startServer, type ServeHandle, type ServeOptions } from "./server"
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
