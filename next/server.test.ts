import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { generateKeyPairSync, randomUUID, sign } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import type { Gate } from "./gate"
import { startServer, type ServeHandle, type ServeOptions } from "./server"
import { createTask, recordTaskAudit } from "./tasks"
import { authStoreFile } from "./provider-auth"
import { nextTuiResponse, resetTuiControl, submitTuiRequest } from "./tui-control"

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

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

function textGate(reply: string, delayMs = 0): Gate {
  return {
    publicKey: null as unknown as Gate["publicKey"],
    async post(route) {
      if (route !== "/v1/chat/completions") throw new Error(`unexpected route: ${route}`)
      if (delayMs > 0) await sleep(delayMs)
      return sse(textEvents(reply))
    },
  }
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

function withModelList(gate: Gate, models: unknown[]): Gate {  return {
    ...gate,
    async get(route) {
      if (route !== "/v1/croak/models") throw new Error(`unexpected route: ${route}`)
      return Response.json({ models })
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
    gate: textGate("응답"),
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

async function createSession(server: ServeHandle, body: Json = {}): Promise<Json> {
  const response = await request(server, "/session", "POST", body)
  expect(response.status).toBe(201)
  return (await response.json()) as Json
}

async function messages(server: ServeHandle, id: string): Promise<Json[]> {
  const response = await request(server, `/session/${id}/message`)
  expect(response.status).toBe(200)
  return (await response.json()) as Json[]
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "croak-server-"))
  saved = {}
  servers = []
  resetTuiControl()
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
      // 정리 실패는 무시한다
    }
  }
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  rmSync(root, { recursive: true, force: true })
})

describe("serve API", () => {
  test("health와 path는 인증 없이 열려 있고 세션을 만들고 조회한다", async () => {
    const server = await serve()
    const health = await request(server, "/global/health")
    expect(health.status).toBe(200)
    expect(await health.json()).toMatchObject({ healthy: true, version: "test" })

    const paths = (await (await request(server, "/path")).json()) as Json
    expect(paths.cwd).toBe(root)
    expect(paths.database).toContain(join("data", "croakcode-next", "sessions.db"))

    const created = await createSession(server, { title: "테스트 세션" })
    expect(created.id).toStartWith("ses_")
    expect(created.directory).toBe(root)

    const list = (await (await request(server, "/session")).json()) as Json[]
    expect(list.map((item) => item.id)).toContain(created.id)

    const one = await request(server, `/session/${created.id}`)
    expect(one.status).toBe(200)
    expect(((await one.json()) as Json).id).toBe(created.id)

    const todo = await request(server, `/session/${created.id}/todo`)
    expect(todo.status).toBe(200)
    expect(await todo.json()).toEqual([])
  })

  test("croak API는 저장된 세션 이력으로 원격 답변을 만든다", async () => {
    const server = await serve({ gate: textGate("원격 croak 답변") })
    const created = await createSession(server, { title: "원격 croak" })
    const response = await request(server, `/session/${created.id}/croak`, "POST", {
      question: "지금 뭐 해?",
      fromName: "attach:테스트",
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ answer: "원격 croak 답변" })

    const empty = await request(server, `/session/${created.id}/croak`, "POST", { question: " " })
    expect(empty.status).toBe(400)
  })

  test("project API는 현재 프로젝트·워크스페이스·프로젝트 세션을 노출한다", async () => {
    const server = await serve()
    const currentResponse = await request(server, "/project/current")
    expect(currentResponse.status).toBe(200)
    const current = (await currentResponse.json()) as Json
    expect(current.worktree).toBe(root)
    expect(String(current.id)).toStartWith("prj_")

    const projectList = (await (await request(server, "/project")).json()) as Json[]
    expect(projectList.map((item) => item.id)).toContain(current.id)

    const initialized = await request(server, "/project/init", "POST")
    expect(initialized.status).toBe(201)
    expect(((await initialized.json()) as Json).id).toBe(current.id)

    const extra = join(root, "extra-workspace")
    mkdirSync(extra, { recursive: true })
    const added = await request(server, `/project/${current.id}/workspace`, "POST", {
      directory: extra,
      name: "extra",
    })
    expect(added.status).toBe(201)
    const workspace = (await added.json()) as Json
    expect(workspace.directory).toBe(extra)
    expect(workspace.projectID).toBe(current.id)

    const workspaces = (await (await request(server, `/project/${current.id}/workspace`)).json()) as Json[]
    expect(workspaces.map((item) => item.id)).toContain(workspace.id)

    const created = await createSession(server, { title: "프로젝트 세션" })
    const sessions = (await (await request(server, `/project/${current.id}/session`)).json()) as Json[]
    expect(sessions.map((item) => item.id)).toContain(created.id)

    expect((await request(server, `/project/${current.id}/workspace/${workspace.id}`, "DELETE")).status).toBe(200)
    expect((await request(server, "/project/prj_missing")).status).toBe(404)
  })

  test("메시지를 보내면 이력에 사용자/도우미 메시지가 저장되고 idle이 된다", async () => {
    const server = await serve({ gate: textGate("서버 응답") })
    const created = await createSession(server)
    const id = created.id as string

    const response = await request(server, `/session/${id}/message`, "POST", {
      parts: [{ type: "text", text: "안녕" }],
    })
    expect(response.status).toBe(200)
    const reply = (await response.json()) as Json
    expect((reply.info as Json).role).toBe("assistant")
    expect(JSON.stringify(reply.parts)).toContain("서버 응답")

    const history = await messages(server, id)
    expect(history).toHaveLength(2)
    expect((history[0]?.info as Json).role).toBe("user")
    expect((history[1]?.info as Json).role).toBe("assistant")

    const status = (await (await request(server, "/session/status")).json()) as Json
    expect(status[id]).toMatchObject({ type: "idle", turnOutcome: "completed" })

    const single = await request(server, `/session/${id}/message/${(reply.info as Json).id as string}`)
    expect(single.status).toBe(200)
  })

  test("다음 모델 요청이 대기하는 동안 HTTP에서 완료 도구 결과를 읽는다", async () => {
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
    const server = await serve({ gate })
    const created = await createSession(server, { title: "체크포인트" })
    const id = created.id as string

    const pending = request(server, `/session/${id}/message`, "POST", {
      parts: [{ type: "text", text: "체크포인트를 써라" }],
    })
    await entered
    try {
      const held = await messages(server, id)
      const heldText = JSON.stringify(held)
      const part = held.flatMap((entry) => entry.parts as Json[]).find((entry) => entry.type === "tool")
      expect(part).toMatchObject({ tool: "write", state: {
        status: "completed",
        input: { filePath: "checkpoint.txt" },
      } })
      expect((part?.state as Json | undefined)?.output).toEqual(expect.stringContaining("checkpoint.txt"))
      expect(heldText).not.toContain("체크포인트를 썼다")
    } finally {
      releaseResolve()
    }
    const response = await pending
    expect(response.status).toBe(200)
    const reply = (await response.json()) as Json
    expect(JSON.stringify(reply.parts)).toContain("체크포인트를 썼다")
  })

  test("file 파트의 data URL 이미지를 첨부로 저장한다", async () => {
    const server = await serve({ gate: textGate("이미지 확인") })
    const created = await createSession(server)
    const id = created.id as string
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII="

    const response = await request(server, `/session/${id}/message`, "POST", {
      parts: [
        { type: "text", text: "이미지를 봐라" },
        { type: "file", mime: "image/png", filename: "dot.png", url: `data:image/png;base64,${png}` },
      ],
    })
    expect(response.status).toBe(200)

    const history = await messages(server, id)
    const user = history.find((item) => (item.info as Json).role === "user")
    const parts = user?.parts as Json[]
    expect(parts.some((part) => part.type === "file" && part.url === `data:image/png;base64,${png}`)).toBe(true)
    expect((history.at(-1)?.info as Json).role).toBe("assistant")
  })

  test("prompt_async는 즉시 204를 돌려주고 실행 중에는 409를 반환한다", async () => {
    const server = await serve({ gate: textGate("느린 응답", 200) })
    const created = await createSession(server)
    const id = created.id as string

    const first = await request(server, `/session/${id}/prompt_async`, "POST", {
      parts: [{ type: "text", text: "비동기" }],
    })
    expect(first.status).toBe(204)

    const busy = await request(server, `/session/${id}/message`, "POST", {
      parts: [{ type: "text", text: "중복" }],
    })
    expect(busy.status).toBe(409)
    expect(((await busy.json()) as Json).error).toMatchObject({ code: "session_busy" })

    let history: Json[] = []
    for (let i = 0; i < 100; i++) {
      history = await messages(server, id)
      if (history.length >= 2) break
      await sleep(25)
    }
    expect(history).toHaveLength(2)
    const status = (await (await request(server, "/session/status")).json()) as Json
    expect(status[id]).toMatchObject({ type: "idle" })
  })

  test("abort 는 실행 중인 프롬프트를 취소하고 true 를 돌려준다", async () => {
    const hanging: Gate = {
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
    }
    const server = await serve({ gate: hanging })
    const created = await createSession(server)
    const id = created.id as string

    const pending = request(server, `/session/${id}/message`, "POST", {
      parts: [{ type: "text", text: "오래 걸리는 작업" }],
    })
    await sleep(50)
    const abort = await request(server, `/session/${id}/abort`, "POST")
    expect(abort.status).toBe(200)
    expect(await abort.json()).toBe(true)
    expect((await pending).status).toBe(200)

    let status: Json = {}
    for (let i = 0; i < 100; i++) {
      status = (await (await request(server, "/session/status")).json()) as Json
      if ((status[id] as Json | undefined)?.type === "idle") break
      await sleep(25)
    }
    expect(status[id]).toMatchObject({ type: "idle", turnOutcome: "cancelled" })
  })

  test("태스크 목록·상세를 조회하고 실행 중이 아닌 세션의 취소를 거부한다", async () => {
    const server = await serve()
    const created = await createSession(server)
    const id = created.id as string
    const task = createTask({
      parentSessionId: id,
      agent: "general",
      description: "원격 조사",
      prompt: "노출되면 안 되는 프롬프트",
    })

    const list = await request(server, `/session/${id}/tasks`)
    expect(list.status).toBe(200)
    const rows = (await list.json()) as Json[]
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: task.id, description: "원격 조사", status: "running" })
    expect(rows[0]?.prompt).toBeUndefined()
    expect(rows[0]?.messages).toBeUndefined()

    recordTaskAudit({
      eventType: "permit.verified",
      taskId: task.id,
      parentSessionId: id,
      tool: "read",
      decision: "allow",
      principal: "explorer",
      permitNonce: "nonce-detail",
    })

    const detail = await request(server, `/session/${id}/tasks/${task.id}`)
    expect(detail.status).toBe(200)
    const body = (await detail.json()) as Json
    expect(body.task).toMatchObject({ id: task.id, description: "원격 조사" })
    expect((body.task as Json).prompt).toBeUndefined()
    expect((body.task as Json).principal).toMatchObject({
      id: task.principalId,
      role: "general",
      status: "active",
    })
    expect((body.task as Json).run).toMatchObject({ id: task.runId, taskId: task.id, status: "running" })
    expect((body.task as Json).grants).toHaveLength(1)
    expect((body.task as Json).grants as Json[]).toMatchObject([
      {
        id: task.grantId,
        delegateePrincipalId: task.principalId,
        capabilities: [{ permission: "*", pattern: "*", action: "allow" }],
      },
    ])
    const permitAudit = (body.audit as Json[]).find((event) => event.eventType === "permit.verified")
    expect(permitAudit).toMatchObject({
      eventType: "permit.verified",
      principal: "explorer",
      runId: task.runId,
      grantId: task.grantId,
      permitNonce: "nonce-detail",
    })
    expect(permitAudit?.policyRevision).toMatch(/^[0-9a-f]{12}$/)

    const other = await createSession(server)
    const missing = await request(server, `/session/${other.id}/tasks/${task.id}`)
    expect(missing.status).toBe(404)
    expect(((await missing.json()) as Json).error).toMatchObject({ code: "task_not_found" })

    const cancel = await request(server, `/session/${id}/tasks/${task.id}/cancel`, "POST")
    expect(cancel.status).toBe(409)
    expect(((await cancel.json()) as Json).error).toMatchObject({ code: "session_not_running" })
  })

  test("실행 중인 세션은 원격에서 하위 태스크를 취소한다", async () => {
    const hanging: Gate = {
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
    }
    const server = await serve({ gate: hanging })
    const created = await createSession(server)
    const id = created.id as string
    const pending = request(server, `/session/${id}/message`, "POST", {
      parts: [{ type: "text", text: "부모 작업" }],
    })
    await sleep(50)
    const task = createTask({ parentSessionId: id, agent: "general", description: "취소 대상", prompt: "비밀" })

    const cancel = await request(server, `/session/${id}/tasks/${task.id}/cancel`, "POST")
    expect(cancel.status).toBe(200)
    expect(await cancel.json()).toEqual({ cancelled: true })

    const detail = await request(server, `/session/${id}/tasks/${task.id}`)
    expect(((await detail.json()) as Json).task).toMatchObject({ id: task.id, status: "cancelled" })
    await request(server, `/session/${id}/abort`, "POST")
    expect((await pending).status).toBe(200)
  })

  test("fork는 지정한 지점까지만 복제한다", async () => {
    const server = await serve()
    const created = await createSession(server)
    const id = created.id as string
    await request(server, `/session/${id}/message`, "POST", { parts: [{ type: "text", text: "포크 원본" }] })

    const fork = await request(server, `/session/${id}/fork`, "POST", { at: 1 })
    expect(fork.status).toBe(201)
    const forked = (await fork.json()) as Json
    expect(forked.id).not.toBe(id)
    expect(forked.parentID).toBe(id)

    const copied = await messages(server, forked.id as string)
    expect(copied).toHaveLength(1)
    expect((copied[0]?.info as Json).role).toBe("user")
  })

  test("입력 오류는 400, 없는 경로와 세션은 404로 응답한다", async () => {
    const server = await serve()

    const outside = await request(server, "/session", "POST", { cwd: join(root, "..") })
    expect(outside.status).toBe(400)
    expect(((await outside.json()) as Json).error).toMatchObject({ code: "cwd_unsupported" })

    const badAgent = await request(server, "/session", "POST", { agent: "없는역할" })
    expect(badAgent.status).toBe(400)
    expect(((await badAgent.json()) as Json).error).toMatchObject({ code: "agent_unknown" })

    const badJson = await request(server, "/session", "POST", "{")
    expect(badJson.status).toBe(400)
    expect(((await badJson.json()) as Json).error).toMatchObject({ code: "invalid_json" })

    const created = await createSession(server)
    const badPart = await request(server, `/session/${created.id as string}/message`, "POST", {
      parts: [{ type: "file", path: "README.md" }],
    })
    expect(badPart.status).toBe(400)
    expect(((await badPart.json()) as Json).error).toMatchObject({ code: "unsupported_part" })

    expect((await request(server, "/session/missing")).status).toBe(404)
    expect((await request(server, "/nope")).status).toBe(404)
  })

  test("CROAKCODE_SERVER_PASSWORD가 있으면 Basic 인증을 요구한다", async () => {
    const server = await serve({ password: "s3cret", username: "croak" })
    expect((await request(server, "/global/health")).status).toBe(200)
    expect((await request(server, "/session")).status).toBe(401)

    const wrong = await request(server, "/session", "GET", undefined, {
      authorization: `Basic ${Buffer.from("croak:nope").toString("base64")}`,
    })
    expect(wrong.status).toBe(401)

    const ok = await request(server, "/session", "GET", undefined, {
      authorization: `Basic ${Buffer.from("croak:s3cret").toString("base64")}`,
    })
    expect(ok.status).toBe(200)

    const token = Buffer.from("croak:s3cret").toString("base64")
    expect((await request(server, `/session?auth_token=${encodeURIComponent(token)}`)).status).toBe(200)
  })

  test("--cors 허용 origin에만 헤더를 붙인다", async () => {
    const server = await serve({ cors: ["https://app.example"] })
    const allowed = await request(server, "/global/health", "GET", undefined, { origin: "https://app.example" })
    expect(allowed.headers.get("access-control-allow-origin")).toBe("https://app.example")

    const denied = await request(server, "/global/health", "GET", undefined, { origin: "https://other.example" })
    expect(denied.headers.get("access-control-allow-origin")).toBeNull()

    const preflight = await fetch(server.url + "/session", {
      method: "OPTIONS",
      headers: { origin: "https://app.example", "access-control-request-method": "POST" },
    })
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get("access-control-allow-origin")).toBe("https://app.example")
  })

  test("CLI serve가 실제 포트를 출력하고 SIGTERM으로 정상 종료한다", async () => {
    const proc = Bun.spawn([process.execPath, join(import.meta.dir, "cli.ts"), "serve", "--port", "0"], {
      cwd: root,
      env: Object.fromEntries(Object.entries(process.env)),
      stdout: "pipe",
      stderr: "pipe",
    })
    const reader = proc.stdout.getReader()
    const decoder = new TextDecoder()
    let line = ""
    const deadline = Date.now() + 5_000
    while (!line.includes("\n") && Date.now() < deadline) {
      const chunk = await Promise.race([
        reader.read(),
        sleep(100).then(() => ({ done: false, value: undefined }) as const),
      ])
      if (chunk.value) line += decoder.decode(chunk.value, { stream: true })
    }
    expect(line).toContain("croakcode-next server listening on http://127.0.0.1:")
    const port = Number(/:(\d+)/.exec(line)?.[1])
    expect(port).toBeGreaterThan(0)
    const health = await fetch(`http://127.0.0.1:${port}/global/health`)
    expect(health.status).toBe(200)
    proc.kill("SIGTERM")
    expect(await proc.exited).toBe(0)
    reader.releaseLock()
  })

  test("web 모드 루트는 자체 포함 HTML과 CSP를 제공한다", async () => {
    const server = await serve({ web: true, password: "s3cret" })
    const page = await request(server, "/")
    expect(page.status).toBe(200)
    expect(page.headers.get("content-type")).toContain("text/html")
    expect(page.headers.get("content-security-policy")).toContain("script-src 'self' 'unsafe-inline'")
    const html = await page.text()
    expect(html).toContain("<title>croakcode web</title>")
    expect(html).toContain('id="composer"')
    expect(html).toContain('id="sessions"')
    expect(html).toContain('id="files"')
    expect(html).toContain('id="permission-banner"')
    expect(html).toContain('id="abort-session"')
    expect(html).toContain('id="delete-session"')
    expect(html).toContain("/permission/")
    expect(html).toContain("image/png,image/jpeg,image/gif,image/webp")
  })

  test("일반 serve 루트는 기존 JSON 안내를 유지한다", async () => {
    const server = await serve()
    const response = await request(server, "/")
    expect(response.headers.get("content-type")).toContain("application/json")
    expect(await response.json()).toMatchObject({ name: "croakcode-next", version: "test" })
  })

  test("CLI web이 웹 UI를 열고 --no-open으로 브라우저 실행을 끈다", async () => {
    const proc = Bun.spawn(
      [process.execPath, join(import.meta.dir, "cli.ts"), "web", "--port", "0", "--no-open"],
      {
        cwd: root,
        env: Object.fromEntries(Object.entries(process.env)),
        stdout: "pipe",
        stderr: "pipe",
      },
    )
    const reader = proc.stdout.getReader()
    const decoder = new TextDecoder()
    let line = ""
    const deadline = Date.now() + 5_000
    while (!line.includes("\n") && Date.now() < deadline) {
      const chunk = await Promise.race([
        reader.read(),
        sleep(100).then(() => ({ done: false, value: undefined }) as const),
      ])
      if (chunk.value) line += decoder.decode(chunk.value, { stream: true })
    }
    expect(line).toContain("croakcode-next web interface on http://127.0.0.1:")
    const port = Number(/:([0-9]+)/.exec(line)?.[1])
    expect(port).toBeGreaterThan(0)
    const page = await fetch(`http://127.0.0.1:${port}/`)
    expect(page.status).toBe(200)
    expect(await page.text()).toContain("<title>croakcode web</title>")
    proc.kill("SIGTERM")
    expect(await proc.exited).toBe(0)
    reader.releaseLock()
  })

  test("CLI web이 기본값으로 xdg-open에 웹 URL을 넘긴다", async () => {
    const bin = join(root, "bin")
    const opened = join(root, "opened.txt")
    mkdirSync(bin)
    writeFileSync(join(bin, "xdg-open"), '#!/bin/sh\nprintf "%s" "$1" > "$OPENED"\n', { mode: 0o755 })
    const proc = Bun.spawn([process.execPath, join(import.meta.dir, "cli.ts"), "web", "--port", "0"], {
      cwd: root,
      env: {
        ...Object.fromEntries(Object.entries(process.env)),
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        OPENED: opened,
      },
      stdout: "pipe",
      stderr: "pipe",
    })
    const reader = proc.stdout.getReader()
    const decoder = new TextDecoder()
    let line = ""
    const deadline = Date.now() + 5_000
    while (!line.includes("\n") && Date.now() < deadline) {
      const chunk = await Promise.race([
        reader.read(),
        sleep(100).then(() => ({ done: false, value: undefined }) as const),
      ])
      if (chunk.value) line += decoder.decode(chunk.value, { stream: true })
    }
    expect(line).toContain("croakcode-next web interface on http://127.0.0.1:")
    const port = Number(/:([0-9]+)/.exec(line)?.[1])
    expect(port).toBeGreaterThan(0)
    const openedDeadline = Date.now() + 3_000
    while (!existsSync(opened) && Date.now() < openedDeadline) await sleep(50)
    expect(readFileSync(opened, "utf8")).toBe(`http://127.0.0.1:${port}`)
    proc.kill("SIGTERM")
    expect(await proc.exited).toBe(0)
    reader.releaseLock()
  })

  test("셸 승인 요청을 조회하고 응답하면 명령을 실행한다", async () => {
    const gate = permitScriptGate((index) =>
      index === 0
        ? tool("shell", { command: "bun", args: ["-e", "console.log('server-approved')"] })
        : textEvents("승인 실행 완료"),
    )
    const server = await serve({ gate })
    const created = await createSession(server)
    const id = created.id as string

    const started = await request(server, `/session/${id}/prompt_async`, "POST", {
      parts: [{ type: "text", text: "승인해서 실행해줘" }],
    })
    expect(started.status).toBe(204)

    let pending: Json[] = []
    for (let i = 0; i < 100 && pending.length === 0; i++) {
      await sleep(10)
      const response = await request(server, `/permission?sessionID=${id}`)
      expect(response.status).toBe(200)
      pending = (await response.json()) as Json[]
    }
    expect(pending).toHaveLength(1)
    expect(pending[0]?.sessionID).toBe(id)
    expect(String(pending[0]?.title)).toContain("shell 승인 필요")

    const reply = await request(server, `/permission/${pending[0]?.id}/reply`, "POST", { reply: "once" })
    expect(reply.status).toBe(200)
    expect(await reply.json()).toMatchObject({ ok: true, sessionID: id })

    for (let i = 0; i < 100 && gate.bodies.length < 2; i++) await sleep(10)
    expect(gate.bodies[1]?.messages.findLast((message) => message.role === "tool")?.content).toContain(
      "server-approved",
    )

    const empty = await request(server, `/permission?sessionID=${id}`)
    expect(await empty.json()).toEqual([])
    const missing = await request(server, `/permission/per_missing/reply`, "POST", { reply: "once" })
    expect(missing.status).toBe(404)
  })

  test("모델 목록과 설정을 조회·변경한다", async () => {
    const models = [{ id: "croak", display: "Croak", levels: ["low"], default: "low" }]
    const server = await serve({ gate: withModelList(textGate("응답"), models) })

    const list = await request(server, "/models")
    expect(list.status).toBe(200)
    expect(await list.json()).toMatchObject({ models: [{ id: "croak", display: "Croak" }] })

    const config = (await (await request(server, "/global/config")).json()) as Json
    expect(config).toMatchObject({ inbound: "hold", thinking: "hide" })

    const patched = await request(server, "/global/config", "PATCH", { inbound: "accept", thinking: "show" })
    expect(patched.status).toBe(200)
    expect(await patched.json()).toEqual({ inbound: "accept", thinking: "show" })

    const invalid = await request(server, "/global/config", "PATCH", { inbound: "nope" })
    expect(invalid.status).toBe(400)
  })
})

describe("serve API 동등 표면", () => {
  test("provider 목록·인증 경로를 제공한다", async () => {
    const models = [{ id: "croak", display: "Croak", levels: ["low"], default: "low" }]
    const server = await serve({ gate: withModelList(textGate("응답"), models) })

    const list = (await (await request(server, "/provider")).json()) as Json
    expect(list.default).toEqual({ "litellm-head": "croak" })
    expect((list.all as Json[])[0]).toMatchObject({ id: "litellm-head", name: "croak-gate" })

    const auth = (await (await request(server, "/provider/auth")).json()) as Json
    expect(auth["litellm-head"]).toEqual([{ type: "oauth", label: "croak-gate 로그인" }])

    const put = await request(server, "/auth/litellm-head", "PUT", { type: "api", key: "sk-test" })
    expect(put.status).toBe(200)
    expect(await put.json()).toBe(true)
    expect(existsSync(authStoreFile())).toBe(true)
    expect(readFileSync(authStoreFile(), "utf8")).toContain("sk-test")

    const enabledProvider = (await (await request(server, "/provider")).json()) as Json
    expect(enabledProvider.connected).toContain("litellm-head")
    const enabledV2 = (await (await request(server, "/api/provider/litellm-head")).json()) as Json
    expect(enabledV2.enabled).toMatchObject({ via: "account", service: "croak-gate" })

    // 게이트 별칭으로 저장해도 정식 id(litellm-head)에 남아야 enabled 판정과 맞는다.
    const aliasPut = await request(server, "/auth/croak", "PUT", { type: "api", key: "sk-alias" })
    expect(aliasPut.status).toBe(200)
    const aliased = JSON.parse(readFileSync(authStoreFile(), "utf8")) as Json
    expect(aliased["litellm-head"]).toMatchObject({ type: "api", key: "sk-alias" })
    expect(aliased["croak"]).toBeUndefined()
    const aliasV2 = (await (await request(server, "/api/provider/croak")).json()) as Json
    expect(aliasV2).toMatchObject({ id: "litellm-head", enabled: { via: "account", service: "croak-gate" } })

    const invalid = await request(server, "/auth/litellm-head", "PUT", { type: "api" })
    expect(invalid.status).toBe(400)
    const unknownPut = await request(server, "/auth/unknown", "PUT", { type: "api", key: "sk-test" })
    expect(unknownPut.status).toBe(404)

    const deleted = await request(server, "/auth/litellm-head", "DELETE")
    expect(deleted.status).toBe(200)
    expect(await deleted.json()).toBe(true)
    expect(readFileSync(authStoreFile(), "utf8")).not.toContain("sk-test")

    const missing = await request(server, "/auth/unknown", "DELETE")
    expect(missing.status).toBe(404)
  })

  test("auth 저장소가 손상처럼 커지면 덮어쓰지 않는다", async () => {
    const server = await serve()
    const file = authStoreFile()
    mkdirSync(dirname(file), { recursive: true })
    const huge = `{"litellm-head":{"type":"api","key":"${"x".repeat(70 * 1024)}"}}`
    writeFileSync(file, huge)

    const put = await request(server, "/auth/litellm-head", "PUT", { type: "api", key: "sk-new" })
    expect(put.status).toBe(500)
    expect(readFileSync(file, "utf8")).toBe(huge)

    // 읽기는 미인증으로 처리해 목록 API가 500으로 죽지 않는다.
    const list = await request(server, "/provider")
    expect(list.status).toBe(200)
  })

  test("플러그인 auth·provider 훅을 공급자 목록과 OAuth 로그인에 쓴다", async () => {
    const dir = join(root, ".croakcode", "plugins")
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, "provider.js"),
      `
      export const server = async () => ({
        auth: {
          provider: "mock-auth",
          async loader(getAuth, provider) {
            const auth = await getAuth()
            return { baseURL: "https://" + provider.id + ".test", headers: { authorization: "Bearer " + auth.access } }
          },
          methods: [
            {
              type: "api",
              label: "API 키",
              prompts: [{ type: "text", key: "account", message: "계정", validate: (value) => value ? undefined : "필수" }],
              async authorize(inputs) {
                return { type: "success", key: "hook-key-" + inputs.account }
              },
            },
            {
              type: "oauth",
              label: "OAuth",
              async authorize() {
                return {
                  url: "https://example.test/oauth",
                  method: "code",
                  instructions: "코드를 붙여 넣는다",
                  async callback(code) {
                    if (code !== "ok") return { type: "failed" }
                    return { type: "success", refresh: "refresh", access: "access", expires: 123, accountId: "acct" }
                  },
                }
              },
            },
          ],
        },
        provider: {
          id: "litellm-head",
          async models(provider, ctx) {
            return {
              hook: {
                id: "hook",
                name: provider.models && typeof provider.models === "object" ? "훅 모델" : "모델 없음",
                variants: [{ id: "low" }],
                limit: { context: 1024, output: 128 },
              },
              auth_seen: { id: "auth_seen", name: ctx.auth?.type ?? "none" },
            }
          },
        },
      })
    `,
    )
    setEnv("CROAKCODE_TRUST_PROJECT_PLUGINS", "1")
    const server = await serve({ gate: withModelList(textGate("응답"), []) })

    const list = (await (await request(server, "/provider")).json()) as Json
    const all = list.all as Json[]
    expect(all.find((item) => item.id === "litellm-head")).toMatchObject({
      models: { hook: { id: "hook", name: "훅 모델" }, auth_seen: { id: "auth_seen", name: "none" } },
    })
    expect(all.find((item) => item.id === "mock-auth")).toMatchObject({ id: "mock-auth", options: {} })
    expect(list.connected).not.toContain("mock-auth")

    const auth = (await (await request(server, "/provider/auth")).json()) as Json
    expect(auth["mock-auth"]).toEqual([
      {
        type: "api",
        label: "API 키",
        prompts: [{ type: "text", key: "account", message: "계정" }],
      },
      { type: "oauth", label: "OAuth" },
    ])
    expect(auth["litellm-head"]).toEqual([{ type: "oauth", label: "croak-gate 로그인" }])

    const invalid = await request(server, "/provider/mock-auth/oauth/authorize", "POST", {
      method: 0,
      inputs: { account: "" },
    })
    expect(invalid.status).toBe(400)
    expect(await invalid.json()).toMatchObject({ error: { code: "provider_auth_invalid" } })

    const authorize = await request(server, "/provider/mock-auth/oauth/authorize", "POST", { method: 1 })
    expect(authorize.status).toBe(200)
    expect(await authorize.json()).toEqual({
      url: "https://example.test/oauth",
      method: "code",
      instructions: "코드를 붙여 넣는다",
    })

    const emptyCode = await request(server, "/provider/mock-auth/oauth/callback", "POST", { code: "" })
    expect(emptyCode.status).toBe(400)
    expect(await emptyCode.json()).toMatchObject({ error: { code: "provider_auth_code_missing" } })
    const badCallback = await request(server, "/provider/mock-auth/oauth/callback", "POST", { code: "bad" })
    expect(badCallback.status).toBe(400)
    const callback = await request(server, "/provider/mock-auth/oauth/callback", "POST", { code: "ok" })
    expect(callback.status).toBe(200)
    expect(await callback.json()).toBe(true)
    const stored = JSON.parse(readFileSync(authStoreFile(), "utf8")) as Json
    expect((stored["mock-auth"] as Json)).toMatchObject({ type: "oauth", access: "access", accountId: "acct" })

    const connected = (await (await request(server, "/provider")).json()) as Json
    expect(connected.connected).toContain("mock-auth")
    expect((connected.all as Json[]).find((item) => item.id === "mock-auth")).toMatchObject({
      options: { baseURL: "https://mock-auth.test", headers: { authorization: "Bearer access" } },
    })

    // v2 목록/상세도 저장된 플러그인 자격 증명을 enabled로 반영한다.
    const v2 = (await (await request(server, "/api/provider")).json()) as Json[]
    expect(v2.find((item) => item.id === "mock-auth")).toMatchObject({
      enabled: { via: "account", service: "mock-auth" },
    })
    const detail = (await (await request(server, "/api/provider/mock-auth")).json()) as Json
    expect(detail).toMatchObject({
      id: "mock-auth",
      name: "mock-auth",
      enabled: { via: "account", service: "mock-auth" },
      options: { baseURL: "https://mock-auth.test", headers: { authorization: "Bearer access" } },
    })

    // API 방식 authorize는 업스트림처럼 null만 돌려주고 저장은 `/auth/:id` PUT이 맡는다.
    const apiLogin = await request(server, "/provider/mock-auth/oauth/authorize", "POST", {
      method: 0,
      inputs: { account: "team" },
    })
    expect(apiLogin.status).toBe(200)
    expect(await apiLogin.json()).toBeNull()
    const storedApi = JSON.parse(readFileSync(authStoreFile(), "utf8")) as Json
    expect((storedApi["mock-auth"] as Json)).toMatchObject({ type: "oauth", access: "access" })
    const apiPut = await request(server, "/auth/mock-auth", "PUT", {
      type: "api",
      key: "hook-key-team",
      metadata: { account: "team" },
    })
    expect(apiPut.status).toBe(200)
    const saved = JSON.parse(readFileSync(authStoreFile(), "utf8")) as Json
    expect((saved["mock-auth"] as Json)).toMatchObject({ type: "api", key: "hook-key-team", metadata: { account: "team" } })
  })

  test("파일·검색 경로가 목록, 내용, grep, 파일명 검색을 돌려준다", async () => {
    mkdirSync(join(root, "src"))
    writeFileSync(join(root, "src", "server.ts"), "export const answer = 42\n")
    writeFileSync(join(root, "README.md"), "# croak\n")
    const server = await serve()

    const nodes = (await (await request(server, "/file?path=.")).json()) as Json[]
    expect(nodes.map((node) => node.name)).toContain("src")
    expect(nodes.find((node) => node.name === "src")?.type).toBe("directory")

    const nested = (await (await request(server, "/file?path=src")).json()) as Json[]
    expect(nested[0]).toMatchObject({ name: "server.ts", path: "src/server.ts", type: "file" })

    const content = (await (await request(server, "/file/content?path=src/server.ts")).json()) as Json
    expect(content).toMatchObject({ type: "text", content: "export const answer = 42\n" })

    const found = (await (await request(server, "/find?pattern=answer&include=*.ts")).json()) as Json[]
    expect(found[0]).toMatchObject({ path: "src/server.ts", line_number: 1 })

    const files = (await (await request(server, "/find/file?query=server")).json()) as string[]
    expect(files).toContain("src/server.ts")

    expect(await (await request(server, "/find/symbol?query=answer")).json()).toEqual([])
    expect(await (await request(server, "/file/status")).json()).toEqual([])

    const escape = await request(server, "/file/content?path=../../etc/passwd")
    expect(escape.status).toBe(400)
  })

  test("SSE는 연결과 세션 갱신 이벤트를 보낸다", async () => {
    const server = await serve({ gate: textGate("서버 응답") })
    const controller = new AbortController()
    const response = await fetch(server.url + "/event", { signal: controller.signal })
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toContain("text/event-stream")
    const reader = response.body!.getReader()
    const decoder = new TextDecoder()
    let buffer = ""
    const next = async (needle: string): Promise<string> => {
      for (let i = 0; i < 200; i++) {
        if (buffer.includes(needle)) return buffer
        const chunk = await reader.read()
        if (chunk.done) break
        buffer += decoder.decode(chunk.value, { stream: true })
      }
      throw new Error(`이벤트를 받지 못했다: ${needle}\n${buffer}`)
    }
    await next("server.connected")
    const created = await createSession(server, { title: "SSE" })
    const seen = await next("session.updated")
    expect(seen).toContain(created.id as string)
    await request(server, `/session/${created.id as string}/message`, "POST", {
      parts: [{ type: "text", text: "안녕" }],
    })
    await next('"turnOutcome":"completed"')
    controller.abort()
  })

  test("v2 세션·모델·공급자 경로가 동작한다", async () => {
    const models = [{ id: "croak", display: "Croak", levels: ["low"], default: "low" }]
    const server = await serve({ gate: withModelList(textGate("v2 응답"), models) })
    const created = await createSession(server, { title: "v2" })
    const id = created.id as string

    const prompt = await request(server, `/api/session/${id}/prompt`, "POST", {
      prompt: { parts: [{ type: "text", text: "안녕" }] },
    })
    expect(prompt.status).toBe(200)
    expect(await prompt.json()).toMatchObject({ type: "user", text: "안녕" })

    const messages = (await (await request(server, `/api/session/${id}/message`)).json()) as Json
    expect((messages.items as Json[]).map((item) => item.type)).toEqual(["assistant", "user"])
    expect(typeof (messages.cursor as Json).next).toBe("string")
    expect(typeof (messages.cursor as Json).previous).toBe("string")
    const assistant = (messages.items as Json[])[0] as Json
    expect(assistant.model).toMatchObject({ id: "croak", providerID: "litellm-head", variant: "default" })
    expect(assistant.time).toMatchObject({ created: expect.any(Number) })

    const firstPage = (await (await request(server, `/api/session/${id}/message?limit=1`)).json()) as Json
    expect((firstPage.items as Json[]).length).toBe(1)
    const nextCursor = (firstPage.cursor as Json).next as string
    const secondPage = (await (
      await request(server, `/api/session/${id}/message?cursor=${encodeURIComponent(nextCursor)}`)
    ).json()) as Json
    expect((secondPage.items as Json[]).map((item) => item.type)).toEqual(["user"])

    const context = (await (await request(server, `/api/session/${id}/context`)).json()) as Json[]
    expect(context.map((item) => item.type)).toEqual(["user", "assistant"])

    const list = (await (await request(server, "/api/session")).json()) as Json
    expect((list.items as Json[]).map((item) => item.id)).toContain(id)
    expect((list.items as Json[])[0]).toMatchObject({ id, cost: 0, tokens: { input: 0, output: 0 } })
    expect(typeof (list.cursor as Json).next).toBe("string")

    const listedCursor = (list.cursor as Json).next as string
    const nextList = (await (
      await request(server, `/api/session?limit=1&cursor=${encodeURIComponent(listedCursor)}`)
    ).json()) as Json
    expect(Array.isArray(nextList.items)).toBe(true)
    expect((await request(server, "/api/session?cursor=broken")).status).toBe(400)
    expect((await request(server, "/api/session?cursor=broken&order=asc")).status).toBe(400)

    const searched = (await (await request(server, "/api/session?search=v2")).json()) as Json
    expect((searched.items as Json[]).map((item) => item.id)).toContain(id)
    const contentSearch = (await (await request(server, "/api/session?search=안녕")).json()) as Json
    expect(contentSearch.items).toEqual([])
    const emptySearch = (await (await request(server, "/api/session?search=없는제목")).json()) as Json
    expect(emptySearch.items).toEqual([])
    const rooted = (await (await request(server, "/api/session?roots=true")).json()) as Json
    expect((rooted.items as Json[]).map((item) => item.id)).toContain(id)
    const future = (await (await request(server, `/api/session?start=${Date.now() + 3_600_000}`)).json()) as Json
    expect(future.items).toEqual([])
    expect((await request(server, "/api/session?start=abc")).status).toBe(400)

    const wait = await request(server, `/api/session/${id}/wait`, "POST")
    expect(wait.status).toBe(204)
    const compact = await request(server, `/api/session/${id}/compact`, "POST")
    expect(compact.status).toBe(204)

    const v2Models = (await (await request(server, "/api/model")).json()) as Json
    expect((v2Models.models as Json[])[0]).toMatchObject({ id: "croak" })
    const v2Provider = (await (await request(server, "/api/provider")).json()) as Json[]
    expect(v2Provider[0]).toMatchObject({ id: "litellm-head", name: "croak-gate" })
    expect(await (await request(server, "/api/provider/litellm-head")).json()).toMatchObject({ id: "litellm-head" })
    expect((await request(server, "/api/provider/other")).status).toBe(404)
  })

  test("v2 compact 는 이력을 실제로 요약한다", async () => {
    const server = await serve({ gate: textGate("압축 응답") })
    const created = await createSession(server, { title: "v2 압축" })
    const id = created.id as string
    for (const text of ["첫 턴", "둘째 턴", "셋째 턴"]) {
      const response = await request(server, `/session/${id}/message`, "POST", {
        parts: [{ type: "text", text }],
      })
      expect(response.status).toBe(200)
    }

    const compact = await request(server, `/api/session/${id}/compact`, "POST")
    expect(compact.status).toBe(204)
    expect(JSON.stringify(await messages(server, id))).toContain("[이전 대화 요약]")
  })

  test("TUI 제어 경로가 이벤트를 발행하고 요청/응답 큐를 연결한다", async () => {
    const server = await serve()
    const controller = new AbortController()
    const response = await fetch(server.url + "/event", { signal: controller.signal })
    const reader = response.body!.getReader()
    const decoder = new TextDecoder()
    let buffer = ""
    const next = async (needle: string): Promise<string> => {
      for (let i = 0; i < 200; i++) {
        if (buffer.includes(needle)) return buffer
        const chunk = await reader.read()
        if (chunk.done) break
        buffer += decoder.decode(chunk.value, { stream: true })
      }
      throw new Error(`이벤트를 받지 못했다: ${needle}\n${buffer}`)
    }
    await next("server.connected")

    const append = await request(server, "/tui/append-prompt", "POST", { text: "안녕" })
    expect(append.status).toBe(200)
    expect(await append.json()).toBe(true)
    expect(await next("tui.prompt.append")).toContain("안녕")

    const command = await request(server, "/tui/execute-command", "POST", { command: "session_new" })
    expect(await command.json()).toBe(true)
    expect(await next('"command":"session.new"')).toContain("tui.command.execute")

    const toast = await request(server, "/tui/show-toast", "POST", { message: "hi", variant: "success" })
    expect(await toast.json()).toBe(true)
    expect(await next("tui.toast.show")).toContain("success")

    const published = await request(server, "/tui/publish", "POST", {
      type: "tui.prompt.append",
      properties: { text: "publish" },
    })
    expect(await published.json()).toBe(true)
    expect(await next('"text":"publish"')).toContain("tui.prompt.append")

    expect((await request(server, "/tui/show-toast", "POST", { message: "hi" })).status).toBe(400)
    expect(
      (await request(server, "/tui/publish", "POST", { type: "tui.unknown", properties: {} })).status,
    ).toBe(400)
    expect((await request(server, "/tui/publish", "POST", { type: "tui.toast.show", properties: {} })).status).toBe(
      400,
    )
    expect((await request(server, "/tui/append-prompt", "POST", {})).status).toBe(400)
    expect((await request(server, "/tui/execute-command", "POST", {})).status).toBe(400)
    expect((await request(server, "/tui/select-session", "POST", { sessionID: "nope" })).status).toBe(400)
    expect((await request(server, "/tui/select-session", "POST", { sessionID: "ses_missing" })).status).toBe(404)
    controller.abort()

    submitTuiRequest({ path: "/session", body: { id: "ses_test" } })
    const pending = await request(server, "/tui/control/next")
    expect(pending.status).toBe(200)
    expect(await pending.json()).toEqual({ path: "/session", body: { id: "ses_test" } })

    const controlResponse = await request(server, "/tui/control/response", "POST", { ok: true })
    expect(await controlResponse.json()).toBe(true)
    expect(await nextTuiResponse()).toEqual({ ok: true })
  })
})
