// Write fixture tool replies and drop only the candidate's last repeat instruction.
export function replayResponse(index: number, args?: {filePath:string, offset:number, limit:number}) {
  const delta = args
    ? {tool_calls:[{index:0,id:`call_read_${index}`,type:"function",
      function:{name:"read",arguments:JSON.stringify(args)}}]}
    : {content:"RESULT=FAIL"}
  return "data: " + JSON.stringify({choices:[{index:0,delta,finish_reason:args?"tool_calls":"stop"}]})
    + "\n\ndata: [DONE]\n\n"
}

export function withoutRepeatNotice<T extends {messages: {role:string,content:unknown}[]}>(body: T): T {
  const last = body.messages.at(-1)
  const notice = "[croakcode 반복 탐색 안내] 같은 두 탐색 호출에서 같은 결과가 반복됐다. 확보한 근거로 답하거나, 부족한 정보가 있다면 다른 허용된 방법으로 확인한다."
  if (last?.role !== "user" || typeof last.content !== "string") throw Error("Missing transient instruction")
  const at = last.content.indexOf(notice)
  if (at < 0 || last.content.indexOf(notice, at + notice.length) >= 0) throw Error("Unexpected repeat instruction")
  const before = last.content.slice(0,at)
  const after = last.content.slice(at + notice.length)
  // Trim the separator inserted by the client while preserving other same-request guidance.
  const remaining = (before.trimEnd() && after.trimStart())
    ? before.trimEnd() + "\n\n" + after.trimStart()
    : (before + after).trim()
  const messages = body.messages.slice(0,-1)
  if (remaining) messages.push({...last,content:remaining})
  return {...body,messages}
}
