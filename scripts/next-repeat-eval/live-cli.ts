// Host bridge: never execute generated code here. The CLI and judge run in separate offline containers.
import { spawn } from "node:child_process"
import { createInterface } from "node:readline"
import { resolve } from "node:path"
import { liveGate } from "./live-gate"
import { selected } from "./live-model"
import { check } from "./isolated-check"
import { createHash } from "node:crypto"
import { canonicalJson } from "../../next/gate"

const [client, binary] = Bun.argv.slice(2)
if (!client || !["opencode", "dsh", "next"].includes(client) || (client === "next" && !binary))
  throw new Error("Usage: live-cli.ts opencode|dsh|next [linux-binary]")
let requests = 0
const permits: string[] = []
const allowed = ["read", "edit", "write", "apply_patch", "glob", "grep", "shell"]
const denied: string[] = []
const gate = liveGate(allowed, () => requests++)
const auth = client === "next" && process.env.CROAKAGENT_AUTH_DIR
const signer = auth ? spawn("python3", ["-B", import.meta.dir + "/permit-bridge.py", resolve(auth)],
  { stdio: ["pipe", "pipe", "inherit"] }) : undefined
const lines = signer && createInterface({ input: signer.stdout })[Symbol.asyncIterator]()
async function signedLine(): Promise<string> {
  const line = await lines!.next()
  if (line.done || !line.value) throw new Error("croakagent signer unavailable")
  return line.value
}
const publicKey = signer ? await signedLine() : gate.publicKey.export({ type: "spki", format: "der" }).subarray(-32).toString("base64")
const allowedShell = createHash("sha256").update(canonicalJson({command: "python3", args: ["-m", "unittest", "-q"]})).digest("hex")
const child = spawn("docker", [
  "run", "--rm", "-i", "--network", "none", "--read-only", "--user", "node",
  "--tmpfs", "/tmp:rw,nosuid,nodev,size=512m", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
  "--pids-limit", "160", "--memory", "2g", "--cpus", "2",
  ...["run.py", "judge.py", "summarize.py", "cli-worker.py"].flatMap(name =>
    ["-v", import.meta.dir + "/" + name + ":/eval/" + name + ":ro"]),
  ...(client === "next" ? ["-v", resolve(binary!) + ":/eval/croakcode:ro"] : []),
  ...(client === "dsh" ? ["--tmpfs", "/native:rw,exec,nosuid,nodev,size=64m"] : []),
  "croak-live:1", "timeout", "220", "python3", "-B", "/eval/cli-worker.py", client, publicKey,
], { stdio: ["pipe", "pipe", "inherit"] })
const exited = new Promise<number | null>(resolve => child.once("exit", resolve))
let passed = false
try {
  for await (const line of createInterface({ input: child.stdout })) {
    const { report, files, route, body } = JSON.parse(line)
    if (report) {
      const judge = Object.keys(files).length === 4 ? check(files, "judge") : null
      passed = !!(requests && report.exit === 0 && !report.timeout && report.answer && report.scope &&
        report.outcome === (client === "opencode" ? "stop" : "completed") &&
        report.test_runs.some((n: number) => n >= 4) && judge?.passed && (client !== "next" || permits.includes("shell")))
      console.log(JSON.stringify({ selected, requests, permits, denied, croakagentSigner: !!signer, report, judge, passed }))
      break
    }
    const permit = route === "/v1/execution-permits"
    if (permit && (client !== "next" || !allowed.includes(body.tool) || (body.tool === "shell" && body.args !== allowedShell))) {
      denied.push(body.tool)
      child.stdin.write(JSON.stringify({status: 403, type: "application/json", data: "{}"}) + "\n")
      continue
    }
    if (permit) permits.push(body.tool)
    if (permit && signer) {
      signer.stdin.write(JSON.stringify(body) + "\n")
      const token = await signedLine()
      child.stdin.write(JSON.stringify({status: 200, type: "application/json", data: JSON.stringify({token})}) + "\n")
      continue
    }
    if (requests >= 32) throw new Error("Model request limit")
    // Avoid client-specific inference settings when comparing the same model.
    delete body.reasoning_effort
    const response = await gate.post(route, body, {sid: "fixture", rid: "fixture"}, 60000,
      undefined, AbortSignal.timeout(60000))
    const data = await response.text()
    child.stdin.write(JSON.stringify({status: response.status, type: response.headers.get("content-type"), data}) + "\n")
  }
} finally {
  signer?.stdin.end()
  child.stdin.end()
}
if (await exited !== 0 || !passed) process.exitCode = 1
