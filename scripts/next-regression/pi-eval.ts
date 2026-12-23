import { createHash } from "node:crypto"
import { lstatSync, readFileSync } from "node:fs"
import { join } from "node:path"

const testCommand = "python3 -m unittest -q"
const files = ["prices.py", "test_prices.py"]

function fixtureState(cwd: string) {
  return Object.fromEntries(files.map(name => {
    try {
      const path = join(cwd, name)
      if (lstatSync(path).isFile()) return [name, createHash("sha256").update(readFileSync(path)).digest("hex")]
    } catch {}
    return [name, null]
  }))
}

export default function (pi: any) {
  const before = new Map<string, ReturnType<typeof fixtureState>>()
  pi.on("tool_call", (event: any, { cwd }: { cwd: string }) => {
    if (event.toolName !== "bash") return
    if (event.input.command !== testCommand) return { block: true, reason: "Only " + testCommand + " is allowed in this fixture." }
    before.set(event.toolCallId, fixtureState(cwd))
  })
  pi.on("tool_result", (event: any, { cwd }: { cwd: string }) => {
    const start = before.get(event.toolCallId)
    if (!start) return
    before.delete(event.toolCallId)
    return { details: { ...event.details, testState: { before: start, after: fixtureState(cwd) } } }
  })
}
