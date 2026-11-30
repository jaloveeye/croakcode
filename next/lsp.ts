/**
 * 로컬 LSP 서버에 코드 인텔리전스를 요청하는 `lsp` 도구.
 *
 * 서버 명령은 파일 확장자별 고정 표에서만 고르고, 셸을 거치지 않는다.
 * 요청마다 서버를 띄워 initialize → didOpen → 요청 → 종료 순서로 처리한다.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { existsSync, lstatSync, readFileSync, statSync } from "node:fs"
import { basename, extname } from "node:path"
import { pathToFileURL } from "node:url"


const DEFAULT_TIMEOUT_MS = 10_000
const MAX_OUTPUT_BYTES = 16 * 1024
const MAX_SOURCE_BYTES = 1024 * 1024
const MAX_MESSAGE_BYTES = 5 * 1024 * 1024

export const LSP_OPERATIONS = [
  "goToDefinition",
  "findReferences",
  "hover",
  "documentSymbol",
  "workspaceSymbol",
  "goToImplementation",
  "prepareCallHierarchy",
  "incomingCalls",
  "outgoingCalls",
] as const

export type LspOperation = (typeof LSP_OPERATIONS)[number]

export type LspArgs = {
  operation: LspOperation
  filePath: string
  line?: number
  character?: number
  query?: string
}

type ServerSpec = { command: string; args: string[]; languageId: string }

export type LspOptions = {
  server?: ServerSpec
  timeoutMs?: number
  /** 테스트/도구 호출에서 workspace root 를 바꿀 때. */
  cwd?: string
}

export class LspError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

function fail(code: string, message: string): never {
  throw new LspError(code, message)
}

const SERVERS: Record<string, ServerSpec> = {
  ".ts": { command: "typescript-language-server", args: ["--stdio"], languageId: "typescript" },
  ".tsx": { command: "typescript-language-server", args: ["--stdio"], languageId: "typescriptreact" },
  ".js": { command: "typescript-language-server", args: ["--stdio"], languageId: "javascript" },
  ".jsx": { command: "typescript-language-server", args: ["--stdio"], languageId: "javascriptreact" },
  ".mjs": { command: "typescript-language-server", args: ["--stdio"], languageId: "javascript" },
  ".cjs": { command: "typescript-language-server", args: ["--stdio"], languageId: "javascript" },
  ".py": { command: "pyright-langserver", args: ["--stdio"], languageId: "python" },
  ".pyi": { command: "pyright-langserver", args: ["--stdio"], languageId: "python" },
  ".go": { command: "gopls", args: [], languageId: "go" },
  ".rs": { command: "rust-analyzer", args: [], languageId: "rust" },
  ".c": { command: "clangd", args: [], languageId: "c" },
  ".h": { command: "clangd", args: [], languageId: "c" },
  ".cc": { command: "clangd", args: [], languageId: "cpp" },
  ".cpp": { command: "clangd", args: [], languageId: "cpp" },
  ".hpp": { command: "clangd", args: [], languageId: "cpp" },
  ".lua": { command: "lua-language-server", args: [], languageId: "lua" },
  ".json": { command: "vscode-json-language-server", args: ["--stdio"], languageId: "json" },
  ".jsonc": { command: "vscode-json-language-server", args: ["--stdio"], languageId: "jsonc" },
  ".yaml": { command: "yaml-language-server", args: ["--stdio"], languageId: "yaml" },
  ".yml": { command: "yaml-language-server", args: ["--stdio"], languageId: "yaml" },
  ".html": { command: "vscode-html-language-server", args: ["--stdio"], languageId: "html" },
  ".css": { command: "vscode-css-language-server", args: ["--stdio"], languageId: "css" },
}

function readSource(filePath: string): string {
  const stat = lstatSync(filePath)
  if (stat.isSymbolicLink()) fail("file_unreadable", "심볼릭 링크는 읽을 수 없다")
  if (!stat.isFile()) fail("file_unreadable", "일반 파일이 아니다")
  if (statSync(filePath).size > MAX_SOURCE_BYTES) fail("file_unreadable", "파일이 너무 크다(1MiB 초과)")
  const bytes = readFileSync(filePath)
  if (bytes.includes(0)) fail("file_unreadable", "NUL 문자가 포함되어 있다")
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    fail("file_unreadable", "UTF-8로 해석할 수 없다")
  }
}

/** 파일 확장자에 맞는 LSP 서버를 고른다. 없으면 undefined. */
export function serverForFile(filePath: string): ServerSpec | undefined {
  return SERVERS[extname(filePath).toLowerCase()]
}

type JsonRpcMessage = {
  id?: number
  method?: string
  params?: unknown
  result?: unknown
  error?: { code?: number; message?: string }
}

class LspClient {
  private child: ChildProcessWithoutNullStreams
  private buffer = Buffer.alloc(0)
  private nextId = 1
  private pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>()
  private closed = false
  private folders: { uri: string; name: string }[]

  get workspaceFolders(): { uri: string; name: string }[] {
    return this.folders
  }

  constructor(command: string, args: string[], cwd: string, private timeoutMs: number) {
    this.folders = [{ uri: pathToFileURL(cwd).href, name: basename(cwd) }]
    try {
      this.child = spawn(command, args, {
        cwd,
        shell: false,
        stdio: ["pipe", "pipe", "pipe"],
        env: process.env,
      }) as ChildProcessWithoutNullStreams
    } catch {
      fail("server_missing", "사용 가능한 LSP 서버가 없다")
    }
    this.child.on("error", (error) => this.failAll(error))
    this.child.on("close", () => this.failAll(new Error("LSP 서버가 종료됐다")))
    this.child.stdin.on("error", (error) => this.failAll(error))
    this.child.stdout.on("error", (error) => this.failAll(error))
    this.child.stdout.on("data", (chunk: Buffer) => this.receive(chunk))
    this.child.stderr.on("error", () => {})
    this.child.stderr.on("data", () => {
      // 서버 로그는 도구 결과에 섞지 않는다.
    })
  }

  private failAll(error: Error) {
    if (this.closed) return
    this.closed = true
    for (const item of this.pending.values()) {
      clearTimeout(item.timer)
      item.reject(error)
    }
    this.pending.clear()
  }

  private receive(chunk: Buffer) {
    this.buffer = Buffer.concat([this.buffer, chunk])
    if (this.buffer.length > MAX_MESSAGE_BYTES) {
      this.failAll(new Error("LSP 응답이 너무 크다"))
      this.child.kill("SIGKILL")
      return
    }
    while (true) {
      const headerEnd = this.buffer.indexOf("\r\n\r\n")
      if (headerEnd < 0) return
      const header = this.buffer.subarray(0, headerEnd).toString("ascii")
      const match = /content-length:\s*(\d+)/i.exec(header)
      if (!match) {
        this.buffer = this.buffer.subarray(headerEnd + 4)
        continue
      }
      const length = Number(match[1])
      if (!Number.isSafeInteger(length) || length < 0 || length > MAX_MESSAGE_BYTES) {
        this.failAll(new Error("LSP 응답 길이가 올바르지 않다"))
        this.child.kill("SIGKILL")
        return
      }
      const start = headerEnd + 4
      if (this.buffer.length < start + length) return
      const payload = this.buffer.subarray(start, start + length).toString("utf8")
      this.buffer = this.buffer.subarray(start + length)
      let message: JsonRpcMessage
      try {
        message = JSON.parse(payload) as JsonRpcMessage
      } catch {
        continue
      }
      if (message.method) {
        // 서버가 클라이언트로 보내는 요청에 응답하지 않으면 초기화/심볼 요청이 멈출 수 있다.
        if (typeof message.id === "number") {
          let result: unknown = null
          if (message.method === "workspace/configuration") {
            const items = (message.params as { items?: unknown[] } | undefined)?.items
            result = Array.isArray(items) ? items.map(() => ({})) : []
          } else if (message.method === "workspace/workspaceFolders") {
            result = this.folders
          }
          try {
            this.send({ id: message.id, result })
          } catch (error) {
            this.failAll(error as Error)
            return
          }
        }
        continue // 알림과 서버 요청은 응답 대기열과 무관하다.
      }
      if (typeof message.id !== "number") continue
      const item = this.pending.get(message.id)
      if (!item) continue
      this.pending.delete(message.id)
      clearTimeout(item.timer)
      if (message.error) item.reject(new Error(message.error.message || `LSP 오류 ${message.error.code ?? ""}`))
      else item.resolve(message.result)
    }
  }

  private send(message: Record<string, unknown>) {
    if (this.closed) fail("server_closed", "LSP 서버가 종료됐다")
    const body = JSON.stringify({ jsonrpc: "2.0", ...message })
    this.child.stdin.write(`Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n${body}`)
  }

  request(method: string, params: unknown, timeoutMs = this.timeoutMs): Promise<unknown> {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new LspError("timeout", `LSP 요청 시간이 초과됐다: ${method}`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      try {
        this.send({ id, method, params })
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(error as Error)
      }
    })
  }

  notify(method: string, params: unknown) {
    this.send({ method, params })
  }

  private waitForClose(graceMs: number): Promise<void> {
    if (this.child.exitCode !== null || this.child.signalCode !== null) return Promise.resolve()
    return new Promise((resolve) => {
      let timer: NodeJS.Timeout | undefined
      const finish = () => {
        if (timer) clearTimeout(timer)
        this.child.off("close", onClose)
        resolve()
      }
      const onClose = () => finish()
      this.child.once("close", onClose)
      if (graceMs <= 0) {
        try {
          this.child.kill("SIGKILL")
        } catch {
          // 이미 종료됐으면 무시한다.
        }
        finish()
        return
      }
      timer = setTimeout(() => {
        try {
          this.child.kill("SIGKILL")
        } catch {
          // 이미 종료됐으면 무시한다.
        }
        finish()
      }, graceMs)
    })
  }

  async dispose() {
    if (this.closed) {
      await this.waitForClose(0)
      return
    }
    // LSP 스펙대로 shutdown 요청 → exit 알림 순서로 닫고, 응답이 없으면 짧게 기다린 뒤 강제 종료한다.
    try {
      await this.request("shutdown", null, Math.min(this.timeoutMs, 1000))
    } catch {
      // 이미 닫혔거나 응답이 없어도 exit는 시도한다.
    }
    try {
      this.notify("exit", null)
    } catch {
      // 이미 닫혔으면 무시한다.
    }
    this.closed = true
    for (const item of this.pending.values()) clearTimeout(item.timer)
    this.pending.clear()
    await this.waitForClose(1000)
  }
}

function clamp(text: string): string {
  if (Buffer.byteLength(text, "utf8") <= MAX_OUTPUT_BYTES) return text
  return Buffer.from(text, "utf8").subarray(0, MAX_OUTPUT_BYTES).toString("utf8").replace(/\uFFFD+$/, "") + "\n... (출력이 길어 잘렸다)"
}

function position(args: LspArgs): { line: number; character: number } {
  if (!Number.isInteger(args.line) || (args.line ?? 0) < 1) fail("position_invalid", "line은 1 이상의 정수다")
  if (!Number.isInteger(args.character) || (args.character ?? 0) < 1) {
    fail("position_invalid", "character는 1 이상의 정수다")
  }
  return { line: (args.line as number) - 1, character: (args.character as number) - 1 }
}

const POSITION_OPERATIONS = new Set<LspOperation>([
  "goToDefinition",
  "findReferences",
  "hover",
  "goToImplementation",
  "prepareCallHierarchy",
  "incomingCalls",
  "outgoingCalls",
])

function isEmptyResult(result: unknown): boolean {
  return (
    result === undefined ||
    result === null ||
    (Array.isArray(result) && result.length === 0) ||
    (typeof result === "object" && result !== null && Object.keys(result).length === 0)
  )
}

/** LSP 요청을 수행하고 JSON 결과를 모델용 텍스트로 만든다. */
export async function lspTool(args: LspArgs, options: LspOptions = {}): Promise<string> {
  if (!LSP_OPERATIONS.includes(args.operation)) fail("operation_invalid", "지원하지 않는 LSP operation 이다")
  const filePath = (args.filePath ?? "").trim()
  if (!filePath) fail("path_invalid", "filePath가 비어 있다")
  if (!existsSync(filePath)) fail("file_missing", `파일을 찾을 수 없다: ${filePath}`)
  const spec = options.server ?? serverForFile(filePath)
  if (!spec) fail("server_missing", "이 파일 형식에 사용할 LSP 서버가 없다")
  if (args.query !== undefined && typeof args.query !== "string") fail("query_invalid", "query는 문자열이어야 한다")
  const pos = POSITION_OPERATIONS.has(args.operation) ? position(args) : { line: 0, character: 0 }
  const cwd = options.cwd ?? process.cwd()
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  let content: string
  try {
    content = readSource(filePath)
  } catch (error) {
    fail("file_unreadable", (error as Error).message)
  }

  const client = new LspClient(spec.command, spec.args, cwd, timeoutMs)
  const uri = pathToFileURL(filePath).href
  try {
    await client.request("initialize", {
      processId: process.pid,
      clientInfo: { name: "croakcode-next" },
      rootUri: pathToFileURL(cwd).href,
      rootPath: cwd,
      workspaceFolders: client.workspaceFolders,
      capabilities: {
        textDocument: {
          synchronization: { dynamicRegistration: false },
          definition: { linkSupport: true },
          references: {},
          hover: { contentFormat: ["markdown", "plaintext"] },
          documentSymbol: { hierarchicalDocumentSymbolSupport: true },
          implementation: {},
          callHierarchy: {},
        },
        workspace: { symbol: {}, workspaceFolders: true },
        general: { positionEncodings: ["utf-16"] },
      },
    })
    client.notify("initialized", {})
    client.notify("textDocument/didOpen", {
      textDocument: { uri, languageId: spec.languageId, version: 1, text: content },
    })

    const textDocument = { uri }
    const runOperation = async (): Promise<unknown> => {
      switch (args.operation) {
        case "goToDefinition":
          return await client.request("textDocument/definition", { textDocument, position: pos })
        case "findReferences":
          return await client.request("textDocument/references", {
            textDocument,
            position: pos,
            context: { includeDeclaration: true },
          })
        case "hover":
          return await client.request("textDocument/hover", { textDocument, position: pos })
        case "documentSymbol":
          return await client.request("textDocument/documentSymbol", { textDocument })
        case "workspaceSymbol":
          return await client.request("workspace/symbol", { query: args.query ?? "" })
        case "goToImplementation":
          return await client.request("textDocument/implementation", { textDocument, position: pos })
        case "prepareCallHierarchy":
          return await client.request("textDocument/prepareCallHierarchy", { textDocument, position: pos })
        case "incomingCalls":
        case "outgoingCalls": {
          const prepared = await client.request("textDocument/prepareCallHierarchy", { textDocument, position: pos })
          const items = Array.isArray(prepared) ? prepared : prepared ? [prepared] : []
          if (items.length === 0) return []
          const method =
            args.operation === "incomingCalls" ? "callHierarchy/incomingCalls" : "callHierarchy/outgoingCalls"
          return await client.request(method, { item: items[0] })
        }
      }
    }
    // rust-analyzer는 프로젝트 로드가 끝나기 전 위치 기반 요청에 빈 결과나 ContentModified를 돌려준다.
    const warmupDelays =
      basename(spec.command).includes("rust-analyzer") && POSITION_OPERATIONS.has(args.operation)
        ? [1_500, 3_000]
        : []
    let result: unknown
    for (let attempt = 0; ; attempt++) {
      const delay = warmupDelays[attempt]
      try {
        result = await runOperation()
        if (delay === undefined || !isEmptyResult(result)) break
      } catch (error) {
        if (delay === undefined || !/content modified/i.test((error as Error).message)) throw error
      }
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
    return isEmptyResult(result) ? `No results found for ${args.operation}` : clamp(JSON.stringify(result, null, 2))
  } catch (error) {
    if (error instanceof LspError) throw error
    const message = (error as Error).message
    if (/ENOENT|spawn .* ENOENT/i.test(message)) fail("server_missing", "사용 가능한 LSP 서버가 없다")
    fail("lsp_failed", message || "LSP 요청에 실패했다")
  } finally {
    await client.dispose()
  }
}
