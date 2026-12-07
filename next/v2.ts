// v2 HTTP API 응답을 upstream croakcode의 `SessionV2.Info`·`SessionMessage.Message`·
// `ModelV2.Ref` 형태로 투영한다. 저장소는 legacy `{info, parts}`(MessageV2) 형식을 쓰므로
// 서버 응답 경계에서만 변환한다.
import { exportHistoryV2, type ExportV2Message } from "./store"

export const V2_PROVIDER_ID = "litellm-head"
export const V2_DEFAULT_VARIANT = "default"
const V2_FALLBACK_MODEL = "croak"

export type V2ModelRef = { id: string; providerID: string; variant: string }

export type V2Cursor = {
  id: string
  time: number
  order: "asc" | "desc"
  direction: "previous" | "next"
}

export type V2Message = Record<string, unknown>

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function asNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback
}

/** legacy 모델 식별자를 upstream `ModelV2.Ref`로 바꾼다. */
export function modelRef(modelID?: unknown, variant?: unknown): V2ModelRef {
  const id = typeof modelID === "string" && modelID.length > 0 ? modelID : V2_FALLBACK_MODEL
  return {
    id,
    providerID: V2_PROVIDER_ID,
    variant: typeof variant === "string" && variant.length > 0 ? variant : V2_DEFAULT_VARIANT,
  }
}

/** legacy export info를 upstream `SessionV2.Info`에 가까운 형태로 바꾼다. */
export function sessionInfoV2(id: string): Record<string, unknown> | null {
  const data = exportHistoryV2(id)
  if (!data) return null
  const info = data.info
  const time = isRecord(info.time) ? info.time : {}
  const created = asNumber(time.created, Date.now())
  const updated = asNumber(time.updated, created)
  const parentID = typeof info.parentID === "string" ? info.parentID : undefined
  const path = typeof info.directory === "string" ? info.directory : undefined
  const agent = typeof info.agent === "string" ? info.agent : undefined
  const title = typeof info.title === "string" ? info.title : id
  return {
    id,
    ...(parentID ? { parentID } : {}),
    projectID: typeof info.projectID === "string" ? info.projectID : "next",
    ...(path ? { path } : {}),
    ...(agent ? { agent } : {}),
    cost: asNumber(info.cost, 0),
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created, updated },
    title,
  }
}

function projectToolState(state: unknown, created: number, completed: number): Record<string, unknown> {
  if (!isRecord(state)) {
    return { status: "completed", input: {}, content: [], structured: {} }
  }
  const status = state.status
  if (status === "pending") {
    const input = typeof state.input === "string" ? state.input : JSON.stringify(state.input ?? {})
    return { status: "pending", input }
  }
  if (status === "running") {
    return {
      status: "running",
      input: isRecord(state.input) ? state.input : {},
      structured: isRecord(state.structured) ? state.structured : {},
      content: Array.isArray(state.content) ? state.content : [],
    }
  }
  if (status === "error") {
    const error = isRecord(state.error) ? state.error : { name: "UnknownError", message: String(state.error ?? "") }
    return {
      status: "error",
      input: isRecord(state.input) ? state.input : {},
      content: Array.isArray(state.content) ? state.content : [],
      structured: isRecord(state.structured) ? state.structured : {},
      error,
    }
  }
  const output = typeof state.output === "string" ? state.output : ""
  return {
    status: "completed",
    input: isRecord(state.input) ? state.input : {},
    content: [{ type: "text", text: output }],
    structured: isRecord(state.structured) ? state.structured : {},
  }
}

function userMessage(message: ExportV2Message): V2Message | null {
  const info = message.info
  const parts = message.parts
  const text = parts
    .filter((part) => part.type === "text")
    .map((part) => (typeof part.text === "string" ? part.text : ""))
    .join("\n")
  const files = parts
    .filter((part) => part.type === "file")
    .map((part) => ({
      uri: typeof part.url === "string" ? part.url : "",
      mime: typeof part.mime === "string" ? part.mime : "application/octet-stream",
      ...(typeof part.filename === "string" ? { name: part.filename } : {}),
    }))
  if (!text && files.length === 0) return null
  const time = isRecord(info.time) ? info.time : {}
  return {
    id: info.id,
    type: "user",
    text,
    ...(files.length > 0 ? { files } : {}),
    time: { created: asNumber(time.created, Date.now()) },
  }
}

function assistantMessage(message: ExportV2Message): V2Message | null {
  const info = message.info
  const time = isRecord(info.time) ? info.time : {}
  const created = asNumber(time.created, Date.now())
  const completed = asNumber(time.completed, created)
  const content: Array<Record<string, unknown>> = []
  for (const part of message.parts) {
    if (part.type === "text") {
      if (typeof part.text === "string" && part.text.length > 0) content.push({ type: "text", text: part.text })
      continue
    }
    if (part.type !== "tool") continue
    const rawState = isRecord(part.state) ? part.state : {}
    const stateTime = isRecord(rawState.time) ? rawState.time : {}
    const start = asNumber(stateTime.start, created)
    const end = asNumber(stateTime.end, completed)
    content.push({
      type: "tool",
      id: typeof part.callID === "string" ? part.callID : String(part.id ?? ""),
      name: typeof part.tool === "string" ? part.tool : "tool",
      state: projectToolState(part.state, start, end),
      time: { created: start, completed: end },
    })
  }
  if (content.length === 0) return null
  return {
    id: info.id,
    type: "assistant",
    agent: typeof info.agent === "string" ? info.agent : "orchestrator",
    model: modelRef(info.modelID, info.variant),
    content,
    ...(typeof info.finish === "string" ? { finish: info.finish } : {}),
    ...(typeof info.cost === "number" ? { cost: info.cost } : {}),
    ...(isRecord(info.tokens) ? { tokens: info.tokens } : {}),
    time: { created, ...(completed !== created ? { completed } : {}) },
  }
}

/** 세션 이력을 upstream `SessionMessage.Message[]`로 투영한다. 순서는 저장 순서(오래된 것 먼저). */
export function messagesV2(id: string): V2Message[] | null {
  const data = exportHistoryV2(id)
  if (!data) return null
  const out: V2Message[] = []
  for (const message of data.messages) {
    const role = message.info.role
    const projected = role === "user" ? userMessage(message) : role === "assistant" ? assistantMessage(message) : null
    if (projected) out.push(projected)
  }
  return out
}

export function encodeV2Cursor(
  entry: { id: string; time: number },
  order: "asc" | "desc",
  direction: "previous" | "next",
): string {
  return Buffer.from(
    JSON.stringify({ id: entry.id, time: entry.time, order, direction }),
    "utf8",
  ).toString("base64url")
}

export function decodeV2Cursor(raw: string): V2Cursor | null {
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as unknown
    if (!isRecord(parsed)) return null
    const id = parsed.id
    const time = parsed.time
    const order = parsed.order
    const direction = parsed.direction
    if (typeof id !== "string" || id.length === 0) return null
    if (typeof time !== "number" || !Number.isFinite(time)) return null
    if (order !== "asc" && order !== "desc") return null
    if (direction !== "previous" && direction !== "next") return null
    return { id, time, order, direction }
  } catch {
    return null
  }
}

/** id 기준 커서 페이지네이션. `next`는 커서 뒤, `previous`는 커서 앞쪽을 돌려준다. */
export function paginateByCursor<T extends { id: string }>(
  items: T[],
  cursor: V2Cursor | null,
  limit: number,
): T[] {
  if (!cursor) return items.slice(0, limit)
  const index = items.findIndex((item) => item.id === cursor.id)
  if (index < 0) return items.slice(0, limit)
  if (cursor.direction === "next") return items.slice(index + 1, index + 1 + limit)
  const start = Math.max(0, index - limit)
  return items.slice(start, index)
}
