/**
 * MCP(Model Context Protocol) 서버 클라이언트.
 *
 * 기존 croakcode는 `opencode.json`의 `mcp` 설정으로 로컬(stdio)·원격(Streamable HTTP)
 * 서버를 붙이고 그 도구를 모델에 노출한다. `next/`는 같은 경험을 작은 독립 구현으로
 * 제공한다. 로컬 서버는 셸을 거치지 않는 argv로 실행하고, 원격 서버는 JSON-RPC를
 * Streamable HTTP로 주고받는다. 설정 파일은 LSP와 같은 규칙(64KB·심볼릭 링크 거부·
 * UTF-8/NUL 검사)을 따르며, 복제 저장소의 프로젝트 설정은 신뢰 옵트인 없이는 읽지 않는다.
 */
import { spawn, type ChildProcess } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, lstatSync, readFileSync } from "node:fs"
import { isIP } from "node:net"
import { homedir } from "node:os"
import { dirname, isAbsolute, join, resolve } from "node:path"
import { configDir } from "./auth"

const CONFIG_MAX_BYTES = 64 * 1024
const DEFAULT_TIMEOUT_MS = 5_000
const MIN_TIMEOUT_MS = 1_000
const MAX_TIMEOUT_MS = 120_000
const MAX_TOOL_PAGES = 10
const MAX_TOOLS_PER_SERVER = 256
const MAX_RESOURCES_PER_SERVER = 256
const MAX_PROMPTS_PER_SERVER = 256
const MAX_LIST_PAGES = 10
const MAX_RESOURCE_TEXT_BYTES = 256 * 1024
const MAX_RESOURCE_TOTAL_BYTES = 1024 * 1024
const MAX_PROMPT_TEXT_BYTES = 256 * 1024
const MAX_PROMPT_TOTAL_BYTES = 512 * 1024
const MAX_HTTP_ERROR_BYTES = 4 * 1024
const MAX_HTTP_BODY_BYTES = 2 * 1024 * 1024
const MAX_SSE_BYTES = 4 * 1024 * 1024
const MAX_STDIO_LINE_BYTES = 4 * 1024 * 1024
const MAX_TOOL_DESCRIPTION_BYTES = 2 * 1024
const MAX_TOOL_SCHEMA_BYTES = 32 * 1024
const PROTOCOL_VERSION = "2024-11-05"
const CLIENT_INFO = { name: "croakcode-next", version: "0.1.0" }
const SERVER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

export class McpError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

export type McpLocalConfig = {
  type: "local"
  command: string[]
  environment?: Record<string, string>
  timeout: number
}

export type McpRemoteConfig = {
  type: "remote"
  url: string
  headers?: Record<string, string>
  timeout: number
}

export type McpServerConfig = McpLocalConfig | McpRemoteConfig

export type McpConfigSkip = { file: string; reason: "untrusted" }
export type McpConfigError = { file: string; message: string }

export type McpConfig = {
  servers: Record<string, McpServerConfig>
  files: string[]
  skipped: McpConfigSkip[]
  errors: McpConfigError[]
}

export type McpTool = {
  server: string
  /** 서버가 알린 원래 도구 이름. tools/call에 그대로 쓴다. */
  name: string
  /** 모델에 노출하는 충돌 없는 이름. */
  exposedName: string
  description: string
  inputSchema: Record<string, unknown>
}

export type McpResource = {
  server: string
  name: string
  uri: string
  description: string
  mimeType?: string
}

export type McpPromptArgument = {
  name: string
  description: string
  required: boolean
}

export type McpPrompt = {
  server: string
  name: string
  description: string
  arguments: McpPromptArgument[]
}

export type McpServerStatus = {
  name: string
  type: "local" | "remote"
  state: "connected" | "failed"
  tools: number
  resources: number
  prompts: number
  error?: string
}

export type McpRuntime = {
  tools: McpTool[]
  resources: McpResource[]
  prompts: McpPrompt[]
  servers: McpServerStatus[]
  files: string[]
  skipped: McpConfigSkip[]
  configErrors: McpConfigError[]
  errors: { server: string; message: string }[]
  call(exposedName: string, args: Record<string, unknown>): Promise<string>
  readResource(server: string, uri: string): Promise<string>
  getPrompt(server: string, name: string, args?: Record<string, string>): Promise<string>
  close(): Promise<void>
}

export function emptyMcpRuntime(): McpRuntime {
  return {
    tools: [],
    resources: [],
    prompts: [],
    servers: [],
    files: [],
    skipped: [],
    configErrors: [],
    errors: [],
    async call(name) {
      throw new McpError("tool_unknown", `MCP 도구를 찾을 수 없다: ${name}`)
    },
    async readResource(server, uri) {
      throw new McpError("transport", `MCP 서버가 연결되어 있지 않다: ${server} (${uri})`)
    },
    async getPrompt(server, name) {
      throw new McpError("transport", `MCP 서버가 연결되어 있지 않다: ${server} (${name})`)
    },
    async close() {},
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  return String(error)
}

function validTimeout(value: unknown, where: string): number {
  if (value === undefined) return DEFAULT_TIMEOUT_MS
  if (typeof value !== "number" || !Number.isInteger(value) || value < MIN_TIMEOUT_MS || value > MAX_TIMEOUT_MS) {
    throw new McpError(
      "config_invalid",
      `timeout 은 ${MIN_TIMEOUT_MS}~${MAX_TIMEOUT_MS} 사이의 정수여야 한다: ${where}`,
    )
  }
  return value
}

function validCommand(value: unknown, where: string): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new McpError("config_invalid", `command 는 비어 있지 않은 문자열 배열이어야 한다: ${where}`)
  }
  return value.map((part) => {
    if (typeof part !== "string" || !part.trim() || part.includes("\0")) {
      throw new McpError("config_invalid", `command 인자가 올바르지 않다: ${where}`)
    }
    return part
  })
}

function validEnvironment(value: unknown, where: string): Record<string, string> {
  if (!isRecord(value)) throw new McpError("config_invalid", `environment 는 객체여야 한다: ${where}`)
  const environment: Record<string, string> = {}
  for (const [key, item] of Object.entries(value)) {
    if (!key || key.includes("\0") || key.includes("=") || key.includes("\n") || key.includes("\r")) {
      throw new McpError("config_invalid", `environment 이름이 올바르지 않다: ${where}`)
    }
    if (typeof item !== "string" || item.includes("\0")) {
      throw new McpError("config_invalid", `environment 값은 문자열이어야 한다: ${where}`)
    }
    environment[key] = item
  }
  return environment
}

/** IPv4-mapped IPv6 주소를 IPv4 점 표기로 바꾼다. 해당하지 않으면 undefined. */
function mappedIPv4(host: string): string | undefined {
  for (const prefix of ["::ffff:", "0:0:0:0:0:ffff:"]) {
    if (!host.startsWith(prefix)) continue
    const tail = host.slice(prefix.length)
    if (isIP(tail) === 4) return tail
    const parts = tail.split(":")
    if (parts.length !== 2 || !parts.every((part) => /^[0-9a-f]{1,4}$/u.test(part))) return undefined
    const high = Number.parseInt(parts[0]!, 16)
    const low = Number.parseInt(parts[1]!, 16)
    return [high >> 8, high & 255, low >> 8, low & 255].join(".")
  }
  return undefined
}

function loopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/gu, "")
  if (host === "localhost") return true
  if (isIP(host) === 4) return host.startsWith("127.")
  if (isIP(host) === 6) {
    if (host === "::1" || host === "0:0:0:0:0:0:0:1") return true
    return mappedIPv4(host)?.startsWith("127.") ?? false
  }
  return false
}

function validRemote(raw: Record<string, unknown>, where: string): McpRemoteConfig {
  if (typeof raw.url !== "string" || !raw.url.trim()) {
    throw new McpError("config_invalid", `url 이 필요하다: ${where}`)
  }
  let url: URL
  try {
    url = new URL(raw.url)
  } catch {
    throw new McpError("config_invalid", `url 이 올바르지 않다: ${where}`)
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new McpError("config_invalid", `url 은 http(s)여야 한다: ${where}`)
  }
  if (url.username || url.password) {
    throw new McpError("config_invalid", `url 에 자격 증명을 넣을 수 없다: ${where}`)
  }
  if (url.hash) throw new McpError("config_invalid", `url 에 fragment 를 넣을 수 없다: ${where}`)
  // 평문 http는 로컬 서버에만 허용한다. 원격 MCP는 https를 쓴다.
  if (url.protocol === "http:" && !loopbackHost(url.hostname)) {
    throw new McpError("config_invalid", `원격 http MCP는 localhost/루프백에만 허용한다: ${where}`)
  }
  let headers: Record<string, string> | undefined
  if (raw.headers !== undefined) {
    if (!isRecord(raw.headers)) throw new McpError("config_invalid", `headers 는 객체여야 한다: ${where}`)
    headers = {}
    for (const [key, value] of Object.entries(raw.headers)) {
      if (!key || /[\s:]/u.test(key) || /[\u0000-\u001f\u007f]/u.test(key)) {
        throw new McpError("config_invalid", `header 이름이 올바르지 않다: ${where}`)
      }
      if (typeof value !== "string" || /[\u0000-\u0008\u000a-\u001f\u007f]/u.test(value)) {
        throw new McpError("config_invalid", `header 값이 올바르지 않다: ${where}`)
      }
      headers[key] = value
    }
  }
  if (raw.oauth !== undefined && raw.oauth !== false) {
    throw new McpError("config_invalid", `OAuth 원격 MCP는 아직 지원하지 않는다(oauth:false 로 끌 수 있다): ${where}`)
  }
  return { type: "remote", url: url.toString(), ...(headers ? { headers } : {}), timeout: validTimeout(raw.timeout, where) }
}

function parseServer(name: string, raw: unknown, file: string): McpServerConfig | null {
  if (!SERVER_NAME_RE.test(name)) {
    throw new McpError("config_invalid", `MCP 서버 이름이 올바르지 않다: ${name} (${file})`)
  }
  if (!isRecord(raw)) throw new McpError("config_invalid", `MCP 설정 항목이 객체가 아니다: ${name} (${file})`)
  if (raw.enabled !== undefined) {
    if (typeof raw.enabled !== "boolean") {
      throw new McpError("config_invalid", `enabled 는 불리언이어야 한다: ${name} (${file})`)
    }
    // enabled:false 는 앞서 읽은 같은 이름의 서버를 끄는 데도 쓸 수 있다.
    if (!raw.enabled) return null
  }
  let type = raw.type
  if (type === undefined) {
    if (raw.command !== undefined) type = "local"
    else if (raw.url !== undefined) type = "remote"
  }
  const where = `${name} (${file})`
  if (type === "local") {
    const environmentRaw = raw.environment ?? raw.env
    return {
      type: "local",
      command: validCommand(raw.command, where),
      ...(environmentRaw !== undefined ? { environment: validEnvironment(environmentRaw, where) } : {}),
      timeout: validTimeout(raw.timeout, where),
    }
  }
  if (type === "remote") return validRemote(raw, where)
  throw new McpError("config_invalid", `type 은 local 또는 remote 여야 한다: ${where}`)
}

function readConfigFile(file: string): unknown {
  const stat = lstatSync(file)
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new McpError("config_invalid", `MCP 설정이 일반 파일이 아니다: ${file}`)
  }
  if (stat.size > CONFIG_MAX_BYTES) throw new McpError("config_invalid", `MCP 설정이 너무 크다: ${file}`)
  const bytes = readFileSync(file)
  if (bytes.includes(0)) throw new McpError("config_invalid", `MCP 설정에 NUL 문자가 있다: ${file}`)
  let text: string
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    throw new McpError("config_invalid", `MCP 설정을 UTF-8로 읽을 수 없다: ${file}`)
  }
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new McpError("config_invalid", `MCP 설정 JSON이 올바르지 않다: ${file} (${messageOf(error)})`)
  }
}

type ConfigFile = { file: string; trusted: boolean }

function globalConfigFiles(): string[] {
  const home = homedir()
  const files = [join(home, ".config", "croakcode", "mcp.json"), join(home, ".croakcode", "mcp.json")]
  if (process.env.CROAK_CONFIG_DIR) files.push(join(configDir(), "mcp.json"))
  return files
}

function configFiles(cwd: string): ConfigFile[] {
  const files: ConfigFile[] = []
  if (process.env.CROAKCODE_DISABLE_GLOBAL_MCP !== "1") {
    for (const file of globalConfigFiles()) files.push({ file, trusted: true })
  }
  files.push({ file: join(cwd, ".opencode", "mcp.json"), trusted: false })
  const ancestors: string[] = []
  let dir = resolve(cwd)
  while (true) {
    ancestors.push(join(dir, ".croakcode", "mcp.json"))
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  for (const file of ancestors.reverse()) {
    if (!files.some((item) => item.file === file)) files.push({ file, trusted: false })
  }
  const explicit = process.env.CROAKCODE_MCP_CONFIG
  if (explicit) {
    const file = isAbsolute(explicit) ? explicit : resolve(cwd, explicit)
    if (!files.some((item) => item.file === file)) files.push({ file, trusted: true })
  }
  return files
}

function entriesOf(raw: unknown, file: string): Record<string, unknown> {
  if (!isRecord(raw)) throw new McpError("config_invalid", `MCP 설정은 객체여야 한다: ${file}`)
  for (const key of ["mcp", "servers", "mcpServers"]) {
    if (isRecord(raw[key])) return raw[key] as Record<string, unknown>
  }
  return raw
}

/** `.croakcode/mcp.json` 등에서 서버 정의를 읽는다. 잘못된 파일/항목은 건너뛰고 모은다. */
export function loadMcpConfig(cwd = process.cwd()): McpConfig {
  const config: McpConfig = { servers: {}, files: [], skipped: [], errors: [] }
  const trustProject = process.env.CROAKCODE_TRUST_PROJECT_MCP === "1"
  for (const { file, trusted } of configFiles(cwd)) {
    if (!existsSync(file)) continue
    if (!trusted && !trustProject) {
      config.skipped.push({ file, reason: "untrusted" })
      continue
    }
    let raw: unknown
    try {
      raw = readConfigFile(file)
    } catch (error) {
      config.errors.push({ file, message: messageOf(error) })
      continue
    }
    let entries: Record<string, unknown>
    try {
      entries = entriesOf(raw, file)
    } catch (error) {
      config.errors.push({ file, message: messageOf(error) })
      continue
    }
    config.files.push(file)
    for (const [name, value] of Object.entries(entries)) {
      try {
        const parsed = parseServer(name, value, file)
        if (parsed) config.servers[name] = parsed
        else delete config.servers[name]
      } catch (error) {
        config.errors.push({ file, message: `${name}: ${messageOf(error)}` })
      }
    }
  }
  return config
}

type JsonRpcError = { code: number; message: string; data?: unknown }
type JsonRpcMessage = {
  jsonrpc?: string
  id?: number | string | null
  method?: string
  params?: unknown
  result?: unknown
  error?: JsonRpcError
}

function rpcError(error: JsonRpcError): McpError {
  return new McpError("rpc", `MCP 오류 ${error.code}: ${error.message}`)
}

function sameId(value: unknown, id: number): boolean {
  return value === id || (typeof value === "string" && value === String(id))
}

function checkMessage(message: JsonRpcMessage, id: number): unknown {
  if (!sameId(message.id, id)) {
    throw new McpError("protocol", `MCP 응답 id가 다르다: ${String(message.id)} (기대 ${id})`)
  }
  if (message.error) throw rpcError(message.error)
  return message.result
}

async function readTextUpTo(
  response: Response,
  limit: number,
): Promise<{ text: string; truncated: boolean }> {
  if (!response.body) return { text: "", truncated: false }
  const reader = response.body.getReader()
  const parts: Uint8Array[] = []
  let size = 0
  let truncated = false
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      const remaining = limit - size
      if (value.byteLength > remaining) {
        if (remaining > 0) parts.push(value.subarray(0, remaining))
        size = limit
        truncated = true
        break
      }
      parts.push(value)
      size += value.byteLength
    }
  } finally {
    try {
      await reader.cancel()
    } catch {
      // 이미 닫힌 스트림은 무시한다.
    }
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const part of parts) {
    bytes.set(part, offset)
    offset += part.byteLength
  }
  return { text: new TextDecoder().decode(bytes), truncated }
}

async function readJsonBody(response: Response, what: string): Promise<unknown> {
  const { text, truncated } = await readTextUpTo(response, MAX_HTTP_BODY_BYTES)
  if (truncated) throw new McpError("protocol", `${what} 응답이 너무 크다`)
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new McpError("protocol", `${what} 응답이 JSON이 아니다`)
  }
}

type Client = {
  request(method: string, params: Record<string, unknown>, timeout: number): Promise<unknown>
  notify(method: string, params: Record<string, unknown>, timeout: number): Promise<void>
  close(): Promise<void>
}

class StdioClient implements Client {
  private child: ChildProcess
  private nextId = 1
  private pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }
  >()
  private stderr = ""
  private closed = false
  private exited = false
  private lineBuffer = ""

  constructor(command: string[], environment: Record<string, string> | undefined, cwd: string) {
    this.child = spawn(command[0], command.slice(1), {
      cwd,
      env: { ...process.env, ...environment },
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
    })
    this.child.stdout?.setEncoding("utf8")
    this.child.stdout?.on("data", (chunk: string) => this.onData(chunk))
    this.child.stderr?.setEncoding("utf8")
    this.child.stderr?.on("data", (chunk: string) => {
      this.stderr = `${this.stderr}${chunk}`.slice(-MAX_HTTP_ERROR_BYTES)
    })
    this.child.on("error", (error) => this.failAll(new McpError("transport", `MCP 프로세스 오류: ${error.message}`)))
    this.child.on("exit", () => {
      this.exited = true
      const suffix = this.stderr.trim() ? ` (${this.stderr.trim()})` : ""
      this.failAll(new McpError("transport", `MCP 프로세스가 종료됐다${suffix}`))
    })
    this.child.stdin?.on("error", (error) => this.failAll(new McpError("transport", `MCP 입력 오류: ${error.message}`)))
  }

  private onData(chunk: string): void {
    this.lineBuffer += chunk
    if (this.lineBuffer.length > MAX_STDIO_LINE_BYTES && this.lineBuffer.indexOf("\n") < 0) {
      this.lineBuffer = ""
      this.failAll(new McpError("protocol", "MCP stdio 한 줄이 너무 크다"))
      return
    }
    while (true) {
      const end = this.lineBuffer.indexOf("\n")
      if (end < 0) return
      const line = this.lineBuffer.slice(0, end).replace(/\r$/u, "")
      this.lineBuffer = this.lineBuffer.slice(end + 1)
      if (!line.trim() || line.length > MAX_STDIO_LINE_BYTES) continue
      let parsed: unknown
      try {
        parsed = JSON.parse(line) as unknown
      } catch {
        continue
      }
      for (const message of Array.isArray(parsed) ? parsed : [parsed]) {
        if (isRecord(message)) this.handleMessage(message as JsonRpcMessage)
      }
    }
  }

  private handleMessage(message: JsonRpcMessage): void {
    const rawId = (message as { id?: unknown }).id
    // 서버가 클라이언트에 요청하는 기능(roots/sampling 등)은 지원하지 않는다.
    // 요청 id가 진행 중인 클라이언트 요청 id와 같아도 응답으로 오인하지 않는다.
    if (typeof message.method === "string") {
      if (rawId !== undefined) {
        this.write({ jsonrpc: "2.0", id: rawId, error: { code: -32601, message: "method not supported" } })
      }
      return
    }
    let numericId: number | undefined
    if (typeof rawId === "number" && Number.isInteger(rawId)) numericId = rawId
    else if (typeof rawId === "string" && /^\d+$/u.test(rawId)) numericId = Number(rawId)
    if (numericId === undefined || !this.pending.has(numericId)) return
    const pending = this.pending.get(numericId)!
    this.pending.delete(numericId)
    clearTimeout(pending.timer)
    if (message.error) pending.reject(rpcError(message.error))
    else pending.resolve(message.result)
  }

  private write(message: unknown): void {
    if (this.closed || !this.child.stdin?.writable) return
    this.child.stdin.write(`${JSON.stringify(message)}\n`)
  }

  private failAll(error: Error): void {
    this.closed = true
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
    // 전송이 깨진 뒤 close()가 불리지 않아도 프로세스를 남기지 않는다.
    if (!this.exited && this.child.exitCode === null) this.child.kill("SIGTERM")
  }

  request(method: string, params: Record<string, unknown>, timeout: number): Promise<unknown> {
    if (this.closed) return Promise.reject(new McpError("transport", "MCP 프로세스가 닫혔다"))
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new McpError("timeout", `MCP 요청 시간 초과: ${method}`))
      }, timeout)
      this.pending.set(id, { resolve, reject, timer })
      this.write({ jsonrpc: "2.0", id, method, params })
    })
  }

  notify(method: string, params: Record<string, unknown>, _timeout: number): Promise<void> {
    if (this.closed) return Promise.reject(new McpError("transport", "MCP 프로세스가 닫혔다"))
    this.write({ jsonrpc: "2.0", method, params })
    return Promise.resolve()
  }

  async close(): Promise<void> {
    this.closed = true
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(new McpError("transport", "MCP 프로세스가 닫혔다"))
    }
    this.pending.clear()
    try {
      this.child.stdin?.end()
    } catch {
      // 이미 닫힌 입력은 무시한다.
    }
    if (this.exited || this.child.exitCode !== null) return
    this.child.kill("SIGTERM")
    await new Promise<void>((resolveClose) => {
      const timer = setTimeout(() => {
        if (!this.exited && this.child.exitCode === null) this.child.kill("SIGKILL")
        resolveClose()
      }, 500)
      this.child.once("exit", () => {
        clearTimeout(timer)
        resolveClose()
      })
    })
  }
}

function sseEvents(buffer: string): { events: string[]; rest: string } {
  const events: string[] = []
  let rest = buffer
  while (true) {
    const match = /\r?\n\r?\n/u.exec(rest)
    if (!match) break
    const block = rest.slice(0, match.index)
    rest = rest.slice(match.index + match[0].length)
    events.push(block)
  }
  return { events, rest }
}

function sseData(block: string): string {
  const data: string[] = []
  for (const line of block.split(/\r?\n/u)) {
    if (!line.startsWith("data:")) continue
    data.push(line.slice(5).replace(/^ /u, ""))
  }
  return data.join("\n")
}

function sseResult(block: string, id: number): { found: boolean; value?: unknown } {
  const data = sseData(block)
  if (!data || data === "[DONE]") return { found: false }
  let parsed: unknown
  try {
    parsed = JSON.parse(data) as unknown
  } catch {
    return { found: false }
  }
  const messages = Array.isArray(parsed) ? parsed : [parsed]
  for (const message of messages) {
    if (!isRecord(message) || !sameId(message.id, id)) continue
    if (message.error) throw rpcError(message.error as JsonRpcError)
    return { found: true, value: message.result }
  }
  return { found: false }
}

async function readSseResponse(response: Response, id: number, signal: AbortSignal): Promise<unknown> {
  if (!response.body) throw new McpError("protocol", "MCP SSE 응답 본문이 없다")
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_SSE_BYTES) throw new McpError("protocol", "MCP SSE 응답이 너무 크다")
      buffer += decoder.decode(value, { stream: true })
      const parsed = sseEvents(buffer)
      buffer = parsed.rest
      for (const block of parsed.events) {
        const result = sseResult(block, id)
        if (result.found) return result.value
      }
    }
    buffer += decoder.decode()
    if (buffer.trim()) {
      const result = sseResult(buffer, id)
      if (result.found) return result.value
    }
  } finally {
    try {
      await reader.cancel()
    } catch {
      // 이미 닫힌 스트림은 무시한다.
    }
  }
  if (signal.aborted) throw new McpError("timeout", "MCP 요청 시간 초과")
  throw new McpError("protocol", "MCP SSE 응답이 끝났지만 결과가 없다")
}

class HttpMcpClient implements Client {
  private nextId = 1
  private sessionId: string | undefined

  constructor(
    private readonly url: string,
    private readonly headers: Record<string, string> | undefined,
  ) {}

  private baseHeaders(): Record<string, string> {
    return {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      "mcp-protocol-version": PROTOCOL_VERSION,
      ...(this.headers ?? {}),
      ...(this.sessionId ? { "mcp-session-id": this.sessionId } : {}),
    }
  }

  private async send(body: unknown, timeout: number, signal: AbortSignal): Promise<Response> {
    const response = await fetch(this.url, {
      method: "POST",
      headers: this.baseHeaders(),
      body: JSON.stringify(body),
      signal,
      redirect: "error",
    })
    const session = response.headers.get("mcp-session-id")
    if (session) this.sessionId = session
    return response
  }

  private async errorOf(response: Response): Promise<McpError> {
    let text = ""
    try {
      const value = await readTextUpTo(response, MAX_HTTP_ERROR_BYTES)
      text = value.text.trim()
    } catch {
      // 본문을 읽지 못해도 상태 코드는 알린다.
    }
    return new McpError("http", `MCP HTTP ${response.status}${text ? `: ${text}` : ""}`)
  }

  async request(method: string, params: Record<string, unknown>, timeout: number): Promise<unknown> {
    const id = this.nextId++
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeout)
    try {
      const response = await this.send({ jsonrpc: "2.0", id, method, params }, timeout, controller.signal)
      if (!response.ok) throw await this.errorOf(response)
      const type = response.headers.get("content-type") ?? ""
      if (type.includes("text/event-stream")) return await readSseResponse(response, id, controller.signal)
      const parsed = await readJsonBody(response, "MCP")
      if (!isRecord(parsed) && !Array.isArray(parsed)) {
        throw new McpError("protocol", "MCP HTTP 응답이 객체가 아니다")
      }
      if (Array.isArray(parsed)) {
        const found = parsed.find((item) => isRecord(item) && sameId(item.id, id))
        if (!isRecord(found)) throw new McpError("protocol", "MCP 배치 응답에 요청 id가 없다")
        return checkMessage(found as JsonRpcMessage, id)
      }
      return checkMessage(parsed as JsonRpcMessage, id)
    } catch (error) {
      if (error instanceof McpError) throw error
      if (controller.signal.aborted) throw new McpError("timeout", `MCP 요청 시간 초과: ${method}`)
      throw new McpError("transport", `MCP HTTP 요청 실패: ${messageOf(error)}`)
    } finally {
      clearTimeout(timer)
    }
  }

  async notify(method: string, params: Record<string, unknown>, timeout: number): Promise<void> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeout)
    try {
      const response = await this.send({ jsonrpc: "2.0", method, params }, timeout, controller.signal)
      if (!response.ok && response.status !== 202 && response.status !== 204) throw await this.errorOf(response)
      try {
        await response.body?.cancel()
      } catch {
        // 본문이 없거나 이미 닫힌 경우는 무시한다.
      }
    } catch (error) {
      if (error instanceof McpError) throw error
      throw new McpError("transport", `MCP HTTP 알림 실패: ${messageOf(error)}`)
    } finally {
      clearTimeout(timer)
    }
  }

  async close(): Promise<void> {
    if (!this.sessionId) return
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 1_000)
    try {
      await fetch(this.url, {
        method: "DELETE",
        headers: this.baseHeaders(),
        signal: controller.signal,
        redirect: "error",
      })
    } catch {
      // 세션 종료는 best-effort다.
    } finally {
      clearTimeout(timer)
      this.sessionId = undefined
    }
  }
}

type RawTool = { name: string; description: string; inputSchema: Record<string, unknown> }

async function initialize(client: Client, timeout: number): Promise<void> {
  const result = await client.request(
    "initialize",
    {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: CLIENT_INFO,
    },
    timeout,
  )
  if (!isRecord(result)) throw new McpError("protocol", "MCP initialize 응답이 객체가 아니다")
  await client.notify("notifications/initialized", {}, timeout)
}

function clampUtf8(value: string, maxBytes: number): string {
  if (Buffer.byteLength(value, "utf8") <= maxBytes) return value
  let end = Math.min(value.length, maxBytes)
  while (end > 0 && Buffer.byteLength(value.slice(0, end), "utf8") > maxBytes) end--
  return value.slice(0, end)
}

function parseTool(raw: unknown): RawTool | null {
  if (!isRecord(raw) || typeof raw.name !== "string" || !raw.name.trim()) return null
  const rawDescription =
    typeof raw.description === "string" && raw.description.trim()
      ? raw.description
      : typeof raw.title === "string" && raw.title.trim()
        ? raw.title
        : raw.name
  const description =
    Buffer.byteLength(rawDescription, "utf8") > MAX_TOOL_DESCRIPTION_BYTES
      ? `${clampUtf8(rawDescription, MAX_TOOL_DESCRIPTION_BYTES)}…`
      : rawDescription
  let inputSchema = isRecord(raw.inputSchema) ? raw.inputSchema : { type: "object", properties: {} }
  try {
    if (Buffer.byteLength(JSON.stringify(inputSchema), "utf8") > MAX_TOOL_SCHEMA_BYTES) {
      inputSchema = { type: "object", properties: {}, additionalProperties: true }
    }
  } catch {
    inputSchema = { type: "object", properties: {}, additionalProperties: true }
  }
  return { name: raw.name, description, inputSchema }
}

async function listTools(client: Client, timeout: number, deadline = Date.now() + timeout): Promise<RawTool[]> {
  const tools: RawTool[] = []
  const seen = new Set<string>()
  let cursor: string | undefined
  for (let page = 0; page < MAX_TOOL_PAGES; page++) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw new McpError("timeout", "MCP 도구 목록 시간 초과")
    const result = await client.request("tools/list", cursor ? { cursor } : {}, Math.min(timeout, remaining))
    if (!isRecord(result)) throw new McpError("protocol", "MCP tools/list 응답이 객체가 아니다")
    if (!Array.isArray(result.tools)) throw new McpError("protocol", "MCP tools/list 응답에 tools 배열이 없다")
    for (const item of result.tools) {
      const tool = parseTool(item)
      if (!tool || seen.has(tool.name)) continue
      seen.add(tool.name)
      tools.push(tool)
      if (tools.length >= MAX_TOOLS_PER_SERVER) return tools
    }
    if (typeof result.nextCursor !== "string" || !result.nextCursor || seen.has(`cursor:${result.nextCursor}`)) break
    seen.add(`cursor:${result.nextCursor}`)
    cursor = result.nextCursor
  }
  return tools
}

function unsupportedMethod(error: unknown): boolean {
  return error instanceof McpError && error.code === "rpc" && /(?:-32601|method not found)/iu.test(error.message)
}

type RawResource = {
  name: string
  uri: string
  description: string
  mimeType?: string
}

type RawPrompt = {
  name: string
  description: string
  arguments: McpPromptArgument[]
}

function clampText(value: string, maxBytes: number): string {
  if (Buffer.byteLength(value, "utf8") <= maxBytes) return value
  return `${clampUtf8(value, maxBytes)}…`
}

function parseResource(raw: unknown): RawResource | null {
  if (!isRecord(raw) || typeof raw.uri !== "string" || !raw.uri.trim()) return null
  const name = typeof raw.name === "string" && raw.name.trim() ? raw.name : raw.uri
  return {
    name,
    uri: raw.uri,
    description:
      typeof raw.description === "string" ? clampUtf8(raw.description, MAX_TOOL_DESCRIPTION_BYTES) : "",
    ...(typeof raw.mimeType === "string" ? { mimeType: raw.mimeType } : {}),
  }
}

function parsePrompt(raw: unknown): RawPrompt | null {
  if (!isRecord(raw) || typeof raw.name !== "string" || !raw.name.trim()) return null
  const args: McpPromptArgument[] = []
  if (Array.isArray(raw.arguments)) {
    for (const item of raw.arguments) {
      if (!isRecord(item) || typeof item.name !== "string" || !item.name.trim()) continue
      if (args.some((argument) => argument.name === item.name)) continue
      args.push({
        name: item.name,
        description: typeof item.description === "string" ? clampUtf8(item.description, MAX_TOOL_DESCRIPTION_BYTES) : "",
        required: item.required === true,
      })
    }
  }
  return {
    name: raw.name,
    description:
      typeof raw.description === "string" ? clampUtf8(raw.description, MAX_TOOL_DESCRIPTION_BYTES) : "",
    arguments: args,
  }
}

async function listResources(client: Client, timeout: number, deadline = Date.now() + timeout): Promise<RawResource[]> {
  const resources: RawResource[] = []
  const seen = new Set<string>()
  let cursor: string | undefined
  for (let page = 0; page < MAX_LIST_PAGES; page++) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw new McpError("timeout", "MCP 리소스 목록 시간 초과")
    const result = await client.request("resources/list", cursor ? { cursor } : {}, Math.min(timeout, remaining))
    if (!isRecord(result)) throw new McpError("protocol", "MCP resources/list 응답이 객체가 아니다")
    if (!Array.isArray(result.resources)) {
      throw new McpError("protocol", "MCP resources/list 응답에 resources 배열이 없다")
    }
    for (const item of result.resources) {
      const resource = parseResource(item)
      if (!resource || seen.has(resource.uri)) continue
      seen.add(resource.uri)
      resources.push(resource)
      if (resources.length >= MAX_RESOURCES_PER_SERVER) return resources
    }
    if (typeof result.nextCursor !== "string" || !result.nextCursor || seen.has(`cursor:${result.nextCursor}`)) break
    seen.add(`cursor:${result.nextCursor}`)
    cursor = result.nextCursor
  }
  return resources
}

async function listPrompts(client: Client, timeout: number, deadline = Date.now() + timeout): Promise<RawPrompt[]> {
  const prompts: RawPrompt[] = []
  const seen = new Set<string>()
  let cursor: string | undefined
  for (let page = 0; page < MAX_LIST_PAGES; page++) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw new McpError("timeout", "MCP 프롬프트 목록 시간 초과")
    const result = await client.request("prompts/list", cursor ? { cursor } : {}, Math.min(timeout, remaining))
    if (!isRecord(result)) throw new McpError("protocol", "MCP prompts/list 응답이 객체가 아니다")
    if (!Array.isArray(result.prompts)) throw new McpError("protocol", "MCP prompts/list 응답에 prompts 배열이 없다")
    for (const item of result.prompts) {
      const prompt = parsePrompt(item)
      if (!prompt || seen.has(prompt.name)) continue
      seen.add(prompt.name)
      prompts.push(prompt)
      if (prompts.length >= MAX_PROMPTS_PER_SERVER) return prompts
    }
    if (typeof result.nextCursor !== "string" || !result.nextCursor || seen.has(`cursor:${result.nextCursor}`)) break
    seen.add(`cursor:${result.nextCursor}`)
    cursor = result.nextCursor
  }
  return prompts
}

function sanitizeName(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9_-]+/gu, "_").replace(/^_+|_+$/gu, "")
  return cleaned || "tool"
}

function hashName(value: string): string {
  return createHash("sha1").update(value).digest("hex").slice(0, 8)
}

function exposedName(server: string, tool: string): string {
  const raw = `${sanitizeName(server)}_${sanitizeName(tool)}`
  if (raw.length <= 64) return raw
  return `${raw.slice(0, 55)}_${hashName(`${server}\0${tool}`)}`
}

export function mcpToolSchema(tool: McpTool): unknown {
  const schema = tool.inputSchema
  return {
    type: "function",
    function: {
      name: tool.exposedName,
      description: `[MCP ${tool.server}] ${tool.description}`,
      parameters: {
        ...schema,
        type: "object",
        properties: isRecord(schema.properties) ? schema.properties : {},
      },
    },
  }
}

function contentText(content: unknown): string {
  if (!isRecord(content)) return JSON.stringify(content)
  if (typeof content.text === "string") return content.text
  if (content.type === "image") {
    const bytes = typeof content.data === "string" ? Math.ceil((content.data.length * 3) / 4) : 0
    return `[이미지${content.mimeType ? `: ${String(content.mimeType)}` : ""}${bytes ? `, ${bytes} bytes` : ""}]`
  }
  if (content.type === "audio") {
    return `[오디오${content.mimeType ? `: ${String(content.mimeType)}` : ""}]`
  }
  if (content.type === "resource") {
    const resource = isRecord(content.resource) ? content.resource : null
    if (resource && typeof resource.text === "string") return resource.text
    if (resource && typeof resource.uri === "string") return `[리소스: ${resource.uri}]`
    return "[리소스]"
  }
  if (content.type === "resource_link") {
    return `[링크: ${String(content.uri ?? "")}${typeof content.name === "string" ? ` (${content.name})` : ""}]`
  }
  try {
    return JSON.stringify(content)
  } catch {
    return String(content)
  }
}

function toolResult(result: unknown): string {
  if (result === undefined || result === null) return ""
  if (!isRecord(result)) return typeof result === "string" ? result : JSON.stringify(result)
  const parts: string[] = []
  if (Array.isArray(result.content)) {
    for (const content of result.content) {
      const text = contentText(content)
      if (text) parts.push(text)
    }
  }
  if (result.structuredContent !== undefined) {
    try {
      parts.push(JSON.stringify(result.structuredContent))
    } catch {
      parts.push(String(result.structuredContent))
    }
  }
  const text = parts.join("\n")
  if (result.isError === true) return `오류: ${text || "MCP 도구가 오류를 보고했다"}`
  return text
}

function resourceResult(result: unknown): string {
  if (!isRecord(result)) throw new McpError("protocol", "MCP resources/read 응답이 객체가 아니다")
  const items = Array.isArray(result.contents) ? result.contents : [result.contents]
  const parts: string[] = []
  let total = 0
  let truncated = false
  for (const item of items) {
    if (total >= MAX_RESOURCE_TOTAL_BYTES) {
      truncated = true
      break
    }
    if (!isRecord(item)) continue
    let part = ""
    if (typeof item.text === "string") part = clampText(item.text, MAX_RESOURCE_TEXT_BYTES)
    else if (typeof item.blob === "string") {
      const bytes = Math.ceil((item.blob.length * 3) / 4)
      part = `[바이너리 리소스${typeof item.mimeType === "string" ? `: ${item.mimeType}` : ""}, ${bytes} bytes]`
    }
    if (!part) continue
    const remaining = MAX_RESOURCE_TOTAL_BYTES - total
    if (Buffer.byteLength(part, "utf8") > remaining) {
      part = `${clampUtf8(part, remaining)}…`
      truncated = true
    }
    parts.push(part)
    total += Buffer.byteLength(part, "utf8")
  }
  if (truncated) parts.push("[리소스가 너무 커서 일부만 표시했다]")
  return parts.join("\n")
}

function promptResult(result: unknown): string {
  if (!isRecord(result)) throw new McpError("protocol", "MCP prompts/get 응답이 객체가 아니다")
  if (!Array.isArray(result.messages)) throw new McpError("protocol", "MCP prompts/get 응답에 messages 배열이 없다")
  const parts: string[] = []
  let total = 0
  let truncated = false
  for (const message of result.messages) {
    if (total >= MAX_PROMPT_TOTAL_BYTES) {
      truncated = true
      break
    }
    if (!isRecord(message) || !isRecord(message.content)) continue
    const content = message.content
    let part = ""
    if (typeof content.text === "string") part = clampText(content.text, MAX_PROMPT_TEXT_BYTES)
    else if (content.type === "image") part = "[이미지]"
    else if (content.type === "audio") part = "[오디오]"
    else if (content.type === "resource") part = contentText(content)
    if (!part) continue
    const remaining = MAX_PROMPT_TOTAL_BYTES - total
    if (Buffer.byteLength(part, "utf8") > remaining) {
      part = `${clampUtf8(part, remaining)}…`
      truncated = true
    }
    parts.push(part)
    total += Buffer.byteLength(part, "utf8")
  }
  if (truncated) parts.push("[프롬프트가 너무 커서 일부만 표시했다]")
  return parts.join("\n")
}

type Connection = { client: Client; timeout: number }

export type ConnectMcpOptions = {
  cwd?: string
  /** 내장·플러그인 도구 이름. MCP 도구가 같은 이름을 쓰면 노출하지 않는다. */
  reservedTools?: string[]
  config?: McpConfig
}

/** 설정된 MCP 서버에 병렬로 붙고 도구 목록을 모은다. 한 서버 실패는 다른 서버를 막지 않는다. */
export async function connectMcp(options: ConnectMcpOptions = {}): Promise<McpRuntime> {
  const cwd = options.cwd ?? process.cwd()
  const config = options.config ?? loadMcpConfig(cwd)
  const connections = new Map<string, Connection>()
  const used = new Set(options.reservedTools ?? [])
  const runtime: McpRuntime = {
    tools: [],
    resources: [],
    prompts: [],
    servers: [],
    files: [...config.files],
    skipped: [...config.skipped],
    configErrors: [...config.errors],
    errors: [],
    async call(name, args) {
      const tool = runtime.tools.find((item) => item.exposedName === name)
      if (!tool) throw new McpError("tool_unknown", `MCP 도구를 찾을 수 없다: ${name}`)
      const connection = connections.get(tool.server)
      if (!connection) throw new McpError("transport", `MCP 서버가 연결되어 있지 않다: ${tool.server}`)
      const result = await connection.client.request(
        "tools/call",
        { name: tool.name, arguments: args },
        connection.timeout,
      )
      return toolResult(result)
    },
    async readResource(server, uri) {
      const connection = connections.get(server)
      if (!connection) throw new McpError("transport", `MCP 서버가 연결되어 있지 않다: ${server}`)
      const result = await connection.client.request("resources/read", { uri }, connection.timeout)
      return resourceResult(result)
    },
    async getPrompt(server, name, args) {
      const connection = connections.get(server)
      if (!connection) throw new McpError("transport", `MCP 서버가 연결되어 있지 않다: ${server}`)
      const result = await connection.client.request(
        "prompts/get",
        { name, ...(args ? { arguments: args } : {}) },
        connection.timeout,
      )
      return promptResult(result)
    },
    async close() {
      await Promise.all([...connections.values()].map((connection) => connection.client.close()))
      connections.clear()
    },
  }

  const settled = await Promise.all(
    Object.entries(config.servers).map(async ([name, server]) => {
      let client: Client | undefined
      try {
        client =
          server.type === "local"
            ? new StdioClient(server.command, server.environment, cwd)
            : new HttpMcpClient(server.url, server.headers)
        const deadline = Date.now() + server.timeout
        await initialize(client, Math.max(1, deadline - Date.now()))
        let tools: RawTool[] = []
        try {
          tools = await listTools(client, server.timeout, deadline)
        } catch (error) {
          // 리소스/프롬프트만 제공하는 서버도 연결을 유지한다.
          if (!unsupportedMethod(error)) throw error
        }
        const extraErrors: string[] = []
        let resources: RawResource[] = []
        let prompts: RawPrompt[] = []
        try {
          resources = await listResources(client, server.timeout, deadline)
        } catch (error) {
          if (!unsupportedMethod(error)) extraErrors.push(`리소스 목록: ${messageOf(error)}`)
        }
        try {
          prompts = await listPrompts(client, server.timeout, deadline)
        } catch (error) {
          if (!unsupportedMethod(error)) extraErrors.push(`프롬프트 목록: ${messageOf(error)}`)
        }
        return { name, server, client, tools, resources, prompts, extraErrors }
      } catch (error) {
        await client?.close()
        return { name, server, error: messageOf(error) }
      }
    }),
  )

  for (const item of settled) {
    if ("error" in item) {
      runtime.servers.push({
        name: item.name,
        type: item.server.type,
        state: "failed",
        tools: 0,
        resources: 0,
        prompts: 0,
        error: item.error,
      })
      continue
    }
    connections.set(item.name, { client: item.client, timeout: item.server.timeout })
    const accepted: McpTool[] = []
    for (const raw of item.tools) {
      let name = exposedName(item.name, raw.name)
      if (used.has(name)) name = exposedName(item.name, `${raw.name}_${hashName(`${item.name}\0${raw.name}`)}`)
      if (used.has(name)) {
        runtime.errors.push({ server: item.name, message: `도구 이름이 겹쳐 건너뛴다: ${raw.name} (${name})` })
        continue
      }
      used.add(name)
      accepted.push({
        server: item.name,
        name: raw.name,
        exposedName: name,
        description: raw.description,
        inputSchema: raw.inputSchema,
      })
    }
    runtime.tools.push(...accepted)
    for (const resource of item.resources) runtime.resources.push({ server: item.name, ...resource })
    for (const prompt of item.prompts) runtime.prompts.push({ server: item.name, ...prompt })
    for (const message of item.extraErrors) runtime.errors.push({ server: item.name, message })
    runtime.servers.push({
      name: item.name,
      type: item.server.type,
      state: "connected",
      tools: accepted.length,
      resources: item.resources.length,
      prompts: item.prompts.length,
    })
  }
  runtime.tools.sort((a, b) => a.exposedName.localeCompare(b.exposedName))
  runtime.resources.sort((a, b) => `${a.server}\0${a.uri}`.localeCompare(`${b.server}\0${b.uri}`))
  runtime.prompts.sort((a, b) => `${a.server}\0${a.name}`.localeCompare(`${b.server}\0${b.name}`))
  runtime.servers.sort((a, b) => a.name.localeCompare(b.name))
  return runtime
}
