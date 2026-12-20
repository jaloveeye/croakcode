import { createHash } from "node:crypto"
import { requestProfile } from "./request-profile"

export type Payload = {
  messages: { role: string; content: string; tool_calls?: { function: { name: string } }[] }[]
  tools: { function: { name: string } }[]
  stream: boolean
}

const suffix = "\n\n변경이나 산출물을 요청받으면 구현에 필요한 근거부터 확인하고, 구현과 핵심 검증을 일찍 시작한다. 독립적인 조회는 한 라운드에 묶고, 이미 확인한 자료나 같은 조건에서 실패한 조회는 반복하지 않는다."

export function variants(body: Payload) {
  const [system, user] = body.messages
  if (!body.stream || body.messages.length !== 2 || system?.role !== "system" || user?.role !== "user"
    || !system.content.endsWith(suffix) || body.tools.filter(t => t.function.name === "repo_overview").length !== 1)
    throw new Error("Expected a Next parser opening request with the default turn guidance")
  const tools = body.tools.filter(t => t.function.name !== "repo_overview")
  const messages = [{ ...system, content: system.content.slice(0, -suffix.length) }, user]
  return [body, { ...body, tools }, { ...body, messages }, { ...body, messages, tools }]
}

// Each condition occupies each position once. No response is ever passed to a tool executor.
export const order = [0,1,3,2, 1,2,0,3, 2,3,1,0, 3,0,2,1]

export function firstAction(data: string, inspectHtmlWrites = false) {
  const calls = new Map<number, { function: { name: string; arguments: string } }>()
  let finish, usage
  let content = ""
  for (const line of data.split(/\r?\n/)) {
    if (!line.startsWith("data:") || line.slice(5).trim() === "[DONE]") continue
    const chunk = JSON.parse(line.slice(5))
    usage = chunk.usage ?? usage
    const choice = chunk.choices?.[0]
    finish = choice?.finish_reason ?? finish
    content += choice?.delta?.content ?? ""
    for (const part of choice?.delta?.tool_calls ?? []) {
      if (!Number.isInteger(part.index)) throw new Error("Missing tool index")
      const call = calls.get(part.index) ?? { function: { name: "", arguments: "" } }
      call.function.name += part.function?.name ?? ""
      call.function.arguments += part.function?.arguments ?? ""
      calls.set(part.index, call)
    }
  }
  if (!["stop", "length", "tool_calls"].includes(finish) || !Number.isInteger(usage?.prompt_tokens)
      || !Number.isInteger(usage?.completion_tokens)) throw new Error("Incomplete first response")
  const tool_calls = Array.from(calls).sort(([a],[b]) => a-b).map(([,v]) => v)
  const { actions } = requestProfile({ messages: [{ role: "assistant", tool_calls }] })
  const htmlWrites = inspectHtmlWrites ? tool_calls.filter(({ function: call }) => {
    if (call.name !== "write") return false
    try {
      const args = JSON.parse(call.arguments)
      const path = args.filePath ?? args.path ?? args.file_path
      return typeof path === "string" && /\.html?$/i.test(path) &&
        typeof args.content === "string" && !!args.content.trim()
    } catch { return false }
  }).length : undefined
  return { finish, input: usage.prompt_tokens, output: usage.completion_tokens, actions, htmlWrites,
    responseHash: createHash("sha256").update(JSON.stringify([content, tool_calls])).digest("hex").slice(0,16) }
}
