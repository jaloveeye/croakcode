import { UNRUN_RESULT, type Message } from "./chat"
import { testKey } from "./verification"

// Only render public assistant text and observed tool outcomes. Never include arguments,
// file bodies, raw shell output or reasoning in the progress log.
export function turnProgress() {
  let reads = 0, searches = 0, sinceUpdate = 0
  let announced = false
  return (history: Message[]) => {
    const index = history.findLastIndex(m => m.role === "assistant")
    const assistant = history[index]
    if (!assistant?.tool_calls?.length) return []
    const lines: string[] = []
    const text = assistant.content?.replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, "").trim()
    if (text && !text.includes("<｜DSML｜")) lines.push("(나) " + text)
    const results = new Map(history.slice(index + 1).filter(m => m.role === "tool").map(m => [m.tool_call_id, m]))
    const updates: string[] = []
    let edits = 0, failures = 0
    for (const call of assistant.tool_calls) {
      const result = results.get(call.id)
      if (!result) continue
      const output = result.content ?? ""
      const name = call.function.name
      if (result.unrunReason || output === UNRUN_RESULT || output.startsWith("오류:")) {
        failures++
      } else if (name === "read") {
        reads++
        sinceUpdate++
      } else if (["grep","glob","repo_overview"].includes(name)) {
        searches++
        sinceUpdate++
      } else if (["edit","write","apply_patch"].includes(name)) {
        edits++
      } else if (name === "shell") {
        const exit = /^exit=(-?\d+)(?:\n|$)/.exec(output)?.[1]
        const label = testKey(call) ? "테스트" : "셸 명령"
        updates.push(exit === "0" ? label+" 정상 종료" : exit ? label+" 실패 (종료 코드 "+exit+")" : label+" 종료 코드 미확인")
      }
    }
    if (edits) updates.unshift(`편집 ${edits}건 적용`)
    if (failures) updates.push(`도구 실패 또는 미실행 ${failures}건`)
    if (sinceUpdate && (!announced || sinceUpdate >= 5 || updates.length)) {
      updates.unshift(`지금까지 파일 읽기 ${reads}회 · 검색 및 구조 조회 ${searches}회`)
      announced = true
      sinceUpdate = 0
    }
    if (updates.length) lines.push("(도구) " + updates.join(" · "))
    return lines
  }
}
