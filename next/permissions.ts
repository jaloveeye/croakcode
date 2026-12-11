import type { CroakConfig, PermissionAction, PermissionRule } from "./config"

export type PermissionEntry = {
  /** 설정에 적힌 도구 이름. `bash`/`edit` 같은 업스트림 이름도 받는다. */
  permission: string
  pattern: string
  action: PermissionAction
}

/** 도구 이름을 업스트림 permission 키와 맞춘다. */
function permissionNames(tool: string): string[] {
  if (tool === "shell") return ["shell", "bash"]
  if (tool === "write" || tool === "edit" || tool === "apply_patch") return [tool, "edit"]
  return [tool]
}

/** 설정 객체를 선언 순서대로 편 목록으로 만든다. 뒤에 나온 규칙이 이긴다. */
export function permissionRules(permission: CroakConfig["permission"]): PermissionEntry[] {
  if (!permission || typeof permission !== "object") return []
  const rules: PermissionEntry[] = []
  for (const [permissionKey, rule] of Object.entries(permission)) {
    if (!permissionKey.trim()) continue
    appendRule(rules, permissionKey, rule)
  }
  return rules
}

function appendRule(rules: PermissionEntry[], permission: string, rule: PermissionRule): void {
  if (typeof rule === "string") {
    rules.push({ permission, pattern: "*", action: rule })
    return
  }
  if (!rule || typeof rule !== "object") return
  for (const [pattern, action] of Object.entries(rule)) {
    if (!pattern.trim()) continue
    if (action !== "allow" && action !== "deny" && action !== "ask") continue
    rules.push({ permission, pattern, action })
  }
}

/** `*`는 임의 길이, `?`는 한 글자. 경로 구분자는 슬래시로 통일한다. */
export function wildcardMatch(pattern: string, value: string): boolean {
  const normalizedPattern = pattern.replaceAll("\\", "/")
  const normalizedValue = value.replaceAll("\\", "/")
  let source = "^"
  for (const char of normalizedPattern) {
    if (char === "*") source += ".*"
    else if (char === "?") source += "."
    else source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&")
  }
  source += "$"
  try {
    return new RegExp(source, "s").test(normalizedValue)
  } catch {
    return false
  }
}

/** apply_patch 는 patchText 안의 파일 경로를 권한 검사에 쓴다. */
function patchPaths(value: unknown): string[] {
  if (typeof value !== "string") return []
  const paths: string[] = []
  for (const match of value.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm)) {
    const path = match[1]?.trim()
    if (path && !paths.includes(path)) paths.push(path)
  }
  return paths
}

/** 규칙이 검사할 입력들. 경로/명령/쿼리처럼 사용자가 지정한 값을 쓴다. */
export function permissionPatterns(tool: string, args: Record<string, unknown>): string[] {
  if (tool === "apply_patch") return patchPaths(args.patchText)
  return [permissionPattern(tool, args)]
}

/**
 * 이미 permission 키와 pattern 값으로 풀린 승인 요청을 판정한다.
 * 저장된 승인 규칙은 도구 인자 해석 없이 이 경로로 검사한다.
 */
export function evaluatePermissionValues(
  rules: PermissionEntry[],
  permission: string,
  values: string[],
): PermissionAction | null {
  if (values.length === 0) return null
  let decision: PermissionAction | null = null
  for (const value of values) {
    let matched: PermissionAction | null = null
    for (const rule of rules) {
      if (rule.permission !== permission) continue
      if (!wildcardMatch(rule.pattern, value)) continue
      matched = rule.action
    }
    if (matched === "deny") return "deny"
    if (matched === "allow") decision = "allow"
  }
  return decision === "allow" ? "allow" : null
}

/** 규칙이 검사할 입력. 경로/명령/쿼리처럼 사용자가 지정한 값을 쓴다. */
export function permissionPattern(tool: string, args: Record<string, unknown>): string {
  const text = (value: unknown): string | null => (typeof value === "string" ? value : null)
  if (tool === "shell") {
    const command = text(args.command) ?? ""
    const rest = Array.isArray(args.args) ? args.args.map((item) => String(item)).join(" ") : ""
    return [command, rest].filter(Boolean).join(" ") || "*"
  }
  if (tool === "read" || tool === "write" || tool === "edit") {
    return text(args.filePath) ?? text(args.path) ?? "*"
  }
  if (tool === "glob" || tool === "grep") return text(args.pattern) ?? "*"
  if (tool === "webfetch") return text(args.url) ?? "*"
  if (tool === "websearch") return text(args.query) ?? "*"
  if (tool === "task") return text(args.subagent_type) ?? "*"
  if (tool === "skill") return text(args.name) ?? "*"
  if (tool === "repo_clone") return text(args.url) ?? text(args.repo) ?? "*"
  return "*"
}

/**
 * 설정된 규칙만 보고 도구가 항상 거부되는지 보수적으로 판정한다.
 * 별칭 이름의 규칙을 뒤에서부터 훑어 무조건 패턴 `*` 만 인정한다.
 * 그 와일드카드를 만나기 전에 deny 가 아닌 일치 규칙이 있으면 예외 가능성으로 false.
 * 처음 만난 와일드카드가 deny 면 true, 없으면 false.
 */
export function isToolAlwaysDenied(rules: PermissionEntry[], tool: string): boolean {
  const names = new Set(permissionNames(tool))
  let wildcard: PermissionAction | null = null
  for (let index = rules.length - 1; index >= 0; index -= 1) {
    const rule = rules[index]
    if (!rule) continue
    if (!names.has(rule.permission)) continue
    if (rule.pattern === "*") {
      wildcard = rule.action
      break
    }
    if (rule.action !== "deny") return false
  }
  return wildcard === "deny"
}

/**
 * 도구 실행 권한을 판정한다. 설정이 없으면 null, 있으면 마지막으로 일치한 규칙의 행동.
 * 기본값은 ask 가 아니라 null 로 두어 기존 허용목록/에이전트 설정을 그대로 존중한다.
 */
export function evaluatePermission(
  rules: PermissionEntry[],
  tool: string,
  args: Record<string, unknown>,
): PermissionAction | null {
  const names = new Set(permissionNames(tool))
  const values = permissionPatterns(tool, args)
  let decision: PermissionAction | null = null
  for (const rule of rules) {
    if (!names.has(rule.permission)) continue
    if (!values.some((value) => wildcardMatch(rule.pattern, value))) continue
    decision = rule.action
  }
  return decision
}
