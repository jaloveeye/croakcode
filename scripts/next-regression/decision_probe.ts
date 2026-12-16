// The shadow response is never sent to the worker. Keep no arguments or model text.
export function decision(raw: string) {
  const calls = new Map<number,string>()
  let finish = "", input = 0, output = 0
  for (const line of raw.split("\n")) {
    if (!line.startsWith("data:") || line.trim() === "data: [DONE]") continue
    const chunk = JSON.parse(line.slice(5))
    if (chunk.usage) {
      input = chunk.usage.prompt_tokens
      output = chunk.usage.completion_tokens
    }
    const choice = chunk.choices?.[0]
    if (choice?.finish_reason) finish = choice.finish_reason
    for (const part of choice?.delta?.tool_calls ?? []) {
      calls.set(part.index, (calls.get(part.index) ?? "") + (part.function?.name ?? ""))
    }
  }
  if (!finish || !input) throw Error("Incomplete decision trace")
  const tools = [...calls.values()].map(n => ["edit","write","apply_patch","grep","glob","read","shell"].includes(n) ? n : "other")
  return {tools,finish,input,output}
}

export function refocus(body: any) {
  const task = body.messages.find((m:any) => m.role === "user")?.content
  if (typeof task !== "string") throw Error("Expected fixture request")
  return {...body,messages:[...body.messages,{role:"user",content:
    "[과제 재확인] 아래 원래 요구와 지금까지 확인한 코드를 대조해. 근거가 충분한 부분부터 수정하고 변경 후 검증해. 추가 확인이 필요하면 빠진 근거만 찾아.\n"+task}]}
}
