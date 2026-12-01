export type ThinkingMode = "show" | "hide"

const MODES: readonly ThinkingMode[] = ["show", "hide"] as const

export function isThinkingMode(value: unknown): value is ThinkingMode {
  return typeof value === "string" && (MODES as readonly string[]).includes(value)
}

/** 업스트림과 같은 순서로 순환한다: show → hide → show. */
export function nextThinkingMode(current: ThinkingMode): ThinkingMode {
  const index = MODES.indexOf(current)
  return MODES[(index + 1) % MODES.length] ?? "hide"
}

/**
 * OpenAI Responses API의 추론 요약은 "**제목**\n\n본문" 형태로 온다.
 * 첫 제목 블록을 헤더로 분리하고 나머지를 본문으로 돌려준다.
 */
export function reasoningSummary(text: string): { title: string | null; body: string } {
  const content = text.trim()
  const match = content.match(/^\*\*([^*\n]+)\*\*(?:\r?\n\r?\n|$)/)
  if (!match) return { title: null, body: content }
  return { title: match[1]!.trim(), body: content.slice(match[0].length).trimEnd() }
}
