import { isTurnOutcome, isTurnPhase, type TurnActivity } from "./turn-timing"
import { randomUUID } from "node:crypto"
import { MAX_ATTACHMENTS, describeImage, imageDataUrl, type ImageAttachment } from "./image"
import { openInbox, resolvePeer, sendMessage, type Inbox, type InboundMessage } from "./peers"
import type { ApprovalDecision, ApprovalRequest, Session } from "./session"
import type { Status } from "./tui"

export class AttachError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

export type RemoteInfo = {
  id: string
  title?: string
  slug?: string
  directory?: string
  agent?: string
  modelID?: string
  time?: { created?: number; updated?: number }
}

type RemoteMessage = {
  info?: { id?: string; role?: string; agent?: string }
  parts?: Array<Record<string, unknown>>
}

type RemoteStatus = Record<string, { type?: string; error?: string } & Partial<Omit<TurnActivity, "activity">>>

export type AttachOptions = {
  /** `http://localhost:4096` 같은 서버 주소. */
  url: string
  session?: string
  continue?: boolean
  fork?: boolean
  directory?: string
  password?: string
  username?: string
  /** TUI 또는 REPL로 한 줄씩 출력한다. */
  output?: (line: string) => void
  /** TUI 상태줄 갱신. */
  onStatus?: (patch: Partial<Status>) => void
  /** 서버가 승인을 요청하면 TUI 대화상자 같은 처리기로 넘긴다. 없으면 /approve 명령을 쓴다. */
  approve?: (request: ApprovalRequest) => Promise<ApprovalDecision>
}

export type RemoteSession = Session & {
  readonly closed: boolean
  /** SSE 이벤트 스트림이 처음 연결되면 resolve 된다. 테스트·상태 표시용. */
  readonly connected: Promise<void>
  loadHistory(): Promise<void>
  status(): Partial<Status>
  info(): RemoteInfo | null
}

function normalizeBase(raw: string): string {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new AttachError("invalid_url", `서버 URL이 올바르지 않다: ${raw}`)
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new AttachError("invalid_url", "서버 URL은 http 또는 https여야 한다")
  }
  if (url.username || url.password) {
    throw new AttachError("invalid_url", "URL에 자격 증명을 넣지 말고 --username/--password를 써라")
  }
  if (url.search || url.hash) {
    throw new AttachError("invalid_url", "서버 URL에는 쿼리나 프래그먼트를 넣을 수 없다")
  }
  url.pathname = url.pathname.replace(/\/+$/, "")
  return url.toString().replace(/\/$/, "")
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function indent(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => `  ${line}`)
}

export async function createRemoteSession(options: AttachOptions): Promise<RemoteSession> {
  const base = normalizeBase(options.url)
  const password = options.password ?? process.env.CROAKCODE_SERVER_PASSWORD
  const username = options.username ?? process.env.CROAKCODE_SERVER_USERNAME ?? "croakcode"
  const auth =
    password === undefined || password === ""
      ? {}
      : { authorization: `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}` }
  const output = options.output ?? ((line: string) => process.stdout.write(`${line}\n`))
  const lines: string[] = []
  const emit = (line: string) => {
    lines.push(line)
    output(line)
  }

  let info: RemoteInfo | null = null
  let activeAgent: string | undefined
  let activeModel: string | undefined
  let currentStatus: RemoteStatus = {}
  let busy = false
  let closed = false
  let announced = false
  let pendingImages: ImageAttachment[] = []
  let seen = new Set<string>()
  let lastList: RemoteInfo[] = []
  const pendingApprovals = new Map<string, ApprovalRequest>()
  let eventsAbort: AbortController | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let resolveReconnect: (() => void) | null = null
  let eventsConnected = false
  let resolveConnected!: () => void
  const connected = new Promise<void>((resolve) => {
    resolveConnected = resolve
  })
  let resolveStop!: () => void
  const stopped = new Promise<void>((resolve) => {
    resolveStop = resolve
  })
  // attach 클라이언트도 로컬 피어로 등록해 다른 세션의 /croak 질문에 원격 세션 이력으로 답한다.
  const croakToken = randomUUID()
  let croakInbox: Inbox | null = null
  let croakInboxPromise: Promise<Inbox | null> | null = null
  let croakAnswering = false

  async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
    let response: Response
    try {
      response = await fetch(`${base}${path}`, {
        ...init,
        headers: {
          ...auth,
          ...((init.headers as Record<string, string> | undefined) ?? {}),
        },
      })
    } catch (error) {
      throw new AttachError("server_unreachable", `서버에 연결할 수 없다: ${errorMessage(error)}`)
    }
    const text = await response.text()
    if (!response.ok) {
      let message = text || `HTTP ${response.status}`
      try {
        const parsed = JSON.parse(text) as { error?: { message?: string } }
        if (parsed.error?.message) message = parsed.error.message
      } catch {
        // JSON이 아니면 원문을 쓴다.
      }
      throw new AttachError(`http_${response.status}`, message)
    }
    if (response.status === 204 || !text) return undefined as T
    try {
      return JSON.parse(text) as T
    } catch {
      throw new AttachError("invalid_response", "서버 응답이 JSON이 아니다")
    }
  }

  async function listSessions(limit = 100): Promise<RemoteInfo[]> {
    const params = new URLSearchParams({ limit: String(limit) })
    if (options.directory) params.set("directory", options.directory)
    return call<RemoteInfo[]>(`/session?${params.toString()}`)
  }

  async function getSession(id: string): Promise<RemoteInfo> {
    return call<RemoteInfo>(`/session/${encodeURIComponent(id)}`)
  }

  async function createSession(title?: string): Promise<RemoteInfo> {
    return call<RemoteInfo>("/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...(title ? { title } : {}),
        ...(options.directory ? { cwd: options.directory } : {}),
      }),
    })
  }

  async function forkSession(id: string, at?: number): Promise<RemoteInfo> {
    return call<RemoteInfo>(`/session/${encodeURIComponent(id)}/fork`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(at === undefined ? {} : { at }),
    })
  }

  async function fetchMessages(id: string): Promise<RemoteMessage[]> {
    return call<RemoteMessage[]>(`/session/${encodeURIComponent(id)}/message`)
  }

  function statusPatch(): Partial<Status> {
    const id = info?.id
    const remote = id ? currentStatus[id] : undefined
    const title = info?.title?.trim() || info?.slug || info?.id || "attach"
    return {
      name: title,
      inbound: "remote",
      activity: busy || remote?.type === "busy" ? "busy" : "idle",
      phase: isTurnPhase(remote?.phase) ? remote.phase : undefined,
      phaseDetail: typeof remote?.phaseDetail === "string" ? remote.phaseDetail : undefined,
      turnStartedAt: typeof remote?.turnStartedAt === "number" && Number.isFinite(remote.turnStartedAt) ? remote.turnStartedAt : undefined,
      turnElapsedMs: typeof remote?.turnElapsedMs === "number" && Number.isFinite(remote.turnElapsedMs) ? remote.turnElapsedMs : undefined,
      turnOutcome: isTurnOutcome(remote?.turnOutcome) ? remote.turnOutcome : undefined,
      remoteConnected: eventsConnected,
      peers: 0,
      sessionId: info?.id,
      cwd: info?.directory,
      agent: activeAgent,
      model: activeModel,
    }
  }

  function notifyStatus(): void {
    options.onStatus?.(statusPatch())
  }

  function croakName(): string {
    const title = (info?.title?.trim() || info?.slug || info?.id || "attach")
      .replace(/[\n\r\0]/g, " ")
      .replace(/\s+/g, "-")
      .trim()
    const id = info?.id.slice(-6) ?? "local"
    return `attach:${title.slice(0, 40)}~${id}`
  }

  async function ensureCroakInbox(): Promise<Inbox | null> {
    if (croakInbox) {
      try {
        croakInbox.rename(croakName())
      } catch (error) {
        // 같은 원격 세션에 attach가 둘 이상 붙으면 이름이 겹칠 수 있다. 기존 이름으로 계속 받는다.
        emit(`(croak) 로컬 받은편지함 이름을 바꾸지 못했다: ${errorMessage(error)}`)
      }
      croakInbox.setStatus(busy ? "busy" : "idle")
      return croakInbox
    }
    if (croakInboxPromise) return croakInboxPromise
    croakInboxPromise = (async () => {
      if (!info) return null
      try {
        const inbox = await openInbox({
          name: croakName(),
          cwd: info.directory ?? process.cwd(),
          token: croakToken,
        })
        if (closed) {
          await inbox.close()
          return null
        }
        inbox.onMessage((message) => {
          if (message.kind === "croak.request") {
            void answerRemoteCroak(message)
            return
          }
          emit(`[로컬] ${message.fromName}: ${message.text}`)
        })
        inbox.setStatus(busy ? "busy" : "idle")
        croakInbox = inbox
        return inbox
      } catch (error) {
        emit(`(croak) 로컬 받은편지함을 열지 못했다: ${errorMessage(error)}`)
        return null
      }
    })().finally(() => {
      croakInboxPromise = null
    })
    return croakInboxPromise
  }

  async function answerRemoteCroak(message: InboundMessage): Promise<void> {
    const requestID = message.requestID
    if (!requestID || !info) return
    const sessionID = info.id
    const inbox = await ensureCroakInbox()
    if (!inbox) return
    const reply = async (text: string): Promise<void> => {
      try {
        const target = resolvePeer(message.from)
        if (!target) return
        await sendMessage({ from: inbox.info, token: croakToken, to: target, text, kind: "croak.reply", requestID })
      } catch {
        // 요청자가 이미 사라졌으면 답변을 포기한다.
      }
    }
    if (croakAnswering || busy) {
      await reply("(다른 작업 중이라 지금은 답할 수 없다)")
      return
    }
    croakAnswering = true
    inbox.setStatus("busy")
    try {
      emit(`[croak] ${message.fromName}: ${message.text}`)
      const result = await call<{ answer?: string }>(`/session/${encodeURIComponent(sessionID)}/croak`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: message.text, fromName: inbox.info.name }),
      })
      await reply(result.answer?.trim() || "(빈 답변)")
    } catch (error) {
      await reply(`(오류) ${errorMessage(error)}`)
    } finally {
      croakAnswering = false
      if (!closed) inbox.setStatus("idle")
    }
  }

  function finish(): void {
    if (closed) return
    closed = true
    if (poll) clearInterval(poll)
    eventsAbort?.abort()
    if (reconnectTimer) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    resolveReconnect?.()
    resolveReconnect = null
    const inbox = croakInbox
    croakInbox = null
    if (inbox) void inbox.close()
    resolveStop()
  }

  function writeBlock(role: string, text: string): void {
    const parts = text.split(/\r?\n/)
    emit(`[${role}] ${parts[0] ?? ""}`)
    for (const line of parts.slice(1)) emit(`  ${line}`)
  }

  function renderMessage(message: RemoteMessage): void {
    const meta = message.info ?? {}
    if (meta.id && seen.has(meta.id)) return
    if (meta.id) seen.add(meta.id)
    const role = meta.role ?? "message"
    const parts = Array.isArray(message.parts) ? message.parts : []
    for (const raw of parts) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue
      const part = raw as Record<string, unknown>
      if (part.type === "text" && typeof part.text === "string") {
        writeBlock(role, part.text)
      } else if (part.type === "file") {
        const name = typeof part.filename === "string" ? part.filename : "첨부"
        const mime = typeof part.mime === "string" ? ` (${part.mime})` : ""
        emit(`[${role}] [file] ${name}${mime}`)
      } else if (part.type === "tool") {
        const tool = typeof part.tool === "string" ? part.tool : "tool"
        const state = part.state && typeof part.state === "object" ? (part.state as Record<string, unknown>) : {}
        const status = typeof state.status === "string" ? ` ${state.status}` : ""
        emit(`[tool] ${tool}${status}`)
        const result = state.output ?? state.raw
        if (typeof result === "string" && result.trim()) {
          emit(`[tool] ${tool} 결과`)
          for (const line of indent(result).slice(0, 80)) emit(line)
        } else if (result !== undefined) {
          for (const line of indent(JSON.stringify(result, null, 2)).slice(0, 80)) emit(line)
        }
      }
    }
  }

  async function loadHistory(): Promise<void> {
    if (!info) return
    const all = await fetchMessages(info.id)
    const title = info.title?.trim() || info.slug || info.id
    if (!announced) {
      emit(`세션에 연결됨: ${title} (${info.id})`)
      announced = true
    }
    for (const message of all) renderMessage(message)
    notifyStatus()
  }

  async function switchTo(next: RemoteInfo): Promise<void> {
    info = next
    activeAgent = next.agent
    activeModel = next.modelID
    currentStatus = {}
    announced = false
    seen = new Set<string>()
    pendingImages = []
    pendingApprovals.clear()
    remote.id = next.id
    remote.name = next.title?.trim() || next.slug || next.id
    notifyStatus()
    void ensureCroakInbox()
    await loadHistory()
  }

  async function showStatus(): Promise<void> {
    if (!info) return
    const status = await call<RemoteStatus>("/session/status")
    currentStatus = status
    const current = status[info.id]
    emit(`세션: ${info.title ?? info.id}`)
    emit(`id: ${info.id}`)
    if (info.directory) emit(`cwd: ${info.directory}`)
    if (activeAgent) emit(`agent: ${activeAgent}`)
    if (activeModel) emit(`model: ${activeModel}`)
    emit(`상태: ${busy ? "busy" : (current?.type ?? "unknown")}${current?.error ? ` (${current.error})` : ""}`)
    if (isTurnOutcome(current?.turnOutcome)) emit(`마지막 턴: ${current.turnOutcome}`)
    notifyStatus()
  }

  async function showTodos(): Promise<void> {
    if (!info) return
    const todos = await call<Array<{ status?: string; content?: string }>>(
      `/session/${encodeURIComponent(info.id)}/todo`,
    )
    if (!Array.isArray(todos) || todos.length === 0) {
      emit("할 일이 없다.")
      return
    }
    for (const todo of todos) emit(`[${todo.status ?? "?"}] ${todo.content ?? ""}`)
  }

  async function showTasks(argument: string): Promise<void> {
    if (!info) throw new AttachError("session_missing", "세션이 선택되지 않았다")
    const [action = "list", taskId] = argument.split(/\s+/).filter(Boolean)
    const base = `/session/${encodeURIComponent(info.id)}/tasks`
    if (action === "list") {
      const tasks = await call<Array<{ id?: string; status?: string; agent?: string; description?: string }>>(base)
      if (!Array.isArray(tasks) || tasks.length === 0) {
        emit("태스크가 없다.")
        return
      }
      for (const task of tasks) {
        emit(`[${task.status ?? "?"}] ${task.id ?? "?"}  ${task.agent ?? "?"}  ${task.description ?? ""}`)
      }
      return
    }
    if (action === "show" || action === "cancel") {
      if (!taskId) throw new AttachError("usage", `/tasks ${action} <id> 형식으로 입력해야 한다`)
      const path = `${base}/${encodeURIComponent(taskId)}`
      if (action === "cancel") {
        const result = await call<{ cancelled?: boolean }>(`${path}/cancel`, { method: "POST" })
        emit(result.cancelled ? "취소했다." : "취소할 수 없다(이미 끝났거나 실행 중이 아니다).")
        return
      }
      const detail = await call<{
        task?: { id?: string; status?: string; agent?: string; description?: string; result?: string | null; error?: string | null }
        audit?: Array<{ eventType?: string; tool?: string | null; decision?: string | null; errorCode?: string | null; createdAt?: number }>
      }>(path)
      const task = detail.task ?? {}
      emit(`[${task.status ?? "?"}] ${task.id ?? "?"}  ${task.agent ?? "?"}  ${task.description ?? ""}`)
      if (task.result) emit(`결과: ${task.result}`)
      if (task.error) emit(`오류: ${task.error}`)
      for (const event of detail.audit ?? []) {
        const at = event.createdAt ? new Date(event.createdAt).toISOString() : "?"
        const extra = [event.tool, event.decision, event.errorCode].filter(Boolean).join(" ")
        emit(`  ${at} ${event.eventType ?? "?"}${extra ? ` (${extra})` : ""}`)
      }
      return
    }
    throw new AttachError("usage", `/tasks [list|show <id>|cancel <id>] 형식으로 입력해야 한다`)
  }

  async function showModels(): Promise<void> {
    const data = await call<{ models?: Array<{ id?: string; display?: string }> }>("/models")
    const models = Array.isArray(data.models) ? data.models : []
    for (const model of models) emit(`${model.id ?? "?"}${model.display ? `  ${model.display}` : ""}`)
    if (models.length === 0) emit("사용 가능한 모델이 없다.")
  }

  async function showAgents(): Promise<void> {
    const agents = await call<Array<{ name?: string; description?: string }>>("/agent")
    if (!Array.isArray(agents) || agents.length === 0) {
      emit("사용 가능한 에이전트가 없다.")
      return
    }
    for (const agent of agents) emit(`${agent.name ?? "?"}${agent.description ? `  ${agent.description}` : ""}`)
  }

  function help(): void {
    for (const line of [
      "원격 세션 명령:",
      "  /sessions              세션 목록(최근 100개)",
      "  /session [id|번호]     세션 전환(인자 없으면 현재 세션)",
      "  /new [제목]            새 세션을 만들고 전환",
      "  /fork [at]             현재 세션을 포크하고 전환",
      "  /refresh               원격 이력을 다시 읽는다",
      "  /todos                 할 일 목록",
      "  /tasks [list|show|cancel] 위임 태스크 목록·상세·취소",
      "  /models                모델 목록",
      "  /agents                에이전트 목록",
      "  /model [별칭]          모델 조회·변경",
      "  /agent [역할]          에이전트 조회·변경",
      "  /status                세션 상태",
      "  /abort                 진행 중인 응답 중단",
      "  /compact [초점]        이전 대화를 요약하고 최근 두 턴만 남긴다",
      "  /undo [1-50]           마지막 턴을 되돌린다(파일 스냅샷 포함)",
      "  /redo                  되돌린 대화를 복구한다",
      "  /permissions           대기 중인 승인 요청 목록",
      "  /approve <id>          승인 요청을 허용한다",
      "  /deny <id>             승인 요청을 거부한다",
      "  /dir                   서버 작업 디렉터리",
      "  /help                  이 도움말",
      "  /quit                  연결 종료",
      "그 밖의 입력은 프롬프트로 보낸다. 이미지는 다음 메시지에 함께 전송된다.",
    ]) {
      emit(line)
    }
  }

  async function runCommand(line: string): Promise<void> {
    const body = line.slice(1)
    const [name = ""] = body.split(/\s+/)
    const argument = body.slice(name.length).trim()
    switch (name) {
      case "quit":
      case "exit":
        emit("(연결 종료)")
        finish()
        return
      case "help":
        help()
        return
      case "sessions":
        lastList = await listSessions()
        if (lastList.length === 0) emit("세션이 없다.")
        lastList.forEach((item, index) => {
          emit(`[${index + 1}] ${item.id}  ${item.title ?? item.slug ?? ""}`)
        })
        return
      case "session": {
        if (!argument) {
          if (info) emit(`${info.id}  ${info.title ?? ""}`)
          return
        }
        let next: RemoteInfo | undefined
        if (/^[0-9]+$/.test(argument)) {
          if (lastList.length === 0) lastList = await listSessions()
          next = lastList[Number(argument) - 1]
          if (!next) throw new AttachError("session_not_found", `목록 번호가 올바르지 않다: ${argument}`)
        } else {
          next = await getSession(argument)
        }
        await switchTo(next)
        return
      }
      case "new": {
        const created = await createSession(argument || undefined)
        await switchTo(created)
        emit(`새 세션: ${created.title ?? created.id}`)
        return
      }
      case "fork": {
        if (!info) throw new AttachError("session_missing", "포크할 세션이 없다")
        const at = argument ? Number(argument) : undefined
        if (at !== undefined && (!Number.isSafeInteger(at) || at < 1)) {
          throw new AttachError("invalid_fork_point", "포크 지점은 1 이상의 정수여야 한다")
        }
        const forked = await forkSession(info.id, at)
        await switchTo(forked)
        emit(`포크됨: ${forked.id}`)
        return
      }
      case "refresh":
        await loadHistory()
        return
      case "todos":
        await showTodos()
        return
      case "tasks":
        await showTasks(argument)
        return
      case "models":
        await showModels()
        return
      case "agents":
        await showAgents()
        return
      case "model":
        if (argument) {
          activeModel = argument
          emit(`model: ${activeModel}`)
          notifyStatus()
        } else emit(`model: ${activeModel ?? "(세션 기본값)"}`)
        return
      case "agent":
        if (argument) {
          activeAgent = argument
          emit(`agent: ${activeAgent}`)
          notifyStatus()
        } else emit(`agent: ${activeAgent ?? "(세션 기본값)"}`)
        return
      case "status":
        await showStatus()
        return
      case "abort":
        if (!info) throw new AttachError("session_missing", "세션이 선택되지 않았다")
        await call(`/session/${encodeURIComponent(info.id)}/abort`, { method: "POST" })
        emit("(중단 요청)")
        return
      case "compact":
        await sendPrompt(`/compact${argument ? ` ${argument}` : ""}`, false)
        return
      case "undo":
      case "redo": {
        if (!info) throw new AttachError("session_missing", "세션이 선택되지 않았다")
        const before = (await fetchMessages(info.id)).length
        await sendPrompt(`/${name}${argument ? ` ${argument}` : ""}`, false)
        const after = (await fetchMessages(info.id)).length
        const changed = name === "undo" ? after < before : after > before
        if (!changed) emit(name === "undo" ? "(되돌릴 대화가 없다)" : "(복구할 대화가 없다)")
        else emit(name === "undo" ? `(마지막 ${Math.max(1, before - after)}개 메시지를 되돌렸다)` : `(되돌린 대화 ${after - before}개 메시지를 복구했다)`)
        return
      }
      case "permissions": {
        if (!info) throw new AttachError("session_missing", "세션이 선택되지 않았다")
        const pending = await call<Array<{ id?: string; title?: string; permission?: string }>>(
          `/permission?sessionID=${encodeURIComponent(info.id)}`,
        )
        if (!Array.isArray(pending) || pending.length === 0) {
          emit("대기 중인 승인이 없다.")
          return
        }
        for (const item of pending) {
          emit(`${item.id ?? "?"}  [${item.permission ?? "?"}] ${item.title ?? ""}`)
        }
        return
      }
      case "approve":
      case "deny": {
        const requestID = argument.split(/\s+/).filter(Boolean)[0]
        if (!requestID) throw new AttachError("usage", `/${name} <요청 id> 형식으로 입력해야 한다`)
        await replyApproval(requestID, name === "deny" ? "reject" : "once")
        return
      }
      case "dir":
        if (info?.directory) emit(info.directory)
        else emit("(서버가 작업 디렉터리를 보고하지 않았다)")
        return
      default:
        throw new AttachError("unsupported_command", `원격 세션에서 지원하지 않는 명령이다: /${name}`)
    }
  }

  async function sendPrompt(text: string, withImages = true): Promise<void> {
    if (!info) throw new AttachError("session_missing", "세션이 선택되지 않았다")
    if (busy) {
      emit("(이미 응답을 기다리는 중이다)")
      return
    }
    const images = withImages ? pendingImages : []
    if (withImages) pendingImages = []
    busy = true
    notifyStatus()
    try {
      const parts: Array<Record<string, unknown>> = [{ type: "text", text }]
      for (const image of images) {
        parts.push({
          type: "file",
          mime: image.mime,
          ...(image.filename ? { filename: image.filename } : {}),
          url: imageDataUrl(image),
        })
      }
      const body: Record<string, unknown> = { parts }
      if (activeAgent) body.agent = activeAgent
      if (activeModel) body.model = activeModel
      await call(`/session/${encodeURIComponent(info.id)}/message`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })
      await loadHistory()
    } catch (error) {
      if (images.length > 0) pendingImages = [...images, ...pendingImages]
      throw error
    } finally {
      busy = false
      notifyStatus()
    }
  }

  function eventProperties(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
  }

  async function replyApproval(requestID: string, reply: "once" | "reject", announce = true): Promise<void> {
    await call(`/permission/${encodeURIComponent(requestID)}/reply`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reply }),
    })
    pendingApprovals.delete(requestID)
    if (announce) emit(reply === "reject" ? `(승인 거부: ${requestID})` : `(승인 완료: ${requestID})`)
  }

  async function registerApproval(properties: Record<string, unknown>): Promise<void> {
    const requestID = typeof properties.id === "string" ? properties.id : ""
    const sessionID = typeof properties.sessionID === "string" ? properties.sessionID : ""
    if (!requestID) return
    if (sessionID && info && sessionID !== info.id) return
    if (pendingApprovals.has(requestID)) return
    const prompt = typeof properties.title === "string" && properties.title ? properties.title : "도구 실행 승인이 필요하다"
    const permission = typeof properties.permission === "string" && properties.permission ? properties.permission : "tool"
    const kind: ApprovalRequest["kind"] =
      permission === "shell" ? "shell" : permission === "mcp" ? "mcp" : permission === "plugin" ? "plugin" : "tool"
    const request: ApprovalRequest = {
      kind,
      tool: permission,
      title: prompt,
      allowAlways: false,
      prompt,
    }
    pendingApprovals.set(requestID, request)
    if (!options.approve) {
      emit(`(승인 대기) ${prompt}`)
      emit(`  /permissions 로 확인하고 /approve ${requestID} 또는 /deny ${requestID} 로 응답한다`)
      return
    }
    let decision: ApprovalDecision = "deny"
    try {
      decision = await options.approve(request)
    } catch (error) {
      emit(`(오류) 승인 처리 실패: ${errorMessage(error)}`)
      decision = "deny"
    }
    try {
      await replyApproval(requestID, decision === "deny" ? "reject" : "once", false)
    } catch {
      // 다른 클라이언트가 먼저 응답했거나 세션이 끝났다. permission.replied 이벤트가 정리한다.
    }
  }

  function handleEvent(block: string): void {
    const data = block
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n")
    if (!data) return
    let parsed: unknown
    try {
      parsed = JSON.parse(data)
    } catch {
      return
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return
    const event = parsed as { type?: unknown; properties?: unknown }
    const type = typeof event.type === "string" ? event.type : ""
    const properties = eventProperties(event.properties)
    if (type === "permission.asked") {
      void registerApproval(properties)
      return
    }
    if (type === "permission.replied") {
      const sessionID = typeof properties.sessionID === "string" ? properties.sessionID : ""
      if (sessionID && info && sessionID !== info.id) return
      const requestID = typeof properties.requestID === "string" ? properties.requestID : ""
      if (requestID) pendingApprovals.delete(requestID)
      return
    }
    const sessionID = typeof properties.sessionID === "string" ? properties.sessionID : ""
    if (sessionID && info && sessionID !== info.id) return
    if (type === "message.updated") {
      void loadHistory().catch(() => {})
      return
    }
    if (type === "session.updated") {
      const next = eventProperties(properties.info)
      if (info && next.id === info.id) {
        info = { ...info, ...(next as RemoteInfo) }
        remote.name = info.title?.trim() || info.slug || info.id
        notifyStatus()
      }
      void loadHistory().catch(() => {})
      return
    }
    if (type === "session.status") {
      if (!sessionID) return
      const status = eventProperties(properties.status)
      currentStatus = {
        ...currentStatus,
        [sessionID]: {
          type: typeof status.type === "string" ? status.type : undefined,
          error: typeof status.error === "string" ? status.error : undefined,
          phase: isTurnPhase(status.phase) ? status.phase : undefined,
          phaseDetail: typeof status.phaseDetail === "string" ? status.phaseDetail : undefined,
          turnStartedAt: typeof status.turnStartedAt === "number" ? status.turnStartedAt : undefined,
          turnElapsedMs: typeof status.turnElapsedMs === "number" ? status.turnElapsedMs : undefined,
          turnOutcome: isTurnOutcome(status.turnOutcome) ? status.turnOutcome : undefined,
        },
      }
      notifyStatus()
      return
    }
    if (type === "session.error") {
      const message = typeof properties.error === "string" ? properties.error : "알 수 없는 오류"
      emit(`(오류) ${message}`)
    }
    if (type === "session.tool_recovery" && typeof properties.count === "number") {
      emit(`(주의) 완료 결과가 저장되지 않은 이전 도구 호출 ${properties.count}건. 다시 실행하기 전에 실제 변경을 확인하세요.`)
    }
  }

  async function connectEvents(): Promise<void> {
    let failures = 0
    while (!closed) {
      const controller = new AbortController()
      eventsAbort = controller
      try {
        const response = await fetch(`${base}/event`, {
          headers: { ...auth, accept: "text/event-stream" },
          signal: controller.signal,
        })
        if (!response.ok || !response.body) {
          throw new AttachError(`http_${response.status}`, "이벤트 스트림을 열 수 없다")
        }
        failures = 0
        eventsConnected = true
        notifyStatus()
        resolveConnected()
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ""
        while (!closed) {
          const chunk = await reader.read()
          if (chunk.done) break
          buffer += decoder.decode(chunk.value, { stream: true }).replace(/\r\n/g, "\n")
          let boundary = buffer.indexOf("\n\n")
          while (boundary >= 0) {
            const block = buffer.slice(0, boundary)
            buffer = buffer.slice(boundary + 2)
            handleEvent(block)
            boundary = buffer.indexOf("\n\n")
          }
        }
      } catch {
        if (closed) return
      } finally {
        if (eventsAbort === controller) eventsAbort = null
        if (eventsConnected) {
          eventsConnected = false
          if (!closed) notifyStatus()
        }
      }
      if (closed) return
      failures += 1
      const delay = Math.min(1000 * failures, 5000)
      await new Promise<void>((resolve) => {
        resolveReconnect = resolve
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null
          resolveReconnect = null
          resolve()
        }, delay)
        reconnectTimer.unref?.()
      })
    }
  }

  async function handleLine(line: string): Promise<void> {
    if (closed) return
    const text = line.trim()
    if (!text) return
    try {
      if (text.startsWith("/")) await runCommand(text)
      else await sendPrompt(text)
    } catch (error) {
      emit(`(오류) ${errorMessage(error)}`)
    }
  }

  async function refreshStatus(): Promise<void> {
    if (closed || !info) return
    try {
      currentStatus = await call<RemoteStatus>("/session/status")
      notifyStatus()
    } catch {
      // 상태 조회 실패는 대화를 막지 않는다.
    }
  }

  const poll = setInterval(() => {
    void refreshStatus()
  }, 2000)
  if (poll.unref) poll.unref()

  const remote: RemoteSession = {
    id: "",
    name: "attach",
    stop: () => stopped,
    interrupt: async () => {
      finish()
    },
    handleLine,
    attach(images: ImageAttachment[]) {
      if (images.length === 0) return
      if (pendingImages.length + images.length > MAX_ATTACHMENTS) {
        emit(`(이미지는 한 메시지에 최대 ${MAX_ATTACHMENTS}개까지 붙일 수 있다)`)
        return
      }
      pendingImages.push(...images)
      for (const image of images) emit(`[이미지 첨부] ${describeImage(image)}`)
    },
    attachments: () => [...pendingImages],
    transcript: () => [...lines],
    get closed() {
      return closed
    },
    connected,
    loadHistory,
    status: statusPatch,
    info: () => info,
  }

  try {
    if (options.fork && !options.session && !options.continue) {
      throw new AttachError("usage", "--fork는 --session 또는 --continue와 함께 써야 한다")
    }
    let next: RemoteInfo
    if (options.session) {
      next = await getSession(options.session)
      if (options.fork) next = await forkSession(next.id)
    } else if (options.continue) {
      const list = await listSessions()
      if (list.length === 0) throw new AttachError("session_not_found", "이어갈 세션이 서버에 없다")
      const target = list[0] as RemoteInfo
      next = options.fork ? await forkSession(target.id) : target
    } else {
      next = await createSession()
    }
    info = next
    activeAgent = next.agent
    activeModel = next.modelID
    remote.id = next.id
    remote.name = next.title?.trim() || next.slug || next.id
    notifyStatus()
    void ensureCroakInbox()
  } catch (error) {
    finish()
    throw error
  }

  void refreshStatus()
  void connectEvents()
  return remote
}
