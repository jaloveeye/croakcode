/**
 * 로컬 LSP 서버에 코드 인텔리전스를 요청하는 `lsp` 도구.
 *
 * 서버 명령은 내장 표와 사용자 설정에서 고르고, 셸을 거치지 않는다. 프로젝트 설정의
 * 임의 명령·환경·초기화 값은 신뢰 옵트인 없이는 무시한다.
 * 단독 호출은 요청마다 서버를 띄워 initialize → didOpen → 요청 → 종료 순서로 처리하고,
 * 세션은 `LspManager` 로 서버와 문서를 재사용한다.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { accessSync, constants, existsSync, lstatSync, readFileSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { basename, delimiter, dirname, extname, isAbsolute, join, relative, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { configDir } from "./auth"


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

type ServerSpec = {
  id: string
  command: string
  args: string[]
  languageId: string
  environment?: Record<string, string>
  initialization?: Record<string, unknown>
}

export type LspOptions = {
  server?: ServerSpec
  timeoutMs?: number
  /** 테스트/도구 호출에서 workspace root 를 바꿀 때. */
  cwd?: string
  /** 세션처럼 여러 요청에서 서버를 재사용할 때. 없으면 호출마다 띄우고 닫는다. */
  manager?: LspManager
}

export type LspServerStatus = {
  id: string
  root: string
  status: "connected" | "error"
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
  ".ts": { id: "typescript", command: "typescript-language-server", args: ["--stdio"], languageId: "typescript" },
  ".tsx": { id: "typescript", command: "typescript-language-server", args: ["--stdio"], languageId: "typescriptreact" },
  ".js": { id: "typescript", command: "typescript-language-server", args: ["--stdio"], languageId: "javascript" },
  ".jsx": { id: "typescript", command: "typescript-language-server", args: ["--stdio"], languageId: "javascriptreact" },
  ".mjs": { id: "typescript", command: "typescript-language-server", args: ["--stdio"], languageId: "javascript" },
  ".cjs": { id: "typescript", command: "typescript-language-server", args: ["--stdio"], languageId: "javascript" },
  ".py": { id: "python", command: "pyright-langserver", args: ["--stdio"], languageId: "python" },
  ".pyi": { id: "python", command: "pyright-langserver", args: ["--stdio"], languageId: "python" },
  ".go": { id: "go", command: "gopls", args: [], languageId: "go" },
  ".rs": { id: "rust", command: "rust-analyzer", args: [], languageId: "rust" },
  ".c": { id: "clangd", command: "clangd", args: [], languageId: "c" },
  ".h": { id: "clangd", command: "clangd", args: [], languageId: "c" },
  ".cc": { id: "clangd", command: "clangd", args: [], languageId: "cpp" },
  ".cpp": { id: "clangd", command: "clangd", args: [], languageId: "cpp" },
  ".hpp": { id: "clangd", command: "clangd", args: [], languageId: "cpp" },
  ".lua": { id: "lua", command: "lua-language-server", args: [], languageId: "lua" },
  ".json": { id: "json", command: "vscode-json-language-server", args: ["--stdio"], languageId: "json" },
  ".jsonc": { id: "json", command: "vscode-json-language-server", args: ["--stdio"], languageId: "jsonc" },
  ".yaml": { id: "yaml", command: "yaml-language-server", args: ["--stdio"], languageId: "yaml" },
  ".yml": { id: "yaml", command: "yaml-language-server", args: ["--stdio"], languageId: "yaml" },
  ".html": { id: "html", command: "vscode-html-language-server", args: ["--stdio"], languageId: "html" },
  ".css": { id: "css", command: "vscode-css-language-server", args: ["--stdio"], languageId: "css" },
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

type LspConfigEntry = {
  disabled?: boolean
  command?: string[]
  extensions?: string[]
  languageId?: string
  environment?: Record<string, string>
  initialization?: Record<string, unknown>
}

type LspConfig = {
  disabledAll: boolean
  entries: Record<string, LspConfigEntry>
  files: string[]
}

const CONFIG_MAX_BYTES = 64 * 1024
const SERVER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

const ROOT_MARKERS: Record<string, string[]> = {
  typescript: ["tsconfig.json", "jsconfig.json", "package.json", "bun.lock", "bun.lockb", "pnpm-lock.yaml", "yarn.lock"],
  python: ["pyproject.toml", "setup.py", "setup.cfg", "requirements.txt", "Pipfile", "poetry.lock"],
  go: ["go.mod", "go.work"],
  rust: ["Cargo.toml", "rust-project.json"],
  clangd: ["compile_commands.json", "CMakeLists.txt", ".clangd"],
  lua: [".luarc.json"],
  json: ["package.json"],
  yaml: [".git"],
  html: [".git"],
  css: [".git"],
}

const INSTALL_HINTS: Record<string, string> = {
  typescript: "npm i -g typescript-language-server typescript",
  python: "npm i -g pyright (또는 pip install pyright)",
  go: "go install golang.org/x/tools/gopls@latest",
  rust: "rustup component add rust-analyzer",
  clangd: "apt install clangd (또는 brew install llvm)",
  lua: "설치 안내: https://github.com/LuaLS/lua-language-server",
  json: "npm i -g vscode-langservers-extracted",
  yaml: "npm i -g yaml-language-server",
  html: "npm i -g vscode-langservers-extracted",
  css: "npm i -g vscode-langservers-extracted",
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function readConfigFile(file: string): unknown {
  const stat = lstatSync(file)
  if (stat.isSymbolicLink() || !stat.isFile()) fail("config_invalid", `LSP 설정이 일반 파일이 아니다: ${file}`)
  if (stat.size > CONFIG_MAX_BYTES) fail("config_invalid", `LSP 설정이 너무 크다: ${file}`)
  const bytes = readFileSync(file)
  if (bytes.includes(0)) fail("config_invalid", `LSP 설정에 NUL 문자가 있다: ${file}`)
  let text: string
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    fail("config_invalid", `LSP 설정을 UTF-8로 읽을 수 없다: ${file}`)
  }
  try {
    return JSON.parse(text)
  } catch (error) {
    fail("config_invalid", `LSP 설정 JSON이 올바르지 않다: ${file} (${(error as Error).message})`)
  }
}

function parseEntry(id: string, raw: unknown, file: string): LspConfigEntry {
  if (!SERVER_ID_RE.test(id)) fail("config_invalid", `LSP 서버 id가 올바르지 않다: ${id} (${file})`)
  if (!isRecord(raw)) fail("config_invalid", `LSP 설정 항목이 객체가 아니다: ${id} (${file})`)
  const entry: LspConfigEntry = {}
  if (raw.disabled !== undefined) {
    if (typeof raw.disabled !== "boolean") fail("config_invalid", `disabled 는 불리언이어야 한다: ${id} (${file})`)
    entry.disabled = raw.disabled
  }
  if (raw.command !== undefined) {
    if (!Array.isArray(raw.command) || raw.command.length === 0) {
      fail("config_invalid", `command 는 비어 있지 않은 문자열 배열이어야 한다: ${id} (${file})`)
    }
    entry.command = raw.command.map((part) => {
      if (typeof part !== "string" || !part.trim() || part.includes("\0")) {
        fail("config_invalid", `command 인자가 올바르지 않다: ${id} (${file})`)
      }
      return part
    })
  }
  if (raw.extensions !== undefined) {
    if (!Array.isArray(raw.extensions) || raw.extensions.length === 0) {
      fail("config_invalid", `extensions 는 비어 있지 않은 배열이어야 한다: ${id} (${file})`)
    }
    entry.extensions = raw.extensions.map((value) => {
      if (typeof value !== "string" || !value.trim() || value.includes("\0") || value.includes("/")) {
        fail("config_invalid", `확장자가 올바르지 않다: ${id} (${file})`)
      }
      const extension = value.trim().toLowerCase()
      return extension.startsWith(".") ? extension : `.${extension}`
    })
  }
  if (raw.languageId !== undefined) {
    if (typeof raw.languageId !== "string" || !raw.languageId.trim()) {
      fail("config_invalid", `languageId 가 올바르지 않다: ${id} (${file})`)
    }
    entry.languageId = raw.languageId.trim()
  }
  const rawEnvironment = raw.env
  if (rawEnvironment !== undefined) {
    if (!isRecord(rawEnvironment)) fail("config_invalid", `env 는 객체여야 한다: ${id} (${file})`)
    const environment: Record<string, string> = {}
    for (const [key, value] of Object.entries(rawEnvironment)) {
      if (typeof value !== "string" || value.includes("\0")) {
        fail("config_invalid", `env 값은 문자열이어야 한다: ${id} (${file})`)
      }
      environment[key] = value
    }
    entry.environment = environment
  }
  if (raw.initialization !== undefined) {
    if (!isRecord(raw.initialization)) fail("config_invalid", `initialization 은 객체여야 한다: ${id} (${file})`)
    entry.initialization = { ...raw.initialization }
  }
  if (entry.disabled === undefined && !entry.command && !entry.extensions) {
    fail("config_invalid", `command 또는 extensions 가 필요하다: ${id} (${file})`)
  }
  return entry
}

type ConfigFile = { file: string; trusted: boolean }

function globalConfigFiles(): string[] {
  const home = homedir()
  const files = [join(home, ".config", "croakcode", "lsp.json"), join(home, ".croakcode", "lsp.json")]
  if (process.env.CROAK_CONFIG_DIR) files.push(join(configDir(), "lsp.json"))
  return files
}

function configFiles(cwd: string): ConfigFile[] {
  const files: ConfigFile[] = []
  const env = process.env
  if (env["CROAKCODE_DISABLE_GLOBAL_LSP"] !== "1") {
    for (const file of globalConfigFiles()) files.push({ file, trusted: true })
  }
  files.push({ file: join(cwd, ".opencode", "lsp.json"), trusted: false })
  const ancestors: string[] = []
  let dir = resolve(cwd)
  while (true) {
    ancestors.push(join(dir, ".croakcode", "lsp.json"))
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  for (const file of ancestors.reverse()) {
    if (!files.some((item) => item.file === file)) files.push({ file, trusted: false })
  }
  const explicit = env["CROAKCODE_LSP_CONFIG"]
  if (explicit) {
    const file = isAbsolute(explicit) ? explicit : resolve(cwd, explicit)
    if (!files.some((item) => item.file === file)) files.push({ file, trusted: true })
  }
  return files
}

function projectConfigTrusted(): boolean {
  return process.env.CROAKCODE_TRUST_PROJECT_LSP === "1"
}

/** 신뢰하지 않는 프로젝트 설정에서는 프로세스 실행에 영향을 주는 값을 버린다. */
function restrictProjectEntry(entry: LspConfigEntry): LspConfigEntry {
  const restricted: LspConfigEntry = {}
  if (entry.disabled !== undefined) restricted.disabled = entry.disabled
  if (entry.languageId !== undefined) restricted.languageId = entry.languageId
  return restricted
}

/** `.croakcode/lsp.json` 등에서 서버 재정의를 읽는다. 잘못된 설정은 LspError 로 알린다. */
export function loadLspConfig(cwd = process.cwd()): LspConfig {
  const config: LspConfig = { disabledAll: false, entries: {}, files: [] }
  const trustProject = projectConfigTrusted()
  for (const { file, trusted } of configFiles(cwd)) {
    if (!existsSync(file)) continue
    const raw = readConfigFile(file)
    config.files.push(file)
    if (typeof raw === "boolean") {
      if (!raw) config.disabledAll = true
      continue
    }
    if (!isRecord(raw)) fail("config_invalid", `LSP 설정은 객체 또는 불리언이어야 한다: ${file}`)
    for (const [id, value] of Object.entries(raw)) {
      const parsed = parseEntry(id, value, file)
      const entry = trusted || trustProject ? parsed : restrictProjectEntry(parsed)
      if (Object.keys(entry).length === 0) continue
      config.entries[id] = { ...config.entries[id], ...entry }
    }
  }
  return config
}

function specFromEntry(id: string, entry: LspConfigEntry, fallbackLanguageId: string): ServerSpec {
  const command = entry.command ?? []
  return {
    id,
    command: command[0]!,
    args: command.slice(1),
    languageId: entry.languageId ?? fallbackLanguageId,
    environment: entry.environment,
    initialization: entry.initialization,
  }
}

/** 파일 확장자와 설정을 반영해 LSP 서버를 고른다. 없거나 비활성화면 undefined. */
export function serverForFile(filePath: string, cwd = process.cwd()): ServerSpec | undefined {
  const config = loadLspConfig(cwd)
  if (config.disabledAll) return undefined
  const extension = extname(filePath).toLowerCase()
  const builtin = SERVERS[extension]
  if (builtin) {
    const entry = config.entries[builtin.id]
    if (!entry?.disabled) {
      if (entry?.command) return specFromEntry(builtin.id, entry, builtin.languageId)
      return builtin
    }
  }
  for (const [id, entry] of Object.entries(config.entries)) {
    if (entry.disabled || !entry.command) continue
    if (!entry.extensions?.includes(extension)) continue
    return specFromEntry(id, entry, extension.replace(/^\./, "") || "plaintext")
  }
  return undefined
}

/** 파일에서 위로 올라가 프로젝트 루트 마커를 찾는다. 못 찾으면 세션 cwd(안에 있을 때)를 쓴다. */
export function detectLspRoot(filePath: string, cwd = process.cwd(), id?: string): string {
  const absoluteFile = resolve(filePath)
  const absoluteCwd = resolve(cwd)
  const rel = relative(absoluteCwd, absoluteFile)
  const inside = rel !== "" && !rel.startsWith("..") && !isAbsolute(rel)
  const fallback = inside ? absoluteCwd : dirname(absoluteFile)
  const markers = (id ? ROOT_MARKERS[id] : undefined) ?? [".git"]
  let dir = dirname(absoluteFile)
  while (true) {
    if (markers.some((marker) => existsSync(join(dir, marker)))) return dir
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return fallback
}

function executable(file: string): boolean {
  try {
    if (!statSync(file).isFile()) return false
    accessSync(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** PATH 에서 실행 파일을 찾는다. 셸을 쓰지 않고 절대 경로만 돌려준다. */
export function resolveLspCommand(command: string, cwd = process.cwd()): string | undefined {
  const hasSeparator = command.includes("/") || command.includes("\\")
  if (hasSeparator) {
    const file = isAbsolute(command) ? command : resolve(cwd, command)
    return executable(file) ? file : undefined
  }
  const env = process.env
  const extensions =
    process.platform === "win32"
      ? (env["PATHEXT"] ?? ".EXE;.CMD;.BAT;.COM").split(";").map((item) => item.toLowerCase())
      : [""]
  for (const dir of (env["PATH"] ?? "").split(delimiter)) {
    if (!dir) continue
    for (const extension of extensions) {
      const file = join(dir, command + extension)
      if (executable(file)) return file
    }
  }
  return undefined
}

function installHint(id: string): string {
  const hint = INSTALL_HINTS[id]
  return hint ? ` 설치: ${hint}` : ""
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

  isClosed(): boolean {
    return this.closed
  }

  constructor(
    command: string,
    args: string[],
    cwd: string,
    private timeoutMs: number,
    private environment?: Record<string, string>,
    private initialization?: Record<string, unknown>,
  ) {
    this.folders = [{ uri: pathToFileURL(cwd).href, name: basename(cwd) }]
    try {
      this.child = spawn(command, args, {
        cwd,
        shell: false,
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, ...(environment ?? {}) },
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

type LspDocument = { languageId: string; version: number; text: string }

type LspEntry = {
  id: string
  root: string
  client: LspClient
  documents: Map<string, LspDocument>
}

function managerKey(spec: ServerSpec, command: string, root: string): string {
  return JSON.stringify([spec.id, root, command, spec.args, spec.environment ?? null, spec.initialization ?? null])
}

/**
 * LSP 서버 프로세스와 열린 문서를 재사용한다.
 * 세션은 요청마다 서버를 띄우지 않고 이 매니저를 공유한다.
 */
export class LspManager {
  private entries = new Map<string, LspEntry>()
  private starting = new Map<string, Promise<LspEntry>>()
  private disposed = false

  status(cwd = process.cwd()): LspServerStatus[] {
    if (this.disposed) return []
    const result: LspServerStatus[] = []
    for (const [key, entry] of this.entries) {
      if (entry.client.isClosed()) {
        this.entries.delete(key)
        continue
      }
      result.push({
        id: entry.id,
        root: relative(cwd, entry.root) || ".",
        status: "connected",
      })
    }
    return result.sort((a, b) => a.id.localeCompare(b.id) || a.root.localeCompare(b.root))
  }

  async get(spec: ServerSpec, command: string, root: string, timeoutMs: number): Promise<LspEntry> {
    if (this.disposed) fail("server_closed", "LSP 관리자가 종료됐다")
    const key = managerKey(spec, command, root)
    const existing = this.entries.get(key)
    if (existing) {
      if (!existing.client.isClosed()) return existing
      this.entries.delete(key)
      await existing.client.dispose().catch(() => {})
    }
    const pending = this.starting.get(key)
    if (pending) return await pending

    const task = this.start(key, spec, command, root, timeoutMs).finally(() => {
      this.starting.delete(key)
    })
    this.starting.set(key, task)
    return await task
  }

  private async start(
    key: string,
    spec: ServerSpec,
    command: string,
    root: string,
    timeoutMs: number,
  ): Promise<LspEntry> {
    const client = new LspClient(command, spec.args, root, timeoutMs, spec.environment, spec.initialization)
    try {
      await client.request("initialize", {
        processId: process.pid,
        clientInfo: { name: "croakcode-next" },
        rootUri: pathToFileURL(root).href,
        rootPath: root,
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
        initializationOptions: spec.initialization ? { ...spec.initialization } : undefined,
      })
      client.notify("initialized", {})
      if (this.disposed) fail("server_closed", "LSP 관리자가 종료됐다")
      const entry: LspEntry = { id: spec.id, root, client, documents: new Map() }
      this.entries.set(key, entry)
      return entry
    } catch (error) {
      await client.dispose().catch(() => {})
      throw error
    }
  }

  openDocument(entry: LspEntry, spec: ServerSpec, uri: string, text: string) {
    if (entry.client.isClosed()) fail("server_closed", "LSP 서버가 종료됐다")
    const previous = entry.documents.get(uri)
    if (previous && previous.languageId === spec.languageId && previous.text === text) return
    if (previous) {
      // 내용이 바뀐 파일은 full sync 대신 닫았다 다시 열어 서버 상태를 확실히 맞춘다.
      entry.client.notify("textDocument/didClose", { textDocument: { uri } })
      const version = previous.version + 1
      entry.client.notify("textDocument/didOpen", {
        textDocument: { uri, languageId: spec.languageId, version, text },
      })
      entry.documents.set(uri, { languageId: spec.languageId, version, text })
      return
    }
    entry.client.notify("textDocument/didOpen", {
      textDocument: { uri, languageId: spec.languageId, version: 1, text },
    })
    entry.documents.set(uri, { languageId: spec.languageId, version: 1, text })
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    await Promise.allSettled([...this.starting.values()])
    const entries = [...this.entries.values()]
    this.entries.clear()
    await Promise.allSettled(entries.map((entry) => entry.client.dispose()))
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
  const requestedPath = (args.filePath ?? "").trim()
  if (!requestedPath) fail("path_invalid", "filePath가 비어 있다")
  const cwd = options.cwd ?? process.cwd()
  const filePath = isAbsolute(requestedPath) ? requestedPath : resolve(cwd, requestedPath)
  if (!existsSync(filePath)) fail("file_missing", `파일을 찾을 수 없다: ${requestedPath}`)
  const spec = options.server ?? serverForFile(filePath, cwd)
  if (!spec) fail("server_missing", "이 파일 형식에 사용할 LSP 서버가 없다")
  if (args.query !== undefined && typeof args.query !== "string") fail("query_invalid", "query는 문자열이어야 한다")
  const command = resolveLspCommand(spec.command, cwd)
  if (!command) fail("server_missing", `LSP 서버를 찾을 수 없다: ${spec.command}.${installHint(spec.id)}`)
  const pos = POSITION_OPERATIONS.has(args.operation) ? position(args) : { line: 0, character: 0 }
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  let content: string
  try {
    content = readSource(filePath)
  } catch (error) {
    fail("file_unreadable", (error as Error).message)
  }

  const root = detectLspRoot(filePath, cwd, spec.id)
  const uri = pathToFileURL(filePath).href
  const manager = options.manager ?? new LspManager()
  const ownsManager = options.manager === undefined
  try {
    const entry = await manager.get(spec, command, root, timeoutMs)
    manager.openDocument(entry, spec, uri, content)
    const client = entry.client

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
    if (ownsManager) await manager.dispose()
  }
}
