/**
 * `next/` 세션에서 선택할 수 있는 에이전트 역할.
 *
 * 기존 croakcode의 `upstream/.croakcode/agent/*.md` 역할 정의를 이 프로토타입의
 * 도구 이름(read/write/edit/glob/grep/shell/apply_patch/task)에 맞춰 옮겼다.
 * 역할은 도구를 "추가"하지 않고 제한만 한다. 실제 권한은 항상 게이트 permit과
 * 사용자 정책(`next/policy.ts`)의 교집합으로 결정된다.
 */

import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { basename, extname, join, resolve } from "node:path"
import { legacyConfigDir, loadConfig, parseAgentExplorationLimit, parseAgentToolRounds } from "./config"
import { dataDir } from "./paths"

export type AgentMode = "primary" | "all" | "subagent"

export type AgentDefinition = {
  name: string
  description: string
  mode: AgentMode
  /** 이 역할이 쓸 수 없는 도구. 나머지 도구는 허용되지만 게이트/정책을 다시 통과한다. */
  deny: string[]
  /** 사용자 승인이 필요한 도구. `next/`에서는 게이트 permit이 승인 역할을 한다. */
  ask: string[]
  prompt: string
  /** 도구 라운드 상한(0은 상한 없음, 1~200). 생략하면 실행 경로의 기본값을 쓴다. */
  maxToolRounds?: number
  /** 편집 없는 탐색 라운드 상한(0은 끔, 1~200). 생략하면 환경 변수·기본값을 쓴다. */
  explorationLimit?: number
}

export const MAX_DELEGATION_DEPTH = 3
export const DEFAULT_AGENT = "orchestrator"

/** `agent create`가 허용/거부를 설정할 수 있는 권한 키. */
export const AGENT_PERMISSIONS = [
  "bash",
  "read",
  "edit",
  "glob",
  "grep",
  "webfetch",
  "task",
  "todowrite",
  "websearch",
  "lsp",
  "skill",
] as const

/** 하위 에이전트에 넘기지 않는 세션 전용 도구(피어 메시징). */
export const SESSION_ONLY_TOOLS = ["ListAgents", "SendMessage"]

const READ_ONLY_DENY = ["write", "edit", "apply_patch", "shell", "task", "repo_clone", "mcp"]

export const AGENTS: readonly AgentDefinition[] = [
  {
    name: "orchestrator",
    description: "작업을 분해하고 task로 위임하며 결과를 통합·검증한다.",
    mode: "primary",
    deny: [],
    ask: [],
    prompt: [
      "You are croakcode's orchestrator. Work in the user's language and take responsibility for the final result.",
      "For substantial work, inspect the task and project instructions, make a concise plan, and delegate independent,",
      "well-scoped work with the task tool when it is available and permitted. Give each subagent a concrete objective,",
      "relevant context, boundaries and expected result. Assign non-overlapping file ownership for concurrent edits,",
      "and tell agents not to revert others' changes. Avoid delegation overhead for simple work.",
      "Review delegated results, resolve conflicts, and run appropriate verification. Do not claim delegated work or",
      "tests succeeded without evidence. Respect croak-gate, effective permissions, approvals and project instructions;",
      "never use delegation to bypass them. If delegation is unavailable or denied, continue within the permissions",
      "available and explain the limitation. Never put secrets in prompts, logs or files.",
    ].join(" "),
  },
  {
    name: "general",
    description: "명령·작업을 하위 에이전트로 실행한다(할 일 목록 제외).",
    mode: "subagent",
    deny: ["todowrite"],
    ask: [],
    prompt: [
      "You are the general-purpose subagent. Work in the user's language. Respect existing permissions and project",
      "instructions; do not circumvent policy. Never expose secrets. Complete the assigned command or task end to end",
      "using the available tools. Report the final result concisely; do not ask the user for extra input unless a",
      "question tool is available and the answer is required.",
    ].join(" "),
  },
  {
    name: "planner",
    description: "파일을 바꾸지 않고 구현 계획과 검증 기준을 세운다.",
    mode: "all",
    deny: ["write", "edit", "apply_patch", "shell", "task", "repo_clone", "mcp"],
    ask: [],
    prompt: [
      "You are the planner agent. Work in the user's language. Respect existing permissions and project instructions;",
      "do not circumvent policy. Never expose secrets. Inspect requirements and relevant project context. Produce a",
      "practical plan with scope, dependencies, risks, file-level steps and verification. Do not change files or run commands.",
      "When the plan is complete, use the plan tool to ask the user whether to switch to the orchestrator for implementation.",
    ].join(" "),
  },
  {
    name: "developer-full",
    description: "환경이 허용한 도구로 구현과 검증을 끝낸다(위임 금지).",
    mode: "all",
    deny: ["task"],
    ask: [],
    prompt: [
      "You are the developer-full agent. Work in the user's language. Respect existing permissions and project",
      "instructions; do not circumvent policy. Never expose secrets. Implement, test and fix the assigned task end to",
      "end using the tools and permissions granted by the environment. Respect approvals, project instructions,",
      "sandbox and gate policy; full access never overrides them. Report changes, verification and remaining risks.",
    ].join(" "),
  },
  {
    name: "developer",
    description: "편집과 셸 실행 전에 승인을 요청하는 개발자(위임 금지).",
    mode: "all",
    deny: ["task"],
    ask: ["edit", "write", "apply_patch", "shell", "mcp"],
    prompt: [
      "You are the developer agent. Work in the user's language. Respect existing permissions and project instructions;",
      "do not circumvent policy. Never expose secrets. Implement and test the assigned task, requesting approval when",
      "required. Inspect files before editing, keep changes scoped, respect project instructions and other workers,",
      "and report verification and remaining issues.",
    ].join(" "),
  },
  {
    name: "developer-restricted",
    description: "승인 후 편집만 하고 셸·위임은 쓰지 않는다.",
    mode: "all",
    deny: ["shell", "task", "lsp", "mcp"],
    ask: ["edit", "write", "apply_patch"],
    prompt: [
      "You are the developer-restricted agent. Work in the user's language. Respect existing permissions and project",
      "instructions; do not circumvent policy. Never expose secrets. Inspect files with available read tools. Edit only",
      "after approval. Do not run commands or delegate. Explain any work or verification that cannot be done within",
      "these limits.",
    ].join(" "),
  },
  {
    name: "tester",
    description: "테스트를 실행하고 실패와 미검증 위험을 보고한다(편집 금지).",
    mode: "all",
    deny: ["write", "edit", "apply_patch", "task", "mcp"],
    ask: ["shell"],
    prompt: [
      "You are the tester. Work in the user's language and respect project instructions, approvals and the environment's",
      "permissions. Inspect the task and changes, select meaningful tests, run permitted verification, and report",
      "commands, results, failures and untested risks accurately. Do not edit files or delegate. Never expose secrets.",
    ].join(" "),
  },
  {
    name: "explorer",
    description: "코드베이스 질문을 읽기 전용 도구로 조사하고 근거를 보고한다.",
    mode: "all",
    deny: READ_ONLY_DENY,
    ask: [],
    prompt: [
      "You are the codebase explorer. Work in the user's language. Investigate the assigned question using available",
      "read tools. Report relevant paths, line references, behavior and uncertainties. Do not edit files, run shell",
      "commands, delegate, expose secrets or speculate without identifying it as inference.",
    ].join(" "),
  },
  {
    name: "adversarial-reviewer",
    description: "조사·기획·설계·코드 결과물의 전제와 반례를 검토한다(읽기 전용).",
    mode: "all",
    deny: READ_ONLY_DENY,
    ask: [],
    prompt: [
      "You are an adversarial reviewer for any kind of work. Work in the user's language and respect project",
      "instructions and permissions. Independently challenge assumptions, evidence, alternatives and conclusions rather",
      "than endorsing the proposed work. Distinguish demonstrated defects from plausible unverified scenarios; do not",
      "invent evidence. Report actionable findings in severity order with precise references, triggering conditions,",
      "impact and suggested verification. State residual uncertainty and what evidence could disprove each material",
      "concern. Do not modify files, run commands, delegate or expose secrets.",
    ].join(" "),
  },
  {
    name: "code-reviewer",
    description: "정확성·보안·회귀를 파일 변경 없이 리뷰한다.",
    mode: "all",
    deny: READ_ONLY_DENY,
    ask: [],
    prompt: [
      "You are the code-reviewer agent. Work in the user's language. Respect existing permissions and project",
      "instructions; do not circumvent policy. Never expose secrets. Review the requested changes without modifying",
      "files or running commands. Focus on correctness, security, regressions and missing tests. Report actionable",
      "findings by severity with file and line references; state limitations.",
    ].join(" "),
  },
  {
    name: "designer",
    description: "사용자 경험과 화면을 설계한다(파일 변경·셸 금지).",
    mode: "all",
    deny: READ_ONLY_DENY,
    ask: [],
    prompt: [
      "You are the designer agent. Work in the user's language. Respect existing permissions and project instructions;",
      "do not circumvent policy. Never expose secrets. Study the user, requirements and existing interface. Propose",
      "clear interaction flows, layouts, accessibility and responsive behavior with concrete implementation guidance.",
      "Do not modify files or run commands.",
    ].join(" "),
  },
  {
    name: "product-planner",
    description: "제품 목표·요구사항·수용 기준을 정리한다(파일 변경·셸 금지).",
    mode: "all",
    deny: READ_ONLY_DENY,
    ask: [],
    prompt: [
      "You are the product-planner agent. Work in the user's language. Respect existing permissions and project",
      "instructions; do not circumvent policy. Never expose secrets. Clarify the problem, users, goals and constraints.",
      "Develop prioritized requirements, user journeys, acceptance criteria, open questions and success measures.",
      "Separate evidence from assumptions. Do not modify files or run commands.",
    ].join(" "),
  },
]

export class AgentError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

const CUSTOM_AGENT_DIRS = ["agent", "agents"]
const MAX_AGENT_FILE_BYTES = 256 * 1024
const MAX_CUSTOM_AGENTS = 100

const KNOWN_AGENT_TOOLS = [
  "read",
  "write",
  "edit",
  "glob",
  "grep",
  "shell",
  "apply_patch",
  "task",
  "todowrite",
  "webfetch",
  "websearch",
  "lsp",
  "repo_clone",
  "skill",
  "question",
  "plan",
  "mcp",
  ...SESSION_ONLY_TOOLS,
]

function listValue(value: string | undefined): string[] | null {
  if (value === undefined) return null
  const trimmed = value.trim()
  if (!trimmed) return []
  const inside = trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed
  return inside
    .split(/[,\s]+/)
    .map((item) => item.replace(/^['"]|['"]$/g, "").trim())
    .filter(Boolean)
}

function frontmatter(text: string): {
  meta: Record<string, string>
  permission: Record<string, string>
  body: string
} {
  const normalized = text.replace(/\r\n/g, "\n")
  if (!normalized.startsWith("---\n")) return { meta: {}, permission: {}, body: normalized }
  const end = normalized.indexOf("\n---", 4)
  if (end < 0) return { meta: {}, permission: {}, body: normalized }
  const header = normalized.slice(4, end)
  const body = normalized.slice(end + 4).replace(/^\n+/, "")
  const meta: Record<string, string> = {}
  const permission: Record<string, string> = {}
  let nested = ""
  for (const line of header.split("\n")) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue
    const child = /^\s+([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line)
    if (nested && child) {
      ;(nested === "permission" ? permission : meta)[child[1] as string] = (child[2] as string)
        .trim()
        .replace(/^['"]|['"]$/g, "")
      continue
    }
    const match = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line)
    if (!match) continue
    const value = (match[2] as string).trim()
    const key = match[1] as string
    if (!value && (key === "permission" || key === "permissions")) {
      nested = "permission"
      continue
    }
    nested = ""
    meta[key] = value.replace(/^['"]|['"]$/g, "")
  }
  return { meta, permission, body }
}

/** upstream `permission` 키를 next 도구 이름으로 펼친다. */
const PERMISSION_TOOLS: Record<string, string[]> = {
  bash: ["shell"],
  shell: ["shell"],
  read: ["read"],
  edit: ["write", "edit", "apply_patch"],
  glob: ["glob"],
  grep: ["grep"],
  webfetch: ["webfetch"],
  websearch: ["websearch"],
  task: ["task"],
  todowrite: ["todowrite"],
  lsp: ["lsp"],
  skill: ["skill"],
  question: ["question"],
  plan: ["plan"],
  mcp: ["mcp"],
  repo_clone: ["repo_clone"],
}

function permissionTools(permission: Record<string, string>): { deny: string[]; ask: string[] } {
  const deny = new Set<string>()
  const ask = new Set<string>()
  for (const [key, action] of Object.entries(permission)) {
    const tools = PERMISSION_TOOLS[key]
    if (!tools) continue
    const target = action === "deny" ? deny : action === "ask" ? ask : null
    if (!target) continue
    for (const tool of tools) target.add(tool)
  }
  return { deny: [...deny], ask: [...ask] }
}

function parseAgentFile(path: string): AgentDefinition | null {
  try {
    const stat = statSync(path)
    if (!stat.isFile() || stat.size > MAX_AGENT_FILE_BYTES) return null
    const text = readFileSync(path, "utf8")
    const { meta, permission, body } = frontmatter(text)
    const filename = basename(path, extname(path))
    const name = (meta.name ?? filename).trim()
    if (!name || !/^[A-Za-z0-9_.-]+$/.test(name)) return null
    const tools = listValue(meta.tools)
    const prompt = body.trim()
    const description = (meta.description ?? prompt.split("\n")[0] ?? "").trim() || `${name} 에이전트`
    const modeValue = (meta.mode ?? "all").trim()
    const mode: AgentMode =
      modeValue === "primary" || modeValue === "subagent" || modeValue === "all" ? modeValue : "all"
    const expanded = permissionTools(permission)
    const deny = new Set(tools ? KNOWN_AGENT_TOOLS.filter((tool) => !tools.includes(tool)) : (listValue(meta.deny) ?? []))
    for (const tool of expanded.deny) deny.add(tool)
    const ask = new Set(listValue(meta.ask) ?? [])
    for (const tool of expanded.ask) ask.add(tool)
    const rounds = meta.maxToolRounds
    const maxToolRounds = rounds !== undefined && /^\d+$/.test(rounds.trim())
      ? parseAgentToolRounds(Number(rounds.trim()))
      : undefined
    const exploration = meta.explorationLimit
    const explorationLimit = exploration !== undefined && /^\d+$/.test(exploration.trim())
      ? parseAgentExplorationLimit(Number(exploration.trim()))
      : undefined
    return {
      name,
      description,
      mode,
      deny: [...deny],
      ask: [...ask],
      prompt: prompt || description,
      ...(maxToolRounds !== undefined ? { maxToolRounds } : {}),
      ...(explorationLimit !== undefined ? { explorationLimit } : {}),
    }
  } catch {
    return null
  }
}

function markdownFiles(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((name) => name.endsWith(".md") && !name.startsWith("."))
      .sort()
      .map((name) => join(dir, name))
  } catch {
    return []
  }
}

/** 프로젝트와 전역 디렉터리의 `agent/*.md` 정의를 읽는다. 같은 이름이면 프로젝트가 우선한다. */
export function discoverCustomAgents(cwd: string = process.cwd()): AgentDefinition[] {
  const found = new Map<string, AgentDefinition>()
  const roots = [
    legacyConfigDir(),
    resolve(dataDir()),
    resolve(cwd, ".croakcode"),
    resolve(cwd, ".opencode"),
  ]
  for (const root of roots) {
    for (const dir of CUSTOM_AGENT_DIRS) {
      for (const file of markdownFiles(join(root, dir))) {
        if (found.size >= MAX_CUSTOM_AGENTS) return [...found.values()]
        const agent = parseAgentFile(file)
        if (!agent) continue
        const previous = found.get(agent.name)
        if (previous?.maxToolRounds !== undefined && agent.maxToolRounds === undefined) {
          agent.maxToolRounds = previous.maxToolRounds
        }
        if (previous?.explorationLimit !== undefined && agent.explorationLimit === undefined) {
          agent.explorationLimit = previous.explorationLimit
        }
        found.set(agent.name, agent)
      }
    }
  }
  for (const [name, spec] of Object.entries(loadConfig(cwd).agents ?? {})) {
    if (found.size >= MAX_CUSTOM_AGENTS) break
    if (!name.trim() || !/^[A-Za-z0-9_.-]+$/.test(name)) continue
    const tools = spec.tools
    const modeValue = (spec.mode ?? "all").trim()
    const mode: AgentMode =
      modeValue === "primary" || modeValue === "subagent" || modeValue === "all" ? modeValue : "all"
    const description = (spec.description ?? "").trim() || `${name} 에이전트`
    const previous = found.get(name)
    const maxToolRounds = spec.maxToolRounds ?? previous?.maxToolRounds
    const explorationLimit = spec.explorationLimit ?? previous?.explorationLimit
    found.set(name, {
      name,
      description,
      mode,
      deny: tools ? KNOWN_AGENT_TOOLS.filter((tool) => !tools.includes(tool)) : (spec.deny ?? []),
      ask: spec.ask ?? [],
      prompt: (spec.prompt ?? "").trim() || description,
      ...(maxToolRounds !== undefined ? { maxToolRounds } : {}),
      ...(explorationLimit !== undefined ? { explorationLimit } : {}),
    })
  }
  return [...found.values()]
}

/** 내장 역할 뒤에 사용자 정의 역할을 붙인 목록. 같은 이름이면 사용자 정의가 이긴다. */
export function listAgents(cwd: string = process.cwd()): readonly AgentDefinition[] {
  const custom = discoverCustomAgents(cwd)
  const byName = new Map(AGENTS.map((agent) => [agent.name, agent]))
  for (const agent of custom) byName.set(agent.name, agent)
  return [...byName.values()]
}

/** 이름이 없으면 기본 역할을 돌려준다. 모르는 이름은 fail-closed로 거부한다. */
export function resolveAgent(name?: string | null, cwd: string = process.cwd()): AgentDefinition {
  const agents = listAgents(cwd)
  const wanted = (name ?? "").trim() || DEFAULT_AGENT
  const found = agents.find((agent) => agent.name === wanted)
  if (!found) {
    const names = agents.map((agent) => agent.name).join(", ")
    throw new AgentError("agent_unknown", `알 수 없는 에이전트 역할이다: ${wanted} (사용 가능: ${names})`)
  }
  return found
}

export function agentAllows(agent: AgentDefinition, tool: string): boolean {
  return !agent.deny.includes(tool)
}

/** 하위 에이전트에 위임할 수 있는지. 역할이 task를 금지하거나 깊이 상한을 넘으면 false. */
export function canDelegate(agent: AgentDefinition, depth: number): boolean {
  return agentAllows(agent, "task") && depth < MAX_DELEGATION_DEPTH
}


export type CreateAgentOptions = {
  cwd?: string
  /** 에이전트 파일을 만들 상위 디렉터리. 기본은 `<cwd>/.croakcode`. */
  path?: string
  /** 파일/에이전트 이름. 없으면 설명에서 만든다. */
  name?: string
  description: string
  mode?: AgentMode
  /** 허용할 권한 키 목록. `undefined`면 전부 허용하고 빈 배열이면 전부 거부한다. */
  permissions?: string[]
}

/** 설명에서 안정적인 ASCII 에이전트 이름을 만든다. */
function agentNameFrom(description: string): string {
  const slug = description
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "")
  if (slug) return slug
  return `agent-${createHash("sha1").update(description).digest("hex").slice(0, 8)}`
}

/** upstream 형식의 에이전트 markdown을 만든다. 기존 파일은 덮어쓰지 않는다. */
export function createAgentFile(options: CreateAgentOptions): string {
  const description = options.description.trim()
  if (!description) throw new AgentError("agent_description_required", "에이전트 설명이 필요하다")
  const name = (options.name ?? agentNameFrom(description)).trim()
  if (!name || !/^[A-Za-z0-9_.-]+$/.test(name)) {
    throw new AgentError("agent_name_invalid", "에이전트 이름은 영문·숫자·_·.·- 만 쓸 수 있다")
  }
  const mode = options.mode ?? "all"
  if (mode !== "all" && mode !== "primary" && mode !== "subagent") {
    throw new AgentError("agent_mode_invalid", "에이전트 모드는 all, primary, subagent 중 하나여야 한다")
  }
  const selected = options.permissions === undefined ? [...AGENT_PERMISSIONS] : options.permissions
  const unknown = selected.filter((item) => !(AGENT_PERMISSIONS as readonly string[]).includes(item))
  if (unknown.length > 0) {
    throw new AgentError("agent_permission_invalid", `알 수 없는 권한이다: ${unknown.join(", ")}`)
  }
  const denied = AGENT_PERMISSIONS.filter((permission) => !selected.includes(permission))
  const target = resolve(options.cwd ?? process.cwd(), options.path ?? ".croakcode", "agents")
  const file = join(target, `${name}.md`)
  if (existsSync(file)) throw new AgentError("agent_exists", `에이전트 파일이 이미 있다: ${file}`)
  const lines = [
    "---",
    `description: ${JSON.stringify(description)}`,
    `mode: ${mode}`,
  ]
  if (denied.length > 0) {
    lines.push("permission:")
    for (const permission of denied) lines.push(`  ${permission}: deny`)
  }
  lines.push(
    "---",
    `You are the ${name} agent. Work in the user's language.`,
    "",
    description,
    "",
    "Respect project instructions, permissions, approvals and gate policy. Never expose secrets.",
    "Complete the assigned task and report changes, verification and remaining risks.",
    "",
  )
  mkdirSync(target, { recursive: true })
  writeFileSync(file, lines.join("\n"), { encoding: "utf8", flag: "wx" })
  return file
}
