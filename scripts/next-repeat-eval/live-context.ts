// Bound the test gate, not the model. Both summary and final answer use live inference.
import { chatTurn, type Message } from "../../next/chat"
import { liveGate } from "./live-gate"
import { selected, model } from "./live-model"

const old = "release-" + crypto.randomUUID().slice(0, 8)
const recent = "build-" + crypto.randomUUID().slice(0, 8)
const history: Message[] = [{ role: "user", content: "Required release ID: " + old + ". Preserve this exact ID for handoff." }]
for (let i = 0; i < 30; i++) {
  history.push({ role: "assistant", content: "Checked file " + i + ". " + "No pending changes. ".repeat(50) })
  history.push({ role: "user", content: "Continue checking the next file." })
}
history.push(
  { role: "assistant", content: "Checks complete." },
  { role: "user", content: "Return the required release ID and latest build ID, separated by a single space. No other text." },
  { role: "assistant", content: "", tool_calls: [{ id: "call_status", type: "function", function: { name: "read", arguments: '{"filePath":"status"}' } }] },
  { role: "tool", tool_call_id: "call_status", content: "Latest build: " + recent + "\n" + "diagnostic line\n".repeat(600) },
)
const original = JSON.stringify(history)
const stages: string[] = []
let requests = 0
let summaryRetained = false
const gate = liveGate([], messages => {
  requests++
  summaryRetained ||= messages.some(m => typeof m.content === "string" && m.content.startsWith("[이전 작업 요약") && m.content.includes(old))
})
const post = gate.post
gate.post = async (...args) => {
  if (Buffer.byteLength(JSON.stringify(args[1])) > 18000)
    return Response.json({ error: { code: "context_length_exceeded" } }, { status: 400 })
  return post(...args)
}
const turn = await chatTurn(gate, { sid: crypto.randomUUID(), rid: crypto.randomUUID() }, history, [],
  async () => { throw new Error("Replayed a completed tool") }, 4, model, undefined, undefined, undefined,
  AbortSignal.timeout(90000), undefined, undefined, undefined, {
    allowContextSummary: true,
    onTrace(event) {
      if (event.type === "model_error") stages.push(event.reason)
      if (event.type === "context_summary") stages.push(event.outcome)
    },
  })
const preserved = JSON.stringify(turn.messages.slice(0, history.length)) === original
const matched = turn.text.trim() === old + " " + recent
console.log({ selected, requests, stages, preserved, summaryRetained, matched })
if (!preserved || !matched || !summaryRetained || !stages.includes("context_overflow_retry") ||
    !stages.includes("context_summary_retry") || turn.outcome !== "completed") process.exitCode = 1
