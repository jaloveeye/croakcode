/**
 * `next/` 세션에서 선택할 수 있는 에이전트 역할.
 *
 * 기존 croakcode의 `upstream/.croakcode/agent/*.md` 역할 정의를 이 프로토타입의
 * 도구 이름(read/write/edit/glob/grep/shell/apply_patch/task)에 맞춰 옮겼다.
 * 역할은 도구를 "추가"하지 않고 제한만 한다. 실제 권한은 항상 게이트 permit과
 * 사용자 정책(`next/policy.ts`)의 교집합으로 결정된다.
 */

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
}

export const MAX_DELEGATION_DEPTH = 3
export const DEFAULT_AGENT = "orchestrator"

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

export function listAgents(): readonly AgentDefinition[] {
  return AGENTS
}

/** 이름이 없으면 기본 역할을 돌려준다. 모르는 이름은 fail-closed로 거부한다. */
export function resolveAgent(name?: string | null): AgentDefinition {
  const wanted = (name ?? "").trim() || DEFAULT_AGENT
  const found = AGENTS.find((agent) => agent.name === wanted)
  if (!found) {
    const names = AGENTS.map((agent) => agent.name).join(", ")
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
