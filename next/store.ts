import { Database } from "bun:sqlite"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { dataDir, dbFile, legacyDbFiles } from "./paths"
import { createLegacyWriter, legacyMirrorFile, legacySessionFile, type LegacyReplaceReason, type LegacyWriter } from "./legacy_write"
import type { Call, Message } from "./chat"
import { MAX_ATTACHMENTS, MAX_IMAGE_BYTES, type ImageAttachment } from "./image"

export { legacyMirrorFile, legacySessionFile }

const BUSY_TIMEOUT_MS = 5_000
const LEGACY_TABLES = ["session", "message", "part"] as const

export type SessionStatus = "running" | "busy" | "idle" | "completed" | "error" | "closed"

function ensureColumn(db: Database, table: string, column: string, ddl: string): void {
  const columns = db.query(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
  if (!columns.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`)
}

/** sessions.db 를 열고 (없으면 만들고) 스키마를 보장한다. 구버전 DB는 컬럼을 추가해 마이그레이션한다. */
export function openDb(): Database {
  const dir = dataDir()
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const db = new Database(dbFile(), { create: true })
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`)
  db.exec("PRAGMA journal_mode = WAL")
  db.exec("CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, status TEXT NOT NULL, error TEXT)")
  db.exec(
    "CREATE TABLE IF NOT EXISTS messages (session_id TEXT NOT NULL, seq INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY (session_id, seq))",
  )
  db.exec("CREATE TABLE IF NOT EXISTS nonces (nonce TEXT PRIMARY KEY, exp INTEGER NOT NULL)")
  ensureColumn(db, "sessions", "kind", "kind TEXT NOT NULL DEFAULT 'run'")
  ensureColumn(db, "sessions", "cwd", "cwd TEXT")
  ensureColumn(db, "sessions", "created_at", "created_at INTEGER NOT NULL DEFAULT 0")
  ensureColumn(db, "sessions", "updated_at", "updated_at INTEGER NOT NULL DEFAULT 0")
  ensureColumn(db, "sessions", "parent_id", "parent_id TEXT")
  ensureColumn(db, "sessions", "agent", "agent TEXT")
  return db
}

/**
 * 기존 croakcode(upstream)의 croakcode.db 를 읽기 전용으로 연다.
 * 파일이 없거나 기대하는 session/message/part 테이블이 없으면 null.
 */
function openLegacyDb(): Database | null {
  for (const file of legacyDbFiles()) {
    if (!existsSync(file)) continue
    let db: Database
    try {
      db = new Database(file, { readonly: true })
      db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`)
    } catch {
      continue
    }
    try {
      const tables = new Set(
        (db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map(
          (row) => row.name,
        ),
      )
      if (!LEGACY_TABLES.every((name) => tables.has(name))) {
        db.close()
        continue
      }
      return db
    } catch {
      db.close()
      continue
    }
  }
  return null
}

export type Store = {
  sessionId: string
  persist(body: Message): void
  setStatus(status: "running" | "completed" | "error", error?: string | null): void
  claim(nonce: string, exp: number): boolean
  close(): void
}

/** `run` 한 번 실행을 기록하는 저장소. */
export function createStore(): Store {
  const db = openDb()
  const sessionId = `ses_${randomUUID()}`
  const now = Date.now()
  db.query(
    "INSERT INTO sessions (id, status, error, kind, cwd, created_at, updated_at) VALUES (?, 'running', NULL, 'run', ?, ?, ?)",
  ).run(sessionId, process.cwd(), now, now)
  let seq = 0
  const insert = db.query("INSERT INTO messages (session_id, seq, body) VALUES (?, ?, ?)")
  const status = db.query("UPDATE sessions SET status = ?, error = ?, updated_at = ? WHERE id = ?")
  const nonce = db.query("INSERT OR IGNORE INTO nonces (nonce, exp) VALUES (?, ?)")
  const prune = db.query("DELETE FROM nonces WHERE exp < ?")
  return {
    sessionId,
    persist(body: Message) {
      insert.run(sessionId, seq, JSON.stringify(body))
      seq += 1
    },
    setStatus(next, error = null) {
      status.run(next, error, Date.now(), sessionId)
    },
    claim(value: string, exp: number) {
      prune.run(Date.now() - 30_000)
      const result = nonce.run(value, exp)
      return result.changes === 1
    },
    close() {
      try {
        db.close()
      } catch {
        // 닫기 실패는 무시한다
      }
    },
  }
}

export type HistoryStore = {
  id: string
  persist(body: Message): void
  /** 이력 전체를 주어진 메시지로 교체한다(/undo·/redo·/compact). */
  replace(messages: Message[], reason?: LegacyReplaceReason): void
  setStatus(status: SessionStatus): void
  setAgent(agent: string): void
  close(): void
}

export type HistoryStoreOptions = {
  /** 새 메시지를 이 기존 croakcode DB에도 기록한다. */
  legacyFile?: string
  /** legacy 세션이 없으면 project/session 행을 만들어 새로 mirror 한다. */
  legacyCreate?: boolean
  /** 새 legacy 세션의 제목. */
  legacyTitle?: string
  /** 새 legacy 세션의 부모 세션 id. */
  legacyParentId?: string | null
  /** legacy 세션을 새로 만들 때 함께 기록할 기존 이력. */
  legacySeed?: Message[]
}

/**
 * 대화형 세션 이력을 기록한다. id를 주면 기존 세션을 이어 쓰고, agent를 주면 역할을 저장한다.
 * `legacyFile` 을 주면 기존 croakcode DB에도 기록한다. `legacyCreate` 면 세션을 새로 만들고
 * `legacySeed` 이력까지 채운 뒤 새 메시지를 append 한다. legacy 기록 실패는 대화를 막지 않는다.
 */
export function createHistoryStore(
  cwd: string,
  id?: string,
  agent?: string,
  options: HistoryStoreOptions = {},
): HistoryStore {
  const db = openDb()
  const now = Date.now()
  let sessionId = id
  let seq = 0
  if (sessionId) {
    const row = db.query("SELECT id FROM sessions WHERE id = ?").get(sessionId) as { id: string } | null
    if (!row) {
      db.close()
      throw new Error("history_not_found")
    }
    const max = db.query("SELECT COALESCE(MAX(seq), -1) AS m FROM messages WHERE session_id = ?").get(sessionId) as {
      m: number
    }
    seq = max.m + 1
    db.query("UPDATE sessions SET status = 'running', error = NULL, updated_at = ?, agent = COALESCE(?, agent) WHERE id = ?").run(
      now,
      agent ?? null,
      sessionId,
    )
  } else {
    sessionId = `ses_${randomUUID()}`
    db.query(
      "INSERT INTO sessions (id, status, error, kind, cwd, created_at, updated_at, agent) VALUES (?, 'running', NULL, 'session', ?, ?, ?, ?)",
    ).run(sessionId, cwd, now, now, agent ?? null)
  }
  let writer: LegacyWriter | null = null
  if (options.legacyFile) {
    try {
      writer = createLegacyWriter(options.legacyFile, sessionId, cwd, agent, {
        createSession: options.legacyCreate,
        title: options.legacyTitle,
        parentId: options.legacyParentId,
      })
      if (writer.created && options.legacySeed?.length) {
        writer.replace(options.legacySeed, "compact")
      }
    } catch {
      writer = null
    }
  }
  const insert = db.query("INSERT INTO messages (session_id, seq, body) VALUES (?, ?, ?)")
  const clear = db.query("DELETE FROM messages WHERE session_id = ?")
  const status = db.query("UPDATE sessions SET status = ?, updated_at = ? WHERE id = ?")
  const role = db.query("UPDATE sessions SET agent = ?, updated_at = ? WHERE id = ?")
  return {
    id: sessionId,
    persist(body: Message) {
      insert.run(sessionId, seq, JSON.stringify(body))
      seq += 1
      try {
        writer?.persist(body)
      } catch {
        // legacy 기록 실패가 대화를 막지 않는다.
      }
    },
    replace(messages, reason) {
      db.transaction(() => {
        clear.run(sessionId)
        for (const [index, body] of messages.entries()) insert.run(sessionId, index, JSON.stringify(body))
        status.run("running", Date.now(), sessionId)
      })()
      seq = messages.length
      try {
        writer?.replace(messages, reason)
      } catch {
        // legacy 기록 실패가 대화를 막지 않는다.
      }
    },
    setStatus(next) {
      status.run(next, Date.now(), sessionId)
    },
    setAgent(next) {
      role.run(next, Date.now(), sessionId)
      writer?.setAgent(next)
    },
    close() {
      try {
        writer?.close()
      } finally {
        try {
          db.close()
        } catch {
          // 닫기 실패는 무시한다
        }
      }
    },
  }
}

export type HistoryKind = "session" | "run"
export type HistorySource = "next" | "legacy"

export type HistoryMeta = {
  id: string
  status: string
  cwd: string
  createdAt: number
  updatedAt: number
  messages: number
  kind: HistoryKind
  parentId: string | null
  agent: string | null
  source: HistorySource
}

export type LoadedHistory = {
  id: string
  status: string
  cwd: string
  messages: Message[]
  kind: HistoryKind
  parentId: string | null
  agent: string | null
  source: HistorySource
}

function listNextHistory(limit: number): HistoryMeta[] {
  const db = openDb()
  try {
    return db
      .query(
        `SELECT s.id, s.status, COALESCE(s.cwd, '') AS cwd, s.created_at AS createdAt, s.updated_at AS updatedAt,
                (SELECT COUNT(*) FROM messages m WHERE m.session_id = s.id) AS messages,
                s.kind AS kind, s.parent_id AS parentId, s.agent AS agent
           FROM sessions s
          WHERE s.kind IN ('session', 'run')
          ORDER BY s.updated_at DESC, s.rowid DESC
          LIMIT ?`,
      )
      .all(limit)
      .map((row) => ({ ...(row as Omit<HistoryMeta, "source">), source: "next" as const }))
  } finally {
    db.close()
  }
}

function listLegacyHistory(limit: number): HistoryMeta[] {
  const db = openLegacyDb()
  if (!db) return []
  try {
    const rows = db
      .query(
        `SELECT s.id, COALESCE(s.directory, '') AS cwd, s.time_created AS createdAt, s.time_updated AS updatedAt,
                (SELECT COUNT(*) FROM message m WHERE m.session_id = s.id) AS messages
           FROM session s
          ORDER BY s.time_updated DESC
          LIMIT ?`,
      )
      .all(limit) as Array<Omit<HistoryMeta, "status" | "kind" | "parentId" | "agent" | "source">>
    return rows.map((row) => ({
      ...row,
      status: "closed",
      kind: "session",
      parentId: null,
      agent: null,
      source: "legacy",
    }))
  } catch {
    return []
  } finally {
    db.close()
  }
}

/** next/와 기존 croakcode DB의 세션을 최신순으로 합친다. 같은 id는 next/를 우선한다. */
export function listHistory(limit = 20): HistoryMeta[] {
  const seen = new Set<string>()
  const merged: HistoryMeta[] = []
  for (const row of [...listNextHistory(limit), ...listLegacyHistory(limit)]) {
    if (seen.has(row.id)) continue
    seen.add(row.id)
    merged.push(row)
  }
  return merged.sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt)).slice(0, limit)
}

function loadNextHistory(id: string): LoadedHistory | null {
  const db = openDb()
  try {
    const row = db
      .query(
        `SELECT id, status, COALESCE(cwd, '') AS cwd, kind, parent_id AS parentId, agent
           FROM sessions WHERE id = ? AND kind IN ('session', 'run')`,
      )
      .get(id) as {
      id: string
      status: string
      cwd: string
      kind: HistoryKind
      parentId: string | null
      agent: string | null
    } | null
    if (!row) return null
    const rows = db.query("SELECT body FROM messages WHERE session_id = ? ORDER BY seq").all(id) as Array<{
      body: string
    }>
    const messages: Message[] = []
    for (const item of rows) {
      try {
        messages.push(JSON.parse(item.body) as Message)
      } catch {
        // 손상된 메시지는 건너뛴다
      }
    }
    return { ...row, messages, source: "next" }
  } finally {
    db.close()
  }
}

type LegacyPart = {
  type?: unknown
  text?: unknown
  callID?: unknown
  tool?: unknown
  state?: { status?: unknown; input?: unknown; output?: unknown; error?: unknown } | null
}

type LegacyMessageData = { role?: unknown; content?: unknown }

function parseJson(value: unknown): unknown {
  if (typeof value !== "string") return null
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

function legacyToolOutput(part: LegacyPart): string {
  const state = part.state ?? {}
  if (typeof state.output === "string") return state.output
  if (state.output !== undefined) {
    try {
      return JSON.stringify(state.output)
    } catch {
      return String(state.output)
    }
  }
  if (typeof state.error === "string") return `오류: ${state.error}`
  if (state.status === "running" || state.status === "pending") return "[croak] 도구가 완료되지 않았다."
  return "[croak] 도구 결과가 없다."
}

function legacyParts(db: Database, sessionId: string): Map<string, LegacyPart[]> {
  const byMessage = new Map<string, LegacyPart[]>()
  const rows = db
    .query("SELECT message_id AS messageId, data FROM part WHERE session_id = ? ORDER BY time_created, id")
    .all(sessionId) as Array<{ messageId: string; data: string }>
  for (const row of rows) {
    const parsed = parseJson(row.data)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue
    const list = byMessage.get(row.messageId) ?? []
    list.push(parsed as LegacyPart)
    byMessage.set(row.messageId, list)
  }
  return byMessage
}

function legacyMessages(db: Database, sessionId: string): Message[] {
  const parts = legacyParts(db, sessionId)
  const rows = db
    .query("SELECT id, data FROM message WHERE session_id = ? ORDER BY time_created, id")
    .all(sessionId) as Array<{ id: string; data: string }>
  const messages: Message[] = []

  for (const row of rows) {
    const parsed = parseJson(row.data)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue
    const data = parsed as LegacyMessageData
    const role = data.role
    if (role !== "user" && role !== "assistant" && role !== "system") continue

    const list = parts.get(row.id) ?? []
    const text = list
      .map((part) => (part.type === "text" && typeof part.text === "string" ? part.text : ""))
      .filter((item) => item.length > 0)
      .join("\n")
    const fallback = typeof data.content === "string" ? data.content : ""

    if (role !== "assistant") {
      const content = text || fallback
      if (content.length > 0) messages.push({ role, content })
      continue
    }

    const calls: Call[] = []
    for (const [index, part] of list.entries()) {
      if (part.type !== "tool") continue
      const name = typeof part.tool === "string" ? part.tool : ""
      if (name.length === 0) continue
      const callID = typeof part.callID === "string" && part.callID.length > 0 ? part.callID : `call_${row.id}_${index}`
      calls.push({
        id: callID,
        type: "function",
        function: { name, arguments: JSON.stringify(part.state?.input ?? {}) },
      })
    }

    const content = text || fallback
    if (content.length > 0 || calls.length > 0) {
      messages.push({
        role: "assistant",
        content: content.length > 0 ? content : null,
        ...(calls.length > 0 ? { tool_calls: calls } : {}),
      })
    }

    for (const [index, part] of list.entries()) {
      if (part.type !== "tool") continue
      const name = typeof part.tool === "string" ? part.tool : ""
      if (name.length === 0) continue
      const callID =
        typeof part.callID === "string" && part.callID.length > 0 ? part.callID : `call_${row.id}_${index}`
      messages.push({ role: "tool", content: legacyToolOutput(part), tool_call_id: callID })
    }
  }

  return messages
}

function loadLegacyHistory(id: string): LoadedHistory | null {
  const db = openLegacyDb()
  if (!db) return null
  try {
    const row = db
      .query(
        `SELECT id, COALESCE(directory, '') AS cwd, time_created AS createdAt, time_updated AS updatedAt
           FROM session WHERE id = ?`,
      )
      .get(id) as { id: string; cwd: string; createdAt: number; updatedAt: number } | null
    if (!row) return null
    return {
      id: row.id,
      status: "closed",
      cwd: row.cwd,
      messages: legacyMessages(db, id),
      kind: "session",
      parentId: null,
      agent: null,
      source: "legacy",
    }
  } catch {
    return null
  } finally {
    db.close()
  }
}

/** next/ DB를 먼저 보고, 없으면 기존 croakcode DB에서 읽는다. `run` 이력도 포함한다. */
export function loadHistory(id: string): LoadedHistory | null {
  return loadNextHistory(id) ?? loadLegacyHistory(id)
}

export function latestHistory(): LoadedHistory | null {
  const newest = listHistory(1)[0]
  return newest ? loadHistory(newest.id) : null
}

/**
 * 기존 croakcode DB의 세션을 next/ DB로 가져온다.
 * 같은 id가 이미 next/에 있으면 그대로 쓴다. 원본 DB는 건드리지 않는다.
 */
export function importLegacyHistory(id: string, cwd?: string): LoadedHistory | null {
  const existing = loadNextHistory(id)
  if (existing) return existing
  const legacy = loadLegacyHistory(id)
  if (!legacy) return null
  const db = openDb()
  try {
    const now = Date.now()
    db.transaction(() => {
      db.query(
        "INSERT OR IGNORE INTO sessions (id, status, error, kind, cwd, created_at, updated_at, parent_id) VALUES (?, 'closed', NULL, 'session', ?, ?, ?, NULL)",
      ).run(legacy.id, cwd ?? legacy.cwd, now, now)
      const existing = db.query("SELECT 1 AS found FROM messages WHERE session_id = ? LIMIT 1").get(id)
      if (existing) return
      const insert = db.query("INSERT INTO messages (session_id, seq, body) VALUES (?, ?, ?)")
      for (const [seq, message] of legacy.messages.entries()) insert.run(id, seq, JSON.stringify(message))
    })()
  } finally {
    db.close()
  }
  return loadNextHistory(id)
}

/**
 * 세션을 새 id로 복제한다(포크). 원본 세션과 메시지는 변경하지 않는다.
 * `atMessage` 를 주면 1부터 세는 그 순번 메시지까지만 복제해 메시지 단위로 분기한다.
 * 기존 croakcode DB의 세션도 복제할 수 있다.
 */
export function forkHistory(id: string, cwd?: string, agent?: string, atMessage?: number): LoadedHistory {
  const source = loadHistory(id)
  if (!source) throw new Error("history_not_found")
  const point = atMessage === undefined ? source.messages.length : atMessage
  if (!Number.isSafeInteger(point) || point < 1 || point > source.messages.length) {
    throw new Error("fork_point_invalid")
  }
  const messages = source.messages.slice(0, point)
  const db = openDb()
  const forkedId = `ses_${randomUUID()}`
  const now = Date.now()
  const targetCwd = cwd ?? source.cwd
  const targetAgent = agent ?? source.agent
  try {
    db.transaction(() => {
      db.query(
        "INSERT INTO sessions (id, status, error, kind, cwd, created_at, updated_at, parent_id, agent) VALUES (?, 'running', NULL, 'session', ?, ?, ?, ?, ?)",
      ).run(forkedId, targetCwd, now, now, source.id, targetAgent)
      const insert = db.query("INSERT INTO messages (session_id, seq, body) VALUES (?, ?, ?)")
      for (const [seq, message] of messages.entries()) insert.run(forkedId, seq, JSON.stringify(message))
    })()
  } finally {
    db.close()
  }
  return {
    id: forkedId,
    status: "running",
    cwd: targetCwd,
    messages,
    kind: "session",
    parentId: source.id,
    agent: targetAgent,
    source: "next",
  }
}

const MAX_IMPORT_MESSAGES = 10_000

export type ExportData = {
  version: 1
  info: {
    id: string
    status: string
    cwd: string
    kind: HistoryKind
    parentId: string | null
    agent: string | null
  }
  messages: Message[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function redactExportMessage(message: Message): Message {
  const content = typeof message.content === "string" && message.content.length > 0 ? `[redacted:${message.role}]` : message.content
  const toolCalls = message.tool_calls?.map((call) => ({
    ...call,
    function: { ...call.function, arguments: "{}" },
  }))
  return {
    ...message,
    content,
    images: undefined,
    ...(toolCalls ? { tool_calls: toolCalls } : {}),
  }
}

/** 세션을 내보낼 수 있는 JSON 구조로 만든다. 없으면 null. */
export function exportHistory(id: string, sanitize = false): ExportData | null {
  const loaded = loadHistory(id)
  if (!loaded) return null
  return {
    version: 1,
    info: {
      id: loaded.id,
      status: loaded.status,
      cwd: loaded.cwd,
      kind: loaded.kind,
      parentId: loaded.parentId,
      agent: loaded.agent,
    },
    messages: sanitize ? loaded.messages.map(redactExportMessage) : loaded.messages,
  }
}

function normalizeImportMessage(raw: unknown, index: number): Message {
  if (!isRecord(raw)) throw new Error(`import_invalid_message:${index}`)
  const role = raw.role
  if (role !== "system" && role !== "user" && role !== "assistant" && role !== "tool") {
    throw new Error(`import_invalid_message:${index}`)
  }
  const content = raw.content
  if (content !== null && typeof content !== "string") throw new Error(`import_invalid_message:${index}`)
  let toolCalls: Call[] | undefined
  if (raw.tool_calls !== undefined) {
    if (!Array.isArray(raw.tool_calls)) throw new Error(`import_invalid_message:${index}`)
    toolCalls = raw.tool_calls.map((item, callIndex) => {
      if (!isRecord(item) || typeof item.id !== "string" || item.type !== "function") {
        throw new Error(`import_invalid_message:${index}:${callIndex}`)
      }
      const fn = item.function
      if (!isRecord(fn) || typeof fn.name !== "string" || typeof fn.arguments !== "string") {
        throw new Error(`import_invalid_message:${index}:${callIndex}`)
      }
      return { id: item.id, type: "function" as const, function: { name: fn.name, arguments: fn.arguments } }
    })
  }
  const toolCallId = raw.tool_call_id
  if (toolCallId !== undefined && typeof toolCallId !== "string") throw new Error(`import_invalid_message:${index}`)
  let images: ImageAttachment[] | undefined
  if (raw.images !== undefined) {
    if (!Array.isArray(raw.images) || raw.images.length > MAX_ATTACHMENTS) {
      throw new Error(`import_invalid_message:${index}`)
    }
    images = raw.images.map((item, imageIndex): ImageAttachment => {
      if (
        !isRecord(item) ||
        typeof item.mime !== "string" ||
        !/^image\/[a-z0-9.+-]+$/i.test(item.mime) ||
        typeof item.data !== "string" ||
        item.data.length > Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 4 ||
        typeof item.size !== "number" ||
        item.size < 0 ||
        item.size > MAX_IMAGE_BYTES ||
        (item.filename !== undefined && typeof item.filename !== "string")
      ) {
        throw new Error(`import_invalid_message:${index}:${imageIndex}`)
      }
      return {
        mime: item.mime,
        data: item.data,
        size: item.size,
        ...(typeof item.filename === "string" ? { filename: item.filename } : {}),
      }
    })
  }
  return {
    role,
    content,
    ...(images ? { images } : {}),
    ...(toolCalls ? { tool_calls: toolCalls } : {}),
    ...(toolCallId !== undefined ? { tool_call_id: toolCallId } : {}),
  }
}

/** next/ export JSON을 새 세션으로 가져온다. 같은 id가 이미 있으면 거부한다. */
export function importHistory(data: unknown, cwdFallback?: string): LoadedHistory {
  if (!isRecord(data)) throw new Error("import_invalid")
  if (data.version !== undefined && data.version !== 1) throw new Error("import_unsupported_version")
  const rawMessages = data.messages
  if (!Array.isArray(rawMessages) || rawMessages.length > MAX_IMPORT_MESSAGES) throw new Error("import_invalid_messages")
  const messages = rawMessages.map((message, index) => normalizeImportMessage(message, index))
  const info = isRecord(data.info) ? data.info : {}
  const id = typeof info.id === "string" && info.id.length > 0 ? info.id : `ses_${randomUUID()}`
  if (loadHistory(id)) throw new Error("history_exists")
  const kind: HistoryKind = info.kind === "run" ? "run" : "session"
  const cwd = typeof info.cwd === "string" ? info.cwd : (cwdFallback ?? process.cwd())
  const parentId = typeof info.parentId === "string" ? info.parentId : null
  const agent = typeof info.agent === "string" ? info.agent : null
  const db = openDb()
  try {
    const now = Date.now()
    db.transaction(() => {
      db.query(
        "INSERT INTO sessions (id, status, error, kind, cwd, created_at, updated_at, parent_id, agent) VALUES (?, 'closed', NULL, ?, ?, ?, ?, ?, ?)",
      ).run(id, kind, cwd, now, now, parentId, agent)
      const insert = db.query("INSERT INTO messages (session_id, seq, body) VALUES (?, ?, ?)")
      for (const [seq, message] of messages.entries()) insert.run(id, seq, JSON.stringify(message))
    })()
  } finally {
    db.close()
  }
  const loaded = loadHistory(id)
  if (!loaded) throw new Error("import_failed")
  return loaded
}

/** next/ DB에서 세션과 메시지를 지운다. 기존 croakcode DB는 읽기 전용이라 지우지 않는다. */
export function deleteHistory(id: string): boolean {
  const db = openDb()
  try {
    const row = db.query("SELECT id FROM sessions WHERE id = ? AND kind IN ('session', 'run')").get(id)
    if (!row) return false
    db.transaction(() => {
      db.query("DELETE FROM messages WHERE session_id = ?").run(id)
      db.query("DELETE FROM sessions WHERE id = ?").run(id)
    })()
    return true
  } finally {
    db.close()
  }
}

/** next/ DB 파일 경로. */
export function databasePath(): string {
  return dbFile()
}

/** 스키마를 만들거나 구버전 컬럼을 보강한다. */
export function migrateDb(): void {
  openDb().close()
}

/** 읽기 전용 SQL을 실행해 JSON 또는 TSV 문자열로 돌려준다. */
export function queryDb(sql: string, format: "json" | "tsv" = "tsv"): string {
  openDb().close()
  const db = new Database(dbFile(), { readonly: true })
  try {
    const rows = db.query(sql).all() as Array<Record<string, unknown>>
    if (format === "json") return JSON.stringify(rows, (_key, value) => (typeof value === "bigint" ? value.toString() : value), 2)
    if (rows.length === 0) return ""
    const keys = Object.keys(rows[0] as Record<string, unknown>)
    const lines = [keys.join("\t")]
    for (const row of rows) {
      lines.push(keys.map((key) => (row[key] === null || row[key] === undefined ? "" : String(row[key]))).join("\t"))
    }
    return lines.join("\n")
  } finally {
    db.close()
  }
}

export type HistoryStats = {
  sessions: number
  messages: number
  runs: number
  sessionsByStatus: Record<string, number>
  sessionsByAgent: Record<string, number>
  earliest: number | null
  latest: number | null
  days: number | null
}

/** next/ DB의 세션/메시지 집계. days를 주면 최근 N일만 센다. */
export function statsHistory(days?: number): HistoryStats {
  const db = openDb()
  try {
    const cutoff = (() => {
      if (days === undefined) return 0
      if (days === 0) {
        const start = new Date()
        start.setHours(0, 0, 0, 0)
        return start.getTime()
      }
      return Date.now() - days * 24 * 60 * 60 * 1000
    })()
    const rows = db
      .query(
        `SELECT id, status, kind, agent, created_at AS createdAt, updated_at AS updatedAt
           FROM sessions
          WHERE kind IN ('session', 'run') AND updated_at >= ?`,
      )
      .all(cutoff) as Array<{
      id: string
      status: string
      kind: HistoryKind
      agent: string | null
      createdAt: number
      updatedAt: number
    }>
    const messages = (
      db
        .query(
          `SELECT COUNT(*) AS n FROM messages m
             JOIN sessions s ON s.id = m.session_id
            WHERE s.kind IN ('session', 'run') AND s.updated_at >= ?`,
        )
        .get(cutoff) as { n: number }
    ).n
    const statuses: Record<string, number> = {}
    const agents: Record<string, number> = {}
    let runs = 0
    let earliest: number | null = null
    let latest: number | null = null
    for (const row of rows) {
      statuses[row.status] = (statuses[row.status] ?? 0) + 1
      const agent = row.agent ?? "orchestrator"
      agents[agent] = (agents[agent] ?? 0) + 1
      if (row.kind === "run") runs += 1
      if (earliest === null || row.createdAt < earliest) earliest = row.createdAt
      if (latest === null || row.updatedAt > latest) latest = row.updatedAt
    }
    return {
      sessions: rows.length,
      messages,
      runs,
      sessionsByStatus: statuses,
      sessionsByAgent: agents,
      earliest,
      latest,
      days: days ?? null,
    }
  } finally {
    db.close()
  }
}
