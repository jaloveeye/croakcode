import { firstAction } from "./first-action"
import { liveGate } from "./live-gate"
import { requestProfile } from "./request-profile"

type Request = { messages: unknown[]; tool_choice?: unknown; tools: unknown[]; [key: string]: unknown }
type Condition = "control" | "hint" | "named" | "both"

const orders: Record<string, Condition[]> = {
  opencode: ["control", "hint", "named", "both"],
  pi: ["hint", "both", "control", "named"],
  next: ["named", "control", "both", "hint"],
}

export async function compareDraftInputs(body: Request, client: string, notice: string, maxTokens: number) {
  const gate = liveGate([], () => {}, maxTokens)
  const order = orders[client]!
  const results = []
  for (const [i, condition] of [...order, ...order.slice().reverse()].entries()) {
    const input = structuredClone(body)
    if (condition === "hint" || condition === "both") input.messages.push({ role: "user", content: notice })
    if (condition === "named" || condition === "both") {
      input.tool_choice = { type: "function", function: { name: "write" } }
    }
    const started = performance.now()
    let status: number | null = null
    let reply
    try {
      const response = await gate.post("/v1/chat/completions", input, { sid: "fixture", rid: "fixture" }, 90000,
        undefined, AbortSignal.timeout(90000))
      status = response.status
      const data = await response.text()
      if (response.ok) reply = firstAction(data, true)
    } catch {
      // Report a transport or parse failure without implying a tool was selected.
    }
    results.push({ condition, repetition: Math.floor(i / order.length) + 1, status,
      ms: Math.round(performance.now() - started), reply })
    console.error("draft comparison", client, condition, status,
      reply?.actions.map(action => action.tool).join(",") ?? "unobserved")
  }
  return { input: requestProfile(body), results }
}
