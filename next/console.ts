// console.croakcode.ai 계정/조직 관리. 업스트림 `console` 명령과 같은 device-code
// 로그인 흐름을 쓰되, next/는 별도 DB 없이 `~/.local/share/croakcode-next/console.json`
// (mode 600)에 계정을 저장한다. 토큰은 로그에 남기지 않는다.
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { caFile } from "./auth"
import { dataDir, ensurePrivateDir } from "./paths"
import { VERSION } from "./version"

export const DEFAULT_CONSOLE_URL = "https://console.croakcode.ai"
const CLIENT_ID = "croakcode-cli"
const CALL_TIMEOUT_MS = 15_000
const REFRESH_EARLY_MS = 5 * 60 * 1000

export type AccountInfo = {
  id: string
  email: string
  url: string
  active_org_id: string | null
}

export type Org = {
  id: string
  name: string
}

type StoredAccount = AccountInfo & {
  access_token: string
  refresh_token: string
  token_expiry: number
}

type Store = {
  version: 1
  active_account_id: string | null
  accounts: StoredAccount[]
}

export class ConsoleError extends Error {
  status: number
  code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

export function consoleFile(): string {
  return join(dataDir(), "console.json")
}

export function normalizeServerUrl(input: string): string {
  const url = new URL(input)
  url.search = ""
  url.hash = ""
  const pathname = url.pathname.replace(/\/+$/, "")
  return pathname.length === 0 ? url.origin : `${url.origin}${pathname}`
}

function emptyStore(): Store {
  return { version: 1, active_account_id: null, accounts: [] }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

export function loadStore(file = consoleFile()): Store {
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(file, "utf8"))
  } catch {
    return emptyStore()
  }
  if (!isRecord(raw) || !Array.isArray(raw.accounts)) return emptyStore()
  const accounts: StoredAccount[] = []
  for (const item of raw.accounts) {
    if (!isRecord(item)) continue
    const { id, email, url, access_token, refresh_token, token_expiry } = item
    if (typeof id !== "string" || typeof email !== "string" || typeof url !== "string") continue
    if (typeof access_token !== "string" || typeof refresh_token !== "string") continue
    accounts.push({
      id,
      email,
      url: normalizeServerUrl(url),
      active_org_id: typeof item.active_org_id === "string" ? item.active_org_id : null,
      access_token,
      refresh_token,
      token_expiry: typeof token_expiry === "number" && Number.isFinite(token_expiry) ? token_expiry : 0,
    })
  }
  const active = typeof raw.active_account_id === "string" ? raw.active_account_id : null
  return {
    version: 1,
    active_account_id: accounts.some((account) => account.id === active) ? active : (accounts[0]?.id ?? null),
    accounts,
  }
}

export function saveStore(store: Store, file = consoleFile()): void {
  const dir = join(file, "..")
  ensurePrivateDir(dir)
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(store, null, 2) + "\n", { mode: 0o600 })
  try {
    chmodSync(tmp, 0o600)
  } catch {}
  renameSync(tmp, file)
}

function info(account: StoredAccount): AccountInfo {
  return {
    id: account.id,
    email: account.email,
    url: account.url,
    active_org_id: account.active_org_id,
  }
}

export function listAccounts(store = loadStore()): AccountInfo[] {
  return store.accounts.map(info)
}

export function activeAccount(store = loadStore()): AccountInfo | null {
  const account = store.accounts.find((item) => item.id === store.active_account_id)
  return account ? info(account) : null
}

function storedAccount(id: string, store = loadStore()): StoredAccount {
  const account = store.accounts.find((item) => item.id === id)
  if (!account) throw new ConsoleError(0, "not_logged_in", "로그인한 콘솔 계정이 없다")
  return account
}

export function removeAccount(id: string): AccountInfo | null {
  const store = loadStore()
  const account = store.accounts.find((item) => item.id === id)
  if (!account) return null
  store.accounts = store.accounts.filter((item) => item.id !== id)
  if (store.active_account_id === id) store.active_account_id = store.accounts[0]?.id ?? null
  saveStore(store)
  return info(account)
}

export function setActiveOrg(accountId: string, orgId: string | null): AccountInfo {
  const store = loadStore()
  const account = store.accounts.find((item) => item.id === accountId)
  if (!account) throw new ConsoleError(0, "not_logged_in", "계정을 찾을 수 없다")
  account.active_org_id = orgId
  store.active_account_id = accountId
  saveStore(store)
  return info(account)
}

// --- HTTP -------------------------------------------------------------------

function tlsOptions(): { tls?: { ca: string } } {
  try {
    return { tls: { ca: readFileSync(caFile(), "utf8") } }
  } catch {
    return {}
  }
}

type JsonResponse = { status: number; data: Record<string, unknown> }

async function callRaw(
  base: string,
  method: string,
  route: string,
  options: { body?: unknown; token?: string } = {},
): Promise<JsonResponse> {
  const headers: Record<string, string> = { accept: "application/json" }
  headers["x-croak-client-version"] = process.env.CROAKCODE_CLIENT_VERSION?.trim() || VERSION
  if (options.body !== undefined) headers["content-type"] = "application/json"
  if (options.token) headers.authorization = `Bearer ${options.token}`
  let response: Response
  try {
    response = await fetch(`${base}${route}`, {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      ...tlsOptions(),
    } as RequestInit)
  } catch (error) {
    throw new ConsoleError(0, "unreachable", `콘솔 서버에 연결하지 못했다 (${base}): ${(error as Error)?.message ?? error}`)
  }
  const data = (await response.json().catch(() => ({}))) as unknown
  return { status: response.status, data: isRecord(data) ? data : {} }
}

async function call(
  base: string,
  method: string,
  route: string,
  options: { body?: unknown; token?: string } = {},
): Promise<Record<string, unknown>> {
  const { status, data } = await callRaw(base, method, route, options)
  if (status < 200 || status >= 300) {
    const code = typeof data.error === "string" ? data.error : "error"
    const message = typeof data.error_description === "string" ? data.error_description : `HTTP ${status}`
    throw new ConsoleError(status, code, message)
  }
  return data
}

async function refresh(account: StoredAccount, store: Store): Promise<string> {
  if (account.token_expiry > Date.now() + REFRESH_EARLY_MS) return account.access_token
  const data = await call(account.url, "POST", "/auth/device/token", {
    body: { grant_type: "refresh_token", refresh_token: account.refresh_token, client_id: CLIENT_ID },
  })
  const access = data.access_token
  const nextRefresh = data.refresh_token
  const expires = data.expires_in
  if (typeof access !== "string" || typeof nextRefresh !== "string" || typeof expires !== "number") {
    throw new ConsoleError(0, "malformed", "토큰 갱신 응답이 올바르지 않다")
  }
  account.access_token = access
  account.refresh_token = nextRefresh
  account.token_expiry = Date.now() + expires * 1000
  saveStore(store)
  return access
}

async function tokenFor(accountId: string): Promise<{ account: StoredAccount; token: string }> {
  const store = loadStore()
  const account = storedAccount(accountId, store)
  return { account, token: await refresh(account, store) }
}

export async function fetchOrgs(accountId: string): Promise<Org[]> {
  const { account, token } = await tokenFor(accountId)
  const data = await call(account.url, "GET", "/api/orgs", { token })
  // 서버는 배열을 그대로 주지만, 방어적으로 { orgs: [] }도 받는다.
  const rows = Array.isArray(data) ? data : Array.isArray(data.orgs) ? data.orgs : []
  return rows.flatMap((row) => {
    if (!isRecord(row) || typeof row.id !== "string" || typeof row.name !== "string") return []
    return [{ id: row.id, name: row.name }]
  })
}

export async function orgsByAccount(): Promise<Array<{ account: AccountInfo; orgs: Org[] }>> {
  const accounts = listAccounts()
  const result: Array<{ account: AccountInfo; orgs: Org[] }> = []
  for (const account of accounts) {
    try {
      result.push({ account, orgs: await fetchOrgs(account.id) })
    } catch {
      result.push({ account, orgs: [] })
    }
  }
  return result
}

// --- device login -----------------------------------------------------------

type DeviceAuth = {
  device_code: string
  user_code: string
  verification_uri_complete: string
  expires_in: number
  interval: number
}

type PollResult =
  | { kind: "pending" }
  | { kind: "slow" }
  | { kind: "expired" }
  | { kind: "denied" }
  | { kind: "success"; access_token: string; refresh_token: string; expires_in: number }

async function pollDevice(server: string, deviceCode: string): Promise<PollResult> {
  const { data } = await callRaw(server, "POST", "/auth/device/token", {
    body: { grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: deviceCode, client_id: CLIENT_ID },
  })
  if (typeof data.access_token === "string") {
    if (typeof data.refresh_token !== "string" || typeof data.expires_in !== "number") {
      throw new ConsoleError(0, "malformed", "device token 응답이 올바르지 않다")
    }
    return {
      kind: "success",
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_in: data.expires_in,
    }
  }
  if (data.error === "authorization_pending") return { kind: "pending" }
  if (data.error === "slow_down") return { kind: "slow" }
  if (data.error === "expired_token") return { kind: "expired" }
  if (data.error === "access_denied") return { kind: "denied" }
  throw new ConsoleError(0, typeof data.error === "string" ? data.error : "poll_error", "device 인증에 실패했다")
}

export type LoginOptions = {
  url?: string
  noBrowser?: boolean
  log?: (line: string) => void
  open?: (url: string) => void
  sleep?: (ms: number) => Promise<void>
}

/** device code 로그인을 끝까지 수행하고 계정을 저장한다. */
export async function login(options: LoginOptions = {}): Promise<AccountInfo> {
  let server: string
  try {
    server = normalizeServerUrl(options.url?.trim() || DEFAULT_CONSOLE_URL)
  } catch {
    throw new ConsoleError(0, "invalid_url", `콘솔 서버 주소가 올바르지 않다: ${options.url ?? ""}`)
  }
  const log = options.log ?? ((line) => process.stderr.write(line + "\n"))
  const sleep = options.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const open = options.open ?? ((url) => void openConsole(url))

  const code = (await call(server, "POST", "/auth/device/code", { body: { client_id: CLIENT_ID } })) as Partial<DeviceAuth>
  if (
    typeof code.device_code !== "string" ||
    typeof code.user_code !== "string" ||
    typeof code.verification_uri_complete !== "string" ||
    typeof code.expires_in !== "number" ||
    typeof code.interval !== "number"
  ) {
    throw new ConsoleError(0, "malformed", "device code 응답이 올바르지 않다")
  }
  const auth: DeviceAuth = code as DeviceAuth
  const target = auth.verification_uri_complete.startsWith("http")
    ? auth.verification_uri_complete
    : `${server}${auth.verification_uri_complete}`
  log(`브라우저에서 인증하세요: ${target}`)
  log(`확인 코드: ${auth.user_code}`)
  if (!options.noBrowser) open(target)
  log("인증을 기다리는 중...")

  const deadline = Date.now() + auth.expires_in * 1000
  let waitMs = Math.max(1, auth.interval) * 1000
  let result: PollResult
  for (;;) {
    if (Date.now() >= deadline) throw new ConsoleError(0, "expired", "device code가 만료됐다. 다시 로그인하라")
    await sleep(waitMs)
    result = await pollDevice(server, auth.device_code)
    if (result.kind === "pending") continue
    if (result.kind === "slow") {
      waitMs += 5000
      continue
    }
    break
  }
  if (result.kind === "expired") throw new ConsoleError(0, "expired", "device code가 만료됐다. 다시 로그인하라")
  if (result.kind === "denied") throw new ConsoleError(0, "access_denied", "인증이 거부됐다")
  if (result.kind !== "success") throw new ConsoleError(0, "poll_error", "device 인증에 실패했다")

  const token = result.access_token
  const user = await call(server, "GET", "/api/user", { token })
  if (typeof user.id !== "string" || typeof user.email !== "string") {
    throw new ConsoleError(0, "malformed", "사용자 응답이 올바르지 않다")
  }
  let orgs: Org[] = []
  try {
    orgs = await fetchOrgsWithToken(server, token)
  } catch {
    // 조직 조회가 실패해도 로그인 자체는 유지한다.
  }

  const store = loadStore()
  const account: StoredAccount = {
    id: user.id,
    email: user.email,
    url: server,
    active_org_id: orgs[0]?.id ?? null,
    access_token: token,
    refresh_token: result.refresh_token,
    token_expiry: Date.now() + result.expires_in * 1000,
  }
  const index = store.accounts.findIndex((item) => item.id === account.id)
  if (index >= 0) store.accounts[index] = account
  else store.accounts.push(account)
  store.active_account_id = account.id
  saveStore(store)
  log(`로그인 완료: ${account.email}`)
  return info(account)
}

async function fetchOrgsWithToken(server: string, token: string): Promise<Org[]> {
  const data = await call(server, "GET", "/api/orgs", { token })
  const rows = Array.isArray(data) ? data : Array.isArray(data.orgs) ? data.orgs : []
  return rows.flatMap((row) => {
    if (!isRecord(row) || typeof row.id !== "string" || typeof row.name !== "string") return []
    return [{ id: row.id, name: row.name }]
  })
}

/** 플랫폼별 브라우저 열기. 실패해도 로그인은 계속 진행한다. */
export function openConsole(url: string): void {
  const command =
    process.platform === "darwin" ? ["open", url] : process.platform === "win32" ? ["cmd", "/c", "start", "", url] : ["xdg-open", url]
  try {
    const child = Bun.spawn(command, { stdio: ["ignore", "ignore", "ignore"] })
    child.unref()
  } catch {}
}

// 테스트에서 임시 파일을 쓰기 위한 내부 export.
export const _internal = { emptyStore, info, call }
