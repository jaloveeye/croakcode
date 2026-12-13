// Opt-in live inference smoke test. Only the permit is simulated.
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { chatTurn } from "../../next/chat"
import { authorizeTool } from "../../next/gate"
import { editFileBounded, readFileBounded } from "../../next/fsafe"

import { liveGate } from "./live-gate"
import { model, selected } from "./live-model"
import { runShellArgv } from "../../next/shell"
import fixture from "./repair.json"

const repair = Bun.argv.includes("--repair")

const filePath = repair ? "settings.txt" : "sample.txt"
const actions: string[] = []
const testArgs = ["-B", "-I", "test_config.py"]
const value = randomUUID()
const ids = { sid: randomUUID(), rid: randomUUID() }
const claimed = new Set<string>()
let requests = 0
let reads = 0
let sentResult = false
const gate = liveGate(repair ? ["read", "edit", "shell"] : ["read"], messages => {
  requests++
  if (messages.some(m => m.role === "tool" && m.content === value)) sentResult = true
})

const cwd = process.cwd()
const dir = mkdtempSync(join(tmpdir(), "croak-live-"))
writeFileSync(join(dir, filePath), repair ? fixture.initial : value, { mode: 0o600 })
if (repair) writeFileSync(join(dir, "test_config.py"), fixture.test)
try {
  process.chdir(dir)
  const started = Date.now()
  const tool = (name: string, description: string, properties: Record<string, unknown>) => ({
    type: "function", function: { name, description,
      parameters: { type: "object", properties, required: Object.keys(properties), additionalProperties: false } },
  })
  const path = { type: "string", enum: [filePath] }
  const tools = [tool("read", "Read the fixture file", { filePath: path })]
  if (repair) tools.push(
    tool("edit", "Replace one exact substring", { filePath: path, oldString: { type: "string" }, newString: { type: "string" } }),
    tool("shell", "Run python3 -B -I test_config.py", {
      command: { type: "string", enum: ["python3"] }, args: { type: "array", items: { type: "string" }, enum: [testArgs] },
    }),
  )
  const result = await chatTurn(gate, ids, [
    { role: "user", content: repair ? fixture.prompt : "Use read to open sample.txt. Reply with only the exact UUID in that file." },
  ], tools, async call => {
    const args = JSON.parse(call.function.arguments)
    const name = call.function.name
    const claim = (nonce: string) => {
      if (claimed.has(nonce)) return false
      claimed.add(nonce)
      return true
    }
    const identity = { ...ids, pid: call.id }
    if (name === "shell" && repair && args.command === "python3" && JSON.stringify(args.args) === JSON.stringify(testArgs)) {
      await authorizeTool(gate, identity, name, args, claim)
      const run = await runShellArgv(dir, ["python3", ...testArgs], 10000)
      actions.push(run.code === 1 && run.output.includes("FAIL: test_config") ? "failed-test"
        : run.code === 0 && run.output.includes("OK") ? "passed-test" : "unexpected")
      return "exit=" + run.code + "\n" + run.output
    }
    if (args.filePath !== filePath) throw new Error("Unexpected file")
    if (name === "edit" && repair) {
      await authorizeTool(gate, identity, name, { ...args, replaceAll: false }, claim)
      editFileBounded(dir, filePath, args.oldString, args.newString)
      actions.push("edit")
      return "Edited settings.txt"
    }
    if (name !== "read" || Object.keys(args).length !== 1) throw new Error("Unexpected tool")
    await authorizeTool(gate, identity, name, args, claim)
    reads++
    actions.push("read")
    return readFileBounded(filePath)
  }, repair ? 10 : 3, model, undefined, undefined, undefined, AbortSignal.timeout(90000))
  const matched = repair ? readFileBounded(filePath) === fixture.expected : result.text.trim() === value
  const recovered = actions[0] === "failed-test" && actions.indexOf("read") > 0 &&
    actions.indexOf("edit") > actions.indexOf("read") && actions.lastIndexOf("passed-test") > actions.lastIndexOf("edit")
  console.log(JSON.stringify({ selected, requests, reads, actions, ...(repair ? { recovered } : { sentResult }),
    matched, outcome: result.outcome, elapsedMs: Date.now() - started, lastUsage: result.usage }))
  if (!reads || !(repair ? recovered : sentResult) || !matched || !result.text.trim() || result.outcome !== "completed")
    process.exitCode = 1
} finally {
  process.chdir(cwd)
  unlinkSync(join(dir, filePath))
  if (repair) unlinkSync(join(dir, "test_config.py"))
  rmdirSync(dir)
}
