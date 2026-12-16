// Host bridge only. Inspect the latest batch, never the generated source.
export const reproduceHint = "[croakcode 결함 재현 안내] 기존 검사에서 빠진 증상 하나를 골라 기존 테스트 파일에서 재현하고, 구현 변경 전 실패 원인을 확인하라."

export function passedLauncher(messages: any[]) {
  const i = messages.findLastIndex(m => m.role === "assistant")
  if (i < 0) return false
  return messages[i].tool_calls?.some((c: any) => {
    if (!c.id || c.function?.name !== "shell") return false
    let args
    try { args = JSON.parse(c.function.arguments) } catch { return false }
    if (args?.command !== "python3" || JSON.stringify(args.args) !== '["-m","unittest","-q"]') return false
    return messages.slice(i + 1).some(m => m.role === "tool" && m.tool_call_id === c.id &&
      /^exit=0\n/.test(m.content) && /Ran 1 test in /.test(m.content) && /^OK\s*$/m.test(m.content))
  }) ?? false
}
