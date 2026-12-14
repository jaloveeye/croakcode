// Only synthetic parser trials. Neither prompts, arbitrary tool arguments nor headers leave this function.
import { createHash } from "node:crypto"

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16)
const names = new Set(["read", "edit", "write", "apply_patch", "glob", "grep", "shell", "bash",
  "ListAgents", "SendMessage", "repo_overview", "lsp", "list", "task", "todowrite", "skill", "question", "webfetch", "websearch", "codesearch", "invalid"])
const label = (name: string) => names.has(name) ? name : "other"
type Fn = { name: string; arguments?: string; description?: string }
type Message = { role: string; content?: unknown; tool_calls?: { function: Fn }[] }

function action(fn: Fn) {
  let args
  try { args = JSON.parse(fn.arguments ?? "{}") } catch { return { tool: label(fn.name), malformed: true } }
  const path = String(args?.filePath ?? args?.path ?? "").split("/").pop()
  const file = ["judge.py", "summarize.py", "test_results.py", "run.py"].find(f => f === path)
  const text = String(args?.newString ?? args?.content ?? args?.patchText ?? "")
  return { tool: label(fn.name), file, key: hash(fn.arguments ?? ""),
    ...(fn.name === "grep" && args && typeof args === "object" ? { patternKey: hash(args.pattern ?? null), argsKey: hash(Object.entries(args).sort(([a],[b]) => a.localeCompare(b))) } : {}),
    ...(text ? { caller: text.includes("evaluate_checkout"), count: text.includes("test_count"),
      failure: text.includes("FAILED"), assertion: /assert/i.test(text) } : {}) }
}

export function requestProfile(body: Record<string, unknown>) {
  const messages = body.messages as Message[]
  const tools = (body.tools ?? []) as { function: Fn }[]
  const last = messages.findLast(m => m.role === "assistant")
  const task = messages.find(m => m.role === "user")?.content
  const system = messages.filter(m => m.role === "system").map(m => m.content)
  const settings = Object.fromEntries(["temperature", "top_p", "top_k", "seed", "max_tokens", "presence_penalty",
    "frequency_penalty", "parallel_tool_calls", "stream"].filter(k => ["number", "boolean"].includes(typeof body[k])).map(k => [k, body[k]]))
  return {
    history: hash(messages),
    settings, options: hash(Object.fromEntries(Object.entries(body).filter(([k]) => !["messages", "tools"].includes(k)).sort())),
    system: hash(system), systemBytes: Buffer.byteLength(JSON.stringify(system)), task: hash(task ?? null),
    tools: tools.map(t => label(t.function.name)), schema: hash(tools),
    roles: messages.map(m => m.role === "system" ? "s" : m.role === "user" ? "u" : m.role === "assistant" ? "a" : m.role === "tool" ? "t" : "?").join(""),
    actions: last?.tool_calls?.map(c => action(c.function)) ?? [],
    results: messages.slice(last ? messages.lastIndexOf(last) + 1 : 0).filter(m => m.role === "tool")
      .map(m => ({ bytes: Buffer.byteLength(JSON.stringify(m.content ?? "")), key: hash(m.content ?? ""),
        ...(typeof m.content === "string" && m.content.startsWith("exit=") ? {
          stablePathKey: hash(m.content.replaceAll(/\/tmp\/tmp[\w-]{8}(?=\/next-1\/project\/)/g, "TMP")),
        } : {}) })),
  }
}
