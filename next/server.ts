import { randomUUID, timingSafeEqual } from "node:crypto"
import { resolve } from "node:path"
import { PassThrough, Writable } from "node:stream"
import { listAgents, resolveAgent } from "./agents"
import { authUrl, sessionFile } from "./auth"
import { openGate, type Gate } from "./gate"
import { MAX_ATTACHMENTS, MAX_IMAGE_BYTES, sniffImageMime, type ImageAttachment } from "./image"
import { listModels } from "./models"
import {
  configFile,
  dataDir,
  dbFile,
  peersDir,
  repoCacheDir,
  socketDir,
} from "./paths"
import { loadSettings, saveSettings } from "./settings"
import { discoverSkills } from "./skills"
import {
  createHistoryStore,
  deleteHistory,
  exportHistoryV2,
  forkHistory,
  importLegacyHistory,
  legacyMirrorFile,
  legacySessionFile,
  listHistory,
  loadHistory,
} from "./store"
import { isThinkingMode } from "./thinking"
import { loadTodos } from "./todo"
import { SessionError, startSession, type Session } from "./session"
import { WEB_HTML } from "./web"

const MAX_BODY_BYTES = 32 * 1024 * 1024
const MAX_PROMPT_BYTES = 8 * 1024
const MAX_LIST_LIMIT = 200

export type ServeOptions = {
  version: string
  hostname?: string
  port?: number
  cors?: string[]
  cwd?: string
  /** 테스트/임베딩용. 없으면 요청 시 openGate()로 만든다. */
  gate?: Gate
  password?: string
  username?: string
  /** true면 루트(/)에서 자체 포함형 웹 UI를 제공한다. */
  web?: boolean
}

export type ServeHandle = {
  hostname: string
  port: number
  url: string
  stop(): Promise<void>
}

class ServerError extends Error {
  status: number
  code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  })
}

function corsHeaders(origin: string | null, allowed: string[]): Record<string, string> {
  if (!origin || allowed.length === 0) return {}
  const value = allowed.includes("*") ? "*" : allowed.includes(origin) ? origin : null
  if (!value) return {}
  return {
    "access-control-allow-origin": value,
    "access-control-allow-methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "access-control-allow-headers": "authorization, content-type",
    "access-control-max-age": "600",
    vary: "origin",
  }
}

function withCors(response: Response, origin: string | null, allowed: string[]): Response {
  const headers = corsHeaders(origin, allowed)
  if (Object.keys(headers).length === 0) return response
  const merged = new Headers(response.headers)
  for (const [key, value] of Object.entries(headers)) merged.set(key, value)
  return new Response(response.body, { status: response.status, headers: merged })
}

function equalSecret(left: string, right: string): boolean {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}

function decodeCredential(value: string): { username: string; password: string } | null {
  let decoded: string
  try {
    decoded = Buffer.from(value, "base64").toString("utf8")
  } catch {
    return null
  }
  const separator = decoded.indexOf(":")
  if (separator < 0) return null
  return { username: decoded.slice(0, separator), password: decoded.slice(separator + 1) }
}

function authorized(request: Request, password: string, username: string): boolean {
  if (!password) return true
  const url = new URL(request.url)
  const query = url.searchParams.get("auth_token")
  if (query) {
    const credential = decodeCredential(query)
    if (credential) return credential.username === username && equalSecret(credential.password, password)
  }
  const match = /^Basic\s+(.+)$/i.exec(request.headers.get("authorization") ?? "")
  if (!match) return false
  const credential = decodeCredential(match[1] as string)
  if (!credential) return false
  return credential.username === username && equalSecret(credential.password, password)
}

function parseLimit(raw: string | null, fallback: number, max: number): number {
  if (!raw) return fallback
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < 1) throw new ServerError(400, "invalid_limit", "limit 값이 올바르지 않다")
  return Math.min(value, max)
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  const declared = Number(request.headers.get("content-length"))
  if (Number.isSafeInteger(declared) && declared > MAX_BODY_BYTES) {
    throw new ServerError(413, "body_too_large", "요청 본문이 너무 크다")
  }
  const text = await request.text()
  if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES) {
    throw new ServerError(413, "body_too_large", "요청 본문이 너무 크다")
  }
  if (!text.trim()) return {}
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new ServerError(400, "invalid_json", "요청 본문이 올바른 JSON이 아니다")
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ServerError(400, "invalid_body", "요청 본문은 JSON 객체여야 한다")
  }
  return raw as Record<string, unknown>
}

function decodePart(raw: string): string {
  try {
    return decodeURIComponent(raw)
  } catch {
    throw new ServerError(400, "invalid_path", "경로 인코딩이 올바르지 않다")
  }
}

function cleanFilename(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined
  return value.replace(/[\u0000-\u001f\u007f]/g, "?").slice(0, 120)
}

/** upstream file part 의 data URL 이미지를 첨부로 바꾼다. 파일 경로·비이미지는 거부한다. */
function promptImage(part: Record<string, unknown>): ImageAttachment {
  const url = typeof part.url === "string" ? part.url : ""
  const declared = typeof part.mime === "string" ? part.mime.toLowerCase() : ""
  if (!url.startsWith("data:") || !/^image\/(png|jpe?g|gif|webp)$/.test(declared)) {
    throw new ServerError(400, "unsupported_part", "file 파트는 png/jpeg/gif/webp data URL 이미지만 지원한다")
  }
  const match = /^data:[^,]*;base64,(.*)$/is.exec(url)
  if (!match) throw new ServerError(400, "invalid_part", "file 파트의 data URL이 올바르지 않다")
  const encoded = (match[1] as string).replace(/\s+/g, "")
  if (!encoded || encoded.length > Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 4) {
    throw new ServerError(413, "image_too_large", "이미지가 너무 크다")
  }
  let bytes: Buffer
  try {
    bytes = Buffer.from(encoded, "base64")
  } catch {
    throw new ServerError(400, "invalid_part", "이미지 base64가 올바르지 않다")
  }
  if (bytes.length === 0) throw new ServerError(400, "invalid_part", "이미지가 비어 있다")
  if (bytes.length > MAX_IMAGE_BYTES) throw new ServerError(413, "image_too_large", "이미지가 너무 크다")
  const mime = sniffImageMime(bytes)
  if (!mime) throw new ServerError(400, "unsupported_image", "지원하지 않는 이미지 형식이다")
  return {
    mime,
    data: bytes.toString("base64"),
    size: bytes.length,
    ...(cleanFilename(part.filename) ? { filename: cleanFilename(part.filename) } : {}),
  }
}

function promptInput(body: Record<string, unknown>): { text: string; images: ImageAttachment[] } {
  const parts = body.parts
  if (Array.isArray(parts)) {
    const texts: string[] = []
    const images: ImageAttachment[] = []
    for (const part of parts) {
      if (!part || typeof part !== "object" || Array.isArray(part)) {
        throw new ServerError(400, "invalid_part", "parts 항목이 올바르지 않다")
      }
      const record = part as Record<string, unknown>
      if (record.type === "text") {
        if (typeof record.text !== "string") {
          throw new ServerError(400, "invalid_part", "text 파트에 text 문자열이 필요하다")
        }
        const text = record.text.trim()
        if (text) texts.push(text)
        continue
      }
      if (record.type === "file") {
        images.push(promptImage(record))
        continue
      }
      throw new ServerError(400, "unsupported_part", "text 또는 file 파트만 지원한다")
    }
    if (images.length > MAX_ATTACHMENTS) {
      throw new ServerError(400, "too_many_attachments", `이미지는 메시지당 ${MAX_ATTACHMENTS}개까지 붙일 수 있다`)
    }
    const text = texts.join("\n\n").trim()
    if (!text && images.length === 0) throw new ServerError(400, "empty_prompt", "빈 프롬프트는 보낼 수 없다")
    return { text: text || "첨부한 이미지를 확인해 줘.", images }
  }
  if (typeof body.text === "string") {
    const text = body.text.trim()
    if (!text) throw new ServerError(400, "empty_prompt", "빈 프롬프트는 보낼 수 없다")
    return { text, images: [] }
  }
  throw new ServerError(400, "missing_prompt", "parts 또는 text가 필요하다")
}

function promptModel(body: Record<string, unknown>): string | undefined {
  const model = body.model
  if (typeof model === "string") return model.trim() || undefined
  if (!model || typeof model !== "object" || Array.isArray(model)) return undefined
  const modelID = (model as Record<string, unknown>).modelID
  return typeof modelID === "string" && modelID.trim() ? modelID.trim() : undefined
}

function promptAgent(body: Record<string, unknown>, cwd: string = process.cwd()): string | undefined {
  const agent = body.agent
  if (typeof agent !== "string" || !agent.trim()) return undefined
  try {
    return resolveAgent(agent, cwd).name
  } catch (error) {
    throw new ServerError(400, "agent_unknown", (error as Error).message)
  }
}

function isInbound(value: unknown): boolean {
  return value === "accept" || value === "hold" || value === "refuse"
}

function legacyWriteDisabled(): boolean {
  const value = process.env.CROAKCODE_LEGACY_WRITE?.trim().toLowerCase()
  return value === "0" || value === "false" || value === "no" || value === "off"
}

function historyInfo(id: string): Record<string, unknown> {
  const data = exportHistoryV2(id)
  if (!data) throw new ServerError(404, "history_not_found", `세션을 찾을 수 없다: ${id}`)
  return data.info
}

function historyMessages(id: string): Array<Record<string, unknown>> {
  const data = exportHistoryV2(id)
  if (!data) throw new ServerError(404, "history_not_found", `세션을 찾을 수 없다: ${id}`)
  return data.messages as Array<Record<string, unknown>>
}

function legacyOptions(id: string, title: string) {
  if (legacyWriteDisabled()) return undefined
  const existing = legacySessionFile(id)
  const file = existing ?? legacyMirrorFile()
  if (!file) return undefined
  return { legacyFile: file, legacyCreate: !existing, legacyTitle: title }
}

function newLegacyOptions(title: string) {
  if (legacyWriteDisabled()) return undefined
  const file = legacyMirrorFile()
  return file ? { legacyFile: file, legacyCreate: true, legacyTitle: title } : undefined
}

function sessionCwd(body: Record<string, unknown>, fallback: string): string {
  const requested = typeof body.cwd === "string" ? body.cwd : typeof body.directory === "string" ? body.directory : ""
  if (!requested) return fallback
  if (resolve(fallback, requested) !== resolve(fallback)) {
    throw new ServerError(400, "cwd_unsupported", "서버가 시작된 작업 디렉터리 밖의 세션은 만들 수 없다")
  }
  return fallback
}

export async function startServer(options: ServeOptions): Promise<ServeHandle> {
  const cwd = resolve(options.cwd ?? process.cwd())
  const hostname = options.hostname ?? "127.0.0.1"
  const port = options.port ?? 0
  const cors = options.cors ?? []
  const password = options.password ?? process.env.CROAKCODE_SERVER_PASSWORD ?? ""
  const username = options.username ?? process.env.CROAKCODE_SERVER_USERNAME ?? "croakcode"
  const gate = options.gate
  const active = new Map<string, Promise<Array<Record<string, unknown>>>>()
  const aborters = new Map<string, () => boolean>()
  const cancelRequested = new Set<string>()
  const lastErrors = new Map<string, string>()
  const approvals = new Map<
    string,
    { id: string; sessionID: string; prompt: string; createdAt: number; resolve: (answer: string) => void }
  >()

  const settleApprovals = (sessionID: string, answer: string): number => {
    let settled = 0
    for (const [id, approval] of approvals) {
      if (approval.sessionID !== sessionID) continue
      approvals.delete(id)
      approval.resolve(answer)
      settled += 1
    }
    return settled
  }

  const output = new Writable({
    write(_chunk, _encoding, callback) {
      callback()
    },
  })

  const runPrompt = async (
    id: string,
    input: { text: string; images: ImageAttachment[] },
    body: Record<string, unknown>,
  ): Promise<Array<Record<string, unknown>>> => {
    let loaded = loadHistory(id)
    if (!loaded) throw new ServerError(404, "history_not_found", `세션을 찾을 수 없다: ${id}`)
    if (loaded.source === "legacy") {
      loaded = importLegacyHistory(id, loaded.cwd) ?? loaded
    }
    const before = loaded.messages.length
    const agent = promptAgent(body, loaded.cwd) ?? loaded.agent ?? undefined
    const model = promptModel(body)
    const store = createHistoryStore(
      loaded.cwd,
      id,
      agent,
      legacyOptions(id, `server-${id.replace(/^ses_/, "").slice(0, 8)}`),
    )
    let session: Session | null = null
    try {
      session = await startSession({
        name: id,
        cwd: loaded.cwd,
        input: new PassThrough(),
        output,
        gate: gate ?? openGate(),
        history: loaded.messages.filter((message) => message.role !== "system"),
        agent,
        model,
        ask: async (prompt) => {
          if (!prompt.startsWith("shell 승인 필요")) return ""
          return new Promise<string>((resolve) => {
            const requestID = `per_${randomUUID().replace(/-/g, "").slice(0, 16)}`
            approvals.set(requestID, {
              id: requestID,
              sessionID: id,
              prompt,
              createdAt: Date.now(),
              resolve,
            })
          })
        },
        onAppend: (message) => store.persist(message),
        onReplace: (messages, reason) => store.replace(messages, reason),
        onAgent: (name) => store.setAgent(name),
      })
      aborters.set(id, () => session?.abort() ?? false)
      if (cancelRequested.delete(id)) session.abort()
      if (input.images.length > 0) session.attach(input.images)
      await session.handleLine(input.text)
      store.setStatus("idle")
    } catch (error) {
      store.setStatus("error")
      throw error
    } finally {
      aborters.delete(id)
      cancelRequested.delete(id)
      settleApprovals(id, "n")
      if (session) await session.interrupt()
      store.close()
    }
    return historyMessages(id).slice(before)
  }

  const startRun = (
    id: string,
    input: { text: string; images: ImageAttachment[] },
    body: Record<string, unknown>,
  ): Promise<Array<Record<string, unknown>>> => {
    if (active.has(id)) throw new ServerError(409, "session_busy", "세션이 이미 실행 중이다")
    lastErrors.delete(id)
    const promise = runPrompt(id, input, body)
    active.set(id, promise)
    void promise
      .catch((error: unknown) => {
        lastErrors.set(id, error instanceof Error ? error.message : String(error))
      })
      .finally(() => {
        active.delete(id)
      })
    return promise
  }

  const server = Bun.serve({
    hostname,
    port,
    idleTimeout: 255,
    async fetch(request) {
      const url = new URL(request.url)
      const path = url.pathname.replace(/\/+$/, "") || "/"
      const origin = request.headers.get("origin")
      const respond = (data: unknown, status = 200) => withCors(json(data, status), origin, cors)
      const fail = (status: number, code: string, message: string) => respond({ error: { code, message } }, status)
      try {
        if (request.method === "OPTIONS") {
          return withCors(new Response(null, { status: 204 }), origin, cors)
        }
        if (path !== "/global/health" && path !== "/" && !authorized(request, password, username)) {
          return withCors(
            new Response(JSON.stringify({ error: { code: "unauthorized", message: "인증이 필요하다" } }), {
              status: 401,
              headers: { "content-type": "application/json; charset=utf-8", "www-authenticate": 'Basic realm="croakcode"' },
            }),
            origin,
            cors,
          )
        }

        if (path === "/" && request.method === "GET") {
          if (options.web) {
            return withCors(
              new Response(WEB_HTML, {
                headers: {
                  "content-type": "text/html; charset=utf-8",
                  "content-security-policy":
                    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'",
                },
              }),
              origin,
              cors,
            )
          }
          return respond({
            name: "croakcode-next",
            version: options.version,
            endpoints: [
              "/global/health",
              "/global/config",
              "/path",
              "/agent",
              "/skill",
              "/models",
              "/session",
              "/session/status",
              "/session/:id",
              "/session/:id/message",
              "/session/:id/prompt_async",
              "/session/:id/todo",
              "/session/:id/fork",
              "/permission",
              "/permission/:requestID/reply",
            ],
          })
        }

        if (path === "/global/health" && request.method === "GET") {
          return respond({ healthy: true, version: options.version, pid: process.pid })
        }

        if (path === "/global/config" && request.method === "GET") {
          return respond(loadSettings())
        }

        if (path === "/global/config" && request.method === "PATCH") {
          const body = await readJson(request)
          const current = loadSettings()
          if (body.inbound !== undefined && !isInbound(body.inbound)) {
            throw new ServerError(400, "invalid_inbound", "inbound 는 accept, hold, refuse 중 하나여야 한다")
          }
          if (body.thinking !== undefined && !isThinkingMode(body.thinking)) {
            throw new ServerError(400, "invalid_thinking", "thinking 은 show 또는 hide 여야 한다")
          }
          const next = {
            inbound: body.inbound === undefined ? current.inbound : body.inbound,
            thinking: body.thinking === undefined ? current.thinking : body.thinking,
          }
          saveSettings(next)
          return respond(next)
        }

        if (path === "/path" && request.method === "GET") {
          return respond({
            cwd,
            data: dataDir(),
            database: dbFile(),
            config: configFile(),
            auth: sessionFile(),
            gate: authUrl() ?? null,
            peers: peersDir(),
            repos: repoCacheDir(),
            sockets: socketDir(),
          })
        }

        if (path === "/agent" && request.method === "GET") {
          return respond(listAgents(cwd))
        }

        if (path === "/skill" && request.method === "GET") {
          return respond(discoverSkills(cwd))
        }

        if ((path === "/models" || path === "/model") && request.method === "GET") {
          try {
            return respond(await listModels(gate ?? openGate()))
          } catch (error) {
            throw new ServerError(503, "models_unavailable", (error as Error).message)
          }
        }

        if (path === "/session" && request.method === "GET") {
          const limit = parseLimit(url.searchParams.get("limit"), 20, MAX_LIST_LIMIT)
          const search = (url.searchParams.get("search") ?? "").trim().toLowerCase()
          const directory =
            url.searchParams.get("directory") ?? url.searchParams.get("path") ?? url.searchParams.get("cwd") ?? ""
          const rows = listHistory(MAX_LIST_LIMIT * 5)
          const out: Array<Record<string, unknown>> = []
          for (const row of rows) {
            if (directory && resolve(row.cwd) !== resolve(cwd, directory)) continue
            if (search && !`${row.id} ${row.cwd}`.toLowerCase().includes(search)) continue
            const info = exportHistoryV2(row.id)?.info
            if (info) out.push(info)
            if (out.length >= limit) break
          }
          return respond(out)
        }

        if (path === "/session" && request.method === "POST") {
          const body = await readJson(request)
          const targetCwd = sessionCwd(body, cwd)
          const agent = promptAgent(body, targetCwd)
          const title = typeof body.title === "string" && body.title.trim() ? body.title.trim().slice(0, 200) : `세션 ${new Date().toISOString()}`
          const store = createHistoryStore(targetCwd, undefined, agent, newLegacyOptions(title))
          try {
            store.setStatus("idle")
          } finally {
            store.close()
          }
          return respond(historyInfo(store.id), 201)
        }

        if (path === "/session/status" && request.method === "GET") {
          const status: Record<string, unknown> = {}
          for (const row of listHistory(MAX_LIST_LIMIT * 5)) {
            status[row.id] = {
              type: active.has(row.id) ? "busy" : row.status === "error" ? "error" : "idle",
              ...(lastErrors.has(row.id) ? { error: lastErrors.get(row.id) } : {}),
            }
          }
          for (const id of active.keys()) status[id] = { type: "busy" }
          return respond(status)
        }

        if (path === "/permission" && request.method === "GET") {
          const sessionID = url.searchParams.get("sessionID") ?? url.searchParams.get("sessionId") ?? ""
          return respond(
            [...approvals.values()]
              .filter((approval) => !sessionID || approval.sessionID === sessionID)
              .map((approval) => ({
                id: approval.id,
                sessionID: approval.sessionID,
                permission: "shell",
                title: approval.prompt,
                createdAt: approval.createdAt,
              })),
          )
        }

        const permissionReply = /^\/permission\/([^/]+)\/reply$/.exec(path)
        if (permissionReply && request.method === "POST") {
          const requestID = decodePart(permissionReply[1] as string)
          const approval = approvals.get(requestID)
          if (!approval) {
            throw new ServerError(404, "permission_not_found", `승인 요청을 찾을 수 없다: ${requestID}`)
          }
          const body = await readJson(request)
          const reply = body.reply ?? body.answer ?? body.response
          let answer = ""
          if (typeof reply === "string") {
            const value = reply.toLowerCase()
            if (["once", "allow", "allow_once", "always", "approve", "approved", "y", "yes"].includes(value)) {
              answer = "y"
            } else if (["reject", "deny", "reject_once", "n", "no"].includes(value)) {
              answer = "n"
            } else {
              throw new ServerError(400, "invalid_permission_reply", "reply 는 승인 또는 거부여야 한다")
            }
          } else if (body.approved === true) {
            answer = "y"
          } else if (body.approved === false) {
            answer = "n"
          } else {
            throw new ServerError(400, "invalid_permission_reply", "reply 문자열이나 approved 불리언이 필요하다")
          }
          approvals.delete(requestID)
          approval.resolve(answer)
          return respond({ ok: true, requestID, sessionID: approval.sessionID })
        }

        const sessionPermission = /^\/session\/([^/]+)\/permission$/.exec(path)
        if (sessionPermission && request.method === "GET") {
          const id = decodePart(sessionPermission[1] as string)
          return respond(
            [...approvals.values()]
              .filter((approval) => approval.sessionID === id)
              .map((approval) => ({
                id: approval.id,
                sessionID: approval.sessionID,
                permission: "shell",
                title: approval.prompt,
                createdAt: approval.createdAt,
              })),
          )
        }

        const children = /^\/session\/([^/]+)\/children$/.exec(path)
        if (children && request.method === "GET") {
          const id = decodePart(children[1] as string)
          const out: Array<Record<string, unknown>> = []
          for (const row of listHistory(MAX_LIST_LIMIT * 5)) {
            if (row.parentId !== id) continue
            const info = exportHistoryV2(row.id)?.info
            if (info) out.push(info)
          }
          return respond(out)
        }

        const todo = /^\/session\/([^/]+)\/todo$/.exec(path)
        if (todo && request.method === "GET") {
          const id = decodePart(todo[1] as string)
          if (!loadHistory(id)) throw new ServerError(404, "history_not_found", `세션을 찾을 수 없다: ${id}`)
          return respond(loadTodos(id))
        }

        const message = /^\/session\/([^/]+)\/message$/.exec(path)
        if (message) {
          const id = decodePart(message[1] as string)
          if (request.method === "GET") {
            const limit = url.searchParams.get("limit")
            const messages = historyMessages(id)
            return respond(limit ? messages.slice(-parseLimit(limit, messages.length, MAX_LIST_LIMIT * 5)) : messages)
          }
          if (request.method === "POST") {
            const body = await readJson(request)
            const input = promptInput(body)
            if (Buffer.byteLength(input.text, "utf8") > MAX_PROMPT_BYTES) {
              throw new ServerError(413, "prompt_too_large", "프롬프트가 너무 크다")
            }
            const created = await startRun(id, input, body)
            return respond(created.at(-1) ?? null)
          }
        }

        const messageID = /^\/session\/([^/]+)\/message\/([^/]+)$/.exec(path)
        if (messageID && request.method === "GET") {
          const id = decodePart(messageID[1] as string)
          const target = decodePart(messageID[2] as string)
          const found = historyMessages(id).find((item) => {
            const info = item.info
            return info && typeof info === "object" && (info as Record<string, unknown>).id === target
          })
          if (!found) throw new ServerError(404, "message_not_found", `메시지를 찾을 수 없다: ${target}`)
          return respond(found)
        }

        const promptAsync = /^\/session\/([^/]+)\/prompt_async$/.exec(path)
        if (promptAsync && request.method === "POST") {
          const id = decodePart(promptAsync[1] as string)
          const body = await readJson(request)
          const input = promptInput(body)
          if (Buffer.byteLength(input.text, "utf8") > MAX_PROMPT_BYTES) {
            throw new ServerError(413, "prompt_too_large", "프롬프트가 너무 크다")
          }
          startRun(id, input, body).catch(() => {})
          return withCors(new Response(null, { status: 204 }), origin, cors)
        }

        const fork = /^\/session\/([^/]+)\/fork$/.exec(path)
        if (fork && request.method === "POST") {
          const id = decodePart(fork[1] as string)
          const body = await readJson(request)
          const at = body.at
          if (at !== undefined && (!Number.isSafeInteger(at) || (at as number) < 1)) {
            throw new ServerError(400, "invalid_fork_point", "at 은 1 이상의 정수여야 한다")
          }
          if (active.has(id)) throw new ServerError(409, "session_busy", "실행 중인 세션은 포크할 수 없다")
          try {
            const forked = forkHistory(id, cwd, undefined, at as number | undefined)
            return respond(historyInfo(forked.id), 201)
          } catch (error) {
            const message = (error as Error).message
            if (message === "history_not_found") {
              throw new ServerError(404, "history_not_found", `세션을 찾을 수 없다: ${id}`)
            }
            if (message === "fork_point_invalid") {
              throw new ServerError(400, "fork_point_invalid", "포크 지점이 올바르지 않다")
            }
            throw error
          }
        }

        const abort = /^\/session\/([^/]+)\/abort$/.exec(path)
        if (abort && request.method === "POST") {
          const id = decodePart(abort[1] as string)
          settleApprovals(id, "n")
          const stop = aborters.get(id)
          if (stop) stop()
          else if (active.has(id)) cancelRequested.add(id)
          return respond(true)
        }

        const session = /^\/session\/([^/]+)$/.exec(path)
        if (session) {
          const id = decodePart(session[1] as string)
          if (request.method === "GET") return respond(historyInfo(id))
          if (request.method === "DELETE") {
            if (active.has(id)) throw new ServerError(409, "session_busy", "실행 중인 세션은 삭제할 수 없다")
            return respond(deleteHistory(id))
          }
        }

        return fail(404, "not_found", `경로를 찾을 수 없다: ${request.method} ${path}`)
      } catch (error) {
        if (error instanceof ServerError) return withCors(json({ error: { code: error.code, message: error.message } }, error.status), origin, cors)
        if (error instanceof SessionError) return withCors(json({ error: { code: error.code, message: error.message } }, 400), origin, cors)
        const message = error instanceof Error ? error.message : String(error)
        return withCors(json({ error: { code: "internal", message } }, 500), origin, cors)
      }
    },
  })

  const actualHostname = server.hostname
  const actualPort = server.port
  return {
    hostname: actualHostname,
    port: actualPort,
    url: `http://${actualHostname}:${actualPort}`,
    async stop() {
      server.stop(true)
      for (const [id, approval] of approvals) {
        approvals.delete(id)
        approval.resolve("n")
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 2_000)
        void Promise.allSettled([...active.values()]).then(() => {
          clearTimeout(timer)
          resolve()
        })
      })
    },
  }
}
