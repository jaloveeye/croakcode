import { createHash, randomUUID } from "node:crypto"
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { chatTurn, type Message } from "./chat"
import type { Gate } from "./gate"
import { dataDir, ensurePrivateDir } from "./paths"

export const MAX_CROAK_TARGETS = 16
export const MAX_CROAK_RECORDS = 20
/** 개별 세션이 답변을 만들 수 있는 시간. */
export const CROAK_TIMEOUT_MS = 60_000
/** 요청자가 응답을 기다리는 시간. 세션 쪽 시간 초과보다 조금 길게 둔다. */
export const CROAK_REPLY_TIMEOUT_MS = CROAK_TIMEOUT_MS + 15_000
export const MAX_CROAK_QUESTION_CHARS = 32_000
export const CROAK_ANSWER_INSTRUCTION =
  "\n\n[크로크] 다른 croak 세션이 보낸 질문에 현재 세션의 맥락을 참고해 간결히 답한다. 도구를 사용할 수 없다. 확실하지 않으면 모른다고 답한다."

export type CroakTargetState = "pending" | "done" | "error" | "cancelled"

export type CroakTarget = {
  id: string
  name: string
  state: CroakTargetState
  text?: string
  /** 재시도로 다시 보낸 횟수. */
  attempts?: number
}

export type CroakRequest = {
  id: string
  question: string
  targets: Map<string, CroakTarget>
  cancelled: boolean
  createdAt: number
}

type StoredTarget = Omit<CroakTarget, "state"> & { state?: unknown }
type StoredRequest = {
  id?: unknown
  question?: unknown
  cancelled?: unknown
  createdAt?: unknown
  targets?: unknown
}

export function croakLabel(id: string): string {
  return id.startsWith("crk_") ? id.slice(4, 12) : id.slice(0, 8)
}

export function croakPending(request: CroakRequest): number {
  return [...request.targets.values()].filter((target) => target.state === "pending").length
}

/** 지난 실행에서 응답을 받지 못한 대기 항목을 오류로 굳힌다. */
function recoverTarget(target: StoredTarget): CroakTarget | null {
  if (!target || typeof target.id !== "string" || !target.id) return null
  const name = typeof target.name === "string" && target.name ? target.name : target.id
  const attempts = Number.isSafeInteger(target.attempts) && (target.attempts as number) > 0 ? (target.attempts as number) : undefined
  const state: CroakTargetState =
    target.state === "done" || target.state === "error" || target.state === "cancelled" ? target.state : "pending"
  const text = typeof target.text === "string" ? target.text : undefined
  if (state === "pending") {
    return { id: target.id, name, state: "error", text: "이전 실행에서 응답을 받지 못했다", ...(attempts ? { attempts } : {}) }
  }
  return { id: target.id, name, state, ...(text ? { text } : {}), ...(attempts ? { attempts } : {}) }
}

function recoverRequest(raw: StoredRequest): CroakRequest | null {
  if (!raw || typeof raw.id !== "string" || !raw.id.startsWith("crk_")) return null
  if (typeof raw.question !== "string" || !raw.question) return null
  const targets = new Map<string, CroakTarget>()
  if (raw.targets && typeof raw.targets === "object" && !Array.isArray(raw.targets)) {
    for (const value of Object.values(raw.targets as Record<string, StoredTarget>)) {
      const target = recoverTarget(value)
      if (target) targets.set(target.id, target)
    }
  }
  return {
    id: raw.id,
    question: raw.question,
    targets,
    cancelled: raw.cancelled === true,
    createdAt: Number.isSafeInteger(raw.createdAt) ? (raw.createdAt as number) : Date.now(),
  }
}

/** 세션 이름별 croak 요청 파일. 이름 길이·경로 문자에 영향받지 않도록 해시를 쓴다. */
export function croakFile(name: string): string {
  const key = createHash("sha256").update(name).digest("hex").slice(0, 32)
  return join(dataDir(), "croak", `${key}.json`)
}

export function loadCroak(name: string): CroakRequest[] {
  const file = croakFile(name)
  if (!existsSync(file)) return []
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as { requests?: unknown }
    if (!Array.isArray(raw.requests)) return []
    return raw.requests
      .map((entry) => recoverRequest(entry as StoredRequest))
      .filter((request): request is CroakRequest => request !== null)
      .slice(-MAX_CROAK_RECORDS)
  } catch {
    return []
  }
}

export function saveCroak(name: string, requests: Map<string, CroakRequest>): void {
  const file = croakFile(name)
  if (requests.size === 0) {
    try {
      unlinkSync(file)
    } catch {
      // 이미 없으면 무시한다
    }
    return
  }
  ensurePrivateDir(join(dataDir(), "croak"))
  const data = {
    version: 1,
    requests: [...requests.values()].map((request) => ({
      id: request.id,
      question: request.question,
      cancelled: request.cancelled,
      createdAt: request.createdAt,
      targets: Object.fromEntries(request.targets),
    })),
  }
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 })
  renameSync(tmp, file)
}

export function moveCroak(from: string, to: string): void {
  if (from === to) return
  const requests = loadCroak(from)
  const target = new Map(requests.map((request) => [request.id, request]))
  saveCroak(to, target)
  try {
    unlinkSync(croakFile(from))
  } catch {
    // 이미 없으면 무시한다
  }
}

/** 대화 이력만으로 croak 답변을 만든다. 도구를 쓰지 않고 최근 텍스트 턴만 맥락으로 삼는다. */
export async function answerCroakQuestion(options: {
  gate: Gate
  sessionID: string
  system: string
  history: Message[]
  question: string
  fromName: string
  model: string
  signal?: AbortSignal
}): Promise<string> {
  const question =
    options.question.length > MAX_CROAK_QUESTION_CHARS
      ? `${options.question.slice(0, MAX_CROAK_QUESTION_CHARS)}\n...(질문이 길어 잘렸다)`
      : options.question
  const user: Message = {
    role: "user",
    content: `[croak] ${options.fromName} 세션의 질문에 답한다.\n\n${question}`,
  }
  // 도구 호출 턴은 빈 도구 목록과 맞지 않으므로 텍스트 대화만 맥락으로 쓴다.
  const conversation = options.history
    .filter(
      (entry) =>
        entry.role !== "system" &&
        entry.role !== "tool" &&
        !(entry.role === "assistant" && entry.tool_calls && entry.tool_calls.length > 0),
    )
    .slice(-30)
  const result = await chatTurn(
    options.gate,
    { sid: options.sessionID, rid: `croak_${randomUUID()}` },
    [{ role: "system", content: options.system }, ...conversation, user],
    [],
    async () => "",
    2,
    options.model,
    undefined,
    undefined,
    undefined,
    options.signal,
  )
  return result.text.trim() || "(빈 답변)"
}
