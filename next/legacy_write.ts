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

export type LegacyWriter = {
  /** next/ 메시지를 기존 croakcode DB의 message/part 행으로 덧붙인다. */
  persist(message: Message): void
  /** 이후 assistant 메시지에 기록할 에이전트 역할을 바꾼다. */
  setAgent(agent: string): void
  close(): void
}

type PendingTool = { partId: string; input: Record<string, unknown>; tool: string }

/**
 * 기존 croakcode DB에 새 메시지를 append 한다. 세션/메시지 이력은 지우거나 고치지 않는다.
 * 업스트림 스키마의 필수 컬럼과 메시지/파트 JSON 형식을 따른다.
 */
export function createLegacyWriter(file: string, sessionId: string, cwd: string, agent?: string): LegacyWriter {
  const db = new Database(file)
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`)
  try {
    const session = db.query("SELECT 1 AS found FROM session WHERE id = ?").get(sessionId) as { found: number } | null
    if (!session) throw new Error("legacy_session_not_found")
    const sessionColumns = readColumns(db, "session")
    const messageColumns = readColumns(db, "message")
    const partColumns = readColumns(db, "part")
    const pending = new Map<string, PendingTool>()
    let lastUser: string | null = null
    let author = agent ?? "orchestrator"
    const model = { providerID: "croak", modelID: "croak" }

    const insertRow = (table: string, columns: Set<string>, values: Record<string, unknown>): void => {
      const keys = Object.keys(values).filter((key) => columns.has(key))
      db.query(`INSERT INTO ${table} (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).run(
        ...keys.map((key) => values[key] as string | number | null),
      )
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

    const parseInput = (raw: string): Record<string, unknown> => {
      try {
        const parsed = JSON.parse(raw) as unknown
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>
      } catch {
        // 형식이 깨진 인자는 빈 객체로 남긴다.
      }
      return {}
    }

    const persist = (message: Message): void => {
      const time = Date.now()
      db.transaction(() => {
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
      })()
    }

    return {
      persist,
      setAgent(next) {
        author = next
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
