import type { Message } from "./chat"

/** 첫 요청에서 항상 남기는 핵심 도구 이름. */
const CORE_TOOL_NAMES = new Set([
  "read",
  "glob",
  "grep",
  "repo_overview",
  "write",
  "edit",
  "apply_patch",
  "shell",
])

/** 정의에서 도구 이름을 안전하게 꺼낸다. 표준은 object.function.name 문자열이다. */
function definitionName(definition: unknown): string | undefined {
  if (typeof definition !== "object" || definition === null) return undefined
  const fn = (definition as { function?: unknown }).function
  if (typeof fn !== "object" || fn === null) return undefined
  const name = (fn as { name?: unknown }).name
  return typeof name === "string" ? name : undefined
}

/** 메시지의 assistant tool_calls에서 호출된 도구 이름을 모은다. */
function calledToolNames(messages: Message[]): Set<string> {
  const names = new Set<string>()
  for (const message of messages) {
    if (message.role !== "assistant") continue
    const calls = message.tool_calls
    if (!Array.isArray(calls)) continue
    for (const call of calls) {
      if (typeof call !== "object" || call === null) continue
      const fn = (call as { function?: unknown }).function
      if (typeof fn !== "object" || fn === null) continue
      const name = (fn as { name?: unknown }).name
      if (typeof name === "string") names.add(name)
    }
  }
  return names
}

/**
 * 첫 요청에 보낼 도구 정의를 고른다.
 * 핵심 도구와 이전 대화에서 호출된 도구만 남기고 나머지는 다음 라운드로 미룬다.
 * repo_overview가 없거나 미룰 정의가 없으면 원본 배열을 그대로 돌려준다.
 */
export function deferToolDefinitions(
  tools: unknown[],
  messages: Message[],
): { tools: unknown[]; deferredCount: number } {
  const names = tools.map(definitionName)
  if (!names.includes("repo_overview")) {
    return { tools, deferredCount: 0 }
  }

  const called = calledToolNames(messages)
  const kept: unknown[] = []
  let deferredCount = 0
  for (let i = 0; i < tools.length; i++) {
    const name = names[i]
    if (name !== undefined && (CORE_TOOL_NAMES.has(name) || called.has(name))) {
      kept.push(tools[i])
    } else {
      deferredCount++
    }
  }

  if (deferredCount === 0) {
    return { tools, deferredCount: 0 }
  }
  return { tools: kept, deferredCount }
}
