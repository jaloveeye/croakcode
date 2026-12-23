import { createHash, createPublicKey, verify as verifySignature, type KeyObject } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { accessToken, configDir, load as loadAuthSession, sessionRevision, type AuthSession } from "./auth"
import { mergePluginHeaders } from "./plugins"
import { VERSION } from "./version"

/** 게이트가 요구하는 클라이언트 버전. 배포 버전과 어긋나면 426으로 거부된다. */
export const GATE_CLIENT_VERSION = VERSION
const AGENT = "dev-safe"
const AUDIENCE = "croakcode"
const MAX_TTL_MS = 60_000
const CLOCK_SKEW_MS = 30_000
const PERMIT_TIMEOUT_MS = 10_000
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex")

const ENV_ALLOWLIST = [
  "CROAK_AUTH_URL",
  "LITELLM_BASE_URL",
  "NODE_EXTRA_CA_CERTS",
  "CROAK_CA_FILE",
  "CROAKCODE_GATE_PERMIT_URL",
  "CROAKCODE_GATE_PERMIT_PUBLIC_KEY",
] as const

type Identity = { sid: string; rid: string }

export type Gate = {
  post(
    route: string,
    body: unknown,
    identity: Identity,
    timeoutMs: number,
    /** 플러그인이 추가한 헤더. 보호 헤더는 mergePluginHeaders가 버린다. */
    headers?: Record<string, string>,
    /** 사용자가 실행을 중단할 때 요청도 함께 취소한다. */
    signal?: AbortSignal,
  ): Promise<Response>
  /** 로그인 토큰이 필요한 읽기 요청(모델 목록 등). */
  get?(route: string, timeoutMs: number): Promise<Response>
  publicKey: KeyObject
}

type Session = AuthSession & {
  access_token: string
  auth_url: string
  access_expires_at?: string
  session_expires_at: string
  execution_permits?: { required?: unknown; public_key?: unknown; url?: unknown }
}

const isString = (v: unknown): v is string => typeof v === "string" && v.length > 0
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)

function readEnvFile(path: string): Record<string, string> {
  const out: Record<string, string> = {}
  if (!existsSync(path)) return out
  let text: string
  try {
    text = readFileSync(path, "utf8")
  } catch {
    return out
  }
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith("#")) continue
    const eq = trimmed.indexOf("=")
    if (eq <= 0) continue
    const key = trimmed.slice(0, eq).trim()
    let value = trimmed.slice(eq + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    out[key] = value
  }
  return out
}

function loadConfig(): Record<string, string> {
  const file = readEnvFile(join(configDir(), "croakcode.env"))
  const merged: Record<string, string> = {}
  for (const key of ENV_ALLOWLIST) {
    const fromEnv = process.env[key]
    if (isString(fromEnv)) merged[key] = fromEnv
    else if (isString(file[key])) merged[key] = file[key]
  }
  return merged
}

export class GateLoginRequiredError extends Error {
  constructor(reason: string) {
    super(`croak login required: ${reason}`)
  }
}

function parseOrigin(raw: string): URL {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new GateLoginRequiredError("auth_url is not a valid URL")
  }
  if (url.username || url.password) throw new GateLoginRequiredError("auth_url must not contain credentials")
  if (url.search) throw new GateLoginRequiredError("auth_url must not contain a query")
  if (url.hash) throw new GateLoginRequiredError("auth_url must not contain a fragment")
  if (url.pathname !== "/" && url.pathname !== "") throw new GateLoginRequiredError("auth_url must not contain a path")
  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]"
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new GateLoginRequiredError("auth_url must use HTTPS (HTTP only for loopback)")
  }
  return url
}

function loadSession(): Session {
  const s = loadAuthSession() as Record<string, unknown> | null
  if (!s) throw new GateLoginRequiredError("session.json not found or malformed")
  if (!isString(s.auth_url)) throw new GateLoginRequiredError("auth_url missing")
  if (!isString(s.session_expires_at)) throw new GateLoginRequiredError("session_expires_at missing")
  const sessionExp = Date.parse(s.session_expires_at)
  if (!Number.isFinite(sessionExp)) throw new GateLoginRequiredError("session_expires_at is not a valid date")
  if (sessionExp <= Date.now()) throw new GateLoginRequiredError("session expired")
  // access token은 refresh token이 있으면 요청 시점에 자동 갱신한다.
  const accessExp = typeof s.access_expires_at === "string" ? Date.parse(s.access_expires_at) : Number.NaN
  if (!(Number.isFinite(accessExp) && accessExp > Date.now()) && !isString(s.refresh_token)) {
    throw new GateLoginRequiredError("access token expired")
  }
  return s as unknown as Session
}

function parsePublicKey(text: string | undefined): KeyObject | undefined {
  const value = text?.trim()
  if (!value) return undefined
  try {
    if (value.includes("BEGIN PUBLIC KEY")) {
      const key = createPublicKey(value)
      return key.asymmetricKeyType === "ed25519" ? key : undefined
    }
    const raw = Buffer.from(value, "base64")
    if (raw.length !== 32) return undefined
    return createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, raw]), format: "der", type: "spki" })
  } catch {
    return undefined
  }
}

function loadPublicKey(config: Record<string, string>, session: Session): KeyObject {
  const explicit = config.CROAKCODE_GATE_PERMIT_PUBLIC_KEY
  const fromSession = session.execution_permits?.public_key
  const text = isString(explicit) ? explicit : isString(fromSession) ? fromSession : undefined
  if (!text) throw new Error("permit_unavailable: no trusted login key configured")
  const key = parsePublicKey(text)
  if (!key) throw new Error("permit_unavailable: trusted login key is invalid")
  return key
}

function resolveCa(config: Record<string, string>): string | undefined {
  const explicit = config.CROAK_CA_FILE || config.NODE_EXTRA_CA_CERTS
  if (isString(explicit)) {
    if (!existsSync(explicit)) throw new Error("permit_unavailable: configured CA file not found")
    try {
      return readFileSync(explicit, "utf8")
    } catch {
      throw new Error("permit_unavailable: configured CA file is unreadable")
    }
  }
  const fallback = join(configDir(), "ca", "ca.crt")
  if (existsSync(fallback)) {
    try {
      return readFileSync(fallback, "utf8")
    } catch {
      throw new Error("permit_unavailable: configured CA file is unreadable")
    }
  }
  return undefined
}

function sameOrigin(a: URL, b: URL): boolean {
  return a.protocol === b.protocol && a.hostname === b.hostname && a.port === b.port
}

const ALLOWED_ROUTES = ["/v1/chat/completions", "/v1/execution-permits", "/v1/croak/models"] as const

function routeUrl(origin: URL, route: string): string {
  if (!(ALLOWED_ROUTES as readonly string[]).includes(route)) {
    throw new Error("permit_unavailable: unsupported route")
  }
  return new URL(route, origin).toString()
}

type GateState = {
  origin: URL
  publicKey: KeyObject
  ca?: string
  revision: string | null
}

export function openGate(): Gate {
  const readState = (): GateState => {
    const revision = sessionRevision()
    const config = loadConfig()
    const session = loadSession()
    const configuredRaw = config.CROAK_AUTH_URL
    if (!isString(configuredRaw)) throw new Error("permit_unavailable: CROAK_AUTH_URL is not configured")
    const configured = parseOrigin(configuredRaw)
    const origin = parseOrigin(session.auth_url)
    if (!sameOrigin(configured, origin)) throw new Error("permit_unavailable: auth URL conflicts with session")

    const permitUrlRaw = config.CROAKCODE_GATE_PERMIT_URL
    if (isString(permitUrlRaw)) {
      let permitUrl: URL
      try {
        permitUrl = new URL(permitUrlRaw)
      } catch {
        throw new Error("permit_unavailable: permit URL is invalid")
      }
      if (!sameOrigin(permitUrl, origin)) throw new Error("permit_unavailable: permit URL conflicts with auth origin")
    }

    const providerRaw = config.LITELLM_BASE_URL
    if (isString(providerRaw)) {
      let providerUrl: URL
      try {
        providerUrl = new URL(providerRaw)
      } catch {
        throw new Error("permit_unavailable: provider URL is invalid")
      }
      if (!sameOrigin(providerUrl, origin)) {
        throw new Error("permit_unavailable: provider URL conflicts with auth origin")
      }
    }

    return { origin, publicKey: loadPublicKey(config, session), ca: resolveCa(config), revision }
  }

  let state = readState()
  // 다른 프로세스가 로그인·로그아웃하면 세션 파일 지문이 바뀐다.
  // 캐시한 게이트가 옛 origin/permit 키를 계속 쓰지 않도록 요청 시점에 다시 읽는다.
  const refreshState = (): void => {
    const revision = sessionRevision()
    if (revision !== state.revision) state = readState()
  }

  // 요청마다 토큰을 읽어 만료가 가까우면 갱신한다(장시간 세션 대응).
  const freshToken = async (): Promise<string> => {
    let token: string | null
    try {
      token = await accessToken()
    } catch (error) {
      throw new GateLoginRequiredError((error as Error)?.message ?? "access token unavailable")
    }
    if (!token) throw new GateLoginRequiredError("session expired")
    return token
  }

  const post = async (
    route: string,
    body: unknown,
    identity: Identity,
    timeoutMs: number,
    headers?: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<Response> => {
    refreshState()
    const token = await freshToken()
    const url = routeUrl(state.origin, route)
    const values: Record<string, string> = {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "x-croak-session": identity.sid,
      "x-croak-agent": AGENT,
      "x-croak-run": identity.rid,
      "x-croak-client-version": GATE_CLIENT_VERSION,
    }
    mergePluginHeaders(values, headers)
    const timeout = timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined
    const combined = timeout && signal ? AbortSignal.any([timeout, signal]) : (signal ?? timeout)
    const init: RequestInit & { tls?: { ca?: string } } = {
      method: "POST",
      headers: values,
      body: JSON.stringify(body),
      redirect: "error",
      ...(combined ? { signal: combined } : {}),
    }
    if (state.ca) init.tls = { ca: state.ca }
    return await fetch(url, init as RequestInit)
  }

  const get = async (route: string, timeoutMs: number): Promise<Response> => {
    refreshState()
    const token = await freshToken()
    const url = routeUrl(state.origin, route)
    const init: RequestInit & { tls?: { ca?: string } } = {
      method: "GET",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${token}`,
        "x-croak-client-version": GATE_CLIENT_VERSION,
      },
      redirect: "error",
      ...(timeoutMs > 0 ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
    }
    if (state.ca) init.tls = { ca: state.ca }
    return await fetch(url, init as RequestInit)
  }

  return {
    post,
    get,
    get publicKey() {
      refreshState()
      return state.publicKey
    },
  }
}

function fromB64url(value: string): Buffer {
  return Buffer.from(value.replace(/-/g, "+").replace(/_/g, "/"), "base64")
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex")
}

/** 게이트와 같은 규칙으로 객체 키를 정렬한 JSON. permit args 해시가 이걸 쓴다. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null)
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item === undefined ? null : item)).join(",")}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`
}

export function argsHash(value: unknown): string {
  return sha256Hex(canonicalJson(value ?? {}))
}

export type PermitPayload = {
  aud: string
  sid: string
  pid: string
  rid: string
  tool: string
  args: string
  nonce: string
  iat: number
  exp: number
  rev: number
}

function verifyPermit(
  token: string,
  expected: { sid: string; pid: string; rid: string; tool: string; args: string },
  publicKey: KeyObject,
  claim: (nonce: string, exp: number) => boolean,
): PermitPayload {
  const now = Date.now()
  const parts = typeof token === "string" ? token.split(".") : []
  if (parts.length !== 2 || !parts[0] || !parts[1]) throw new Error("permit_malformed")
  const [segment, signature] = parts as [string, string]

  let valid = false
  try {
    valid = verifySignature(null, Buffer.from(segment, "ascii"), publicKey, fromB64url(signature))
  } catch {
    valid = false
  }
  if (!valid) throw new Error("permit_signature")

  let parsed: unknown
  try {
    parsed = JSON.parse(fromB64url(segment).toString("utf8"))
  } catch {
    throw new Error("permit_malformed")
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("permit_malformed")
  const raw = parsed as Record<string, unknown>
  const fields = ["aud", "sid", "pid", "rid", "tool", "args", "nonce"] as const
  if (!fields.every((key) => isString(raw[key])) || !isNumber(raw.iat) || !isNumber(raw.exp) || !isNumber(raw.rev)) {
    throw new Error("permit_malformed")
  }
  const payload = raw as unknown as PermitPayload

  if (
    payload.aud !== AUDIENCE ||
    payload.sid !== expected.sid ||
    payload.pid !== expected.pid ||
    payload.rid !== expected.rid ||
    payload.tool !== expected.tool ||
    payload.args !== expected.args
  ) {
    throw new Error("permit_mismatch")
  }
  if (payload.exp - payload.iat > MAX_TTL_MS || payload.exp < payload.iat) throw new Error("permit_ttl")
  if (payload.iat > now + CLOCK_SKEW_MS) throw new Error("permit_not_yet_valid")
  if (payload.exp + CLOCK_SKEW_MS < now) throw new Error("permit_expired")

  let fresh = false
  try {
    fresh = claim(payload.nonce, payload.exp)
  } catch {
    throw new Error("permit_nonce_unavailable")
  }
  if (!fresh) throw new Error("permit_replayed")
  return payload
}

export type PermitTool = "read" | "write" | "edit" | "glob" | "grep" | "shell" | "apply_patch" | "lsp"

const STRING_ARGS: Record<PermitTool, readonly string[]> = {
  read: ["filePath"],
  write: ["filePath", "content"],
  edit: ["filePath", "oldString", "newString"],
  glob: ["pattern"],
  grep: ["pattern", "include"],
  shell: ["command"],
  apply_patch: ["patchText"],
  lsp: ["operation", "filePath"],
}

function permitArgsError(): never {
  throw new Error("permit_malformed")
}

/** 도구별 인자 모양을 엄격히 검사한다(추가 필드·누락·타입 불일치 거부). */
function validatePermitArgs(tool: PermitTool, args: Record<string, unknown>): void {
  if (!args || typeof args !== "object" || Array.isArray(args)) permitArgsError()
  const allowed = new Set<string>([
    ...STRING_ARGS[tool],
    ...(tool === "edit" ? ["replaceAll"] : []),
    ...(tool === "shell" ? ["args"] : []),
    ...(tool === "read" ? ["offset", "limit"] : []),
    ...(tool === "glob" || tool === "grep" ? ["path"] : []),
    ...(tool === "lsp" ? ["line", "character", "query"] : []),
  ])
  for (const key of Object.keys(args)) if (!allowed.has(key)) permitArgsError()
  for (const key of STRING_ARGS[tool]) {
    if (typeof args[key] !== "string") permitArgsError()
  }
  if (tool === "read") {
    if ((args.filePath as string).length === 0) permitArgsError()
    for (const key of ["offset", "limit"]) {
      const value = args[key]
      if (value === undefined) continue
      if (typeof value !== "number" || !Number.isInteger(value) || value < 1) permitArgsError()
      if (key === "limit" && value > 2000) permitArgsError()
    }
  }
  if (tool === "lsp") {
    if ((args.operation as string).length === 0 || (args.filePath as string).length === 0) permitArgsError()
    for (const key of ["line", "character"]) {
      const value = args[key]
      if (value === undefined) continue
      if (typeof value !== "number" || !Number.isInteger(value) || value < 1) permitArgsError()
    }
    if (args.query !== undefined && typeof args.query !== "string") permitArgsError()
  }
  if (tool === "write") {
    if ((args.filePath as string).length === 0) permitArgsError()
  }
  if (tool === "edit") {
    if ((args.filePath as string).length === 0 || (args.oldString as string).length === 0) permitArgsError()
    if (typeof args.replaceAll !== "boolean") permitArgsError()
  }
  if ((tool === "glob" || tool === "grep") && (args.pattern as string).length === 0) permitArgsError()
  if ((tool === "glob" || tool === "grep") && args.path !== undefined) {
    if (typeof args.path !== "string" || args.path.length === 0) permitArgsError()
  }
  if (tool === "shell") {
    if ((args.command as string).length === 0) permitArgsError()
    if (!Array.isArray(args.args) || !(args.args as unknown[]).every((arg) => typeof arg === "string")) {
      permitArgsError()
    }
  }
  if (tool === "apply_patch" && (args.patchText as string).trim().length === 0) permitArgsError()
}

export class PermitDeniedError extends Error {
  constructor() {
    super("permit_denied")
  }
}

/**
 * 도구 실행 허가를 게이트에 요청하고 서명된 permit을 검증한다.
 * args 는 도구별로 정해진 키만 포함해야 하며, 그대로 해시되어 서명 대상이 된다.
 */
async function requestPermit(
  gate: Gate,
  ids: { sid: string; rid: string; pid: string },
  tool: string,
  hash: string,
  claim: (nonce: string, exp: number) => boolean,
): Promise<PermitPayload> {
  const body = {
    sid: ids.sid,
    rid: ids.rid,
    pid: ids.pid,
    tool,
    args: hash,
    rev: 0,
  }

  let response: Response
  try {
    response = await gate.post("/v1/execution-permits", body, { sid: ids.sid, rid: ids.rid }, PERMIT_TIMEOUT_MS)
  } catch {
    throw new Error("permit_unavailable")
  }
  if (response.status === 403) throw new PermitDeniedError()
  if (!response.ok) throw new Error("permit_unavailable")

  let data: unknown
  try {
    data = await response.json()
  } catch {
    throw new Error("permit_malformed")
  }
  if (!data || typeof data !== "object") throw new Error("permit_malformed")
  const token = (data as Record<string, unknown>).token
  if (!isString(token)) throw new Error("permit_malformed")

  return verifyPermit(token, { sid: ids.sid, pid: ids.pid, rid: ids.rid, tool, args: hash }, gate.publicKey, claim)
}

/**
 * 도구 실행 허가를 게이트에 요청하고 서명된 permit을 검증한다.
 * args 는 도구별로 정해진 키만 포함해야 하며, 게이트와 같은 canonical JSON으로 해시한다.
 */
export async function authorizeTool(
  gate: Gate,
  ids: { sid: string; rid: string; pid: string },
  tool: PermitTool,
  args: Record<string, unknown>,
  claim: (nonce: string, exp: number) => boolean,
): Promise<PermitPayload> {
  validatePermitArgs(tool, args)
  return await requestPermit(gate, ids, tool, argsHash(args), claim)
}

/** 읽기/쓰기처럼 미리 정한 모양이 없는 도구도 모델이 보낸 인자 전체로 허가를 받는다. */
export async function authorizeAnyTool(
  gate: Gate,
  ids: { sid: string; rid: string; pid: string },
  tool: string,
  args: unknown,
  claim: (nonce: string, exp: number) => boolean,
): Promise<PermitPayload> {
  const name = typeof tool === "string" ? tool.trim() : ""
  if (!name) throw new Error("permit_malformed")
  return await requestPermit(gate, ids, name, argsHash(args), claim)
}

export async function authorizeRead(
  gate: Gate,
  ids: { sid: string; rid: string; pid: string },
  args: { filePath: string },
  claim: (nonce: string, exp: number) => boolean,
): Promise<PermitPayload> {
  return await authorizeTool(gate, ids, "read", args, claim)
}

/** 게이트가 403 unpermitted_tool로 알려 온 뒤에는 이 프로세스에서 허가를 강제한다. */
let permitsForced = false

/** 403 unpermitted_tool을 받은 세션은 이후 도구 실행 전에 permit을 요청한다. */
export function markPermitsRequired(): void {
  permitsForced = true
}

/** 테스트 전용: 프로세스 전역 permit 강제 상태를 초기화한다. */
export function resetPermitsRequiredForTests(): void {
  permitsForced = false
}

/**
 * 이 로그인에서 실행 허가를 검증해야 하는지. 게이트가 공개키를 주거나
 * required로 표시하면 켜진다. 키 없이 required만 있으면 fail-closed다.
 */
export function permitsRequired(): boolean {
  if (permitsForced) return true
  const config = loadConfig()
  if (isString(config.CROAKCODE_GATE_PERMIT_PUBLIC_KEY)) return true
  try {
    const session = loadAuthSession()
    const permits = session?.execution_permits
    if (!permits) return false
    return permits.required === true || (typeof permits.public_key === "string" && permits.public_key.length > 0)
  } catch {
    return false
  }
}
