import { existsSync, readFileSync, statSync } from "node:fs"
import { resolve } from "node:path"
import { dataDir } from "./paths"

const MAX_CONFIG_BYTES = 512 * 1024

export type ConfigAgent = {
  description?: string
  mode?: string
  prompt?: string
  deny?: string[]
  ask?: string[]
  tools?: string[]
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
  /** 공급자 설정(게이트 범위에서는 참고용). */
  provider?: Record<string, unknown>
}

const CANDIDATES = [
  ".croakcode/croakcode.json",
  ".croakcode/config.json",
  "croakcode.json",
  ".opencode/opencode.json",
  "opencode.json",
]

function readObject(file: string): Record<string, unknown> | null {
  try {
    if (!existsSync(file)) return null
    const stat = statSync(file)
    if (!stat.isFile() || stat.size > MAX_CONFIG_BYTES) return null
    const value = JSON.parse(readFileSync(file, "utf8")) as unknown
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
  }
}

function merge(base: CroakConfig, file: string): CroakConfig {
  const raw = readObject(file)
  if (!raw) return base
  const next: CroakConfig = { ...base }
  if (typeof raw.model === "string" && raw.model.trim()) next.model = raw.model.trim()
  const defaultAgent = raw.default_agent ?? raw.defaultAgent
  if (typeof defaultAgent === "string" && defaultAgent.trim()) next.agent = defaultAgent.trim()
  if (strings(raw.instructions)) next.instructions = strings(raw.instructions)
  if (raw.provider && typeof raw.provider === "object" && !Array.isArray(raw.provider)) {
    next.provider = { ...(next.provider ?? {}), ...(raw.provider as Record<string, unknown>) }
  }
  const agents = raw.agent ?? raw.agents
  if (agents && typeof agents === "object" && !Array.isArray(agents)) {
    next.agents = { ...(next.agents ?? {}) }
    for (const [name, value] of Object.entries(agents as Record<string, unknown>)) {
      if (!name.trim()) continue
      const parsed = configAgent(value)
      if (parsed) next.agents[name] = parsed
    }
  }
  return next
}

/**
 * 전역 데이터 디렉터리 설정과 프로젝트 설정을 합친다. 뒤에 읽는 프로젝트 파일이 이긴다.
 * 지원 파일: `croakcode.json`, `.croakcode/croakcode.json`, `.opencode/opencode.json` 등.
 */
export function loadConfig(cwd: string = process.cwd()): CroakConfig {
  const root = resolve(cwd)
  let config: CroakConfig = {}
  for (const name of ["config.json", "croakcode.json", "opencode.json"]) {
    config = merge(config, resolve(dataDir(), name))
  }
  for (const name of CANDIDATES) config = merge(config, resolve(root, name))
  return config
}

export { CANDIDATES, MAX_CONFIG_BYTES }
