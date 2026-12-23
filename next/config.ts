import { existsSync, readFileSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, isAbsolute, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { dataDir } from "./paths"
import { nodeValue, parseJsonc } from "./jsonc-edit"

const MAX_CONFIG_BYTES = 512 * 1024

/** 설정 파일에서 model 이 어느 범위에서 왔는지 나타낸다. */
export type ConfigProvenance = {
  model?: "global" | "project"
}

export type PermissionAction = "allow" | "deny" | "ask"
export type PermissionRule = PermissionAction | Record<string, PermissionAction>

export type ConfigAgent = {
  description?: string
  mode?: string
  prompt?: string
  deny?: string[]
  ask?: string[]
  tools?: string[]
  maxToolRounds?: number
  explorationLimit?: number
}

/** 설정 파일의 `plugin` 항목. 상대 경로는 그 설정 파일 기준으로 절대화한다. */
export type ConfigPlugin = {
  spec: string
  options?: Record<string, unknown>
  source: string
  scope: "global" | "project"
}

/** opencode.json `command` 항목. template 이 있는 항목만 명령으로 등록한다. */
export type ConfigCommand = {
  template: string
  description?: string
  agent?: string
  model?: string
  subtask?: boolean
}

/** 이전 croakcode의 `experimental` 동작을 next에서 켜는 스위치. */
export type ConfigExperimental = {
  readBeforeWrite?: boolean
  readDedup?: boolean
  /** 고정 역할·프로젝트 지시와 그 턴의 변동 시스템 안내를 분리한다. */
  stablePromptPrefix?: boolean
  /** 확장 도구 정의를 첫 도구 라운드 이후로 미룬다. */
  deferredTools?: boolean
}

/** 설정 파일의 자동 압축 정책. `at`은 맥락 사용 비율(0~1)이다. */
export type ConfigCompaction = {
  auto?: boolean
  at?: number
}

export type CroakConfig = {
  /** 기본 모델 별칭. */
  model?: string
  /** 기본 에이전트 역할. */
  agent?: string
  /** 추가 지시문 파일(프로젝트 cwd 기준 상대 경로). */
  instructions?: string[]
  /** 설정 파일에서 정의한 에이전트. */
  agents?: Record<string, ConfigAgent>
  /** 도구별 권한 규칙. opencode.json `permission` 과 같은 모양이다. */
  permission?: Record<string, PermissionRule>
  /** 설정 파일에서 정의한 슬래시 명령. */
  commands?: Record<string, ConfigCommand>
  /** 활성 모델의 맥락 한도 override(토큰). `"252K"`, `"1M"` 같은 문자열도 받는다. */
  contextLimit?: number
  /** 자동 압축 정책. */
  compaction?: ConfigCompaction
  /** 이전 croakcode의 실험적 동작. */
  experimental?: ConfigExperimental
  /** 공급자 설정(게이트 범위에서는 참고용). */
  provider?: Record<string, unknown>
  /** 설치된 플러그인 스펙. 로더가 실제 엔트리를 해석한다. */
  plugins?: ConfigPlugin[]
}

const CANDIDATES = [
  ".croakcode/croakcode.jsonc",
  ".croakcode/croakcode.json",
  ".croakcode/config.json",
  "croakcode.jsonc",
  "croakcode.json",
  ".opencode/opencode.jsonc",
  ".opencode/opencode.json",
  "opencode.json",
]

function readObject(file: string): Record<string, unknown> | null {
  try {
    if (!existsSync(file)) return null
    const stat = statSync(file)
    if (!stat.isFile() || stat.size > MAX_CONFIG_BYTES) return null
    const value = nodeValue(parseJsonc(readFileSync(file, "utf8")))
    if (!value || typeof value !== "object" || Array.isArray(value)) return null
    return value as Record<string, unknown>
  } catch {
    return null
  }
}

function strings(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  return value.filter((item): item is string => typeof item === "string" && item.trim() !== "")
}

function configAgent(value: unknown): ConfigAgent | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  return {
    description: typeof record.description === "string" ? record.description : undefined,
    mode: typeof record.mode === "string" ? record.mode : undefined,
    prompt: typeof record.prompt === "string" ? record.prompt : undefined,
    deny: strings(record.deny),
    ask: strings(record.ask),
    tools: strings(record.tools),
    maxToolRounds: parseAgentToolRounds(record.maxToolRounds),
    explorationLimit: parseAgentExplorationLimit(record.explorationLimit),
  }
}

/** 에이전트 도구 라운드 상한(0은 상한 없음, 1~200 정수)을 읽는다. 숫자가 아니거나 범위를 벗어나면 undefined. */
export function parseAgentToolRounds(value: unknown): number | undefined {
  if (typeof value !== "number") return undefined
  if (!Number.isSafeInteger(value)) return undefined
  if (value === 0) return 0
  if (value < 1 || value > 200) return undefined
  return value
}

/** 에이전트 편집 없는 탐색 라운드 상한(0은 끔, 1~200 정수)을 읽는다. */
export function parseAgentExplorationLimit(value: unknown): number | undefined {
  if (typeof value !== "number") return undefined
  if (!Number.isSafeInteger(value)) return undefined
  if (value === 0) return 0
  if (value < 1 || value > 200) return undefined
  return value
}

function action(value: unknown): PermissionAction | null {
  return value === "allow" || value === "deny" || value === "ask" ? value : null
}

/** 문자열 축약(`"ask"`)과 패턴 객체(`{"git *": "allow"}`)를 모두 받는다. */
function permissionRule(value: unknown): PermissionRule | null {
  const single = action(value)
  if (single) return single
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const rule: Record<string, PermissionAction> = {}
  for (const [pattern, raw] of Object.entries(value as Record<string, unknown>)) {
    const parsed = action(raw)
    if (!parsed || !pattern.trim()) continue
    rule[pattern] = parsed
  }
  return Object.keys(rule).length > 0 ? rule : null
}

function mergePermission(
  base: Record<string, PermissionRule> | undefined,
  raw: unknown,
): Record<string, PermissionRule> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return base
  const next = { ...(base ?? {}) }
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!key.trim()) continue
    const parsed = permissionRule(value)
    if (!parsed) continue
    const previous = next[key]
    if (typeof parsed === "object" && typeof previous === "object") next[key] = { ...previous, ...parsed }
    else next[key] = parsed
  }
  return Object.keys(next).length > 0 ? next : undefined
}

/** 토큰 수를 숫자나 `252K`/`1M` 표기로 읽는다. 잘못된 값은 undefined. */
export function parseContextLimit(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value > 0 ? value : undefined
  }
  if (typeof value !== "string") return undefined
  const match = /^(\d+(?:\.\d+)?)\s*([kKmM]?)$/.exec(value.trim().replace(/[_,]/g, ""))
  if (!match) return undefined
  const amount = Number(match[1])
  const unit = match[2]?.toLowerCase()
  const multiplier = unit === "k" ? 1_000 : unit === "m" ? 1_000_000 : 1
  const tokens = Math.round(amount * multiplier)
  return Number.isSafeInteger(tokens) && tokens > 0 ? tokens : undefined
}

/** 자동 압축 비율을 숫자(0~1)나 `80%` 표기로 읽는다. 잘못된 값은 undefined. */
export function parseCompactRatio(value: unknown): number | undefined {
  let ratio: number | null = null
  if (typeof value === "number") ratio = value
  else if (typeof value === "string") {
    const match = /^(\d+(?:\.\d+)?)\s*%$/.exec(value.trim())
    if (match) ratio = Number(match[1]) / 100
  }
  if (ratio === null || !Number.isFinite(ratio) || ratio <= 0 || ratio > 1) return undefined
  return ratio
}

function configCommand(value: unknown): ConfigCommand | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (typeof record.template !== "string" || !record.template.trim()) return null
  return {
    template: record.template,
    description: typeof record.description === "string" ? record.description : undefined,
    agent: typeof record.agent === "string" ? record.agent.trim() || undefined : undefined,
    model: typeof record.model === "string" ? record.model.trim() || undefined : undefined,
    subtask: typeof record.subtask === "boolean" ? record.subtask : undefined,
  }
}

function pathSpec(spec: string, file: string): string {
  if (spec.startsWith("file://")) return spec
  if (!spec.startsWith(".") && !isAbsolute(spec) && !/^[A-Za-z]:[\\/]/.test(spec)) return spec
  return pathToFileURL(resolve(dirname(file), spec)).href
}

/** `croakcode.json`/`tui.json` 공통 plugin 항목을 읽는다. 상대 경로는 file 기준으로 절대화한다. */
export function configPlugin(value: unknown, file: string, scope: "global" | "project"): ConfigPlugin | null {
  let spec: unknown
  let options: unknown
  if (typeof value === "string") spec = value
  else if (Array.isArray(value)) {
    spec = value[0]
    options = value[1]
  }
  if (typeof spec !== "string" || !spec.trim()) return null
  return {
    spec: pathSpec(spec.trim(), file),
    options:
      options && typeof options === "object" && !Array.isArray(options)
        ? (options as Record<string, unknown>)
        : undefined,
    source: file,
    scope,
  }
}

function merge(
  base: CroakConfig,
  file: string,
  scope: "global" | "project",
  sources?: string[],
  provenance?: ConfigProvenance,
): CroakConfig {
  const raw = readObject(file)
  if (!raw) return base
  if (Object.keys(raw).length > 0) sources?.push(file)
  const next: CroakConfig = { ...base }
  if (typeof raw.model === "string" && raw.model.trim()) {
    next.model = raw.model.trim()
    if (provenance) provenance.model = scope
  }
  const defaultAgent = raw.default_agent ?? raw.defaultAgent
  if (typeof defaultAgent === "string" && defaultAgent.trim()) next.agent = defaultAgent.trim()
  if (strings(raw.instructions)) next.instructions = strings(raw.instructions)
  const contextLimit = parseContextLimit(raw.contextLimit)
  if (contextLimit !== undefined) next.contextLimit = contextLimit
  if (raw.experimental && typeof raw.experimental === "object" && !Array.isArray(raw.experimental)) {
    const source = raw.experimental as Record<string, unknown>
    const experimental: ConfigExperimental = { ...(next.experimental ?? {}) }
    const flag = (camel: string, snake: string) => {
      const value = source[camel] ?? source[snake]
      return typeof value === "boolean" ? value : undefined
    }
    const readBeforeWrite = flag("readBeforeWrite", "read_before_write")
    if (readBeforeWrite !== undefined) experimental.readBeforeWrite = readBeforeWrite
    const readDedup = flag("readDedup", "read_dedup")
    if (readDedup !== undefined) experimental.readDedup = readDedup
    const stablePromptPrefix = flag("stablePromptPrefix", "stable_prompt_prefix")
    if (stablePromptPrefix !== undefined) experimental.stablePromptPrefix = stablePromptPrefix
    const deferredTools = flag("deferredTools", "deferred_tools")
    if (deferredTools !== undefined) experimental.deferredTools = deferredTools
    if (Object.keys(experimental).length > 0) next.experimental = experimental
  }
  if (raw.compaction && typeof raw.compaction === "object" && !Array.isArray(raw.compaction)) {
    const source = raw.compaction as Record<string, unknown>
    const compaction: ConfigCompaction = { ...(next.compaction ?? {}) }
    if (typeof source.auto === "boolean") compaction.auto = source.auto
    const at = parseCompactRatio(source.at)
    if (at !== undefined) compaction.at = at
    if (Object.keys(compaction).length > 0) next.compaction = compaction
  }
  if (raw.provider && typeof raw.provider === "object" && !Array.isArray(raw.provider)) {
    next.provider = { ...(next.provider ?? {}), ...(raw.provider as Record<string, unknown>) }
  }
  const agents = raw.agent ?? raw.agents
  if (agents && typeof agents === "object" && !Array.isArray(agents)) {
    next.agents = { ...(next.agents ?? {}) }
    for (const [name, value] of Object.entries(agents as Record<string, unknown>)) {
      if (!name.trim()) continue
      const parsed = configAgent(value)
      if (!parsed) continue
      const previous = next.agents[name]
      if (previous?.maxToolRounds !== undefined && parsed.maxToolRounds === undefined) {
        parsed.maxToolRounds = previous.maxToolRounds
      }
      if (previous?.explorationLimit !== undefined && parsed.explorationLimit === undefined) {
        parsed.explorationLimit = previous.explorationLimit
      }
      next.agents[name] = parsed
    }
  }
  if (Array.isArray(raw.plugin)) {
    next.plugins = [...(next.plugins ?? [])]
    for (const value of raw.plugin) {
      const parsed = configPlugin(value, file, scope)
      if (parsed) next.plugins.push(parsed)
    }
  }
  const permission = mergePermission(next.permission, raw.permission)
  if (permission) next.permission = permission
  if (raw.command && typeof raw.command === "object" && !Array.isArray(raw.command)) {
    next.commands = { ...(next.commands ?? {}) }
    for (const [name, value] of Object.entries(raw.command as Record<string, unknown>)) {
      if (!name.trim()) continue
      const parsed = configCommand(value)
      if (parsed) next.commands[name] = parsed
    }
  }
  return next
}

/**
 * cwd 에서 위로 올라가며 설정을 찾을 디렉터리 목록. 가까운 디렉터리가 뒤에 온다.
 * 저장소 루트(`.git`)나 홈 디렉터리에서 멈춰 상위 시스템 경로의 우연한 파일을 읽지 않는다.
 */
function ancestorDirs(root: string): string[] {
  const home = resolve(homedir())
  const dirs: string[] = []
  let current = root
  while (true) {
    dirs.push(current)
    if (current === home || existsSync(resolve(current, ".git"))) break
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return dirs
}

/** 설치 스크립트가 쓰는 기존 전역 설정 디렉터리. 테스트에서 `CROAKCODE_LEGACY_CONFIG_DIR`로 바꾼다. */
export function legacyConfigDir(): string {
  const explicit = process.env.CROAKCODE_LEGACY_CONFIG_DIR?.trim()
  return explicit ? resolve(explicit) : resolve(homedir(), ".croakcode")
}

/**
 * 전역 데이터 디렉터리 설정과 프로젝트 설정을 합친다. 뒤에 읽는 프로젝트 파일이 이긴다.
 * 프로젝트 설정은 cwd 부터 repo root(`.git`)까지 상위 디렉터리를 순서대로 읽어 워크스페이스 공통값을 상속한다.
 * 지원 파일: `croakcode.json`, `.croakcode/croakcode.json`, `.opencode/opencode.json` 등.
 */
export function loadConfig(
  cwd: string = process.cwd(),
  sources?: string[],
  provenance?: ConfigProvenance,
): CroakConfig {
  const root = resolve(cwd)
  let config: CroakConfig = {}
  if (provenance) delete provenance.model
  // 설치 스크립트가 쓰는 기존 전역 설정(`~/.croakcode`)을 먼저 읽고, next 데이터 디렉터리 설정이 덮는다.
  for (const dir of [legacyConfigDir(), dataDir()]) {
    for (const name of ["config.json", "croakcode.jsonc", "croakcode.json", "opencode.json"]) {
      config = merge(config, resolve(dir, name), "global", sources, provenance)
    }
  }
  for (const dir of ancestorDirs(root).reverse()) {
    for (const name of CANDIDATES) config = merge(config, resolve(dir, name), "project", sources, provenance)
  }
  return config
}

export { CANDIDATES, MAX_CONFIG_BYTES }
