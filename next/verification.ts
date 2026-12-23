import type { Call, Message } from "./chat"

// 실제 도구 인자만 분류한다. 사용자 본문에 인용된 명령은 실행 요청으로 간주하지 않는다.
export function testKey(call: Call): string | undefined {
  if (call.function.name !== "shell") return
  try {
    const { command, args = [] } = JSON.parse(call.function.arguments)
    if (typeof command !== "string" || !Array.isArray(args) || !args.every(a => typeof a === "string")) return
    const [first, second] = args
    if (/^(pytest|py.test)$/.test(command)
      || (/^python(3(\.\d+)?)?$/.test(command) && first === "-m" && /^(pytest|unittest)$/.test(second))
      || (/^(bun|npm|pnpm|yarn)$/.test(command) && /^test(:\S+)?$/.test(first === "run" ? second : first))
      || (/^(cargo|go|gradle|\.\/gradlew)$/.test(command) && first === "test")
      || (command === "node" && first === "--test")) return JSON.stringify([command, ...args])
  } catch {
    // 인자를 해석할 수 없는 호출은 근거에서 제외한다.
  }
}

export function verificationScope(turn: Message[], unrun: string) {
  let edits = 0
  const tests = new Map<string, { edit: number; status: "zero" | "failed" | "unknown" }>()
  let calls = new Map<string, Call>()
  for (const message of turn) {
    if (message.role === "assistant") calls = new Map(message.tool_calls?.map(c => [c.id, c]))
    if (message.role !== "tool" || !message.tool_call_id) continue
    const call = calls.get(message.tool_call_id)
    if (!call) continue
    const content = message.content ?? ""
    if (["edit", "write", "apply_patch"].includes(call.function.name)
      && content !== unrun && !content.startsWith("오류:")) edits++
    const key = testKey(call)
    if (!key) continue
    const exit = /^exit=(-?\d+)(?:\n|$)/.exec(content)?.[1]
    tests.set(key, { edit: edits, status: exit === "0" ? "zero" : exit ? "failed" : "unknown" })
  }
  if (!edits) return
  const counts = { zero: 0, failed: 0, unknown: 0, stale: 0 }
  for (const test of tests.values()) counts[test.edit === edits ? test.status : "stale"]++
  return counts
}

export function verificationNote(counts: ReturnType<typeof verificationScope>) {
  if (!counts) return ""
  const gaps = [
    counts.failed && `실패 ${counts.failed}건`,
    counts.unknown && `종료 코드 미확인 ${counts.unknown}건`,
    counts.stale && `마지막 편집 전 결과만 있음 ${counts.stale}건`,
  ].filter(Boolean)
  return gaps.length ? `[croakcode 검증] 이번 턴의 테스트 명령 중 ${gaps.join(", ")}.` : ""
}

// A test exit code covers only the observed command, never the entire user request.
export function runEvidence(counts?: NonNullable<ReturnType<typeof verificationScope>>) {
  const { zero, failed, unknown, stale } = counts ?? { zero: 0, failed: 0, unknown: 0, stale: 0 }
  const status = failed ? "failed" : unknown ? "unknown" : stale ? "stale" : zero ? "passed" : "unverified"
  return { verification: { status, zero, failed, unknown, stale }, requirements: "unassessed" } as const
}
