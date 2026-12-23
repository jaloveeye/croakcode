// Collect only positions, sizes and categories from the isolated rule fixture.
export function readProfile(payload: any) {
  const { messages, tools } = payload
  const description = tools?.find((t:any) => t.function.name === "read")?.function.description ?? ""
  const last = messages.findLastIndex((m:any) => m.role === "assistant")
  const calls = messages[last]?.tool_calls ?? []
  const steps = calls.map((c:any) => {
    const result = messages.slice(last+1).find((m:any) => m.role === "tool" && m.tool_call_id === c.id)
    const text = typeof result?.content === "string" ? result.content : ""
    let args
    try { args = JSON.parse(c.function.arguments) } catch { return {kind:"invalid"} }
    const name = c.function.name
    const kind = ["read","grep","glob","edit","write","apply_patch","shell","bash"].includes(name) ? name : "other"
    const size = Buffer.byteLength(text)
    if (kind === "bash" || kind === "shell") {
      const cmd = kind === "bash" ? args.command : [args.command,...(args.args ?? [])].join(" ")
      const category = cmd === "python3 -m unittest -q" ? "test" :
        /^(ls|pwd)(\s|$)/.test(cmd) && !/[|;&`$]/.test(cmd) ? "list" : "other"
      return {kind,size,category}
    }
    if (kind === "grep") {
      let tui = false, hits = 0, rule = false
      const tuiLines: number[] = []
      for (const line of text.split("\n")) {
        if (/^\S/.test(line) && !/^Line \d+: /.test(line)) tui = /(?:^|\/)tui\.ts:?$/.test(line)
        const match = /^(?:([^:]+):| *(?:Line ))(\d+): /.exec(line)
        if (!match) continue
        hits++
        if ((match[1] ? /(?:^|\/)tui\.ts$/.test(match[1]) : tui)) {
          tuiLines.push(+match[2])
          if (+match[2] === 3886) rule = true
        }
      }
      return {kind,size,hits,rule,tuiLines}
    }
    if (kind !== "read") return {kind,size}
    const path = String(args.filePath ?? args.file_path ?? "").replace(/^(?:\.\/|\/tmp\/tmpalfaabcd\/next-1\/project\/)/,"")
    const file = ["tui.ts","tui.test.ts","test_screen.py"].includes(path) ? path : "other"
    const lines = [...text.matchAll(/^(\d+): /gm)].map(m=>Number(m[1]))
    const valid = lines.length && lines.every((n,i)=>n === lines[0]+i) && lines[0] === (args.offset ?? 1)
    return {kind,size,file,limit:Number.isSafeInteger(args.limit)?args.limit:null,
      start:valid?lines[0]:null,end:valid?lines.at(-1):null}
  })
  return {steps, avoidTiny:/avoid tiny repeated slices/i.test(description)}
}
