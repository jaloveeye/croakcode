import type { Message } from "./chat"
import { clampOutput } from "./scan"

/** 도구 결과가 이 바이트 수를 넘으면 요청에서 줄인다. */
export const LARGE_TOOL_RESULT_BYTES = 4096

/** 줄인 도구 결과에서 남길 최대 바이트 수. */
const SHORTENED_TOOL_RESULT_BYTES = 2048

/** 줄인 도구 결과에 덧붙이는 고정 표식. */
const SHORTENED_MARKER =
  "\n\n[맥락 한도로 도구 결과의 일부만 표시한다. 필요하면 사용 가능한 도구로 필요한 범위만 확인한다.]"

const CONTEXT_LIMIT_CODE = /\b(?:context_length_exceeded|context_window_exceeded|max_context_length_exceeded)\b/i
const CONTEXT_LIMIT_MESSAGE =
  /\b(?:maximum context length|context (?:length|window) (?:has been )?exceeded|exceeds the model's context window)\b/i

/**
 * HTTP 상태와 상세 문자열로 맥락 한도 초과 오류인지 판별한다.
 * 400/413/422이면서 명시적인 맥락 한도 신호가 있을 때만 참이다.
 */
export function isContextOverflow(status: number, detail: string): boolean {
  if (status !== 400 && status !== 413 && status !== 422) return false
  return CONTEXT_LIMIT_CODE.test(detail) || CONTEXT_LIMIT_MESSAGE.test(detail)
}

/** 도구 결과가 요청에서 줄일 만큼 큰지 판별한다. */
export function isLargeToolResult(message: Message): message is Message & { content: string } {
  return message.role === "tool" && typeof message.content === "string" &&
    Buffer.byteLength(message.content, "utf8") > LARGE_TOOL_RESULT_BYTES
}

/**
 * 큰 도구 결과의 본문을 요청용으로 줄인 메시지 목록을 돌려준다.
 * 원본은 세션 기록에 그대로 남고, 여기서는 파일을 쓰지 않는다.
 */
export function shortenToolResults(messages: Message[]): Message[] {
  return messages.map((message) => {
    if (!isLargeToolResult(message)) return message
    const clamped = clampOutput(message.content, SHORTENED_TOOL_RESULT_BYTES)
    return { ...message, content: clamped.text + SHORTENED_MARKER }
  })
}

const HISTORY_HEADER = "[이전 대화 요약]"
const ORIGINAL = "[과거 요청 발췌 · 이후 정정 우선] "
const EXCERPT_BYTES = 768

// 긴 요청은 앞뒤를 남긴다. 끝에 적은 금지 사항이나 완료 조건도 보존한다.
function excerpt(text: string): string {
  const bytes = Buffer.from(text)
  if (bytes.length <= EXCERPT_BYTES) return text
  const half = EXCERPT_BYTES / 2 - 4
  const start = bytes.subarray(0, half).toString().replace(/\uFFFD$/, "")
  const end = bytes.subarray(-half).toString().replace(/^\uFFFD+/, "")
  return start + " … " + end
}

/** 요약 모델이 놓쳐도 최초 요청과 마지막 정정을 과거 기록으로 전달한다. */
export function historicalRequests(messages: Message[]): string {
  const requests = messages.filter(m => m.role === "user" && m.content?.trim())
  const first = requests[0]?.content
  if (!first) return ""
  const last = requests.at(-1)?.content
  // 재압축할 때 이전 요약이나 표식을 다시 인용하지 않는다.
  const prefix = HISTORY_HEADER + "\n" + ORIGINAL
  const original = first.startsWith(prefix)
    ? first.slice(prefix.length).split("\n", 1)[0]!
    : first.startsWith(HISTORY_HEADER) ? "" : first
  const lines: string[] = []
  if (original) lines.push(ORIGINAL + excerpt(original.replace(/[\r\n]+/g, " ")))
  if (last && last !== first && !last.startsWith(HISTORY_HEADER)) {
    lines.push("[후속 요청 발췌] " + excerpt(last.replace(/[\r\n]+/g, " ")))
  }
  return lines.length ? lines.join("\n") + "\n" : ""
}

export function compactedHistory(requests: string, summary: string): string {
  return HISTORY_HEADER + "\n" + requests + summary.slice(0, 8_000 - requests.length)
}

/** 요청용 맥락 요약 계획. 인덱스는 원본 메시지 배열 기준이다. */
export type ContextSummaryPlan = {
  userIndex: number
  tailIndex: number
  transcript: string
  requests: string
  omittedBytes: number
}

/** 요약 대상이 되는 최소 바이트 수. */
const SUMMARY_MIN_OMITTED_BYTES = 4096

/** 요약 transcript의 최대 바이트 수. */
const SUMMARY_TRANSCRIPT_BYTES = 12000

/** transcript 본문에 쓸 바이트 예산(구분자 여유를 뺀 값). */
const SUMMARY_BODY_BYTES = 11800

/** 생략 메시지가 이 수를 넘으면 앞/뒤만 남긴다. */
const SUMMARY_MAX_ENTRIES = 40

/** 앞에서 남길 생략 메시지 수. */
const SUMMARY_HEAD_ENTRIES = 12

/** 뒤에서 남길 생략 메시지 수. */
const SUMMARY_TAIL_ENTRIES = 28

/** 항목 사이 구분자. */
const SUMMARY_SEPARATOR = "\n---\n"

/** 항목 본문이 잘렸을 때 붙이는 표식. */
const SUMMARY_TRUNCATION_MARKER = "…"

/** 요약 메시지 앞에 붙이는 머리말. */
const SUMMARY_PREFIX = "[이전 작업 요약 — 참고 자료]"

/** 도구 호출이 비어 있지 않은지 판별한다. */
function hasToolCalls(message: Message): boolean {
  return message.role === "assistant" && Array.isArray(message.tool_calls) && message.tool_calls.length > 0
}

/**
 * 생략할 메시지 하나를 transcript 항목 문자열로 바꾼다.
 * 역할과 짧은 식별자/명령은 남기고 본문은 UTF-8 바이트로 자른다.
 */
function mapSummaryEntry(message: Message, quota: number): string {
  const parts: string[] = []
  parts.push(`role=${message.role}`)
  if (message.tool_call_id) parts.push(`tool_call_id=${message.tool_call_id}`)
  if (message.tool_calls && message.tool_calls.length > 0) {
    const calls = message.tool_calls.map((call) => {
      const name = call.function?.name ?? ""
      const args = call.function?.arguments ?? ""
      return `${call.id}:${name}(${args})`
    })
    parts.push(`calls=${calls.join(" | ")}`)
  }
  const heading = parts.join(" ")
  const body = typeof message.content === "string" ? message.content : ""
  const raw = body.length > 0 ? `${heading}\n${body}` : heading
  const clamped = clampOutput(raw, Math.max(1, quota))
  if (clamped.text.length < raw.length) return clamped.text + SUMMARY_TRUNCATION_MARKER
  return clamped.text
}

/**
 * 마지막 사용자 메시지 이후의 마지막 도구 호출 묶음을 보존하고,
 * 그 앞의 대화를 요약 transcript로 압축하는 계획을 만든다.
 * 압축할 내용이 없거나 충분히 크지 않으면 undefined를 돌려준다.
 */
export function planContextSummary(messages: Message[]): ContextSummaryPlan | undefined {
  const userIndex = messages.findLastIndex((message) => message.role === "user")
  if (userIndex < 0) return undefined

  let tailIndex = messages.length
  for (let i = messages.length - 1; i > userIndex; i--) {
    if (hasToolCalls(messages[i])) {
      tailIndex = i
      break
    }
  }

  const omitted: Message[] = []
  for (let i = 0; i < tailIndex; i++) {
    const message = messages[i]
    if (message.role === "system") continue
    if (i === userIndex) continue
    omitted.push(message)
  }
  if (omitted.length === 0) return undefined

  const omittedBytes = omitted.reduce((bytes, message) => {
    return bytes + Buffer.byteLength(message.content ?? "") +
      Buffer.byteLength(message.tool_calls ? JSON.stringify(message.tool_calls) : "")
  }, 0)
  if (omittedBytes < SUMMARY_MIN_OMITTED_BYTES) return undefined

  let included: Message[]
  let notice = ""
  if (omitted.length > SUMMARY_MAX_ENTRIES) {
    const head = omitted.slice(0, SUMMARY_HEAD_ENTRIES)
    const tail = omitted.slice(omitted.length - SUMMARY_TAIL_ENTRIES)
    const skipped = omitted.length - head.length - tail.length
    included = [...head, ...tail]
    notice = `[생략된 메시지 ${skipped}개는 요약에서 제외했다.]`
  } else {
    included = omitted
  }

  const separatorBytes = Buffer.byteLength(SUMMARY_SEPARATOR, "utf8")
  const noticeBytes = notice.length > 0 ? Buffer.byteLength(notice + SUMMARY_SEPARATOR, "utf8") : 0
  const available = Math.max(1, SUMMARY_BODY_BYTES - noticeBytes)
  const perEntry = Math.max(1, Math.floor((available - separatorBytes * (included.length - 1)) / included.length))

  const entries = included.map((message) => mapSummaryEntry(message, perEntry))
  const pieces: string[] = []
  if (notice.length > 0) pieces.push(notice)
  pieces.push(...entries)
  let transcript = pieces.join(SUMMARY_SEPARATOR)

  if (Buffer.byteLength(transcript, "utf8") > SUMMARY_TRANSCRIPT_BYTES) {
    const clamped = clampOutput(transcript, SUMMARY_TRANSCRIPT_BYTES)
    transcript = clamped.text
  }

  return { userIndex, tailIndex, transcript, requests: historicalRequests(omitted), omittedBytes }
}

/**
 * 요약 계획을 적용해 새 메시지 배열을 만든다.
 * 시스템 메시지, 최신 사용자 메시지, tailIndex 이후 메시지는 원본 객체를 그대로 둔다.
 */
export function applyContextSummary(
  messages: Message[],
  plan: ContextSummaryPlan,
  content: string,
): Message[] {
  const result: Message[] = []
  for (let i = 0; i < plan.tailIndex; i++) {
    const message = messages[i]
    if (i === plan.userIndex) {
      result.push({ role: "user", content: `${SUMMARY_PREFIX}\n${content}` }, message)
      continue
    }
    if (message.role === "system") result.push(message)
  }
  for (let i = plan.tailIndex; i < messages.length; i++) {
    result.push(messages[i])
  }
  return result
}
