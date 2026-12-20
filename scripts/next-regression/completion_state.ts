export type State = { digest: string; changed: string[] }
type Outcome = "passed" | "failed" | "unknown"
export type Receipt = { request: number; digest: string | null; outcome: Outcome }
type Message = { role: string; content?: string; tool_calls?: Call[]; tool_call_id?: string }
type Call = { id: string; function: { name: string; arguments: string } }

function designated(call: Call) {
  if (call.function.name !== "shell") return false
  try {
    const { command, args } = JSON.parse(call.function.arguments)
    return command === "python3" && JSON.stringify(args) === '["-m","unittest","-q"]'
  } catch {
    return false
  }
}

function testOutcome(text: string | undefined): Outcome {
  const exit = /^exit=(-?\d+)(?:\n|$)/.exec(text ?? "")?.[1]
  if (!exit) return "unknown"
  if (exit !== "0") return "failed"
  const lines = (text ?? "").split("\n").map(line => line.trim()).filter(Boolean)
  const index = lines.findLastIndex(line => /^Ran [1-9]\d* tests?(?: in [0-9.]+s)?$/.test(line))
  return index >= 0 && lines[index+1] === "OK" ? "passed" : "unknown"
}

export function receipt(request: number, grants: State[], current: State | null, messages: Message[]): Receipt {
  const last = messages.findLastIndex(m => m.role === "assistant")
  const batch = messages[last]?.tool_calls ?? []
  // A co-issued mutation or multiple test calls leave the execution order unconfirmed.
  if (grants.length !== 1 || !current || batch.length !== 1 || !designated(batch[0]!))
    return {request,digest:null,outcome:"unknown"}
  const permit = grants[0]!
  if (permit.digest !== current.digest) return {request,digest:null,outcome:"unknown"}
  const result = messages.slice(last+1).find(m => m.role === "tool" && m.tool_call_id === batch[0]!.id)
  return {request,digest:current.digest,outcome:testOutcome(result?.content)}
}

export function verification(latest: Receipt | undefined, current: State | null) {
  if (!latest) return "unverified"
  if (!latest.digest || !current) return "unknown"
  return latest.digest === current.digest ? latest.outcome : "stale"
}

export function evidenceNote(current: State, status: ReturnType<typeof verification>) {
  const descriptions = {
    passed: "현재 상태에서 지정 공개 테스트가 통과했다.",
    failed: "현재 상태에서 지정 공개 테스트가 실패했다.",
    unknown: "현재 상태에서 지정 공개 테스트의 결과가 확인되지 않았다.",
    stale: "지정 공개 테스트 이후 파일 상태가 바뀌었다.",
    unverified: "지정 공개 테스트 실행을 확인하지 못했다.",
  }
  return "[croakcode 검증 근거 안내] 변경 파일: " + current.changed.join(", ") + ". " +
    descriptions[status] + " 이 검사는 공개 테스트 범위의 증거다. 사용자 요구별로 확인한 것과 남은 것을 구분해서 작업을 이어가거나 보고한다."
}
