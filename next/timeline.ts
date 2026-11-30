import type { Message } from "./chat"

export type TimelineToolCall = {
  name: string
  arguments: string
}

export type TimelineEntry = {
  /** 1부터 시작하는 메시지 순번. limit 으로 잘라도 원래 순번을 유지한다. */
  seq: number
  role: string
  content: string
  toolCalls: TimelineToolCall[]
}

export type Timeline = {
  total: number
  entries: TimelineEntry[]
}

const PREVIEW_CHARS = 120

/** 줄바꿈과 연속 공백을 하나로 접어 표 한 줄에 들어가게 한다. */
export function oneLine(text: string, max = PREVIEW_CHARS): string {
  const normalized = text.replace(/\s+/g, " ").trim()
  if (normalized.length <= max) return normalized
  return `${normalized.slice(0, Math.max(0, max - 1))}…`
}

export function buildTimeline(messages: Message[], limit = 50): Timeline {
  const entries: TimelineEntry[] = messages.map((message, index) => ({
    seq: index + 1,
    role: message.role,
    content: typeof message.content === "string" ? message.content : "",
    toolCalls: (message.tool_calls ?? []).map((call) => ({
      name: call.function.name,
      arguments: call.function.arguments,
    })),
  }))
  const shown = limit <= 0 ? entries : entries.slice(-limit)
  return { total: entries.length, entries: shown }
}

/** 타임라인을 탭 구분 표로 만든다. JSON 조회는 buildTimeline 결과를 그대로 쓴다. */
export function renderTimeline(timeline: Timeline): string {
  const lines = [
    `타임라인: ${timeline.total}개 메시지${timeline.entries.length < timeline.total ? ` (최근 ${timeline.entries.length}개)` : ""}`,
    "SEQ\tROLE\tCONTENT",
  ]
  for (const entry of timeline.entries) {
    const content = oneLine(entry.content)
    const calls =
      entry.toolCalls.length > 0
        ? `[도구 ${entry.toolCalls.length}: ${entry.toolCalls.map((call) => call.name).join(", ")}]`
        : ""
    const preview = [content, calls].filter(Boolean).join(" ") || "(빈 메시지)"
    lines.push(`${entry.seq}\t${entry.role}\t${preview}`)
  }
  return lines.join("\n")
}
