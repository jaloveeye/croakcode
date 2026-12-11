import { resolve } from "node:path"
import { createInterface } from "node:readline"
import { PassThrough, Writable } from "node:stream"
import type { Ask } from "./question"
import type { Gate } from "./gate"
import type { ImageAttachment } from "./image"
import type { Message } from "./chat"
import {
  startSession,
  type ApprovalDecision,
  type ApprovalRequest,
  type Session,
  type ToolRecoveryNotice,
} from "./session"
import {
  createHistoryStore,
  exportHistoryV2,
  forkHistory,
  listHistory,
  loadHistory,
  type HistoryStore,
} from "./store"
import type { Status, Tui } from "./tui"
import type { TurnOutcome } from "./turn-timing"

const PROTOCOL_VERSION = 1
const PAGE_SIZE = 100
const MAX_PROMPT_PARTS = 64
const MAX_PROMPT_TEXT_BYTES = 8 * 1024 * 1024

type Json = Record<string, unknown>

type JsonRpcId = string | number | null

type AcpSessionState = {
  id: string
  cwd: string
  agent?: string
  model?: string
  store: HistoryStore
  session: Session | null
}

type ActivePrompt = {
  cancelled: boolean
  outcome?: TurnOutcome
  recovery?: ToolRecoveryNotice
}

type PendingClientRequest = {
  sessionId: string
  resolve: (result: Json) => void
  reject: (error: Error) => void
}

export type AcpOptions = {
  cwd: string
  version: string
  input: NodeJS.ReadableStream
  output: NodeJS.WritableStream
  gate?: Gate
  ask?: Ask
}

export class AcpError extends Error {
  code: number
  data?: unknown
  constructor(code: number, message: string, data?: unknown) {
    super(message)
    this.code = code
    this.data = data
  }
}

function invalidParams(message: string): AcpError {
  return new AcpError(-32602, message)
}

function methodNotFound(method: string): AcpError {
  return new AcpError(-32601, `지원하지 않는 메서드다: ${method}`)
}

function sessionNotFound(id: string): AcpError {
  return new AcpError(-32004, `세션을 찾을 수 없다: ${id}`)
}

function asRecord(value: unknown): Json {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {}
  return value as Json
}

function requireString(params: Json, key: string): string {
  const value = params[key]
  if (typeof value !== "string" || !value.trim()) throw invalidParams(`${key} 문자열이 필요하다`)
  return value
}

function sessionCwd(params: Json, fallback: string): string {
  const value = params.cwd
  return resolve(typeof value === "string" && value.trim() ? value : fallback)
}

function normalizePart(part: unknown): { text?: string; image?: ImageAttachment } | null {
  if (!part || typeof part !== "object" || Array.isArray(part)) return null
  const record = part as Json

  if (record.type === "text" && typeof record.text === "string") {
    return record.text.trim() ? { text: record.text } : null
  }

  if (record.type === "image" && typeof record.mimeType === "string" && typeof record.data === "string") {
    const data = record.data.replace(/\s+/g, "")
    const size = Buffer.from(data, "base64").length
    if (!data || size === 0) return null
    return {
      image: {
        mime: record.mimeType,
        data,
        size,
        filename: typeof record.uri === "string" ? record.uri.split("/").pop() : undefined,
      },
    }
  }

  if (record.type === "resource") {
    const resource = asRecord(record.resource)
    if (typeof resource.text === "string" && resource.text.trim()) return { text: resource.text }
    if (
      typeof resource.blob === "string" &&
      typeof resource.mimeType === "string" &&
      resource.mimeType.startsWith("image/")
    ) {
      const data = resource.blob.replace(/\s+/g, "")
      const size = Buffer.from(data, "base64").length
      if (data && size > 0) return { image: { mime: resource.mimeType, data, size } }
    }
  }

  if (record.type === "resource_link" && typeof record.uri === "string") {
    const name = typeof record.name === "string" && record.name.trim() ? record.name.trim() : record.uri
    return { text: `[첨부 파일] ${name}\n${record.uri}` }
  }

  return null
}

/** ACP 프롬프트를 세션이 이해하는 텍스트와 이미지 첨부로 바꾼다. */
export function promptParts(value: unknown): { text: string; images: ImageAttachment[] } {
  if (!Array.isArray(value)) throw invalidParams("prompt 배열이 필요하다")
  if (value.length > MAX_PROMPT_PARTS) throw invalidParams("prompt 파트가 너무 많다")
  const texts: string[] = []
  const images: ImageAttachment[] = []
  for (const part of value) {
    const normalized = normalizePart(part)
    if (!normalized) continue
    if (normalized.text) texts.push(normalized.text)
    if (normalized.image) images.push(normalized.image)
  }
  const text = texts.join("\n\n").trim()
  if (!text && images.length === 0) throw invalidParams("빈 프롬프트는 보낼 수 없다")
  if (Buffer.byteLength(text, "utf8") > MAX_PROMPT_TEXT_BYTES) throw invalidParams("프롬프트가 너무 크다")
  return { text, images }
}

function noopTui(): Tui {
  return {
    writeLine() {},
    setStatus(_patch: Partial<Status>) {},
    setStatusProvider() {},
    openViewer() {},
    start() {},
    close() {},
  }
}

function titleOf(id: string): string {
  try {
    const info = exportHistoryV2(id)?.info as Json | undefined
    return typeof info?.title === "string" && info.title.trim() ? info.title : id
  } catch {
    return id
  }
}

function replayMessages(messages: Message[]): Array<{ sessionUpdate: string; content: { type: "text"; text: string } }> {
  const updates: Array<{ sessionUpdate: string; content: { type: "text"; text: string } }> = []
  for (const message of messages) {
    if (typeof message.content !== "string" || !message.content.trim()) continue
    if (message.role === "user") {
      updates.push({ sessionUpdate: "user_message_chunk", content: { type: "text", text: message.content } })
    } else if (message.role === "assistant") {
      updates.push({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: message.content } })
    }
  }
  return updates
}

/** 에디터 클라이언트와 대화하는 ACP(Agent Client Protocol) 서버. stdio에는 runAcp를 쓴다. */
export class AcpServer {
  readonly cwd: string
  readonly version: string
  private readonly gate?: Gate
  private readonly ask?: Ask
  private readonly output: NodeJS.WritableStream
  private readonly sessions = new Map<string, AcpSessionState>()
  private readonly active = new Map<string, ActivePrompt>()
  private readonly pending = new Map<string, PendingClientRequest>()
  private nextClientRequest = 1
  private closed = false

  constructor(options: Omit<AcpOptions, "input">) {
    this.cwd = resolve(options.cwd)
    this.version = options.version
    this.gate = options.gate
    this.ask = options.ask
    this.output = options.output
  }

  /** JSON-RPC 한 줄을 처리한다. 요청이면 응답을 output에 쓴다. */
  async receive(line: string): Promise<void> {
    let message: unknown
    try {
      message = JSON.parse(line)
    } catch {
      this.write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "JSON 파싱에 실패했다" } })
      return
    }
    if (!message || typeof message !== "object" || Array.isArray(message)) {
      this.write({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "JSON-RPC 메시지가 아니다" } })
      return
    }
    const request = message as Json
    const method = typeof request.method === "string" ? request.method : ""
    if (!method) {
      if (Object.prototype.hasOwnProperty.call(request, "id") && ("result" in request || "error" in request)) {
        this.settleClientRequest(request)
        return
      }
      this.write({ jsonrpc: "2.0", id: request.id ?? null, error: { code: -32600, message: "method가 필요하다" } })
      return
    }
    const hasId = Object.prototype.hasOwnProperty.call(request, "id")
    const id = (request.id ?? null) as JsonRpcId

    if (!hasId) {
      try {
        await this.notification(method, asRecord(request.params))
      } catch {
        // 알림 실패는 응답할 곳이 없다.
      }
      return
    }

    try {
      const result = await this.request(method, asRecord(request.params))
      this.write({ jsonrpc: "2.0", id, result })
    } catch (error) {
      if (error instanceof AcpError) {
        this.write({ jsonrpc: "2.0", id, error: { code: error.code, message: error.message, ...(error.data ? { data: error.data } : {}) } })
        return
      }
      const text = error instanceof Error ? error.message : String(error)
      this.write({ jsonrpc: "2.0", id, error: { code: -32603, message: text } })
    }
  }

  /** 테스트와 임베딩용 요청 처리기. */
  async request(method: string, params: Json = {}): Promise<unknown> {
    switch (method) {
      case "initialize":
        return this.initialize()
      case "authenticate":
        return {}
      case "session/new":
        return this.newSession(params)
      case "session/load":
        return this.loadSession(params)
      case "session/resume":
        return this.resumeSession(params)
      case "session/list":
        return this.listSessions(params)
      case "session/prompt":
        return this.prompt(params)
      case "session/cancel":
        return this.cancel(params)
      case "session/close":
        return this.closeSession(params)
      case "session/fork":
      case "unstable_forkSession":
        return this.forkSession(params)
      case "session/set_model":
      case "unstable_setSessionModel":
        return this.setSessionModel(params)
      default:
        throw methodNotFound(method)
    }
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    for (const state of this.sessions.values()) {
      try {
        await state.session?.interrupt()
      } catch {
        // 종료 실패는 무시한다.
      }
      try {
        state.store.setStatus("closed")
        state.store.close()
      } catch {
        // 저장소 정리 실패는 무시한다.
      }
    }
    this.sessions.clear()
    this.active.clear()
    for (const [id, pending] of this.pending) {
      this.pending.delete(id)
      pending.reject(new AcpError(-32000, "ACP 서버가 닫혔다"))
    }
  }

  private initialize(): Json {
    return {
      protocolVersion: PROTOCOL_VERSION,
      agentCapabilities: {
        loadSession: true,
        mcpCapabilities: { http: true, sse: true },
        promptCapabilities: { embeddedContext: true, image: true },
        sessionCapabilities: { close: {}, fork: {}, list: {}, resume: {} },
      },
      authMethods: [
        {
          id: "croakcode-login",
          name: "Login with croakcode",
          description: "croakcode-next 세션 안에서 /login 으로 로그인한다",
        },
      ],
      agentInfo: { name: "CroakCode", version: this.version },
    }
  }

  private async newSession(params: Json): Promise<Json> {
    const cwd = sessionCwd(params, this.cwd)
    const agent = typeof params.agent === "string" && params.agent.trim() ? params.agent.trim() : undefined
    let store: HistoryStore
    try {
      store = createHistoryStore(cwd, undefined, agent)
      store.setStatus("idle")
    } catch (error) {
      throw new AcpError(-32603, `세션을 만들지 못했다: ${(error as Error).message}`)
    }
    const state: AcpSessionState = { id: store.id, cwd, agent, store, session: null }
    this.sessions.set(state.id, state)
    return { sessionId: state.id }
  }

  private async loadSession(params: Json): Promise<Json> {
    const id = requireString(params, "sessionId")
    const cwd = sessionCwd(params, this.cwd)
    const loaded = loadHistory(id)
    if (!loaded) throw sessionNotFound(id)
    const state = await this.open(id, cwd, loaded.agent ?? undefined)
    for (const update of replayMessages(loaded.messages)) {
      this.notify("session/update", { sessionId: id, update })
    }
    return {}
  }

  private async resumeSession(params: Json): Promise<Json> {
    const id = requireString(params, "sessionId")
    const cwd = sessionCwd(params, this.cwd)
    const loaded = loadHistory(id)
    if (!loaded) throw sessionNotFound(id)
    await this.open(id, cwd, loaded.agent ?? undefined)
    return {}
  }

  private async forkSession(params: Json): Promise<Json> {
    const id = requireString(params, "sessionId")
    const cwd = sessionCwd(params, this.cwd)
    let forked: ReturnType<typeof forkHistory>
    try {
      forked = forkHistory(id, cwd)
    } catch (error) {
      const message = (error as Error).message
      if (message === "history_not_found") throw sessionNotFound(id)
      throw new AcpError(-32000, message)
    }
    const store = createHistoryStore(forked.cwd, forked.id, forked.agent ?? undefined)
    store.setStatus("idle")
    const state: AcpSessionState = {
      id: forked.id,
      cwd: forked.cwd,
      agent: forked.agent ?? undefined,
      store,
      session: null,
    }
    this.sessions.set(state.id, state)
    for (const update of replayMessages(forked.messages)) {
      this.notify("session/update", { sessionId: state.id, update })
    }
    return { sessionId: state.id }
  }

  private listSessions(params: Json): Json {
    const directory = typeof params.cwd === "string" && params.cwd.trim() ? resolve(params.cwd) : undefined
    const cursor = typeof params.cursor === "string" ? Number(params.cursor) : undefined
    if (cursor !== undefined && !Number.isFinite(cursor)) throw invalidParams("cursor 값이 올바르지 않다")
    const rows = listHistory(PAGE_SIZE * 5).filter((row) => row.kind === "session")
    const filtered = rows.filter((row) => {
      if (directory && resolve(row.cwd || this.cwd) !== directory) return false
      return cursor === undefined || row.updatedAt < cursor
    })
    const page = filtered.slice(0, PAGE_SIZE)
    const sessions = page.map((row) => ({
      sessionId: row.id,
      cwd: row.cwd || this.cwd,
      title: titleOf(row.id),
      updatedAt: new Date(row.updatedAt || row.createdAt).toISOString(),
    }))
    const last = page[page.length - 1]
    return {
      sessions,
      ...(filtered.length > PAGE_SIZE && last ? { nextCursor: String(last.updatedAt) } : {}),
    }
  }

  private async prompt(params: Json): Promise<Json> {
    const id = requireString(params, "sessionId")
    if (this.active.has(id)) throw new AcpError(-32000, "세션이 이미 실행 중이다")
    const { text, images } = promptParts(params.prompt)
    // 세션을 여는 동안에도 cancel 알림을 받을 수 있도록 먼저 실행 표시를 남긴다.
    const active: ActivePrompt = { cancelled: false }
    this.active.set(id, active)
    let state: AcpSessionState | undefined
    try {
      state = this.sessions.get(id) ?? (await this.openExisting(id))
      if (active.cancelled) return { stopReason: "cancelled", _meta: {} }
      await this.ensureSession(state)
      if (active.cancelled) {
        const session = state.session
        state.session = null
        await session?.interrupt().catch(() => {})
        return { stopReason: "cancelled", _meta: {} }
      }
      const session = state.session
      if (!session) throw new AcpError(-32603, "세션을 시작하지 못했다")
      if (images.length > 0) session.attach(images)
      state.store.setStatus("busy")
      await session.handleLine(text || "첨부한 이미지를 확인해 줘.")
      state.store.setStatus("idle")
      const meta = active.recovery ? { croakToolRecovery: active.recovery } : {}
      const errorData = active.recovery ? { _meta: meta } : undefined
      switch (active.outcome) {
        case "tool_round_limit": return { stopReason: "max_turn_requests", _meta: meta }
        case "cancelled": return { stopReason: "cancelled", _meta: meta }
        case "timeout": throw new AcpError(-32603, "모델 응답 시간이 초과됐다", errorData)
        case "error": throw new AcpError(-32603, "세션 실행 중 오류가 발생했다", errorData)
        default: return { stopReason: active.cancelled ? "cancelled" : "end_turn", _meta: meta }
      }
    } catch (error) {
      state?.store.setStatus("error")
      if (error instanceof AcpError) throw error
      throw new AcpError(-32603, error instanceof Error ? error.message : String(error))
    } finally {
      this.active.delete(id)
    }
  }

  private async cancel(params: Json): Promise<Json> {
    const id = typeof params.sessionId === "string" ? params.sessionId : ""
    if (!id) return {}
    const active = this.active.get(id)
    if (!active) return {}
    active.cancelled = true
    this.rejectPending(id, "사용자가 취소했다")
    await this.sessions.get(id)?.session?.abort()
    return {}
  }

  private async closeSession(params: Json): Promise<Json> {
    const id = requireString(params, "sessionId")
    const state = this.sessions.get(id)
    if (!state) return {}
    this.sessions.delete(id)
    this.active.delete(id)
    await state.session?.interrupt().catch(() => {})
    state.store.setStatus("closed")
    state.store.close()
    return {}
  }

  private async setSessionModel(params: Json): Promise<Json> {
    const id = requireString(params, "sessionId")
    const model = typeof params.modelId === "string" ? params.modelId : ""
    if (!model) throw invalidParams("modelId 문자열이 필요하다")
    const state = this.sessions.get(id)
    if (!state) throw sessionNotFound(id)
    if (this.active.has(id)) throw new AcpError(-32000, "실행 중인 세션의 모델은 바꿀 수 없다")
    state.model = model
    if (state.session) {
      const session = state.session
      state.session = null
      await session.interrupt().catch(() => {})
    }
    return {}
  }

  private async openExisting(id: string): Promise<AcpSessionState> {
    const loaded = loadHistory(id)
    if (!loaded) throw sessionNotFound(id)
    return this.open(id, loaded.cwd || this.cwd, loaded.agent ?? undefined)
  }

  private async open(id: string, cwd: string, agent?: string): Promise<AcpSessionState> {
    const existing = this.sessions.get(id)
    if (existing) {
      existing.cwd = cwd
      existing.agent = agent ?? existing.agent
      return existing
    }
    let store: HistoryStore
    try {
      store = createHistoryStore(cwd, id, agent)
      store.setStatus("idle")
    } catch (error) {
      if ((error as Error).message === "history_not_found") throw sessionNotFound(id)
      throw new AcpError(-32603, `세션을 열지 못했다: ${(error as Error).message}`)
    }
    const state: AcpSessionState = { id, cwd, agent, store, session: null }
    this.sessions.set(id, state)
    return state
  }

  private async ensureSession(state: AcpSessionState): Promise<void> {
    if (state.session) return
    const loaded = loadHistory(state.id)
    if (!loaded) throw sessionNotFound(state.id)
    const history = loaded.messages.filter((message) => message.role !== "system")
    let representedCount = history.length
    const notifyAssistantText = (message: Message) => {
      if (message.role === "assistant" && typeof message.content === "string" && message.content.trim()) {
        this.notify("session/update", {
          sessionId: state.id,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: message.content },
          },
        })
      }
    }
    const sink = new Writable({
      write(_chunk, _encoding, callback) {
        callback()
      },
    })
    state.session = await startSession({
      name: state.id,
      cwd: state.cwd,
      input: new PassThrough(),
      output: sink,
      gate: this.gate,
      ask: this.ask ?? (async () => ""),
      approve: (request) => this.askApproval(state.id, request),
      tui: noopTui(),
      history,
      toolJournal: state.store,
      title: loaded.title ?? undefined,
      modelTitle: true,
      agent: state.agent,
      model: state.model,
      onAppend: (message) => {
        state.store.persist(message)
        representedCount += 1
        notifyAssistantText(message)
      },
      onCheckpoint: (messages) => {
        state.store.persistBatch(messages)
        representedCount += messages.length
        for (const message of messages) notifyAssistantText(message)
      },
      onToolRecovery: (notice) => {
        const active = this.active.get(state.id)
        if (active) active.recovery = notice
      },
      onTurnActivity: ({ turnOutcome }) => {
        if (!turnOutcome) return
        const active = this.active.get(state.id)
        if (active) active.outcome = turnOutcome
        state.store.setTurnOutcome(turnOutcome)
      },
      onReplace: (messages, reason) => {
        state.store.replace(messages, reason)
        if (reason === undefined) {
          for (const message of messages.slice(representedCount)) notifyAssistantText(message)
        }
        representedCount = messages.length
      },
      onAgent: (name) => {
        state.agent = name
        try {
          state.store.setAgent(name)
        } catch {
          // 이력 저장 실패가 대화를 막지 않는다.
        }
      },
      onTitle: (title) => {
        try {
          state.store.setTitle(title)
        } catch {
          // 이력 저장 실패가 대화를 막지 않는다.
        }
      },
    })
  }

  /**
   * 도구 실행 승인을 ACP 클라이언트에 요청한다. ACP 의 optionId 를 세션 승인 정책으로
   * 옮기고, 프로젝트/워크스페이스/전역 범위는 저장 가능한 규칙이 있을 때만 제시한다.
   */
  private async askApproval(sessionId: string, request: ApprovalRequest): Promise<ApprovalDecision> {
    const canStore = request.allowAlways !== false && !!request.rule && request.rule.patterns.length > 0
    const options: Array<{ optionId: string; name: string; kind: string }> = [
      { optionId: "allow_once", name: "이번만 승인", kind: "allow_once" },
    ]
    if (request.allowAlways !== false) {
      options.push({ optionId: "allow_always", name: "이 세션에서 항상 허용", kind: "allow_always" })
    }
    if (canStore) {
      options.push({ optionId: "allow_project", name: "이 프로젝트에서 항상 허용", kind: "allow_always" })
      if (request.workspace?.directory) {
        options.push({ optionId: "allow_workspace", name: "이 워크스페이스에서 항상 허용", kind: "allow_always" })
      }
      options.push({ optionId: "allow_global", name: "모든 프로젝트에서 항상 허용", kind: "allow_always" })
    }
    options.push({ optionId: "reject_once", name: "거부", kind: "reject_once" })

    const outcomes: Record<string, ApprovalDecision> = {
      allow_once: "once",
      allow_always: "always",
      allow_project: "always-project",
      allow_workspace: "always-workspace",
      allow_global: "always-global",
      reject_once: "deny",
    }
    try {
      const result = await this.clientRequest(
        "session/request_permission",
        {
          sessionId,
          toolCall: {
            toolCallId: `${request.kind}_${sessionId}_${Date.now()}`,
            title: request.prompt.split("\n")[0] || request.title,
            kind: request.kind === "shell" ? "execute" : "other",
            status: "pending",
          },
          options,
        },
        sessionId,
      )
      const outcome = asRecord(result.outcome)
      if (outcome.outcome === "selected" && typeof outcome.optionId === "string") {
        const decision = outcomes[outcome.optionId]
        if (decision) return decision
      }
      return "deny"
    } catch {
      return "deny"
    }
  }

  private clientRequest(method: string, params: Json, sessionId: string): Promise<Json> {
    const id = `croak-${this.nextClientRequest++}`
    const response = new Promise<Json>((resolve, reject) => {
      this.pending.set(id, { sessionId, resolve, reject })
    })
    this.write({ jsonrpc: "2.0", id, method, params })
    return response
  }

  private settleClientRequest(message: Json): void {
    if (message.id === null || message.id === undefined) return
    const key = String(message.id)
    const pending = this.pending.get(key)
    if (!pending) return
    this.pending.delete(key)
    if ("error" in message) {
      const error = asRecord(message.error)
      pending.reject(
        new AcpError(
          typeof error.code === "number" ? error.code : -32603,
          typeof error.message === "string" ? error.message : "클라이언트 요청이 실패했다",
        ),
      )
      return
    }
    pending.resolve(asRecord(message.result))
  }

  private rejectPending(sessionId: string, message: string): void {
    for (const [id, pending] of this.pending) {
      if (pending.sessionId !== sessionId) continue
      this.pending.delete(id)
      pending.reject(new AcpError(-32000, message))
    }
  }

  private async notification(method: string, params: Json): Promise<void> {
    if (method === "session/cancel") {
      await this.cancel(params)
    }
  }

  private notify(method: string, params: unknown): void {
    this.write({ jsonrpc: "2.0", method, params })
  }

  private write(message: unknown): void {
    if (this.closed) return
    try {
      this.output.write(`${JSON.stringify(message)}\n`)
    } catch {
      // 출력이 닫혔으면 더 쓸 곳이 없다.
    }
  }
}

/** stdin/stdout을 ACP ndjson 전송으로 사용한다. stdin이 닫히면 세션을 정리하고 끝난다. */
export async function runAcp(options: AcpOptions): Promise<void> {
  const server = new AcpServer(options)
  const rl = createInterface({ input: options.input, terminal: false })
  await new Promise<void>((resolveDone, reject) => {
    rl.on("line", (line) => {
      void server.receive(line)
    })
    rl.on("close", () => {
      void server.close().then(resolveDone, reject)
    })
    rl.on("error", reject)
  })
}
