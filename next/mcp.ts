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
import { createHash, randomBytes } from "node:crypto"
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { createServer } from "node:http"
import { isIP } from "node:net"
import { homedir } from "node:os"
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path"
import { pathToFileURL } from "node:url"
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

export type McpOAuthConfig = {
  clientId?: string
  clientSecret?: string
  scope?: string
  callbackPort?: number
  redirectUri?: string
}

export type McpRemoteConfig = {
  type: "remote"
  url: string
  headers?: Record<string, string>
  oauth?: false | McpOAuthConfig
  allowInsecureHttp?: true
  timeout: number
}

export type McpServerConfig = McpLocalConfig | McpRemoteConfig

export type McpConfigSkip = { file: string; reason: "untrusted" | "unsafe" }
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
  state: "connected" | "failed" | "needs_auth"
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
  /** 설정이 바뀌었거나 OAuth 인증 뒤 서버 하나를 다시 연결한다. */
  reconnect(server: string): Promise<void>
  /** roots 목록이 바뀌었음을 연결된 서버에 알린다. */
  notifyRootsChanged(): Promise<void>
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
    async reconnect(server) {
      throw new McpError("config_invalid", `MCP 서버 설정을 찾을 수 없다: ${server}`)
    },
    async notifyRootsChanged() {},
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

/** RFC 1918 사설 IPv4 주소인지 본다. 이름과 IPv6는 받지 않는다. 이름은 다른 주소로 풀릴 수 있다. */
function privateIPv4Host(hostname: string): boolean {
  if (isIP(hostname) !== 4) return false
  const [a, b] = hostname.split(".").map(Number)
  return a === 10 || (a === 172 && b! >= 16 && b! <= 31) || (a === 192 && b === 168)
}

/** OAuth 설정. 값은 모두 선택이며, 없으면 동적 클라이언트 등록과 기본 콜백 포트를 쓴다. */
function validOAuth(value: unknown, where: string): McpOAuthConfig {
  if (!isRecord(value)) throw new McpError("config_invalid", `oauth 는 false 또는 객체여야 한다: ${where}`)
  const oauth: McpOAuthConfig = {}
  for (const key of ["clientId", "clientSecret", "scope"] as const) {
    const item = value[key]
    if (item === undefined) continue
    if (typeof item !== "string" || !item || /[\u0000-\u001f\u007f]/u.test(item)) {
      throw new McpError("config_invalid", `oauth.${key} 는 문자열이어야 한다: ${where}`)
    }
    oauth[key] = item
  }
  if (value.callbackPort !== undefined) {
    const port = value.callbackPort
    if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new McpError("config_invalid", `oauth.callbackPort 는 1~65535 사이의 정수여야 한다: ${where}`)
    }
    oauth.callbackPort = port
  }
  if (value.redirectUri !== undefined) {
    if (typeof value.redirectUri !== "string" || !value.redirectUri.trim()) {
      throw new McpError("config_invalid", `oauth.redirectUri 는 문자열이어야 한다: ${where}`)
    }
    let redirect: URL
    try {
      redirect = new URL(value.redirectUri)
    } catch {
      throw new McpError("config_invalid", `oauth.redirectUri 가 올바르지 않다: ${where}`)
    }
    if (redirect.protocol !== "http:" || !loopbackHost(redirect.hostname)) {
      throw new McpError("config_invalid", `oauth.redirectUri 는 루프백 http 주소여야 한다: ${where}`)
    }
    if (redirect.username || redirect.password || redirect.hash) {
      throw new McpError("config_invalid", `oauth.redirectUri 에 자격 증명·fragment 를 넣을 수 없다: ${where}`)
    }
    oauth.redirectUri = redirect.toString()
  }
  return oauth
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
  if (raw.allowInsecureHttp !== undefined && typeof raw.allowInsecureHttp !== "boolean") {
    throw new McpError("config_invalid", `allowInsecureHttp 는 불리언이어야 한다: ${where}`)
  }
  // 평문 http는 토큰이 그대로 오간다. 루프백과, 사용자가 명시한 사설 주소에만 허용한다.
  const insecure = url.protocol === "http:" && !loopbackHost(url.hostname)
  if (insecure && !privateIPv4Host(url.hostname)) {
    throw new McpError("config_invalid", `원격 http MCP는 localhost/루프백과 사설 IPv4 주소에만 허용한다: ${where}`)
  }
  if (insecure && raw.allowInsecureHttp !== true) {
    throw new McpError("config_invalid", `사설 주소의 http MCP는 allowInsecureHttp: true 를 적어야 한다: ${where}`)
  }
  if (insecure && raw.oauth !== false) {
    throw new McpError("config_invalid", `평문 http MCP에는 oauth: false 를 함께 적어야 한다: ${where}`)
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
  let oauth: McpOAuthConfig | undefined
  if (raw.oauth !== undefined && raw.oauth !== false) {
    oauth = validOAuth(raw.oauth, where)
  }
  return {
    type: "remote",
    url: url.toString(),
    ...(headers ? { headers } : {}),
    ...(oauth ? { oauth } : {}),
    ...(raw.oauth === false ? { oauth: false as const } : {}),
    ...(insecure ? { allowInsecureHttp: true as const } : {}),
    timeout: validTimeout(raw.timeout, where),
  }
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

type ConfigFile = { file: string; trusted: boolean; root?: string }

function globalConfigFiles(): string[] {
  const home = homedir()
  const files = [join(home, ".config", "croakcode", "mcp.json"), join(home, ".croakcode", "mcp.json")]
  if (process.env.CROAK_CONFIG_DIR) files.push(join(configDir(), "mcp.json"))
  return files
}

/** 프로젝트 설정을 신뢰할 수 있는 상위 경계. 저장소 밖의 상위 디렉터리는 읽지 않는다. */
function projectRoot(cwd: string): string {
  let dir = resolve(cwd)
  while (true) {
    if (existsSync(join(dir, ".git"))) return dir
    const parent = dirname(dir)
    if (parent === dir) return resolve(cwd)
    dir = parent
  }
}

function projectDirs(cwd: string, root: string): string[] {
  const dirs: string[] = []
  let dir = resolve(cwd)
  while (true) {
    dirs.push(dir)
    if (dir === root) break
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return dirs.reverse()
}

function configFiles(cwd: string): ConfigFile[] {
  const files: ConfigFile[] = []
  const globals = globalConfigFiles()
  const globalSet = new Set(globals)
  const disabled = process.env.CROAKCODE_DISABLE_GLOBAL_MCP === "1"
  if (!disabled) {
    for (const file of globals) files.push({ file, trusted: true })
  }
  const root = projectRoot(cwd)
  const current = resolve(cwd)
  for (const dir of projectDirs(cwd, root)) {
    const opencode = join(dir, ".opencode", "mcp.json")
    const croak = join(dir, ".croakcode", "mcp.json")
    if (dir === current && !(disabled && globalSet.has(opencode))) {
      files.push({ file: opencode, trusted: false, root })
    }
    if (!(disabled && globalSet.has(croak))) files.push({ file: croak, trusted: false, root })
  }
  const explicit = process.env.CROAKCODE_MCP_CONFIG
  if (explicit) {
    const file = isAbsolute(explicit) ? explicit : resolve(cwd, explicit)
    if (!files.some((item) => item.file === file)) files.push({ file, trusted: true })
  }
  return files
}

function realPath(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

function worldWritable(path: string): boolean {
  try {
    const stat = statSync(path)
    return stat.isDirectory() && (stat.mode & 0o002) !== 0
  } catch {
    return false
  }
}

/** 프로젝트 설정 경로가 repo root 안에 있고, root 부터 설정 디렉터리까지 world-writable 이 아닌지 확인한다. */
function trustedProjectFile(file: string, root: string): boolean {
  const base = realPath(dirname(file))
  const realRoot = realPath(root)
  if (base !== realRoot && !base.startsWith(`${realRoot}${sep}`)) return false
  let dir = base
  while (true) {
    if (worldWritable(dir)) return false
    if (dir === realRoot) return true
    const parent = dirname(dir)
    if (parent === dir || !parent.startsWith(realRoot)) return false
    dir = parent
  }
}

function entriesOf(raw: unknown, file: string): Record<string, unknown> {
  if (!isRecord(raw)) throw new McpError("config_invalid", `MCP 설정은 객체여야 한다: ${file}`)
  for (const key of ["mcp", "servers", "mcpServers"]) {
    if (isRecord(raw[key])) return raw[key] as Record<string, unknown>
  }
  return raw
}

/** `mcp add --global`이 쓰는 전역 설정 파일. 로더가 읽는 경로와 맞춘다. */
export function globalMcpConfigPath(): string {
  if (process.env.CROAK_CONFIG_DIR) return join(configDir(), "mcp.json")
  return join(homedir(), ".config", "croakcode", "mcp.json")
}

/** `mcp add`가 기본으로 쓰는 프로젝트 설정 파일. */
export function projectMcpConfigPath(cwd = process.cwd()): string {
  return join(resolve(cwd), ".croakcode", "mcp.json")
}

export type McpServerDraft =
  | {
      type: "local"
      command: string[]
      environment?: Record<string, string>
      timeout?: number
    }
  | {
      type: "remote"
      url: string
      headers?: Record<string, string>
      oauth?: false | McpOAuthConfig
      timeout?: number
    }

export type AddMcpServerInput = {
  name: string
  server: McpServerDraft
  cwd?: string
  /** 전역 설정에 추가한다. `file`이 있으면 무시한다. */
  global?: boolean
  /** 명시한 설정 파일. 상대 경로는 cwd 기준이다. */
  file?: string
  /** 같은 이름이 있으면 교체한다. */
  force?: boolean
}

export type AddMcpServerResult = { file: string; mode: "add" | "replace" }

function configTarget(input: AddMcpServerInput): string {
  const cwd = input.cwd ?? process.cwd()
  if (input.file) return isAbsolute(input.file) ? input.file : resolve(cwd, input.file)
  if (input.global) return globalMcpConfigPath()
  return projectMcpConfigPath(cwd)
}

function configDocument(file: string): { root: Record<string, unknown>; wrapper: string | null } {
  if (!existsSync(file)) return { root: {}, wrapper: null }
  const raw = readConfigFile(file)
  if (!isRecord(raw)) throw new McpError("config_invalid", `MCP 설정은 객체여야 한다: ${file}`)
  for (const candidate of ["mcp", "servers", "mcpServers"]) {
    if (isRecord(raw[candidate])) return { root: raw, wrapper: candidate }
  }
  return { root: raw, wrapper: null }
}

function serverDocument(server: McpServerConfig): Record<string, unknown> {
  if (server.type === "local") {
    return {
      type: "local",
      command: server.command,
      ...(server.environment ? { environment: server.environment } : {}),
      timeout: server.timeout,
    }
  }
  return {
    type: "remote",
    url: server.url,
    ...(server.headers ? { headers: server.headers } : {}),
    ...(server.oauth === false ? { oauth: false } : server.oauth ? { oauth: server.oauth } : {}),
    timeout: server.timeout,
  }
}

function writeConfigAtomic(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`
  try {
    writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 })
    renameSync(tmp, file)
  } catch (error) {
    rmSync(tmp, { force: true })
    throw new McpError("config_write", `MCP 설정을 저장하지 못했다: ${file} (${messageOf(error)})`)
  }
}

/** 검증한 MCP 서버 하나를 기존 설정 파일에 더하거나 교체한다. 파일의 기존 항목은 보존한다. */
export function addMcpServer(input: AddMcpServerInput): AddMcpServerResult {
  const file = configTarget(input)
  if (!SERVER_NAME_RE.test(input.name)) {
    throw new McpError("config_invalid", `MCP 서버 이름이 올바르지 않다: ${input.name}`)
  }
  const parsed = parseServer(input.name, input.server, file)
  if (!parsed) throw new McpError("config_invalid", `비활성화된 서버는 추가할 수 없다: ${input.name}`)
  const document = configDocument(file)
  const wrapper = document.wrapper
  const entries = wrapper ? (document.root[wrapper] as Record<string, unknown>) : document.root
  if (entries[input.name] !== undefined && !input.force) {
    throw new McpError("config_exists", `MCP 서버가 이미 있다: ${input.name} (${file})`)
  }
  if (!wrapper && ["mcp", "servers", "mcpServers"].includes(input.name) && Object.keys(entries).length > 0) {
    throw new McpError("config_invalid", `예약된 MCP 설정 키라 서버 이름으로 쓸 수 없다: ${input.name}`)
  }
  const mode = entries[input.name] === undefined ? "add" : "replace"
  const next = { ...entries, [input.name]: serverDocument(parsed) }
  const freshDocument = !wrapper && Object.keys(entries).length === 0
  if (!wrapper && (freshDocument || ["mcp", "servers", "mcpServers"].includes(input.name))) {
    writeConfigAtomic(file, { mcpServers: next })
  } else if (wrapper) {
    writeConfigAtomic(file, { ...document.root, [wrapper]: next })
  } else {
    writeConfigAtomic(file, next)
  }
  return { file, mode }
}

/** `.croakcode/mcp.json` 등에서 서버 정의를 읽는다. 잘못된 파일/항목은 건너뛰고 모은다. */
export function loadMcpConfig(cwd = process.cwd()): McpConfig {
  const config: McpConfig = { servers: {}, files: [], skipped: [], errors: [] }
  const trustProject = process.env.CROAKCODE_TRUST_PROJECT_MCP === "1"
  for (const { file, trusted, root } of configFiles(cwd)) {
    if (!existsSync(file)) continue
    if (!trusted && !trustProject) {
      config.skipped.push({ file, reason: "untrusted" })
      continue
    }
    if (!trusted && root && !trustedProjectFile(file, root)) {
      config.skipped.push({ file, reason: "unsafe" })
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

// --- OAuth ------------------------------------------------------------------
//
// 원격 MCP 서버의 OAuth(PKCE + 동적 클라이언트 등록)를 지원한다. 토큰은
// `~/.config/croak/mcp-auth.json`(mode 600)에 서버 URL과 함께 저장하고, URL이
// 바뀌면 이전 자격 증명을 쓰지 않는다. 로그에는 토큰을 남기지 않는다.

const OAUTH_CALLBACK_PATH = "/mcp/oauth/callback"
const OAUTH_CALLBACK_PORT = 19876
const OAUTH_CALLBACK_TIMEOUT_MS = 5 * 60 * 1000
const OAUTH_TOKEN_EARLY_MS = 60 * 1000
const MCP_AUTH_FILE = "mcp-auth.json"
const MCP_AUTH_MAX_BYTES = 256 * 1024

type McpAuthTokens = {
  accessToken: string
  refreshToken?: string
  /** epoch seconds */
  expiresAt?: number
  scope?: string
}

type TokenAuthMethod = "client_secret_basic" | "client_secret_post"

type McpAuthClient = { clientId: string; clientSecret?: string; tokenAuthMethod?: TokenAuthMethod }

type McpAuthEntry = {
  url: string
  client?: McpAuthClient
  tokens?: McpAuthTokens
  tokenEndpoint?: string
}

type McpAuthStore = { version: 1; servers: Record<string, McpAuthEntry> }

export type McpAuthStatus = "authenticated" | "expired" | "not_authenticated"

export function mcpAuthFile(): string {
  return join(configDir(), MCP_AUTH_FILE)
}

function tokenAuthMethod(value: unknown): TokenAuthMethod | undefined {
  return value === "client_secret_basic" || value === "client_secret_post" ? value : undefined
}

function authEntry(raw: unknown): McpAuthEntry | undefined {
  if (!isRecord(raw) || typeof raw.url !== "string" || !raw.url) return undefined
  const entry: McpAuthEntry = { url: raw.url }
  if (isRecord(raw.client) && typeof raw.client.clientId === "string" && raw.client.clientId) {
    const method = tokenAuthMethod(raw.client.tokenAuthMethod)
    entry.client = {
      clientId: raw.client.clientId,
      ...(typeof raw.client.clientSecret === "string" ? { clientSecret: raw.client.clientSecret } : {}),
      ...(method ? { tokenAuthMethod: method } : {}),
    }
  }
  if (
    isRecord(raw.tokens) &&
    typeof raw.tokens.accessToken === "string" &&
    raw.tokens.accessToken
  ) {
    entry.tokens = {
      accessToken: raw.tokens.accessToken,
      ...(typeof raw.tokens.refreshToken === "string" ? { refreshToken: raw.tokens.refreshToken } : {}),
      ...(typeof raw.tokens.expiresAt === "number" && Number.isFinite(raw.tokens.expiresAt)
        ? { expiresAt: raw.tokens.expiresAt }
        : {}),
      ...(typeof raw.tokens.scope === "string" ? { scope: raw.tokens.scope } : {}),
    }
  }
  if (typeof raw.tokenEndpoint === "string") entry.tokenEndpoint = raw.tokenEndpoint
  return entry
}

function readAuthStore(): McpAuthStore {
  const empty: McpAuthStore = { version: 1, servers: {} }
  const file = mcpAuthFile()
  try {
    const stat = lstatSync(file)
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MCP_AUTH_MAX_BYTES) return empty
    const bytes = readFileSync(file)
    if (bytes.includes(0)) return empty
    const parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown
    if (!isRecord(parsed) || !isRecord(parsed.servers)) return empty
    const store: McpAuthStore = { version: 1, servers: {} }
    for (const [name, value] of Object.entries(parsed.servers)) {
      if (!SERVER_NAME_RE.test(name)) continue
      const entry = authEntry(value)
      if (entry) store.servers[name] = entry
    }
    return store
  } catch {
    return empty
  }
}

function writeAuthStore(store: McpAuthStore): void {
  mkdirSync(configDir(), { recursive: true, mode: 0o700 })
  const file = mcpAuthFile()
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`
  try {
    writeFileSync(tmp, JSON.stringify(store, null, 2) + "\n", { mode: 0o600 })
    renameSync(tmp, file)
  } catch (error) {
    rmSync(tmp, { force: true })
    throw new McpError("auth_store", `MCP 인증 저장소를 쓰지 못했다: ${file} (${messageOf(error)})`)
  }
}

function sleepSync(ms: number): void {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
  } catch {
    const end = Date.now() + ms
    while (Date.now() < end) {
      // Atomics.wait 를 쓸 수 없는 환경의 짧은 대기.
    }
  }
}

const AUTH_LOCK_TIMEOUT_MS = 2_000
const AUTH_LOCK_STALE_MS = 10_000

/** 여러 croakcode 프로세스가 같은 인증 저장소를 read-modify-write 하지 않도록 잠근다. */
function withAuthStoreLock<T>(fn: () => T): T {
  mkdirSync(configDir(), { recursive: true, mode: 0o700 })
  const lock = `${mcpAuthFile()}.lock`
  const deadline = Date.now() + AUTH_LOCK_TIMEOUT_MS
  while (true) {
    try {
      writeFileSync(lock, `${process.pid}\n`, { flag: "wx", mode: 0o600 })
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw new McpError("auth_store", `MCP 인증 저장소를 잠그지 못했다: ${lock} (${messageOf(error)})`)
      }
      try {
        const stat = statSync(lock)
        if (Date.now() - stat.mtimeMs > AUTH_LOCK_STALE_MS) {
          rmSync(lock, { force: true })
          continue
        }
      } catch {
        // 잠금이 방금 사라졌으면 다시 시도한다.
      }
      if (Date.now() >= deadline) {
        throw new McpError("auth_store", `MCP 인증 저장소 잠금 시간 초과: ${lock}`)
      }
      sleepSync(20 + Math.floor(Math.random() * 30))
    }
  }
  try {
    return fn()
  } finally {
    rmSync(lock, { force: true })
  }
}

function mutateAuthStore(fn: (store: McpAuthStore) => void): void {
  withAuthStoreLock(() => {
    const store = readAuthStore()
    fn(store)
    writeAuthStore(store)
  })
}

function authEntryFor(name: string, url: string): McpAuthEntry | undefined {
  const entry = readAuthStore().servers[name]
  return entry && entry.url === url ? entry : undefined
}

/** `/mcp` 목록·TUI 에서 보여 줄 OAuth 상태. */
export function mcpAuthStatus(name: string, url?: string): McpAuthStatus {
  const entry = readAuthStore().servers[name]
  if (!entry || (url !== undefined && entry.url !== url) || !entry.tokens) return "not_authenticated"
  if (entry.tokens.expiresAt !== undefined && entry.tokens.expiresAt * 1000 <= Date.now()) return "expired"
  return "authenticated"
}

export function hasMcpAuth(name: string): boolean {
  return mcpAuthStatus(name) !== "not_authenticated"
}

export function removeMcpAuth(name: string): void {
  mutateAuthStore((store) => {
    delete store.servers[name]
  })
}

export type McpAuthSummary = {
  name: string
  url: string
  status: McpAuthStatus
  expiresAt?: number
  scope?: string
  hasAccessToken: boolean
  hasClient: boolean
  hasRefreshToken: boolean
}

/** 토큰 원문 없이 CLI 목록·디버그에 보여 줄 OAuth 저장 상태. */
export function mcpAuthSummary(name: string): McpAuthSummary | null {
  const entry = readAuthStore().servers[name]
  if (!entry) return null
  const status = mcpAuthStatus(name)
  return {
    name,
    url: entry.url,
    status,
    ...(entry.tokens?.expiresAt !== undefined ? { expiresAt: entry.tokens.expiresAt } : {}),
    ...(entry.tokens?.scope ? { scope: entry.tokens.scope } : {}),
    hasAccessToken: Boolean(entry.tokens?.accessToken),
    hasClient: Boolean(entry.client),
    hasRefreshToken: Boolean(entry.tokens?.refreshToken),
  }
}

export function listMcpAuth(): McpAuthSummary[] {
  return Object.keys(readAuthStore().servers)
    .sort()
    .flatMap((name) => {
      const summary = mcpAuthSummary(name)
      return summary ? [summary] : []
    })
}

function safeOAuthEndpoint(value: string): string | undefined {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return undefined
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined
  if (url.protocol === "http:" && !loopbackHost(url.hostname)) return undefined
  if (url.username || url.password || url.hash) return undefined
  return url.toString()
}

function tokenFrom(raw: unknown, fallbackRefresh?: string): McpAuthTokens | undefined {
  if (!isRecord(raw) || typeof raw.access_token !== "string" || !raw.access_token) return undefined
  const refresh =
    typeof raw.refresh_token === "string" && raw.refresh_token
      ? raw.refresh_token
      : fallbackRefresh
  const expiresIn =
    typeof raw.expires_in === "number" && Number.isFinite(raw.expires_in) ? raw.expires_in : undefined
  return {
    accessToken: raw.access_token,
    ...(refresh ? { refreshToken: refresh } : {}),
    ...(expiresIn !== undefined ? { expiresAt: Date.now() / 1000 + expiresIn } : {}),
    ...(typeof raw.scope === "string" && raw.scope ? { scope: raw.scope } : {}),
  }
}

type RemoteAuth = {
  header(): Record<string, string>
  prepare(): Promise<void>
  refresh(): Promise<boolean>
}

function preferredSecretMethod(methods: string[] | undefined): TokenAuthMethod | undefined {
  if (!methods) return undefined
  if (methods.includes("client_secret_basic") && !methods.includes("client_secret_post")) {
    return "client_secret_basic"
  }
  return undefined
}

function tokenRequestHeaders(client: McpAuthClient, method: TokenAuthMethod | undefined): Record<string, string> {
  const headers: Record<string, string> = {
    accept: "application/json",
    "content-type": "application/x-www-form-urlencoded",
  }
  if (client.clientSecret && method === "client_secret_basic") {
    const raw = `${client.clientId}:${client.clientSecret}`
    headers.authorization = `Basic ${Buffer.from(raw).toString("base64")}`
  }
  return headers
}

function tokenRequestBody(
  form: URLSearchParams,
  client: McpAuthClient,
  method: TokenAuthMethod | undefined,
): URLSearchParams {
  const body = new URLSearchParams(form)
  if (client.clientSecret && method !== "client_secret_basic") body.set("client_secret", client.clientSecret)
  return body
}

/** 토큰 endpoint 요청. 인증 방식이 맞지 않아 401 이면 다른 방식으로 한 번만 재시도한다. */
async function sendTokenRequest(
  endpoint: string,
  form: URLSearchParams,
  client: McpAuthClient,
  signal: AbortSignal,
): Promise<Response> {
  const method = client.clientSecret ? client.tokenAuthMethod : undefined
  const send = (next: TokenAuthMethod | undefined) =>
    fetch(endpoint, {
      method: "POST",
      headers: tokenRequestHeaders(client, next),
      body: tokenRequestBody(form, client, next),
      signal,
      redirect: "error",
    })
  let response = await send(method)
  if (response.status === 401 && client.clientSecret) {
    const next = method === "client_secret_basic" ? "client_secret_post" : "client_secret_basic"
    if (next !== method) {
      try {
        await response.body?.cancel()
      } catch {
        // 재시도 전 응답 본문은 버린다.
      }
      response = await send(next)
    }
  }
  return response
}

class OAuthSession implements RemoteAuth {
  private tokens: McpAuthTokens | undefined
  private client: McpAuthClient | undefined
  private tokenEndpoint: string | undefined

  constructor(
    private readonly name: string,
    private readonly url: string,
  ) {
    const entry = authEntryFor(name, url)
    this.tokens = entry?.tokens
    this.client = entry?.client
    this.tokenEndpoint = entry?.tokenEndpoint
  }

  header(): Record<string, string> {
    return this.tokens ? { authorization: `Bearer ${this.tokens.accessToken}` } : {}
  }

  /** 만료 직전이면 연결 전에 미리 갱신한다. */
  async prepare(): Promise<void> {
    const tokens = this.tokens
    if (!tokens?.expiresAt || !tokens.refreshToken) return
    if (tokens.expiresAt * 1000 - Date.now() > OAUTH_TOKEN_EARLY_MS) return
    await this.refresh()
  }

  async refresh(): Promise<boolean> {
    const tokens = this.tokens
    const client = this.client
    const endpoint = this.tokenEndpoint ? safeOAuthEndpoint(this.tokenEndpoint) : undefined
    if (!tokens?.refreshToken || !client || !endpoint) return false
    const form = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: tokens.refreshToken,
      client_id: client.clientId,
    })
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS)
    try {
      const response = await sendTokenRequest(endpoint, form, client, controller.signal)
      if (!response.ok) return false
      const next = tokenFrom(await readJsonBody(response, "MCP OAuth 토큰"), tokens.refreshToken)
      if (!next) return false
      this.tokens = next
      mutateAuthStore((store) => {
        const entry = store.servers[this.name]
        if (entry && entry.url === this.url) entry.tokens = next
      })
      return true
    } catch {
      return false
    } finally {
      clearTimeout(timer)
    }
  }
}

function remoteAuth(name: string, server: McpRemoteConfig): OAuthSession | undefined {
  if (server.oauth === false) return undefined
  return new OAuthSession(name, server.url)
}

async function probeJson(url: string, timeout: number): Promise<Record<string, unknown> | undefined> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  try {
    const response = await fetch(url, {
      headers: { accept: "application/json" },
      signal: controller.signal,
      redirect: "error",
    })
    if (!response.ok) return undefined
    const parsed = await readJsonBody(response, "MCP OAuth 메타데이터")
    return isRecord(parsed) ? parsed : undefined
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
  }
}

type OAuthMetadata = {
  authorizationEndpoint: string
  tokenEndpoint: string
  registrationEndpoint?: string
  tokenAuthMethods?: string[]
}

function metadataEndpoints(raw: Record<string, unknown>): OAuthMetadata | undefined {
  if (typeof raw.authorization_endpoint !== "string" || typeof raw.token_endpoint !== "string") return undefined
  const authorizationEndpoint = safeOAuthEndpoint(raw.authorization_endpoint)
  const tokenEndpoint = safeOAuthEndpoint(raw.token_endpoint)
  if (!authorizationEndpoint || !tokenEndpoint) return undefined
  const registrationEndpoint =
    typeof raw.registration_endpoint === "string" ? safeOAuthEndpoint(raw.registration_endpoint) : undefined
  const tokenAuthMethods = Array.isArray(raw.token_endpoint_auth_methods_supported)
    ? raw.token_endpoint_auth_methods_supported.filter((method): method is string => typeof method === "string")
    : undefined
  return {
    authorizationEndpoint,
    tokenEndpoint,
    ...(registrationEndpoint ? { registrationEndpoint } : {}),
    ...(tokenAuthMethods && tokenAuthMethods.length > 0 ? { tokenAuthMethods } : {}),
  }
}

function resourceMetadataUrl(header: string | null): string | undefined {
  if (!header) return undefined
  const quoted = /(?:^|[,\s])resource_metadata\s*=\s*"([^"]+)"/iu.exec(header)
  const bare = quoted ? undefined : /(?:^|[,\s])resource_metadata\s*=\s*([^,\s;]+)/iu.exec(header)
  const value = quoted?.[1] ?? bare?.[1]
  return value ? safeOAuthEndpoint(value) : undefined
}

/** 401 WWW-Authenticate 의 resource_metadata URL 로 보호 리소스 메타데이터를 찾는다. */
async function challengeResourceMetadata(
  serverUrl: string,
  timeout: number,
): Promise<Record<string, unknown> | undefined> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), Math.min(timeout, 5_000))
  try {
    const response = await fetch(serverUrl, {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "mcp-protocol-version": PROTOCOL_VERSION,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "croakcode", version: "0" },
        },
      }),
      signal: controller.signal,
      redirect: "error",
    })
    const target = response.status === 401 ? resourceMetadataUrl(response.headers.get("www-authenticate")) : undefined
    try {
      await response.body?.cancel()
    } catch {
      // 메타데이터 URL 만 쓰고 본문은 버린다.
    }
    return target ? await probeJson(target, timeout) : undefined
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
  }
}

function authorizationServerOf(resource: Record<string, unknown> | undefined): string | undefined {
  const list = resource?.authorization_servers
  if (!Array.isArray(list) || typeof list[0] !== "string") return undefined
  return safeOAuthEndpoint(list[0])
}

/** 401 challenge → 보호 리소스 well-known → 인증 서버 well-known 순으로 찾는다. 없으면 origin 을 쓴다. */
async function discoverOAuth(serverUrl: string, timeout: number): Promise<OAuthMetadata> {
  const server = new URL(serverUrl)
  let authorizationServer = server.origin
  const challenged = await challengeResourceMetadata(serverUrl, timeout)
  const fromChallenge = authorizationServerOf(challenged)
  if (fromChallenge) {
    authorizationServer = fromChallenge
  } else {
    const resourceCandidates = [
      new URL(`/.well-known/oauth-protected-resource${server.pathname === "/" ? "" : server.pathname}`, server),
      new URL("/.well-known/oauth-protected-resource", server),
    ]
    for (const candidate of resourceCandidates) {
      const safe = authorizationServerOf(await probeJson(candidate.toString(), timeout))
      if (!safe) continue
      authorizationServer = safe
      break
    }
  }
  const base = new URL(authorizationServer)
  const path = base.pathname === "/" ? "" : base.pathname.replace(/\/$/u, "")
  const candidates = [
    new URL(`/.well-known/oauth-authorization-server${path}`, base),
    new URL("/.well-known/oauth-authorization-server", base),
    new URL(`/.well-known/openid-configuration${path}`, base),
    new URL("/.well-known/openid-configuration", base),
  ]
  const seen = new Set<string>()
  for (const candidate of candidates) {
    const url = candidate.toString()
    if (seen.has(url)) continue
    seen.add(url)
    const raw = await probeJson(url, timeout)
    if (!raw) continue
    const metadata = metadataEndpoints(raw)
    if (metadata) return metadata
  }
  throw new McpError("auth", `MCP OAuth 메타데이터를 찾을 수 없다: ${serverUrl}`)
}

async function registerClient(
  name: string,
  metadata: OAuthMetadata,
  redirectUri: string,
  oauth: McpOAuthConfig,
  timeout: number,
): Promise<McpAuthClient> {
  if (!metadata.registrationEndpoint) {
    throw new McpError(
      "auth_registration",
      `MCP 서버가 동적 클라이언트 등록을 지원하지 않는다. oauth.clientId 를 설정한다: ${name}`,
    )
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  const requested = oauth.clientSecret
    ? (preferredSecretMethod(metadata.tokenAuthMethods) ?? "client_secret_post")
    : "none"
  try {
    const response = await fetch(metadata.registrationEndpoint, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "croakcode",
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: requested,
        ...(oauth.scope ? { scope: oauth.scope } : {}),
      }),
      signal: controller.signal,
      redirect: "error",
    })
    if (!response.ok) {
      throw new McpError("auth_registration", `MCP OAuth 클라이언트 등록 실패: HTTP ${response.status} (${name})`)
    }
    const raw = await readJsonBody(response, "MCP OAuth 등록")
    if (!isRecord(raw) || typeof raw.client_id !== "string" || !raw.client_id) {
      throw new McpError("auth_registration", `MCP OAuth 클라이언트 등록 응답에 client_id 가 없다: ${name}`)
    }
    const method = tokenAuthMethod(raw.token_endpoint_auth_method) ?? (requested === "none" ? undefined : requested)
    return {
      clientId: raw.client_id,
      ...(typeof raw.client_secret === "string" && raw.client_secret ? { clientSecret: raw.client_secret } : {}),
      ...(method ? { tokenAuthMethod: method } : {}),
    }
  } finally {
    clearTimeout(timer)
  }
}

const escapeHtml = (value: string) =>
  value.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;").replace(/"/gu, "&quot;")

const OAUTH_HTML = (ok: boolean, detail = "") => `<!DOCTYPE html>
<html lang="ko"><head><meta charset="utf-8"><title>croakcode MCP</title>
<style>body{font-family:system-ui,sans-serif;display:flex;justify-content:center;align-items:center;height:100vh;margin:0;background:#1a1a2e;color:#eee}.box{text-align:center;padding:2rem}h1{color:${ok ? "#4ade80" : "#f87171"}}</style>
</head><body><div class="box"><h1>${ok ? "인증 완료" : "인증 실패"}</h1><p>${escapeHtml(detail || (ok ? "이 창을 닫고 croakcode로 돌아가세요." : ""))}</p></div></body></html>`

type CallbackServer = {
  redirectUri: string
  code: Promise<string>
  close(): void
}

function callbackListenHost(host: string): string {
  return host.replace(/^\[|\]$/gu, "")
}

function callbackUrlHost(host: string): string {
  return isIP(host) === 6 ? `[${host}]` : host
}

function startCallbackServer(
  host: string,
  port: number,
  path: string,
  state: string,
  timeout: number,
): Promise<CallbackServer> {
  return new Promise<CallbackServer>((resolveSetup, rejectSetup) => {
    let resolveCode!: (code: string) => void
    let rejectCode!: (error: Error) => void
    const code = new Promise<string>((resolve, reject) => {
      resolveCode = resolve
      rejectCode = reject
    })
    // 호출자가 code 를 기다리지 않아도 unhandled rejection 이 되지 않게 한다.
    code.catch(() => {})
    let closed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const listenHost = callbackListenHost(host)
    const server = createServer((request, response) => {
      let url: URL
      try {
        url = new URL(request.url ?? "/", "http://127.0.0.1")
      } catch {
        response.writeHead(400, { "content-type": "text/plain; charset=utf-8" })
        response.end("Bad request")
        return
      }
      if (url.pathname !== path) {
        response.writeHead(404, { "content-type": "text/plain; charset=utf-8" })
        response.end("Not found")
        return
      }
      const error = url.searchParams.get("error")
      const got = url.searchParams.get("code")
      const gotState = url.searchParams.get("state")
      if (gotState !== state) {
        // 다른 요청이 인증을 중단시키지 않도록 잘못된 state 는 응답만 하고 계속 기다린다.
        response.writeHead(400, { "content-type": "text/html; charset=utf-8" })
        response.end(OAUTH_HTML(false, "state 값이 올바르지 않다."))
        return
      }
      if (error || !got) {
        const detail = url.searchParams.get("error_description") || error || "인증 코드가 없다."
        response.writeHead(400, { "content-type": "text/html; charset=utf-8" })
        response.end(OAUTH_HTML(false, detail.slice(0, 500)))
        rejectCode(new McpError("auth", `OAuth 인증 실패: ${detail.slice(0, 500)}`))
        close()
        return
      }
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" })
      response.end(OAUTH_HTML(true))
      resolveCode(got)
      close()
    })
    const close = () => {
      if (closed) return
      closed = true
      if (timer) clearTimeout(timer)
      server.close()
    }
    timer = setTimeout(() => {
      rejectCode(new McpError("timeout", "OAuth 콜백 시간 초과"))
      close()
    }, timeout)
    server.on("error", (error) => {
      if (timer) clearTimeout(timer)
      const failure = new McpError("auth", `OAuth 콜백 서버를 열 수 없다: ${error.message}`)
      rejectSetup(failure)
      rejectCode(failure)
      close()
    })
    server.listen(port, listenHost, () => {
      const address = server.address()
      const actual = typeof address === "object" && address ? address.port : port
      const redirectUri = `http://${callbackUrlHost(listenHost)}:${actual}${path}`
      resolveSetup({ redirectUri, code, close })
    })
  })
}

async function exchangeCode(
  metadata: OAuthMetadata,
  client: McpAuthClient,
  code: string,
  verifier: string,
  redirectUri: string,
  timeout: number,
): Promise<McpAuthTokens> {
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    client_id: client.clientId,
    code_verifier: verifier,
  })
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  try {
    const response = await sendTokenRequest(metadata.tokenEndpoint, form, client, controller.signal)
    if (!response.ok) {
      let detail = ""
      try {
        detail = (await readTextUpTo(response, MAX_HTTP_ERROR_BYTES)).text.trim()
      } catch {
        // 상태 코드만 알린다.
      }
      throw new McpError("auth", `MCP OAuth 토큰 교환 실패: HTTP ${response.status}${detail ? ` (${detail})` : ""}`)
    }
    const tokens = tokenFrom(await readJsonBody(response, "MCP OAuth 토큰"))
    if (!tokens) throw new McpError("auth", "MCP OAuth 토큰 응답에 access_token 이 없다")
    return tokens
  } finally {
    clearTimeout(timer)
  }
}

export type BeginMcpAuthOptions = {
  cwd?: string
  config?: McpConfig
  /** 테스트·특수 환경에서 콜백 포트를 바꾼다. 0 이면 OS가 고른다. */
  callbackPort?: number
  timeout?: number
}

export type McpAuthStart = {
  url: string
  completion: Promise<void>
}

/** 브라우저를 열기 전에 인증 URL과 완료 Promise를 돌려준다. */
export async function beginMcpAuth(name: string, options: BeginMcpAuthOptions = {}): Promise<McpAuthStart> {
  const config = options.config ?? loadMcpConfig(options.cwd ?? process.cwd())
  const server = config.servers[name]
  if (!server || server.type !== "remote") {
    throw new McpError("config_invalid", `OAuth 를 쓸 수 있는 원격 MCP 서버가 아니다: ${name}`)
  }
  if (server.oauth === false) throw new McpError("config_invalid", `OAuth 가 꺼져 있다: ${name}`)
  const oauth = server.oauth ?? {}
  if (
    options.callbackPort !== undefined &&
    (!Number.isInteger(options.callbackPort) || options.callbackPort < 0 || options.callbackPort > 65535)
  ) {
    throw new McpError("config_invalid", "OAuth callbackPort 는 0~65535 사이의 정수여야 한다")
  }
  const metadata = await discoverOAuth(server.url, server.timeout)
  const entry = authEntryFor(name, server.url)
  const redirect = oauth.redirectUri ? new URL(oauth.redirectUri) : undefined
  const callbackPort = redirect
    ? Number(redirect.port || 80)
    : (options.callbackPort ?? oauth.callbackPort ?? OAUTH_CALLBACK_PORT)
  const callbackPath = redirect?.pathname || OAUTH_CALLBACK_PATH
  const callbackHost = redirect?.hostname || "127.0.0.1"
  const state = randomBytes(32).toString("hex")
  const callback = await startCallbackServer(
    callbackHost,
    callbackPort,
    callbackPath,
    state,
    options.timeout ?? OAUTH_CALLBACK_TIMEOUT_MS,
  )
  let client: McpAuthClient
  const configMethod = oauth.clientSecret ? preferredSecretMethod(metadata.tokenAuthMethods) : undefined
  try {
    client =
      oauth.clientId !== undefined
        ? {
            clientId: oauth.clientId,
            ...(oauth.clientSecret
              ? { clientSecret: oauth.clientSecret, ...(configMethod ? { tokenAuthMethod: configMethod } : {}) }
              : {}),
          }
        : (entry?.client ?? (await registerClient(name, metadata, callback.redirectUri, oauth, server.timeout)))
  } catch (error) {
    callback.close()
    throw error
  }
  const verifier = randomBytes(32).toString("base64url")
  const challenge = createHash("sha256").update(verifier).digest("base64url")
  const url = new URL(metadata.authorizationEndpoint)
  url.searchParams.set("response_type", "code")
  url.searchParams.set("client_id", client.clientId)
  url.searchParams.set("redirect_uri", callback.redirectUri)
  url.searchParams.set("state", state)
  url.searchParams.set("code_challenge", challenge)
  url.searchParams.set("code_challenge_method", "S256")
  if (oauth.scope) url.searchParams.set("scope", oauth.scope)

  const completion = (async () => {
    try {
      const code = await callback.code
      const tokens = await exchangeCode(metadata, client, code, verifier, callback.redirectUri, server.timeout)
      mutateAuthStore((store) => {
        store.servers[name] = {
          url: server.url,
          client,
          tokens,
          tokenEndpoint: metadata.tokenEndpoint,
        }
      })
    } finally {
      callback.close()
    }
  })()
  return { url: url.toString(), completion }
}

/** OAuth 기본 브라우저 열기. 실패해도 호출자가 URL을 출력할 수 있다. */
function openAuthBrowser(url: string): boolean {
  const windows = process.platform === "win32"
  const wsl = !windows && existsSync("/mnt/c/Windows/System32/cmd.exe")
  const tries: [string, string[], string | undefined][] = windows
    ? [["cmd.exe", ["/c", "start", "", url], undefined]]
    : wsl
      ? [["/mnt/c/Windows/System32/cmd.exe", ["/c", "start", "", url], "/mnt/c"]]
      : [["xdg-open", [url], undefined]]
  for (const [command, args, cwd] of tries) {
    try {
      const child = spawn(command, args, { detached: true, stdio: "ignore", cwd })
      child.on("error", () => {})
      child.unref()
      return true
    } catch {
      // 다음 방법을 시도한다.
    }
  }
  return false
}

export type AuthenticateMcpOptions = BeginMcpAuthOptions & {
  /** false 면 브라우저를 열지 않는다(URL은 onAuthorizationUrl 로 받는다). */
  open?: boolean
  onAuthorizationUrl?: (url: string) => void | Promise<void>
}

/** OAuth 인증을 시작하고 콜백까지 기다린 뒤 토큰을 저장한다. */
export async function authenticateMcp(name: string, options: AuthenticateMcpOptions = {}): Promise<void> {
  const start = await beginMcpAuth(name, options)
  if (options.onAuthorizationUrl) await options.onAuthorizationUrl(start.url)
  if (options.open !== false && process.env.CROAK_NO_BROWSER !== "1") openAuthBrowser(start.url)
  await start.completion
}

export type McpRoot = { uri: string; name?: string }

/** MCP sampling 요청. 서버가 클라이언트 모델로 한 번의 생성을 요청할 때 넘어온다. */
export type McpSamplingRequest = {
  messages: Array<{ role: string; content: unknown }>
  systemPrompt?: unknown
  maxTokens?: number
  modelPreferences?: unknown
}

/** MCP sampling 응답. 지금은 텍스트 응답만 돌려준다. */
export type McpSamplingResult = {
  role: "assistant"
  content: { type: "text"; text: string }
  model: string
  stopReason?: string
}

type ClientOptions = {
  /** 서버가 roots/list 로 조회할 때 돌려줄 루트. */
  roots?: () => McpRoot[]
  /** 서버가 sampling/createMessage 로 생성을 요청할 때 호출된다. */
  sample?: (request: McpSamplingRequest) => Promise<McpSamplingResult>
}

function currentRoots(options: ClientOptions | undefined): McpRoot[] {
  const roots = options?.roots?.() ?? []
  const result: McpRoot[] = []
  for (const root of roots) {
    if (!root || typeof root.uri !== "string" || !root.uri.trim()) continue
    result.push({
      uri: root.uri,
      ...(typeof root.name === "string" && root.name.trim() ? { name: root.name } : {}),
    })
    if (result.length >= 32) break
  }
  return result
}

/** 서버가 클라이언트로 보내는 요청 중 지원하는 것만 응답한다. */
async function serverResponse(
  message: { id?: unknown; method: string; params?: unknown },
  options: ClientOptions | undefined,
): Promise<unknown> {
  if (message.method === "roots/list") {
    return { jsonrpc: "2.0", id: message.id, result: { roots: currentRoots(options) } }
  }
  if (message.method === "ping") return { jsonrpc: "2.0", id: message.id, result: {} }
  if (message.method === "sampling/createMessage") {
    if (!options?.sample) return methodNotSupported(message)
    const params = isRecord(message.params) ? message.params : {}
    const messages = Array.isArray(params.messages) ? params.messages : []
    try {
      const result = await options.sample({
        messages: messages.flatMap((item) => {
          if (!isRecord(item) || typeof item.role !== "string") return []
          return [{ role: item.role, content: item.content }]
        }),
        ...(params.systemPrompt !== undefined ? { systemPrompt: params.systemPrompt } : {}),
        ...(typeof params.maxTokens === "number" ? { maxTokens: params.maxTokens } : {}),
        ...(params.modelPreferences !== undefined ? { modelPreferences: params.modelPreferences } : {}),
      })
      return { jsonrpc: "2.0", id: message.id, result }
    } catch (error) {
      return {
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32603, message: error instanceof Error ? error.message : "sampling failed" },
      }
    }
  }
  return methodNotSupported(message)
}

function methodNotSupported(message: { id?: unknown; method: string }): unknown {
  return {
    jsonrpc: "2.0",
    id: message.id,
    error: { code: -32601, message: `method not supported: ${message.method}` },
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

  constructor(
    command: string[],
    environment: Record<string, string> | undefined,
    cwd: string,
    private readonly options: ClientOptions = {},
  ) {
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
    // 서버 요청의 id가 진행 중인 클라이언트 요청 id와 같아도 응답으로 오인하지 않는다.
    if (typeof message.method === "string") {
      if (rawId !== undefined) {
        const params = (message as { params?: unknown }).params
        void this.respond({ id: rawId, method: message.method, ...(params !== undefined ? { params } : {}) })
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

  private async respond(message: { id?: unknown; method: string; params?: unknown }): Promise<void> {
    this.write(await serverResponse(message, this.options))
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

function sseResult(
  block: string,
  id: number,
  onRequest?: (message: { id?: unknown; method: string; params?: unknown }) => void,
): { found: boolean; value?: unknown } {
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
    if (!isRecord(message)) continue
    if (typeof message.method === "string") {
      if (message.id !== undefined) {
        onRequest?.({
          id: message.id,
          method: message.method,
          ...(message.params !== undefined ? { params: message.params } : {}),
        })
      }
      continue
    }
    if (!sameId(message.id, id)) continue
    if (message.error) throw rpcError(message.error as JsonRpcError)
    return { found: true, value: message.result }
  }
  return { found: false }
}

async function readSseResponse(
  response: Response,
  id: number,
  signal: AbortSignal,
  onRequest?: (message: { id?: unknown; method: string; params?: unknown }) => void,
): Promise<unknown> {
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
        const result = sseResult(block, id, onRequest)
        if (result.found) return result.value
      }
    }
    buffer += decoder.decode()
    if (buffer.trim()) {
      const result = sseResult(buffer, id, onRequest)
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
    private readonly auth?: RemoteAuth,
    private readonly options: ClientOptions = {},
  ) {}

  private baseHeaders(): Record<string, string> {
    return {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      "mcp-protocol-version": PROTOCOL_VERSION,
      ...(this.headers ?? {}),
      ...(this.auth?.header() ?? {}),
      ...(this.sessionId ? { "mcp-session-id": this.sessionId } : {}),
    }
  }

  private async send(body: unknown, signal: AbortSignal): Promise<Response> {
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

  /** 401 이면 토큰을 한 번 갱신하고 같은 요청을 다시 보낸다. */
  private async sendWithAuth(body: unknown, signal: AbortSignal): Promise<Response> {
    let response = await this.send(body, signal)
    if (response.status === 401 && this.auth) {
      try {
        await response.body?.cancel()
      } catch {
        // 갱신 전 응답 본문은 버린다.
      }
      if (await this.auth.refresh()) response = await this.send(body, signal)
    }
    return response
  }

  private async errorOf(response: Response): Promise<McpError> {
    if (response.status === 401 && this.auth) {
      return new McpError("auth", "MCP OAuth 인증이 필요하다(HTTP 401)")
    }
    let text = ""
    try {
      const value = await readTextUpTo(response, MAX_HTTP_ERROR_BYTES)
      text = value.text.trim()
    } catch {
      // 본문을 읽지 못해도 상태 코드는 알린다.
    }
    return new McpError("http", `MCP HTTP ${response.status}${text ? `: ${text}` : ""}`)
  }

  /** Streamable HTTP 응답 스트림에 섞여 오는 서버 요청(roots/list 등)에 응답한다. */
  private async answerRequest(message: { id?: unknown; method: string; params?: unknown }): Promise<void> {
    const body = await serverResponse(message, this.options)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 5_000)
    try {
      const response = await this.sendWithAuth(body, controller.signal)
      await response.body?.cancel()
    } catch {
      // 서버 요청 응답 실패는 원래 클라이언트 요청 결과를 막지 않는다.
    } finally {
      clearTimeout(timer)
    }
  }

  async request(method: string, params: Record<string, unknown>, timeout: number): Promise<unknown> {
    const id = this.nextId++
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeout)
    try {
      const response = await this.sendWithAuth({ jsonrpc: "2.0", id, method, params }, controller.signal)
      if (!response.ok) throw await this.errorOf(response)
      const type = response.headers.get("content-type") ?? ""
      if (type.includes("text/event-stream")) {
        return await readSseResponse(response, id, controller.signal, (message) => this.answerRequest(message))
      }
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
      const response = await this.sendWithAuth({ jsonrpc: "2.0", method, params }, controller.signal)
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

class SseMcpClient implements Client {
  private nextId = 1
  private endpoint: string | undefined
  private readonly ready: Promise<void>
  private readonly controller = new AbortController()
  private readonly pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }
  >()
  private closed = false
  private resolveEndpoint!: () => void
  private rejectEndpoint!: (error: Error) => void

  constructor(
    private readonly url: string,
    private readonly headers: Record<string, string> | undefined,
    private readonly auth?: RemoteAuth,
    handshakeTimeout = 5_000,
    private readonly options: ClientOptions = {},
  ) {
    const endpoint = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const error = new McpError("timeout", "MCP SSE endpoint 시간 초과")
        this.rejectEndpoint(error)
      }, handshakeTimeout)
      this.resolveEndpoint = () => {
        clearTimeout(timer)
        resolve()
      }
      this.rejectEndpoint = (error) => {
        clearTimeout(timer)
        reject(error)
      }
    })
    // 요청이 붙기 전에 스트림이 실패해도 unhandled rejection 이 되지 않게 한다.
    endpoint.catch(() => {})
    this.ready = this.connect(endpoint)
    this.ready.catch(() => {})
  }

  private async fetchStream(): Promise<Response> {
    const auth = this.auth
    const headers = () => ({
      accept: "text/event-stream",
      "cache-control": "no-cache",
      ...(this.headers ?? {}),
      ...(auth ? auth.header() : {}),
    })
    let response = await fetch(this.url, {
      method: "GET",
      headers: headers(),
      signal: this.controller.signal,
      redirect: "error",
    })
    if (response.status === 401 && auth) {
      try {
        await response.body?.cancel()
      } catch {
        // 갱신 전 응답 본문은 버린다.
      }
      if (await auth.refresh()) {
        response = await fetch(this.url, {
          method: "GET",
          headers: headers(),
          signal: this.controller.signal,
          redirect: "error",
        })
      }
    }
    return response
  }

  private async connect(endpoint: Promise<void>): Promise<void> {
    const response = await this.fetchStream()
    if (!response.ok) throw await this.errorOf(response)
    if (!response.body) throw new McpError("protocol", "MCP SSE 응답 본문이 없다")
    void this.readLoop(response.body.getReader())
    await endpoint
  }

  private async errorOf(response: Response): Promise<McpError> {
    if (response.status === 401 && this.auth) {
      return new McpError("auth", "MCP OAuth 인증이 필요하다(HTTP 401)")
    }
    let text = ""
    try {
      text = (await readTextUpTo(response, MAX_HTTP_ERROR_BYTES)).text.trim()
    } catch {
      // 본문을 읽지 못해도 상태 코드는 알린다.
    }
    return new McpError("http", `MCP SSE HTTP ${response.status}${text ? `: ${text}` : ""}`)
  }

  private async readLoop(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
    const decoder = new TextDecoder()
    let buffer = ""
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const parsed = sseEvents(buffer)
        buffer = parsed.rest
        if (Buffer.byteLength(buffer) > MAX_SSE_BYTES) {
          throw new McpError("protocol", "MCP SSE 이벤트가 너무 크다")
        }
        for (const block of parsed.events) {
          if (Buffer.byteLength(block) > MAX_SSE_BYTES) {
            throw new McpError("protocol", "MCP SSE 이벤트가 너무 크다")
          }
          this.dispatch(block)
        }
      }
      buffer += decoder.decode()
      if (buffer.trim()) this.dispatch(buffer)
      if (!this.closed) throw new McpError("transport", "MCP SSE 스트림이 끝났다")
    } catch (error) {
      if (this.closed) return
      const failure = error instanceof Error ? error : new McpError("transport", messageOf(error))
      if (!this.endpoint) this.rejectEndpoint(failure)
      this.failAll(failure)
    }
  }

  private dispatch(block: string): void {
    let event = "message"
    const data: string[] = []
    for (const line of block.split(/\r?\n/u)) {
      if (line.startsWith("event:")) event = line.slice(6).trim()
      else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /u, ""))
    }
    const payload = data.join("\n")
    if (!payload) return
    if (event === "endpoint") {
      let target: URL
      try {
        target = new URL(payload, this.url)
      } catch {
        this.rejectEndpoint(new McpError("protocol", "MCP SSE endpoint URL이 올바르지 않다"))
        return
      }
      const origin = new URL(this.url).origin
      if ((target.protocol !== "http:" && target.protocol !== "https:") || target.origin !== origin) {
        this.rejectEndpoint(new McpError("protocol", "MCP SSE endpoint 가 서버와 다른 origin 이다"))
        return
      }
      this.endpoint = target.toString()
      this.resolveEndpoint()
      return
    }
    if (event !== "message" || payload === "[DONE]") return
    let parsed: unknown
    try {
      parsed = JSON.parse(payload) as unknown
    } catch {
      return
    }
    for (const message of Array.isArray(parsed) ? parsed : [parsed]) {
      if (!isRecord(message)) continue
      if (typeof message.method === "string") {
        if (message.id !== undefined) {
          void this.answerRequest({
            id: message.id,
            method: message.method,
            ...(message.params !== undefined ? { params: message.params } : {}),
          })
        }
        continue
      }
      const rawId = message.id
      const id =
        typeof rawId === "number"
          ? rawId
          : typeof rawId === "string" && /^\d+$/u.test(rawId)
            ? Number(rawId)
            : undefined
      if (id === undefined) continue
      const pending = this.pending.get(id)
      if (!pending) continue
      this.pending.delete(id)
      clearTimeout(pending.timer)
      if (message.error) pending.reject(rpcError(message.error as JsonRpcError))
      else pending.resolve(message.result)
    }
  }

  /** SSE 스트림으로 오는 서버 요청(roots/list 등)에 응답한다. */
  private async answerRequest(message: { id?: unknown; method: string; params?: unknown }): Promise<void> {
    if (!this.endpoint) return
    const body = await serverResponse(message, this.options)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 5_000)
    try {
      const response = await this.post(body, controller.signal)
      await response.body?.cancel()
    } catch {
      // 서버 요청 응답 실패는 스트림을 끊지 않는다.
    } finally {
      clearTimeout(timer)
    }
  }

  private async post(body: unknown, signal: AbortSignal): Promise<Response> {
    if (!this.endpoint) throw new McpError("transport", "MCP SSE endpoint 를 아직 받지 못했다")
    const auth = this.auth
    const headers = () => ({
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      ...(this.headers ?? {}),
      ...(auth ? auth.header() : {}),
    })
    const endpoint = this.endpoint
    let response = await fetch(endpoint, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify(body),
      signal,
      redirect: "error",
    })
    if (response.status === 401 && auth) {
      try {
        await response.body?.cancel()
      } catch {
        // 갱신 전 응답 본문은 버린다.
      }
      if (await auth.refresh()) {
        response = await fetch(endpoint, {
          method: "POST",
          headers: headers(),
          body: JSON.stringify(body),
          signal,
          redirect: "error",
        })
      }
    }
    return response
  }

  private failAll(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
  }

  async request(method: string, params: Record<string, unknown>, timeout: number): Promise<unknown> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeout)
    const id = this.nextId++
    const result = new Promise<unknown>((resolve, reject) => {
      const pendingTimer = setTimeout(() => {
        this.pending.delete(id)
        reject(new McpError("timeout", `MCP 요청 시간 초과: ${method}`))
      }, timeout)
      this.pending.set(id, { resolve, reject, timer: pendingTimer })
    })
    result.catch(() => {})
    try {
      await this.ready
      const response = await this.post({ jsonrpc: "2.0", id, method, params }, controller.signal)
      if (!response.ok) throw await this.errorOf(response)
      const type = response.headers.get("content-type") ?? ""
      if (type.includes("application/json")) {
        const parsed = await readJsonBody(response, "MCP")
        if (!isRecord(parsed) && !Array.isArray(parsed)) {
          throw new McpError("protocol", "MCP SSE 응답이 객체가 아니다")
        }
        const found = Array.isArray(parsed)
          ? parsed.find((item) => isRecord(item) && sameId(item.id, id))
          : parsed
        if (!isRecord(found)) throw new McpError("protocol", "MCP SSE 응답에 요청 id가 없다")
        const value = checkMessage(found as JsonRpcMessage, id)
        const pending = this.pending.get(id)
        if (pending) {
          this.pending.delete(id)
          clearTimeout(pending.timer)
        }
        return value
      }
      try {
        await response.body?.cancel()
      } catch {
        // 본문이 없거나 이미 닫힌 경우는 무시한다.
      }
      return await result
    } catch (error) {
      const pending = this.pending.get(id)
      if (pending) {
        this.pending.delete(id)
        clearTimeout(pending.timer)
      }
      if (error instanceof McpError) throw error
      if (controller.signal.aborted) throw new McpError("timeout", `MCP 요청 시간 초과: ${method}`)
      throw new McpError("transport", `MCP SSE 요청 실패: ${messageOf(error)}`)
    } finally {
      clearTimeout(timer)
    }
  }

  async notify(method: string, params: Record<string, unknown>, timeout: number): Promise<void> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeout)
    try {
      await this.ready
      const response = await this.post({ jsonrpc: "2.0", method, params }, controller.signal)
      if (!response.ok && response.status !== 202 && response.status !== 204) throw await this.errorOf(response)
      try {
        await response.body?.cancel()
      } catch {
        // 본문이 없거나 이미 닫힌 경우는 무시한다.
      }
    } catch (error) {
      if (error instanceof McpError) throw error
      throw new McpError("transport", `MCP SSE 알림 실패: ${messageOf(error)}`)
    } finally {
      clearTimeout(timer)
    }
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.controller.abort()
    this.failAll(new McpError("transport", "MCP SSE 연결이 닫혔다"))
  }
}

type RawTool = { name: string; description: string; inputSchema: Record<string, unknown> }

async function initialize(client: Client, timeout: number, options?: ClientOptions): Promise<void> {
  const capabilities: Record<string, unknown> = {}
  if (options?.roots) capabilities.roots = { listChanged: true }
  if (options?.sample) capabilities.sampling = {}
  const result = await client.request(
    "initialize",
    {
      protocolVersion: PROTOCOL_VERSION,
      capabilities,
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

type ConnectedConnection = {
  name: string
  server: McpServerConfig
  client: Client
  tools: RawTool[]
  resources: RawResource[]
  prompts: RawPrompt[]
  extraErrors: string[]
}

type FailedConnection = { name: string; server: McpServerConfig; error: string; code?: string }

type ConnectResult = ConnectedConnection | FailedConnection

export type ConnectMcpOptions = {
  cwd?: string
  /** 내장·플러그인 도구 이름. MCP 도구가 같은 이름을 쓰면 노출하지 않는다. */
  reservedTools?: string[]
  config?: McpConfig
  /** 서버가 roots/list 로 조회할 루트. 기본값은 cwd 하나다. */
  roots?: () => McpRoot[]
  /** 서버가 sampling/createMessage 로 생성을 요청할 때 호출된다. 없으면 그 요청을 거부한다. */
  sample?: (request: McpSamplingRequest) => Promise<McpSamplingResult>
}

/**
 * 원격 서버는 Streamable HTTP 를 먼저 시도하고, 실패하면 레거시 SSE 로 넘어간다.
 * OAuth 401 은 다른 전송을 시도하지 않고 그대로 알린다(둘 다 같은 인증을 쓴다).
 */
async function openRemote(
  name: string,
  server: McpRemoteConfig,
  deadline: number,
  options: ClientOptions,
): Promise<Client> {
  const auth = remoteAuth(name, server)
  await auth?.prepare()
  const remaining = () => Math.max(1, deadline - Date.now())
  const http = new HttpMcpClient(server.url, server.headers, auth, options)
  try {
    await initialize(http, remaining(), options)
    return http
  } catch (error) {
    await http.close()
    if (error instanceof McpError && (error.code === "auth" || error.code === "auth_registration")) throw error
  }
  const sse = new SseMcpClient(server.url, server.headers, auth, remaining(), options)
  try {
    await initialize(sse, remaining(), options)
    return sse
  } catch (error) {
    await sse.close()
    throw error
  }
}

/** 설정된 MCP 서버에 병렬로 붙고 도구 목록을 모은다. 한 서버 실패는 다른 서버를 막지 않는다. */
export async function connectMcp(options: ConnectMcpOptions = {}): Promise<McpRuntime> {
  const cwd = options.cwd ?? process.cwd()
  const config = options.config ?? loadMcpConfig(cwd)
  const roots = options.roots ?? (() => [{ uri: pathToFileURL(cwd).href, name: basename(cwd) || cwd }])
  const clientOptions: ClientOptions = {
    roots,
    ...(options.sample ? { sample: options.sample } : {}),
  }
  const serverConfigs = new Map(Object.entries(config.servers))
  const connections = new Map<string, Connection>()
  const assignments = new Map<string, string[]>()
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
    async reconnect(name) {
      const server = serverConfigs.get(name)
      if (!server) throw new McpError("config_invalid", `MCP 서버 설정을 찾을 수 없다: ${name}`)
      await removeServer(name)
      const item = await connectOne(name, server)
      if ("error" in item) {
        const status = failureStatus(item)
        upsertStatus(status)
        throw new McpError(item.code ?? "transport", status.error ?? item.error)
      }
      applyConnected(item)
      sortRuntime()
    },
    async notifyRootsChanged() {
      // 알림은 서버별로 보내고, 한 서버 실패가 다른 서버 알림을 막지 않는다.
      await Promise.allSettled(
        [...connections.entries()].map(([name, connection]) =>
          connection.client
            .notify("notifications/roots/list_changed", {}, connection.timeout)
            .catch((error: unknown) => {
              runtime.errors.push({ server: name, message: `roots 변경 알림: ${messageOf(error)}` })
              throw error
            }),
        ),
      )
    },
    async close() {
      await Promise.all([...connections.values()].map((connection) => connection.client.close()))
      connections.clear()
    },
  }

  const connectOne = async (name: string, server: McpServerConfig): Promise<ConnectResult> => {
    let client: Client | undefined
    try {
      const deadline = Date.now() + server.timeout
      if (server.type === "local") {
        client = new StdioClient(server.command, server.environment, cwd, clientOptions)
        await initialize(client, Math.max(1, deadline - Date.now()), clientOptions)
      } else {
        client = await openRemote(name, server, deadline, clientOptions)
      }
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
      return {
        name,
        server,
        error: messageOf(error),
        code: error instanceof McpError ? error.code : undefined,
      }
    }
  }

  const failureStatus = (item: FailedConnection): McpServerStatus => {
    const needsAuth = item.code === "auth" || item.code === "auth_registration"
    return {
      name: item.name,
      type: item.server.type,
      state: needsAuth ? "needs_auth" : "failed",
      tools: 0,
      resources: 0,
      prompts: 0,
      error:
        item.code === "auth"
          ? `OAuth 인증이 필요하다. /mcp auth ${item.name} 를 실행한다.`
          : item.error,
    }
  }

  const upsertStatus = (status: McpServerStatus): void => {
    const index = runtime.servers.findIndex((server) => server.name === status.name)
    if (index >= 0) runtime.servers[index] = status
    else runtime.servers.push(status)
  }

  const applyConnected = (item: ConnectedConnection): void => {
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
    assignments.set(item.name, accepted.map((tool) => tool.exposedName))
    runtime.tools.push(...accepted)
    for (const resource of item.resources) runtime.resources.push({ server: item.name, ...resource })
    for (const prompt of item.prompts) runtime.prompts.push({ server: item.name, ...prompt })
    for (const message of item.extraErrors) runtime.errors.push({ server: item.name, message })
    upsertStatus({
      name: item.name,
      type: item.server.type,
      state: "connected",
      tools: accepted.length,
      resources: item.resources.length,
      prompts: item.prompts.length,
    })
  }

  const removeServer = async (name: string): Promise<void> => {
    for (const tool of assignments.get(name) ?? []) used.delete(tool)
    assignments.delete(name)
    const connection = connections.get(name)
    connections.delete(name)
    if (connection) {
      try {
        await connection.client.close()
      } catch {
        // 이미 끊긴 연결은 무시하고 새 연결을 시도한다.
      }
    }
    runtime.tools = runtime.tools.filter((tool) => tool.server !== name)
    runtime.resources = runtime.resources.filter((resource) => resource.server !== name)
    runtime.prompts = runtime.prompts.filter((prompt) => prompt.server !== name)
    runtime.errors = runtime.errors.filter((error) => error.server !== name)
    runtime.servers = runtime.servers.filter((server) => server.name !== name)
  }

  const sortRuntime = (): void => {
    runtime.tools.sort((a, b) => a.exposedName.localeCompare(b.exposedName))
    runtime.resources.sort((a, b) => `${a.server}\0${a.uri}`.localeCompare(`${b.server}\0${b.uri}`))
    runtime.prompts.sort((a, b) => `${a.server}\0${a.name}`.localeCompare(`${b.server}\0${b.name}`))
    runtime.servers.sort((a, b) => a.name.localeCompare(b.name))
  }

  const settled = await Promise.all(
    Object.entries(config.servers).map(([name, server]) => connectOne(name, server)),
  )
  for (const item of settled) {
    if ("error" in item) upsertStatus(failureStatus(item))
    else applyConnected(item)
  }
  sortRuntime()
  return runtime
}
