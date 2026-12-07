// 공급자 자격 증명 저장. upstream croakcode의 `Auth.Service`와 같은 세 가지 형태를
// 받아 `~/.config/croak/auth.json`(mode 600)에 공급자별로 보관한다.
//
// 실제 모델 호출은 게이트 단일 공급자 범위라 `session.json`의 croak-gate 세션을 쓴다.
// 이 파일은 서버 `/auth/:providerID` API 표면과 `/provider`의 enabled 상태를 맞추기 위한
// 자격 증명 저장소다. 토큰은 로그에 남기지 않는다.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { configDir } from "./auth"

/** API 키 자격 증명. */
export type AuthApi = { type: "api"; key: string; metadata?: Record<string, string> }
/** OAuth 자격 증명. `expires`는 epoch milliseconds다. */
export type AuthOauth = {
  type: "oauth"
  refresh: string
  access: string
  expires: number
  accountId?: string
  enterpriseUrl?: string
}
/** 잘 알려진(well-known) 토큰 자격 증명. */
export type AuthWellKnown = { type: "wellknown"; key: string; token: string }

export type ProviderAuth = AuthApi | AuthOauth | AuthWellKnown
export type ProviderAuthStore = Record<string, ProviderAuth>

const MAX_AUTH_BYTES = 64 * 1024

export function authStoreFile(): string {
  return join(configDir(), "auth.json")
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function requiredString(record: Record<string, unknown>, field: string): string {
  const value = record[field]
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`auth.${field} 는 비어 있지 않은 문자열이어야 한다`)
  }
  return value
}

function optionalString(record: Record<string, unknown>, field: string): string | undefined {
  const value = record[field]
  if (value === undefined) return undefined
  if (typeof value !== "string") throw new Error(`auth.${field} 는 문자열이어야 한다`)
  return value
}

function optionalStringRecord(record: Record<string, unknown>, field: string): Record<string, string> | undefined {
  const value = record[field]
  if (value === undefined) return undefined
  if (!isRecord(value)) throw new Error(`auth.${field} 는 문자열 객체여야 한다`)
  const out: Record<string, string> = {}
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== "string") throw new Error(`auth.${field}.${key} 는 문자열이어야 한다`)
    out[key] = item
  }
  return out
}

/** 서버가 받은 `Auth.Info` 본문을 검증해 정규화한다. 잘못되면 Error를 던진다. */
export function parseProviderAuth(raw: unknown): ProviderAuth {
  if (!isRecord(raw)) throw new Error("auth 본문은 JSON 객체여야 한다")
  switch (raw.type) {
    case "api":
      return {
        type: "api",
        key: requiredString(raw, "key"),
        ...(raw.metadata === undefined ? {} : { metadata: optionalStringRecord(raw, "metadata") }),
      }
    case "oauth": {
      const expires = raw.expires
      if (typeof expires !== "number" || !Number.isFinite(expires) || expires < 0) {
        throw new Error("auth.expires 는 0 이상의 숫자여야 한다")
      }
      const accountId = optionalString(raw, "accountId")
      const enterpriseUrl = optionalString(raw, "enterpriseUrl")
      return {
        type: "oauth",
        refresh: requiredString(raw, "refresh"),
        access: requiredString(raw, "access"),
        expires,
        ...(accountId === undefined ? {} : { accountId }),
        ...(enterpriseUrl === undefined ? {} : { enterpriseUrl }),
      }
    }
    case "wellknown":
      return { type: "wellknown", key: requiredString(raw, "key"), token: requiredString(raw, "token") }
    default:
      throw new Error("auth.type 은 api, oauth, wellknown 중 하나여야 한다")
  }
}

function readAll(): ProviderAuthStore {
  let raw: unknown
  try {
    const text = readFileSync(authStoreFile(), "utf8")
    // 너무 큰 파일을 빈 저장소로 보면 다음 쓰기에서 기존 자격 증명을 지운다.
    if (Buffer.byteLength(text, "utf8") > MAX_AUTH_BYTES) throw new Error("auth 저장소가 너무 크다")
    raw = JSON.parse(text)
  } catch (error) {
    if (error instanceof Error && error.message === "auth 저장소가 너무 크다") throw error
    return {}
  }
  if (!isRecord(raw)) return {}
  const out: ProviderAuthStore = {}
  for (const [id, value] of Object.entries(raw)) {
    try {
      out[id] = parseProviderAuth(value)
    } catch {
      // 손상된 항목은 건너뛴다.
    }
  }
  return out
}

function writeAll(store: ProviderAuthStore): void {
  const text = JSON.stringify(store, null, 2) + "\n"
  if (Buffer.byteLength(text, "utf8") > MAX_AUTH_BYTES) throw new Error("auth 저장소가 너무 크다")
  mkdirSync(configDir(), { recursive: true, mode: 0o700 })
  const file = authStoreFile()
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, text, { mode: 0o600 })
  renameSync(tmp, file)
}

/** 공급자 id를 정규화한다(끝의 `/` 제거). */
function normalizeID(id: string): string {
  return id.replace(/\/+$/, "")
}

export function providerAuthAll(): ProviderAuthStore {
  return readAll()
}

export function providerAuthGet(id: string): ProviderAuth | undefined {
  try {
    return readAll()[normalizeID(id)]
  } catch {
    // 읽기 실패는 미인증으로 본다. 쓰기는 readAll 오류를 그대로 올려 파일을 보존한다.
    return undefined
  }
}

/** 공급자 자격 증명을 저장한다. 같은 id의 기존 값은 교체한다. */
export function providerAuthSet(id: string, info: ProviderAuth): void {
  const norm = normalizeID(id)
  if (!norm) throw new Error("공급자 id가 비어 있다")
  const store = readAll()
  if (norm !== id) delete store[id]
  delete store[`${norm}/`]
  store[norm] = info
  writeAll(store)
}

/** 공급자 자격 증명을 지운다. 없어도 오류가 아니다. */
export function providerAuthRemove(id: string): void {
  const norm = normalizeID(id)
  const store = readAll()
  delete store[norm]
  delete store[`${norm}/`]
  writeAll(store)
}

export function hasProviderAuth(id: string): boolean {
  return providerAuthGet(id) !== undefined
}
