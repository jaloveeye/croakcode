import { createHash, randomUUID } from "node:crypto"
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { configDir } from "./auth"
import { DEFAULT_MODEL, type TokenUsage } from "./chat"
import type { Gate } from "./gate"

export { DEFAULT_MODEL }

const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/
const LEVEL_RE = /^[a-z][a-z0-9_-]{0,19}$/
const FETCH_TIMEOUT_MS = 3_000
const CACHE_FILE = "models.json"

export type ModelLimits = { context: number; output: number }

/** models.dev 형식의 100만 토큰당 USD 단가. */
export type ModelCost = {
  input: number
  output: number
  cache: { read: number; write: number }
}

export type ModelInfo = {
  /** 게이트에 보내는 별칭. */
  id: string
  /** 화면에 보여줄 이름. */
  display: string
  /** 게이트가 받는 추론 수준 목록. */
  levels: string[]
  /** 수준을 고르지 않았을 때 게이트가 쓰는 값. */
  defaultLevel: string | null
  limits: ModelLimits | null
  cost: ModelCost | null
}

export type ModelListSource = "gate" | "cache"

export type ModelList = { models: ModelInfo[]; source: ModelListSource }

export class ModelError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

/** 게이트에 보낼 모델 별칭을 검사한다. 잘못된 값은 null. */
export function normalizeModelId(raw: string | undefined | null): string | null {
  const value = (raw ?? "").trim()
  if (!value || !MODEL_ID_RE.test(value)) return null
  return value
}

/** 게이트 추론 수준 값을 검사한다. 잘못된 값은 null. */
export function normalizeLevel(raw: string | undefined | null): string | null {
  const value = (raw ?? "").trim()
  if (!value || !LEVEL_RE.test(value)) return null
  return value
}

/** 저장한 수준이 지금 모델에 없으면 그 모델의 기본 수준으로 되돌린다. */
export function resolveReasoningLevel(level: string | null, info: ModelInfo | null | undefined): string | null {
  if (level === null || !info || info.levels.includes(level)) return level
  return info.defaultLevel && info.levels.includes(info.defaultLevel) ? info.defaultLevel : null
}

/** 사용자가 고르지 않았을 때 쓰는 기본 추론 수준. 모델이 low를 지원하면 low, 아니면 게이트 기본값. */
export const DEFAULT_REASONING_LEVEL = "low"
export function defaultReasoningLevel(info: ModelInfo | null | undefined): string | null {
  if (!info) return DEFAULT_REASONING_LEVEL
  if (info.levels.includes(DEFAULT_REASONING_LEVEL)) return DEFAULT_REASONING_LEVEL
  return info.defaultLevel && info.levels.includes(info.defaultLevel) ? info.defaultLevel : null
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null
}

function positiveInt(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null
}

function nonNegative(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null
}

/** 게이트/플러그인 설정의 가격표를 읽는다. 값이 하나라도 있으면 나머지는 0으로 채운다. */
export function parseModelCost(raw: unknown): ModelCost | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const entry = raw as Record<string, unknown>
  const cache =
    entry.cache && typeof entry.cache === "object" && !Array.isArray(entry.cache)
      ? (entry.cache as Record<string, unknown>)
      : null
  const values = [
    nonNegative(entry.input),
    nonNegative(entry.output),
    nonNegative(cache?.read) ?? nonNegative(entry.cache_read),
    nonNegative(cache?.write) ?? nonNegative(entry.cache_write),
  ]
  if (values.every((value) => value === null)) return null
  return {
    input: values[0] ?? 0,
    output: values[1] ?? 0,
    cache: { read: values[2] ?? 0, write: values[3] ?? 0 },
  }
}

/**
 * 사용량을 USD 비용으로 바꾼다. 입력 토큰에는 캐시 토큰이 포함되므로 빼서 따로 계산하고,
 * 추론 토큰은 출력과 같은 단가로 청구한다.
 */
export function estimateCost(usage: TokenUsage, cost: ModelCost | null | undefined): number {
  if (!cost) return 0
  const input = Math.max(0, usage.input - usage.cache.read - usage.cache.write)
  const output = Math.max(0, usage.output - usage.reasoning)
  const total =
    input * cost.input +
    output * cost.output +
    usage.cache.read * cost.cache.read +
    usage.cache.write * cost.cache.write +
    usage.reasoning * cost.output
  return total / 1_000_000
}

/** `GET /v1/croak/models` 응답을 검증하고 화면/요청에 쓸 목록으로 바꾼다. */
export function parseModelList(raw: unknown): ModelInfo[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ModelError("models_malformed", "모델 목록 응답이 올바르지 않다")
  }
  const list = (raw as Record<string, unknown>).models
  if (!Array.isArray(list)) throw new ModelError("models_malformed", "모델 목록 응답에 models 배열이 없다")

  const models: ModelInfo[] = []
  const seen = new Set<string>()
  for (const item of list) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue
    const entry = item as Record<string, unknown>
    const id = normalizeModelId(text(entry.id) ?? text(entry.alias) ?? undefined)
    if (!id || seen.has(id)) continue
    seen.add(id)
    const levels: string[] = []
    if (Array.isArray(entry.levels)) {
      for (const value of entry.levels) {
        const level = normalizeLevel(text(value) ?? undefined)
        if (level && !levels.includes(level)) levels.push(level)
      }
    }
    const defaultRaw = normalizeLevel(text(entry.default) ?? text(entry.defaultLevel) ?? undefined)
    const defaultLevel = defaultRaw && levels.includes(defaultRaw) ? defaultRaw : null
    const limitsRaw = entry.limits && typeof entry.limits === "object" ? (entry.limits as Record<string, unknown>) : null
    const context = positiveInt(limitsRaw?.context)
    const output = positiveInt(limitsRaw?.output)
    models.push({
      id,
      display: text(entry.display) ?? text(entry.name) ?? id,
      levels,
      defaultLevel,
      limits: context !== null && output !== null ? { context, output } : null,
      cost: parseModelCost(entry.cost),
    })
  }
  if (models.length === 0) throw new ModelError("models_empty", "게이트가 사용할 수 있는 모델을 주지 않았다")
  return models
}

/**
 * 플러그인 config 훅이 만든 `provider["litellm-head"].models`를 모델 목록으로 읽는다.
 * croak-models 플러그인의 `{name, variants:{level:{reasoningEffort}}, limit}` 모양을 따른다.
 */
export function modelsFromPluginConfig(config: unknown): ModelInfo[] {
  if (!config || typeof config !== "object" || Array.isArray(config)) return []
  const provider = (config as Record<string, unknown>).provider
  if (!provider || typeof provider !== "object" || Array.isArray(provider)) return []
  const target = (provider as Record<string, unknown>)["litellm-head"]
  if (!target || typeof target !== "object" || Array.isArray(target)) return []
  const raw = (target as Record<string, unknown>).models
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return []

  const models: ModelInfo[] = []
  for (const [rawID, value] of Object.entries(raw as Record<string, unknown>)) {
    const id = normalizeModelId(rawID)
    if (!id) continue
    const entry = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
    const levels: string[] = []
    const variants = entry.variants
    if (variants && typeof variants === "object" && !Array.isArray(variants)) {
      for (const level of Object.keys(variants)) {
        const normalized = normalizeLevel(level)
        if (normalized && !levels.includes(normalized)) levels.push(normalized)
      }
    }
    const limit = entry.limit && typeof entry.limit === "object" ? (entry.limit as Record<string, unknown>) : null
    const context = positiveInt(limit?.context)
    const output = positiveInt(limit?.output)
    models.push({
      id,
      display: text(entry.name) ?? id,
      levels,
      defaultLevel: null,
      limits: context !== null && output !== null ? { context, output } : null,
      cost: parseModelCost(entry.cost),
    })
  }
  return models
}

function providerHookCost(raw: unknown): ModelCost | null {
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const cost = parseModelCost(item)
      if (cost) return cost
    }
    return null
  }
  return parseModelCost(raw)
}

/** 읽은 모델 목록을 업스트림 `ModelV2` 모양의 맵으로 되돌린다. */
export function providerModelMap(list: ModelInfo[]): Record<string, Record<string, unknown>> {
  return Object.fromEntries(
    list.map((model) => [
      model.id,
      {
        id: model.id,
        name: model.display,
        variants: Object.fromEntries(model.levels.map((level) => [level, { level }])),
        limit: model.limits ?? {},
        cost: model.cost ?? {},
      },
    ]),
  )
}

/**
 * 플러그인 `provider` 훅이 돌려준 `ModelV2` 모양의 모델 맵을 읽는다.
 * `variants`는 배열(`{id}` 또는 문자열)과 설정 파일처럼 객체 둘 다 받는다.
 */
export function modelsFromProviderHook(raw: unknown): ModelInfo[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return []
  const models: ModelInfo[] = []
  for (const [rawID, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue
    const entry = value as Record<string, unknown>
    if (entry.enabled === false) continue
    // 업스트림은 모델 맵의 키를 id로 강제한다(entry.id는 무시).
    const id = normalizeModelId(rawID)
    if (!id) continue
    const levels: string[] = []
    const variants = entry.variants
    if (Array.isArray(variants)) {
      for (const variant of variants) {
        const level = normalizeLevel(
          typeof variant === "string"
            ? variant
            : variant && typeof variant === "object" && !Array.isArray(variant)
              ? text((variant as Record<string, unknown>).id)
              : null,
        )
        if (level && !levels.includes(level)) levels.push(level)
      }
    } else if (variants && typeof variants === "object") {
      for (const level of Object.keys(variants)) {
        const normalized = normalizeLevel(level)
        if (normalized && !levels.includes(normalized)) levels.push(normalized)
      }
    }
    const limit = entry.limit && typeof entry.limit === "object" ? (entry.limit as Record<string, unknown>) : null
    const context = positiveInt(limit?.context)
    const output = positiveInt(limit?.output)
    models.push({
      id,
      display: text(entry.name) ?? id,
      levels,
      defaultLevel: null,
      limits: context !== null && output !== null ? { context, output } : null,
      cost: providerHookCost(entry.cost),
    })
  }
  return models
}

/** 앞 목록을 우선하고 같은 id는 뒤 목록에서 버린다. */
export function mergeModelLists(primary: ModelInfo[], secondary: ModelInfo[]): ModelInfo[] {
  const seen = new Set(primary.map((model) => model.id))
  return [...primary, ...secondary.filter((model) => !seen.has(model.id))]
}

function variantPreferencePath(model: string) {
  const key = createHash("sha256").update(model).digest("hex")
  const directory = join(configDir(), "variants")
  return { directory, file: join(directory, `${key}.json`) }
}

export function readVariantPreference(model: string): string | null {
  try {
    const value: unknown = JSON.parse(readFileSync(variantPreferencePath(model).file, "utf8"))
    return typeof value === "string" ? normalizeLevel(value) : null
  } catch {
    return null
  }
}

export function saveVariantPreference(model: string, level: string | null): void {
  const { directory, file } = variantPreferencePath(model)
  const temp = `${file}.${randomUUID()}.tmp`
  try {
    if (level === null) {
      rmSync(file, { force: true })
      return
    }
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    writeFileSync(temp, JSON.stringify(level), { mode: 0o600 })
    renameSync(temp, file)
  } catch {
    // The current session still applies the selection if the preference cannot be saved.
    try { rmSync(temp, { force: true }) } catch {}
  }
}

function cachePath(): string {
  return join(configDir(), CACHE_FILE)
}

export function readModelCache(): ModelInfo[] | null {
  try {
    const parsed = JSON.parse(readFileSync(cachePath(), "utf8")) as unknown
    return parseModelList(Array.isArray(parsed) ? { models: parsed } : parsed)
  } catch {
    return null
  }
}

function writeModelCache(models: ModelInfo[]): void {
  try {
    const dir = configDir()
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const target = cachePath()
    const tmp = `${target}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify({ models }, null, 2) + "\n", { mode: 0o600 })
    renameSync(tmp, target)
  } catch {
    // 캐시를 쓰지 못하면 다음에 게이트에 다시 물으면 된다.
  }
}

/** 게이트에서 최신 모델 목록을 받아 캐시한다. */
export async function fetchModelList(gate: Gate): Promise<ModelInfo[]> {
  if (!gate.get) throw new ModelError("models_unavailable", "모델 목록 API를 사용할 수 없다")
  let response: Response
  try {
    response = await gate.get("/v1/croak/models", FETCH_TIMEOUT_MS)
  } catch (error) {
    throw new ModelError("models_unavailable", `모델 목록을 가져오지 못했다: ${(error as Error).message}`)
  }
  if (!response.ok) {
    throw new ModelError("models_unavailable", `모델 목록 요청이 실패했다 (HTTP ${response.status})`)
  }
  let raw: unknown
  try {
    raw = await response.json()
  } catch {
    throw new ModelError("models_malformed", "모델 목록 응답을 읽지 못했다")
  }
  const models = parseModelList(raw)
  writeModelCache(models)
  return models
}

/** 게이트를 먼저 보고, 실패하면 마지막으로 성공한 캐시를 쓴다. */
export async function listModels(gate: Gate): Promise<ModelList> {
  try {
    return { models: await fetchModelList(gate), source: "gate" }
  } catch (error) {
    const cached = readModelCache()
    if (cached) return { models: cached, source: "cache" }
    if (error instanceof ModelError) throw error
    throw new ModelError("models_unavailable", (error as Error).message)
  }
}
