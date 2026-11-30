import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { LspError, lspTool, serverForFile } from "./lsp"

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "croak-lsp-"))
  dirs.push(dir)
  return dir
}

function makeServer(dir: string, requestConfiguration = false): string {
  const script = join(dir, "fake-lsp.mjs")
  writeFileSync(
    script,
    `
import process from "node:process"
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs"
const record = process.env.LSP_RECORD_FILE
const countFile = process.env.LSP_COUNT_FILE
let buffer = Buffer.alloc(0)
let initializeId
function send(message) {
  const body = JSON.stringify({ jsonrpc: "2.0", ...message })
  process.stdout.write("Content-Length: " + Buffer.byteLength(body, "utf8") + "\\r\\n\\r\\n" + body)
}
function handle(message) {
  if (record && message.method) appendFileSync(record, message.method + "\\n")
  if (message.method === "shutdown") return send({ id: message.id, result: null })
  if (message.method === "exit") process.exit(0)
  if (message.method === "initialize") {
    if (${requestConfiguration ? "true" : "false"}) {
      initializeId = message.id
      return send({ id: 900, method: "workspace/configuration", params: { items: [{}, {}] } })
    }
    return send({ id: message.id, result: { capabilities: {} } })
  }
  if (message.id === 900 && initializeId !== undefined) {
    send({ id: initializeId, result: { capabilities: {} } })
    initializeId = undefined
    return
  }
  if (message.method === "textDocument/documentSymbol") {
    return send({ id: message.id, result: [{ name: "hello", kind: 12 }] })
  }
  if (message.method === "workspace/symbol") return send({ id: message.id, result: [{ name: "ws-symbol" }] })
  if (message.method === "textDocument/definition") {
    if (countFile) {
      const count = existsSync(countFile) ? Number(readFileSync(countFile, "utf8")) : 0
      writeFileSync(countFile, String(count + 1))
      if (count === 0) return send({ id: message.id, result: null })
    }
    return send({ id: message.id, result: { uri: "file:///target.ts", range: { start: {}, end: {} } } })
  }
  if (message.method === "textDocument/prepareCallHierarchy") {
    return send({ id: message.id, result: [{ name: "fn", kind: 12 }] })
  }
  if (message.method === "callHierarchy/incomingCalls") {
    return send({ id: message.id, result: [{ from: { name: "caller" } }] })
  }
  if (message.id !== undefined) send({ id: message.id, result: null })
}
process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk])
  while (true) {
    const end = buffer.indexOf("\\r\\n\\r\\n")
    if (end < 0) return
    const header = buffer.subarray(0, end).toString("ascii")
    const match = /content-length:\\s*(\\d+)/i.exec(header)
    if (!match) {
      buffer = buffer.subarray(end + 4)
      continue
    }
    const length = Number(match[1])
    const start = end + 4
    if (buffer.length < start + length) return
    const payload = buffer.subarray(start, start + length).toString("utf8")
    buffer = buffer.subarray(start + length)
    handle(JSON.parse(payload))
  }
})
`,
  )
  return script
}

function serverOptions(dir: string, requestConfiguration = false) {
  return {
    server: { command: process.execPath, args: [makeServer(dir, requestConfiguration)], languageId: "typescript" },
    cwd: dir,
    timeoutMs: 5000,
  }
}

describe("lsp", () => {
  test("확장자별 서버를 고른다", () => {
    expect(serverForFile("a.ts")?.command).toBe("typescript-language-server")
    expect(serverForFile("a.py")?.command).toBe("pyright-langserver")
    expect(serverForFile("a.go")?.command).toBe("gopls")
    expect(serverForFile("a.unknown")).toBeUndefined()
  })

  test("documentSymbol, workspaceSymbol, definition, call hierarchy를 요청한다", async () => {
    const dir = tempDir()
    const file = join(dir, "sample.ts")
    writeFileSync(file, "export function hello() { return 1 }\n")
    const options = serverOptions(dir)

    expect(await lspTool({ operation: "documentSymbol", filePath: file }, options)).toContain("hello")
    expect(await lspTool({ operation: "workspaceSymbol", filePath: file, query: "ws" }, options)).toContain("ws-symbol")
    expect(
      await lspTool({ operation: "goToDefinition", filePath: file, line: 1, character: 17 }, options),
    ).toContain("file:///target.ts")
    expect(
      await lspTool({ operation: "incomingCalls", filePath: file, line: 1, character: 17 }, options),
    ).toContain("caller")
  })

  test("rust-analyzer 준비 전 빈 결과는 잠시 뒤 재시도한다", async () => {
    const dir = tempDir()
    const file = join(dir, "sample.rs")
    writeFileSync(file, "fn main() {}\n")
    const script = makeServer(dir)
    const command = join(dir, "rust-analyzer")
    symlinkSync(process.execPath, command)
    const countFile = join(dir, "count")
    const original = process.env.LSP_COUNT_FILE
    process.env.LSP_COUNT_FILE = countFile
    try {
      const result = await lspTool(
        { operation: "goToDefinition", filePath: file, line: 1, character: 1 },
        { server: { command, args: [script], languageId: "rust" }, cwd: dir, timeoutMs: 8000 },
      )
      expect(result).toContain("target.ts")
      expect(readFileSync(countFile, "utf8")).toBe("2")
    } finally {
      if (original === undefined) delete process.env.LSP_COUNT_FILE
      else process.env.LSP_COUNT_FILE = original
    }
  })

  test("shutdown 요청 후 exit 알림으로 서버를 닫는다", async () => {
    const dir = tempDir()
    const file = join(dir, "sample.ts")
    const record = join(dir, "methods.log")
    writeFileSync(file, "export function hello() { return 1 }\n")
    const original = process.env.LSP_RECORD_FILE
    process.env.LSP_RECORD_FILE = record
    try {
      expect(await lspTool({ operation: "documentSymbol", filePath: file }, serverOptions(dir))).toContain("hello")
    } finally {
      if (original === undefined) delete process.env.LSP_RECORD_FILE
      else process.env.LSP_RECORD_FILE = original
    }
    const methods = readFileSync(record, "utf8").trim().split("\n")
    expect(methods.slice(-2)).toEqual(["shutdown", "exit"])
  })

  test("서버의 workspace/configuration 요청에 응답한다", async () => {
    const dir = tempDir()
    const file = join(dir, "sample.ts")
    writeFileSync(file, "export function hello() { return 1 }\n")
    const result = await lspTool(
      { operation: "documentSymbol", filePath: file },
      serverOptions(dir, true),
    )
    expect(result).toContain("hello")
  })

  test("파일/서버/위치 오류를 구분한다", async () => {
    const dir = tempDir()
    const file = join(dir, "sample.ts")
    writeFileSync(file, "const a = 1\n")
    await expect(lspTool({ operation: "hover", filePath: join(dir, "missing.ts") })).rejects.toThrow("파일을 찾을 수 없다")
    await expect(
      lspTool({ operation: "hover", filePath: file, line: 1, character: 1 }, { server: { command: "/nonexistent-lsp", args: [], languageId: "x" }, cwd: dir }),
    ).rejects.toBeInstanceOf(LspError)
    await expect(
      lspTool({ operation: "hover", filePath: file, line: 0, character: 1 }, serverOptions(dir)),
    ).rejects.toThrow("line은 1 이상")
    await expect(
      lspTool({ operation: "nope" as never, filePath: file }, serverOptions(dir)),
    ).rejects.toThrow("지원하지 않는")
    writeFileSync(join(dir, "a.txt"), "x")
    await expect(lspTool({ operation: "hover", filePath: join(dir, "a.txt") })).rejects.toThrow("LSP 서버가 없다")
  })
})
