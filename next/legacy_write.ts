import { Database } from "bun:sqlite"
import { randomBytes } from "node:crypto"
import { existsSync } from "node:fs"
import { legacyDbFiles } from "./paths"
import type { Call, Message } from "./chat"

const BUSY_TIMEOUT_MS = 5_000
const LEGACY_TABLES = ["session", "message", "part"] as const
const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"

let lastTimestamp = 0
let counter = 0

/** 업스트림 Identifier.ascending 과 같은 정렬 가능 ID를 만든다. */
function legacyId(prefix: "msg" | "prt", timestamp: number): string {
  if (timestamp !== lastTimestamp) {
    lastTimestamp = timestamp
    counter = 0
  }
  counter++
  const value = BigInt(timestamp) * 0x1000n + BigInt(counter)
  const time = Buffer.alloc(6)
  for (let index = 0; index < 6; index++) {
    time[index] = Number((value >> BigInt(40 - 8 * index)) & 0xffn)
  }
  let random = ""
  for (const byte of randomBytes(14)) random += BASE62[byte % 62]
  return `${prefix}_${time.toString("hex")}${random}`
}

function readColumns(db: Database, table: string): Set<string> {
  return new Set((db.query(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((row) => row.name))
}

function hasLegacyTables(db: Database): boolean {
  const tables = new Set(
    (db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map(
      (row) => row.name,
    ),
  )
  return LEGACY_TABLES.every((name) => tables.has(name))
}

/** 세션이 들어 있는 기존 croakcode DB 파일 경로. 없으면 null. */
export function legacySessionFile(id: string): string | null {
  for (const file of legacyDbFiles()) {
    if (!existsSync(file)) continue
    let db: Database | null = null
    try {
      db = new Database(file, { readonly: true })
      db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`)
      if (!hasLegacyTables(db)) continue
      const row = db.query("SELECT 1 AS found FROM session WHERE id = ?").get(id) as { found: number } | null
      if (row) return file
    } catch {
      // 다른 후보 파일을 계속 확인한다.
    } finally {
      try {
        db?.close()
      } catch {
        // 닫기 실패는 무시한다
      }
    }
  }
  return null
}

/** 기존 croakcode 형식(session/message/part)을 갖춘 DB 파일. 새 next 세션을 mirror 할 대상이다. */
export function legacyMirrorFile(): string | null {
  for (const file of legacyDbFiles()) {
    if (!existsSync(file)) continue
    let db: Database | null = null
    try {
      db = new Database(file, { readonly: true })
      db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`)
      if (hasLegacyTables(db)) return file
    } catch {
      // 다음 후보를 확인한다.
    } finally {
      try {
        db?.close()
      } catch {
        // 닫기 실패는 무시한다
      }
    }
  }
  return null
}

export type LegacyWriter = {
  /** 이 writer 가 legacy 세션을 새로 만들었는지. */
  readonly created: boolean
  /** next/ 메시지를 기존 croakcode DB의 message/part 행으로 덧붙인다. */
  persist(message: Message): void
  /** /undo·/redo·/compact 로 바뀐 이력을 legacy DB에 반영한다. */
  replace(messages: Message[], reason?: LegacyReplaceReason): void
  /** 이후 assistant 메시지에 기록할 에이전트 역할을 바꾼다. */
  setAgent(agent: string): void
  /** legacy 세션 제목을 바꾼다. */
  setTitle(title: string): void
  close(): void
}

export type LegacyReplaceReason = "undo" | "redo" | "compact"

export type LegacyWriterOptions = {
  /** 세션이 없으면 project/session 행을 만들어 mirror 한다. */
  createSession?: boolean
  title?: string
  parentId?: string | null
}

type PendingTool = { partId: string; input: Record<string, unknown>; tool: string }

function parseObject(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>
  } catch {
    // 깨진 JSON 은 빈 객체로 둔다.
  }
  return {}
}

function baseName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "")
  const name = trimmed.slice(Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\")) + 1)
  return name || path
}

/**
 * 기존 croakcode DB에 새 메시지를 append 한다. 세션/메시지 이력은 지우거나 고치지 않는다.
 * 업스트림 스키마의 필수 컬럼과 메시지/파트 JSON 형식을 따른다.
 * `replace` 는 undo/redo의 접미사 교체만 기존 행을 보존하고, compact/전체 교체는 세션 이력을 다시 쓴다.
 */
export function createLegacyWriter(
  file: string,
  sessionId: string,
  cwd: string,
  agent?: string,
  options: LegacyWriterOptions = {},
): LegacyWriter {
  const db = new Database(file)
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`)
  try {
    if (!hasLegacyTables(db)) throw new Error("legacy_schema_not_found")
    const sessionColumns = readColumns(db, "session")
    const messageColumns = readColumns(db, "message")
    const partColumns = readColumns(db, "part")
    const pending = new Map<string, PendingTool>()
    let lastUser: string | null = null
    let author = agent ?? "orchestrator"
    const model = { providerID: "croak", modelID: "croak" }

    const insertRow = (
      table: string,
      columns: Set<string>,
      values: Record<string, unknown>,
      ignore = false,
    ): void => {
      const keys = Object.keys(values).filter((key) => columns.has(key) && values[key] !== undefined)
      if (keys.length === 0) return
      db.query(
        `INSERT ${ignore ? "OR IGNORE " : ""}INTO ${table} (${keys.join(", ")}) VALUES (${keys
          .map(() => "?")
          .join(", ")})`,
      ).run(...keys.map((key) => values[key] as string | number | null))
    }

    const touch = (time: number): void => {
      if (sessionColumns.has("time_updated")) {
        db.query("UPDATE session SET time_updated = ? WHERE id = ?").run(time, sessionId)
      }
    }

    const writePart = (messageId: string, data: Record<string, unknown>, time: number): string => {
      const id = legacyId("prt", time)
      insertRow("part", partColumns, {
        id,
        message_id: messageId,
        session_id: sessionId,
        time_created: time,
        time_updated: time,
        data: JSON.stringify(data),
      })
      return id
    }

    const updatePart = (partId: string, data: Record<string, unknown>, time: number): void => {
      if (partColumns.has("time_updated")) {
        db.query("UPDATE part SET data = ?, time_updated = ? WHERE id = ? AND session_id = ?").run(
          JSON.stringify(data),
          time,
          partId,
          sessionId,
        )
      } else {
        db.query("UPDATE part SET data = ? WHERE id = ? AND session_id = ?").run(
          JSON.stringify(data),
          partId,
          sessionId,
        )
      }
    }

    const writeMessage = (data: Record<string, unknown>, time: number): string => {
      const id = legacyId("msg", time)
      insertRow("message", messageColumns, {
        id,
        session_id: sessionId,
        time_created: time,
        time_updated: time,
        data: JSON.stringify(data),
      })
      return id
    }

    const userData = (time: number): Record<string, unknown> => ({
      role: "user",
      time: { created: time },
      agent: author,
      model,
    })

    const assistantData = (parentID: string, time: number): Record<string, unknown> => ({
      role: "assistant",
      time: { created: time, completed: time },
      parentID,
      modelID: model.modelID,
      providerID: model.providerID,
      mode: "croak",
      agent: author,
      path: { cwd, root: cwd },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    })

    const textPart = (text: string, time: number, synthetic = false): Record<string, unknown> => ({
      type: "text",
      text,
      ...(synthetic ? { synthetic: true } : {}),
      time: { start: time, end: time },
    })

    const toolPart = (call: Call, input: Record<string, unknown>): Record<string, unknown> => ({
      type: "tool",
      callID: call.id,
      tool: call.function.name,
      state: { status: "pending", input, raw: call.function.arguments },
    })

    const parseInput = (raw: string): Record<string, unknown> => parseObject(raw)

    const append = (message: Message): void => {
      const time = Date.now()
      if (message.role === "tool") {
        const callID = message.tool_call_id
        const output = typeof message.content === "string" ? message.content : ""
        const match = callID ? pending.get(callID) : undefined
        if (match && callID) {
          pending.delete(callID)
          updatePart(
            match.partId,
            {
              type: "tool",
              callID,
              tool: match.tool,
              state: {
                status: "completed",
                input: match.input,
                output,
                title: match.tool,
                metadata: {},
                time: { start: time, end: time },
              },
            },
            time,
          )
        } else if (lastUser) {
          const messageId = writeMessage(assistantData(lastUser, time), time)
          const id = callID ?? `call_${messageId}`
          writePart(
            messageId,
            {
              type: "tool",
              callID: id,
              tool: "tool",
              state: {
                status: "completed",
                input: {},
                output,
                title: "tool",
                metadata: {},
                time: { start: time, end: time },
              },
            },
            time,
          )
        }
        touch(time)
        return
      }

      const content = typeof message.content === "string" ? message.content : ""
      if (message.role === "system") {
        const messageId = writeMessage(userData(time), time)
        lastUser = messageId
        if (content.length > 0) writePart(messageId, textPart(content, time, true), time)
        touch(time)
        return
      }

      if (message.role === "user") {
        const messageId = writeMessage(userData(time), time)
        lastUser = messageId
        if (content.length > 0) writePart(messageId, textPart(content, time), time)
        touch(time)
        return
      }

      const calls = message.tool_calls ?? []
      if (content.length === 0 && calls.length === 0) return
      if (!lastUser) {
        const parent = writeMessage(userData(time), time)
        lastUser = parent
      }
      const messageId = writeMessage(assistantData(lastUser, time), time)
      if (content.length > 0) writePart(messageId, textPart(content, time), time)
      for (const call of calls) {
        const input = parseInput(call.function.arguments)
        const partId = writePart(messageId, toolPart(call, input), time)
        pending.set(call.id, { partId, input, tool: call.function.name })
      }
      touch(time)
    }

    const messageIds = (): string[] =>
      (db.query("SELECT id FROM message WHERE session_id = ? ORDER BY time_created, id").all(sessionId) as Array<{
        id: string
      }>).map((row) => row.id)

    const deleteSuffix = (keep: number): void => {
      const remove = messageIds().slice(keep)
      for (const id of remove) {
        db.query("DELETE FROM part WHERE session_id = ? AND message_id = ?").run(sessionId, id)
        db.query("DELETE FROM message WHERE session_id = ? AND id = ?").run(sessionId, id)
      }
    }

    /** 삭제/교체 뒤 마지막 user 와 아직 끝나지 않은 tool 호출을 다시 찾는다. */
    const refreshState = (): void => {
      pending.clear()
      lastUser = null
      const messages = db
        .query("SELECT id, data FROM message WHERE session_id = ? ORDER BY time_created, id")
        .all(sessionId) as Array<{ id: string; data: string }>
      for (const row of messages) {
        if (parseObject(row.data).role === "user") lastUser = row.id
      }
      const parts = db
        .query("SELECT id, data FROM part WHERE session_id = ? ORDER BY time_created, id")
        .all(sessionId) as Array<{ id: string; data: string }>
      for (const row of parts) {
        const part = parseObject(row.data)
        if (part.type !== "tool") continue
        const state = part.state
        if (!state || typeof state !== "object" || (state as { status?: unknown }).status !== "pending") continue
        const callID = part.callID
        const tool = part.tool
        if (typeof callID !== "string" || typeof tool !== "string") continue
        const input = (state as { input?: unknown }).input
        pending.set(callID, {
          partId: row.id,
          input: input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {},
          tool,
        })
      }
    }

    let created = false
    const existing = db.query("SELECT 1 AS found FROM session WHERE id = ?").get(sessionId)
    if (!existing) {
      if (!options.createSession) throw new Error("legacy_session_not_found")
      const time = Date.now()
      const tables = new Set(
        (db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map(
          (row) => row.name,
        ),
      )
      if (tables.has("project")) {
        const projectColumns = readColumns(db, "project")
        insertRow(
          "project",
          projectColumns,
          {
            id: "global",
            worktree: cwd,
            name: baseName(cwd),
            sandboxes: "[]",
            time_created: time,
            time_updated: time,
          },
          true,
        )
      }
      insertRow("session", sessionColumns, {
        id: sessionId,
        project_id: "global",
        parent_id: options.parentId ?? undefined,
        slug: `next-${sessionId.replace(/^ses_/, "").slice(0, 8)}`,
        directory: cwd,
        title: options.title?.trim() || "croakcode-next",
        version: process.env.CROAKCODE_VERSION || "0.0.0",
        agent: author,
        model: JSON.stringify({ id: model.modelID, providerID: model.providerID }),
        time_created: time,
        time_updated: time,
      })
      created = true
    }

    return {
      created,
      persist(message) {
        db.transaction(() => append(message))()
      },
      replace(messages, reason) {
        db.transaction(() => {
          if (reason === "undo" || reason === "redo") {
            const current = messageIds().length
            const keep = Math.min(current, messages.length)
            deleteSuffix(keep)
            refreshState()
            for (const message of messages.slice(keep)) append(message)
            return
          }
          deleteSuffix(0)
          refreshState()
          for (const message of messages) append(message)
        })()
      },
      setAgent(next) {
        author = next
        if (sessionColumns.has("agent")) {
          db.query("UPDATE session SET agent = ? WHERE id = ?").run(next, sessionId)
        }
      },
      setTitle(title) {
        if (sessionColumns.has("title")) {
          db.query("UPDATE session SET title = ? WHERE id = ?").run(title, sessionId)
        }
      },
      close() {
        try {
          db.close()
        } catch {
          // 닫기 실패는 무시한다
        }
      },
    }
  } catch (error) {
    try {
      db.close()
    } catch {
      // 닫기 실패는 무시한다
    }
    throw error
  }
}
