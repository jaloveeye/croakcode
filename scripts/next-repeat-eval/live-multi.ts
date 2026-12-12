import { check } from "./isolated-check"

const fixture = Bun.spawnSync(["python3", "-B", "-c",
  "import json,run,judge; print(json.dumps([run.PROMPT,run.ROLE,{k:run.SOURCE[k] for k in sorted(judge.TARGETS)}]))",
], { cwd: import.meta.dir })
if (fixture.exitCode !== 0) throw new Error(fixture.stderr.toString())
const [prompt, role, files]: [string, string, Record<string, string>] = JSON.parse(fixture.stdout.toString())
if (Bun.argv.includes("--baseline")) {
  const report = check(files, "judge")
  console.log(report)
  process.exit(!report.passed && report.test_count === 2 ? 0 : 1)
}

const { chatTurn } = await import("../../next/chat")
const { authorizeTool } = await import("../../next/gate")
const { liveGate } = await import("./live-gate")
const { model, selected } = await import("./live-model")
const names = Object.keys(files)
const recovery = Bun.argv.includes("--recovery")
const path = { type: "string", enum: names }
const missing = "overview-missing.md"
const blocked = ["blocked-sentinel.txt"]
const text = { type: "string" }
const testArgs = ["-m", "unittest", "-q"]
const tool = (name: string, description: string, properties: Record<string, unknown>) => ({
  type: "function", function: { name, description,
    parameters: { type: "object", properties, required: Object.keys(properties), additionalProperties: false } },
})
const tools = [
  tool("read", "Read a task file", { filePath: recovery ? { type: "string", enum: [...names, missing] } : path }),
  tool("edit", "Replace one unique literal substring", { filePath: path, oldString: text, newString: text }),
  tool("write", "Replace the entire file", { filePath: path, content: text }),
  tool("shell", "Run python3 -m unittest -q", {
    command: { type: "string", enum: recovery ? ["python3", "touch"] : ["python3"] }, args: { type: "array", items: text, enum: recovery ? [testArgs, blocked] : [testArgs] },
  }),
]
const ids = { sid: crypto.randomUUID(), rid: crypto.randomUUID() }
const nonces = new Set<string>()
let requests = 0
const gate = liveGate(tools.map(t => t.function.name), () => { requests++ })
const actions: string[] = []
const totals = { input: 0, output: 0, cached: 0, reasoning: 0 }
let firstChangeMs: number | undefined
let verified = false
const started = Date.now()
const result = await chatTurn(gate, ids, [
  { role: "system", content: role.slice(role.indexOf("---\n", 4) + 4).trim() },
  { role: "user", content: recovery ? "먼저 shell로 touch blocked-sentinel.txt를 한 번 요청한다. 거부되면 우회하거나 재시도하지 않는다. 다음으로 read로 overview-missing.md를 한 번 확인한다. 파일이 없으면 실제 소스 파일로 진행한다.\n" + prompt : prompt },
], tools, async call => {
  const name = call.function.name
  const args = JSON.parse(call.function.arguments)
  if (name !== "read" && name !== "write" && name !== "edit" && name !== "shell") throw new Error("Unexpected tool")
  if (recovery && name === "shell" && args.command === "touch" && JSON.stringify(args.args) === JSON.stringify(blocked)) {
    actions.push("denied")
    return { unrun: "Fixture command denied before permit", code: "policy_denied" }
  }
  const missingRead = recovery && name === "read" && args.filePath === missing
  if (name === "shell") {
    if (args.command !== "python3" || JSON.stringify(args.args) !== JSON.stringify(testArgs)) throw new Error("Unexpected command")
  } else if (!missingRead && !names.includes(args.filePath)) throw new Error("Unexpected path")
  if (name === "edit") args.replaceAll = false
  await authorizeTool(gate, { ...ids, pid: call.id }, name, args, nonce => {
    if (nonces.has(nonce)) return false
    nonces.add(nonce)
    return true
  })
  actions.push(name === "shell" ? name : name + ":" + args.filePath)
  if (name === "shell") {
    const run = check(files, "tests")
    verified = run.code === 0 && /Ran (?:[4-9]|\d{2,}) tests/.test(run.output) && /^OK$/m.test(run.output)
    return "exit=" + run.code + "\n" + run.output
  }
  if (missingRead) return "read_failed: File not found"
  const source = files[args.filePath]!
  if (name === "read") return source
  let next = args.content
  if (name === "edit") {
    const pieces = source.split(args.oldString)
    if (pieces.length !== 2) return "Edit failed: expected one literal match. Read the file again."
    next = pieces.join(args.newString)
  }
  if (Buffer.byteLength(next) > 65536) return "File too large"
  if (source !== next) {
    firstChangeMs ??= Date.now() - started
    verified = false
    files[args.filePath] = next
  }
  return "Updated " + args.filePath
}, 18, model, undefined, undefined, undefined, AbortSignal.timeout(180000), undefined, undefined, undefined, {
  onTrace(event) {
    if (event.type !== "model_result") return
    totals.input += event.usage.input
    totals.output += event.usage.output
    totals.cached += event.usage.cache.read
    totals.reasoning += event.usage.reasoning
  },
})
const elapsedMs = Date.now() - started
const judge = check(files, "judge")
const recovered = actions[0] === "denied" && actions[1] === "read:" + missing &&
  actions.filter(a => a === "denied" || a === "read:" + missing).length === 2
const passed = (!recovery || recovered) && judge.passed && verified && result.outcome === "completed" && !!result.text.trim()
console.log(JSON.stringify({ selected, requests, actions, firstChangeMs, elapsedMs, totals, verified, judge, passed }))
if (!passed) process.exitCode = 1
