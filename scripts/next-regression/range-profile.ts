// Only record known repository paths and counts. Never persist source or query text.
export function rangeProfile(payload: any, files: string[]) {
  const messages = payload.messages
  const last = messages.findLast((m: any) => m.role === "assistant")
  if (!last?.tool_calls) return []
  const results = messages.slice(messages.lastIndexOf(last) + 1).filter((m: any) => m.role === "tool")
  return last.tool_calls.map((call: any) => {
    const tool = call.function.name
    const result = results.find((r: any) => r.tool_call_id === call.id)
    const text = typeof result?.content === "string" ? result.content : ""
    let args
    try { args = JSON.parse(call.function.arguments) } catch { return { kind: "malformed" } }
    const path = String(args?.filePath || "").replace(/^(?:\.\/|\/tmp\/tmpalfaabcd\/next-1\/project\/)/, "")
    const file = files.includes(path) ? path : null
    const kind = ["read","grep","shell","edit","write","apply_patch"].includes(tool) ? tool : "other"
    if (!text) return { kind, file, status: "missing" }
    if (text.startsWith("오류:")) return { kind, file, status: text.includes("ripgrep(rg)") ? "no_rg" : "error" }
    if (kind === "grep") {
      const matches = [...text.matchAll(/^([^:\n]+):(\d+): /gm)]
      const locations = matches.flatMap(m => {
        const name = m[1].replace(/^(?:\.\/|\/tmp\/tmpalfaabcd\/next-1\/project\/)/, "")
        return files.includes(name) ? [[name, Number(m[2])]] : []
      })
      return { kind, locations, hits: matches.length, tui: matches.filter(m => m[1] === "tui.ts").map(m => Number(m[2])),
        status: matches.length ? "hits" : text.startsWith("일치 항목이 없다") ? "empty" : "unknown" }
    }
    if (kind !== "read") return { kind, file }
    const header = /^\[(\d+)-(\d+)(?:\/\d+)?\]\n/.exec(text)
    if (header) {
      const start = Number(header[1]), end = Number(header[2])
      const lines = text.split("\n").slice(1, end-start+2)
      if (lines.length === end-start+1 && lines.every((line: string,i: number) => line.startsWith((start+i)+": ")))
        return { kind, file, start, end, status: "range" }
    }
    if (args?.offset == null && args?.limit == null && !header && !/^(변경 없음:|파일 끝:)/.test(text))
      return { kind, file, start: 1, end: text.replace(/\n$/, "").split("\n").length, status: "whole" }
    return { kind, file, status: "unknown" }
  })
}
