import { randomUUID } from "node:crypto"
import { isAbsolute, relative, resolve, sep } from "node:path"
import type { Message } from "./chat"
import { openDb } from "./store"
import { isDenied, policyRevision, readPolicy } from "./policy"
import { wildcardMatch } from "./permissions"

/** 위임 태스크의 실행 상태. 세션이 끝나도 행은 남는다. */
export type TaskStatus = "running" | "completed" | "failed" | "cancelled"
export type PrincipalStatus = "active" | "revoked"
export type GrantStatus = "active" | "expired" | "revoked" | "ended" | "completed"
export type CapabilityAction = "allow" | "ask" | "deny"
/** 위임 권한 규칙. 마지막으로 일치한 규칙이 이긴다(업스트림 Permission.Ruleset 축소판). */
export type CapabilityRule = { permission: string; pattern: string; action: CapabilityAction }
/** grant가 행동할 수 있는 절대 경로 루트. 빈 목록은 경로 제한 없음(레거시 호환)이다. */
export type GrantScope = { paths: string[] }
/** 상위 grant가 요구하는 제약. 하위 grant는 같은 제약을 그대로 물려받아야 한다. */
export type GrantConstraint = { kind: string; value: unknown }
export type TaskRunKind = "session" | "task"

export const HUMAN_LOCAL = "human:local"
/** 위임 깊이 상한. 세션의 MAX_DELEGATION_DEPTH와 같다. */
export const MAX_DELEGATION_DEPTH = 3
/** 루트 grant의 기본 수명. 하위 grant는 부모 만료를 넘길 수 없다. */
export const ROOT_GRANT_TTL_MS = 24 * 60 * 60 * 1000

/** 위임 주체. 발급은 런타임만 하고 모델 출력에서 id를 받지 않는다. */
export type TaskPrincipal = {
  id: string
  ownerId: string
  definition: string
  role: string
  status: PrincipalStatus
  /** 허용 목록 규칙. 나열되지 않은 도구는 허용하지 않는다. */
  capabilities: CapabilityRule[]
  createdAt: number
  revokedReason: string | null
  revokedAt: number | null
}

export type TaskRecord = {
  id: string
  parentSessionId: string
  parentTaskId: string | null
  agent: string
  description: string
  prompt: string
  status: TaskStatus
  background: boolean
  depth: number
  result: string | null
  error: string | null
  /** 같은 하위 세션을 이어갈 때 쓰는 대화. 감사 테이블에는 저장하지 않는다. */
  messages: Message[] | null
  /** 이 위임에 발급한 실행 run id. 기존 DB 행은 null일 수 있다. */
  runId: string | null
  /** 이 위임을 허용한 grant id. 기존 DB 행은 null일 수 있다. */
  grantId: string | null
  /** 이 위임을 실행하는 principal id. 기존 DB 행은 null일 수 있다. */
  principalId: string | null
  createdAt: number
  updatedAt: number
  endedAt: number | null
}

/** 실행 run. 세션 루트 run은 `kind=session`, 위임 실행은 `kind=task`다. */
export type TaskRun = {
  id: string
  /** 위임 실행은 태스크 id, 세션 루트 run은 런타임이 만든 합성 id다. */
  taskId: string
  kind: TaskRunKind
  principalId: string
  /** 실행 문맥 id. 세션 루트는 세션 id, 위임 실행은 태스크 id다. */
  sessionId: string
  parentRunId: string | null
  grantId: string | null
  policyRevision: string
  status: TaskStatus
  createdAt: number
  endedAt: number | null
}

/** 위임 권한 grant. depth는 태스크 깊이와 같고 1이 사람/루트에서 직접 위임한 실행이다. */
export type DelegationGrant = {
  id: string
  taskId: string
  delegatorPrincipalId: string
  delegateePrincipalId: string
  parentGrantId: string | null
  parentRunId: string | null
  childRunId: string
  /** 이 grant가 허용하는 권한 규칙. 나열되지 않은 도구는 허용하지 않는다. */
  capabilities: CapabilityRule[]
  /** 이 grant가 행동할 수 있는 절대 경로 루트. */
  scope: GrantScope
  /** 상위 grant에서 내려온 추가 제약. 하위 grant는 제거할 수 없다. */
  constraints: GrantConstraint[]
  depth: number
  expiresAt: number
  policyRevision: string
  status: GrantStatus
  createdAt: number
  endedAt: number | null
}

export type TaskAuditEventType =
  | "run.started"
  | "run.ended"
  | "run.aborted"
  | "tool.allowed"
  | "tool.denied"
  | "tool.asked"
  | "permit.verified"
  | "principal.created"
  | "principal.revoked"
  | "grant.issued"
  | "grant.expired"

export type TaskAuditEvent = {
  id: number
  eventType: TaskAuditEventType
  taskId: string
  parentSessionId: string
  agent: string | null
  tool: string | null
  decision: "allow" | "deny" | "ask" | null
  errorCode: string | null
  /** 도구를 실행한 위임 주체(하위 에이전트) 이름. */
  principal: string | null
  /** 런타임이 발급한 principal id. */
  principalId: string | null
  /** 게이트가 서명한 permit nonce. 도구 인자·출력은 저장하지 않는다. */
  permitNonce: string | null
  /** 감사 시점의 정책 파일 리비전(정규화된 내용의 짧은 해시). */
  policyRevision: string | null
  /** 감사 대상 실행 run과 부모 run, 허용 grant. */
  runId: string | null
  parentRunId: string | null
  grantId: string | null
  createdAt: number
}

type TaskRow = {
  id: string
  parent_session_id: string
  parent_task_id: string | null
  agent: string
  description: string
  prompt: string
  status: TaskStatus
  background: number
  depth: number
  result: string | null
  error: string | null
  messages: string | null
  run_id: string | null
  grant_id: string | null
  principal_id: string | null
  created_at: number
  updated_at: number
  ended_at: number | null
}

type PrincipalRow = {
  id: string
  owner_id: string
  definition: string
  role: string
  status: PrincipalStatus
  capabilities: string
  created_at: number
  revoked_reason: string | null
  revoked_at: number | null
}

type RunRow = {
  id: string
  task_id: string
  kind: TaskRunKind
  principal_id: string
  session_id: string
  parent_run_id: string | null
  grant_id: string | null
  policy_revision: string
  status: TaskStatus
  created_at: number
  ended_at: number | null
}

type GrantRow = {
  id: string
  task_id: string
  delegator_principal_id: string
  delegatee_principal_id: string
  parent_grant_id: string | null
  parent_run_id: string | null
  child_run_id: string
  capabilities: string
  scope: string
  constraints: string
  depth: number
  expires_at: number
  policy_revision: string
  status: GrantStatus
  created_at: number
  ended_at: number | null
}

type AuditRow = {
  id: number
  event_type: TaskAuditEventType
  task_id: string
  parent_session_id: string
  agent: string | null
  tool: string | null
  decision: "allow" | "deny" | "ask" | null
  error_code: string | null
  principal: string | null
  principal_id: string | null
  permit_nonce: string | null
  policy_revision: string | null
  run_id: string | null
  parent_run_id: string | null
  grant_id: string | null
  created_at: number
}

/** DB 핸들을 열고 항상 닫는다. 태스크 기록 실패가 대화를 막지 않도록 호출부가 감싼다. */
function withDb<T>(fn: (db: ReturnType<typeof openDb>) => T): T {
  const db = openDb()
  try {
    return fn(db)
  } finally {
    try {
      db.close()
    } catch {
      // 닫기 실패는 무시한다
    }
  }
}

function parseMessages(raw: string | null): Message[] | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return null
    return parsed as Message[]
  } catch {
    return null
  }
}

const ACTION_RANK: Record<CapabilityAction, number> = { deny: 0, ask: 1, allow: 2 }

function stricter(a: CapabilityAction, b: CapabilityAction): CapabilityAction {
  return ACTION_RANK[a] <= ACTION_RANK[b] ? a : b
}

/** 문자열 capability는 예전 도구 허용목록이다. `*`만 전체 허용으로 남긴다. */
function legacyCapability(tool: string): CapabilityRule {
  return tool === "*"
    ? { permission: "*", pattern: "*", action: "allow" }
    : { permission: tool, pattern: "*", action: "allow" }
}

function parseCapabilityRule(value: unknown): CapabilityRule | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  const permission = typeof raw.permission === "string" ? raw.permission.trim() : ""
  const pattern = typeof raw.pattern === "string" ? raw.pattern.trim() : ""
  const action = raw.action
  if (!permission || !pattern) return null
  if (action !== "allow" && action !== "ask" && action !== "deny") return null
  return { permission, pattern, action }
}

/** capability는 규칙 목록이다. 깨진 값은 전체 허용으로 넓히지 않는다. */
function parseCapabilities(raw: string | null): CapabilityRule[] {
  if (!raw) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  const rules: CapabilityRule[] = []
  for (const item of parsed) {
    if (typeof item === "string" && item.length > 0) {
      rules.push(legacyCapability(item))
      continue
    }
    const rule = parseCapabilityRule(item)
    if (rule) rules.push(rule)
  }
  return rules
}

function normalizeCapabilities(value: CapabilityRule[] | string[] | undefined): CapabilityRule[] {
  // 생략은 기존 호출 호환(전체 허용)이지만, 빈 배열은 "도구 없음"으로 존중한다.
  if (value === undefined) return [{ permission: "*", pattern: "*", action: "allow" }]
  const rules = value.map((item) => (typeof item === "string" ? legacyCapability(item) : parseCapabilityRule(item)))
  const out: CapabilityRule[] = []
  for (const rule of rules) {
    if (!rule) continue
    if (out.some((seen) => seen.permission === rule.permission && seen.pattern === rule.pattern && seen.action === rule.action)) {
      continue
    }
    out.push(rule)
  }
  return out
}

/** 마지막으로 permission과 pattern 모두에 맞는 규칙. */
function explicitRule(rules: CapabilityRule[], permission: string, pattern: string): CapabilityRule | null {
  for (let index = rules.length - 1; index >= 0; index -= 1) {
    const rule = rules[index]!
    if (wildcardMatch(rule.permission, permission) && wildcardMatch(rule.pattern, pattern)) return rule
  }
  return null
}

function decideRuleset(
  rules: CapabilityRule[],
  permission: string,
  pattern: string,
  unmatched: "allow" | "deny",
): CapabilityAction {
  const rule = explicitRule(rules, permission, pattern)
  if (rule) return rule.action
  return unmatched
}

/**
 * 도구 수준(패턴을 아직 모를 때) 검사. 패턴별 grant 규칙은 실행 직전 pattern 검사에서 다시 본다.
 * 명시적 전체 deny가 있거나 이 도구를 이름으로 허용한 규칙이 없으면 거부한다.
 */
function decideToolLevel(rules: CapabilityRule[], tool: string): CapabilityAction {
  const matching = rules.filter((rule) => wildcardMatch(rule.permission, tool))
  if (matching.length === 0) return "deny"
  const last = matching[matching.length - 1]!
  if (last.action === "deny" && last.pattern === "*") return "deny"
  return matching.some((rule) => rule.action !== "deny") ? "allow" : "deny"
}

function capabilityProbes(...rulesets: CapabilityRule[][]): Array<{ permission: string; pattern: string }> {
  const seen = new Set<string>()
  const probes: Array<{ permission: string; pattern: string }> = []
  for (const rule of rulesets.flat()) {
    const key = `${rule.permission}\u0000${rule.pattern}`
    if (seen.has(key)) continue
    seen.add(key)
    probes.push({ permission: rule.permission, pattern: rule.pattern })
  }
  return probes
}

/** child가 source의 deny를 통과시키는 첫 지점. grant 발급 시 상승을 막는다. */
function capabilityEscalation(child: CapabilityRule[], source: CapabilityRule[]): string | null {
  for (const probe of capabilityProbes(child, source)) {
    const rule = explicitRule(child, probe.permission, probe.pattern)
    if (!rule) continue
    const sourceAction = decideRuleset(source, probe.permission, probe.pattern, "deny")
    if (ACTION_RANK[rule.action] > ACTION_RANK[sourceAction]) {
      return `${probe.permission} ${probe.pattern}`
    }
  }
  return null
}

function parseScope(raw: string | null): GrantScope {
  if (!raw) return { paths: [] }
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { paths: [] }
    const paths = (parsed as { paths?: unknown }).paths
    if (!Array.isArray(paths)) return { paths: [] }
    return {
      paths: paths.filter((item): item is string => typeof item === "string" && item.trim() !== "").map((item) => item.trim()),
    }
  } catch {
    return { paths: [] }
  }
}

function normalizeScope(value: GrantScope | string[] | undefined): GrantScope {
  if (value === undefined) return { paths: [] }
  const paths = Array.isArray(value) ? value : value.paths
  const out: string[] = []
  for (const item of paths) {
    const trimmed = typeof item === "string" ? item.trim() : ""
    if (!trimmed) continue
    if (!isAbsolute(trimmed)) throw new Error("scope_invalid")
    const normalized = resolve(trimmed)
    if (!out.includes(normalized)) out.push(normalized)
  }
  return { paths: out }
}

function parseConstraints(raw: string | null): GrantConstraint[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (item): item is GrantConstraint =>
        !!item &&
        typeof item === "object" &&
        !Array.isArray(item) &&
        typeof (item as { kind?: unknown }).kind === "string" &&
        (item as { kind: string }).kind.trim() !== "",
    )
  } catch {
    return []
  }
}

function normalizeConstraints(value: GrantConstraint[] | undefined): GrantConstraint[] {
  if (value === undefined) return []
  const out: GrantConstraint[] = []
  for (const item of value) {
    if (!item || typeof item.kind !== "string" || !item.kind.trim()) throw new Error("constraint_invalid")
    const normalized = { kind: item.kind.trim(), value: item.value }
    if (!out.some((seen) => sameConstraint(seen, normalized))) out.push(normalized)
  }
  return out
}

function sameConstraint(a: GrantConstraint, b: GrantConstraint): boolean {
  return a.kind === b.kind && JSON.stringify(a.value) === JSON.stringify(b.value)
}

function containsPath(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target))
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

function scopeInside(child: GrantScope, bound: GrantScope): boolean {
  // 빈 scope는 레거시/비제한을 뜻한다. 부모가 제한을 걸면 자식도 제한을 가져야 한다.
  if (bound.paths.length === 0) return true
  if (child.paths.length === 0) return false
  return child.paths.every((item) => bound.paths.some((root) => containsPath(root, item)))
}

function toPrincipal(row: PrincipalRow): TaskPrincipal {
  return {
    id: row.id,
    ownerId: row.owner_id,
    definition: row.definition,
    role: row.role,
    status: row.status,
    capabilities: parseCapabilities(row.capabilities),
    createdAt: row.created_at,
    revokedReason: row.revoked_reason ?? null,
    revokedAt: row.revoked_at ?? null,
  }
}

function toGrant(row: GrantRow): DelegationGrant {
  return {
    id: row.id,
    taskId: row.task_id,
    delegatorPrincipalId: row.delegator_principal_id,
    delegateePrincipalId: row.delegatee_principal_id,
    parentGrantId: row.parent_grant_id ?? null,
    parentRunId: row.parent_run_id ?? null,
    childRunId: row.child_run_id,
    capabilities: parseCapabilities(row.capabilities),
    scope: parseScope(row.scope),
    constraints: parseConstraints(row.constraints),
    depth: row.depth,
    expiresAt: row.expires_at,
    policyRevision: row.policy_revision,
    status: row.status,
    createdAt: row.created_at,
    endedAt: row.ended_at ?? null,
  }
}

function toTask(row: TaskRow): TaskRecord {
  return {
    id: row.id,
    parentSessionId: row.parent_session_id,
    parentTaskId: row.parent_task_id,
    agent: row.agent,
    description: row.description,
    prompt: row.prompt,
    status: row.status,
    background: row.background === 1,
    depth: row.depth,
    result: row.result,
    error: row.error,
    messages: parseMessages(row.messages),
    runId: row.run_id ?? null,
    grantId: row.grant_id ?? null,
    principalId: row.principal_id ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    endedAt: row.ended_at,
  }
}

function toAudit(row: AuditRow): TaskAuditEvent {
  return {
    id: row.id,
    eventType: row.event_type,
    taskId: row.task_id,
    parentSessionId: row.parent_session_id,
    agent: row.agent,
    tool: row.tool,
    decision: row.decision,
    errorCode: row.error_code,
    principal: row.principal ?? null,
    principalId: row.principal_id ?? null,
    permitNonce: row.permit_nonce ?? null,
    policyRevision: row.policy_revision ?? null,
    runId: row.run_id ?? null,
    parentRunId: row.parent_run_id ?? null,
    grantId: row.grant_id ?? null,
    createdAt: row.created_at,
  }
}

function toRun(row: RunRow): TaskRun {
  return {
    id: row.id,
    taskId: row.task_id,
    kind: row.kind,
    principalId: row.principal_id,
    sessionId: row.session_id,
    parentRunId: row.parent_run_id ?? null,
    grantId: row.grant_id ?? null,
    policyRevision: row.policy_revision,
    status: row.status,
    createdAt: row.created_at,
    endedAt: row.ended_at ?? null,
  }
}

function readPrincipal(id: string): TaskPrincipal | null {
  const row = withDb((db) => db.query("SELECT * FROM agent_principals WHERE id = ?").get(id) as PrincipalRow | null)
  return row ? toPrincipal(row) : null
}

function insertPrincipal(
  db: ReturnType<typeof openDb>,
  input: { ownerId: string; definition: string; role: string; capabilities: CapabilityRule[] },
): TaskPrincipal {
  if (input.ownerId !== HUMAN_LOCAL) {
    const owner = db.query("SELECT * FROM agent_principals WHERE id = ?").get(input.ownerId) as PrincipalRow | null
    if (!owner || owner.status !== "active") throw new Error("owner_inactive")
  }
  const id = `prn_${randomUUID()}`
  const now = Date.now()
  const capabilities = input.capabilities
  db.query(
    "INSERT INTO agent_principals (id, owner_id, definition, role, status, capabilities, created_at, revoked_reason, revoked_at) VALUES (?, ?, ?, ?, 'active', ?, ?, NULL, NULL)",
  ).run(id, input.ownerId, input.definition, input.role, JSON.stringify(capabilities), now)
  return {
    id,
    ownerId: input.ownerId,
    definition: input.definition,
    role: input.role,
    status: "active",
    capabilities,
    createdAt: now,
    revokedReason: null,
    revokedAt: null,
  }
}

/** 위임 principal을 발급한다. owner가 활성 principal이 아니면 거부한다. */
export function issuePrincipal(input: {
  ownerId: string
  definition: string
  role: string
  /** 생략하면 전체 허용(루트/레거시 호환), 빈 배열은 도구 없음이다. */
  capabilities?: CapabilityRule[] | string[]
}): TaskPrincipal {
  return withDb((db) =>
    insertPrincipal(db, {
      ownerId: input.ownerId,
      definition: input.definition,
      role: input.role,
      capabilities: normalizeCapabilities(input.capabilities),
    }),
  )
}

export function getPrincipal(id: string): TaskPrincipal | null {
  return readPrincipal(id)
}

export function listPrincipalsByOwner(ownerId: string): TaskPrincipal[] {
  const rows = withDb(
    (db) =>
      db.query("SELECT * FROM agent_principals WHERE owner_id = ? ORDER BY created_at ASC").all(ownerId) as PrincipalRow[],
  )
  return rows.map(toPrincipal)
}

function readGrant(id: string): DelegationGrant | null {
  const row = withDb((db) => db.query("SELECT * FROM delegation_grants WHERE id = ?").get(id) as GrantRow | null)
  return row ? toGrant(row) : null
}

/** 만료된 활성 grant를 한 번만 expired로 바꾸고 감사에 남긴다. */
export function expireDueGrants(now = Date.now()): number {
  const expired = withDb((db) => {
    const rows = db
      .query(
        "SELECT g.id, g.task_id, g.delegatee_principal_id, t.parent_session_id, t.agent FROM delegation_grants g JOIN tasks t ON t.id = g.task_id WHERE g.status = 'active' AND g.expires_at > 0 AND g.expires_at <= ?",
      )
      .all(now) as Array<{
      id: string
      task_id: string
      delegatee_principal_id: string
      parent_session_id: string
      agent: string
    }>
    for (const row of rows) {
      db.query("UPDATE delegation_grants SET status = 'expired', ended_at = ? WHERE id = ? AND status = 'active'").run(
        now,
        row.id,
      )
    }
    return rows
  })
  for (const row of expired) {
    recordTaskAudit({
      eventType: "grant.expired",
      taskId: row.task_id,
      parentSessionId: row.parent_session_id,
      agent: row.agent,
      errorCode: "grant_expired",
    })
  }
  return expired.length
}

/** grant를 읽기 전에 만료를 반영한다. */
export function getGrant(id: string): DelegationGrant | null {
  expireDueGrants()
  return readGrant(id)
}

export function listGrantsByDelegatee(principalId: string): DelegationGrant[] {
  expireDueGrants()
  const rows = withDb(
    (db) =>
      db
        .query("SELECT * FROM delegation_grants WHERE delegatee_principal_id = ? ORDER BY created_at ASC")
        .all(principalId) as GrantRow[],
  )
  return rows.map(toGrant)
}

/** grant와 조상 grant를 루트까지 따라간다. 순환은 방문 집합으로 멈춘다. */
export function listGrantChain(id: string): DelegationGrant[] {
  expireDueGrants()
  const out: DelegationGrant[] = []
  const seen = new Set<string>()
  let next: string | null = id
  while (next && !seen.has(next)) {
    seen.add(next)
    const grant = readGrant(next)
    if (!grant) break
    out.push(grant)
    next = grant.parentGrantId
  }
  return out
}

/** grant가 이 도구/패턴을 허용하는지 본다. 빈 capability는 아무것도 허용하지 않는다. */
export function grantAllows(grant: DelegationGrant, tool: string, pattern = "*"): boolean {
  if (pattern === "*" && tool === "*") return decideToolLevel(grant.capabilities, "*") !== "deny"
  return decideToolLevel(grant.capabilities, tool) !== "deny" && decideRuleset(grant.capabilities, tool, pattern, "deny") !== "deny"
}

function principalChainActive(principal: TaskPrincipal): boolean {
  const seen = new Set<string>()
  let ownerId = principal.ownerId
  while (ownerId !== HUMAN_LOCAL && !seen.has(ownerId)) {
    seen.add(ownerId)
    const owner = readPrincipal(ownerId)
    if (!owner || owner.status !== "active") return false
    ownerId = owner.ownerId
  }
  return true
}

export type AuthorityDecision = {
  action: CapabilityAction
  reason: string
  layer?: "organisation" | "principal" | "parent_run" | "grant" | "scope"
}

export type AuthorityInput = {
  /** 검사할 패턴. 없으면 도구 수준 검사만 한다. */
  patterns?: string[]
  /** 호출이 만지는 절대 경로들. grant scope를 검사한다. */
  paths?: string[]
}

function checkScope(grant: DelegationGrant, paths: string[]): boolean {
  if (grant.scope.paths.length === 0 || paths.length === 0) return true
  return paths.every((path) => isAbsolute(path) && grant.scope.paths.some((root) => containsPath(root, path)))
}

/**
 * 실행 직전 유효 권한을 계산한다. 정책 ∩ principal ∩ 부모 run ∩ 모든 grant 경로 ∩ scope.
 * run/principal/grant 상태를 읽을 수 없거나 하나라도 비활성이면 거부한다(fail-closed).
 */
export function taskAuthorityDecision(taskId: string, tool: string, input: AuthorityInput = {}): AuthorityDecision {
  const task = getTask(taskId)
  const run = getTaskRun(taskId)
  if (!run) return { action: "deny", reason: "run_missing" }
  const policySession = task?.parentSessionId ?? run.sessionId
  if (isDenied(readPolicy(), policySession, tool)) {
    return { action: "deny", reason: "policy", layer: "organisation" }
  }
  // 폐기 사유를 먼저 돌려주되, principal이 살아 있는 끝난 run은 run_inactive로 거부한다.
  const initialPrincipal = getPrincipal(run.principalId)
  if (!initialPrincipal) return { action: "deny", reason: "principal_missing", layer: "principal" }
  if (initialPrincipal.status !== "active") {
    return { action: "deny", reason: "principal_revoked", layer: "principal" }
  }
  if (!principalChainActive(initialPrincipal)) {
    return { action: "deny", reason: "principal_inactive", layer: "principal" }
  }
  if (run.status !== "running") return { action: "deny", reason: "run_inactive" }

  const patterns = input.patterns && input.patterns.length > 0 ? input.patterns : ["*"]
  const toolLevel = patterns.length === 1 && patterns[0] === "*"
  const paths = input.paths ?? patterns.filter((pattern) => isAbsolute(pattern))
  let action: CapabilityAction = "allow"
  let layer: AuthorityDecision["layer"] | undefined
  let grantDenied = false
  const apply = (next: CapabilityAction, from: AuthorityDecision["layer"]) => {
    const merged = stricter(action, next)
    if (merged !== action) {
      action = merged
      layer = from
    }
  }

  const seenRuns = new Set<string>()
  let current: TaskRun | null = run
  let first = true
  while (current && !seenRuns.has(current.id)) {
    seenRuns.add(current.id)
    const principal = getPrincipal(current.principalId)
    if (!principal) return { action: "deny", reason: first ? "principal_missing" : "parent_principal_missing", layer: first ? "principal" : "parent_run" }
    if (principal.status !== "active") {
      return { action: "deny", reason: first ? "principal_revoked" : "principal_inactive", layer: first ? "principal" : "parent_run" }
    }
    if (!principalChainActive(principal)) {
      return { action: "deny", reason: "principal_inactive", layer: first ? "principal" : "parent_run" }
    }

    if (current.grantId) {
      const own = listGrantChain(current.grantId)
      if (own.length === 0) return { action: "deny", reason: "grant_missing", layer: "grant" }
      for (const link of own) {
        if (link.status === "expired" || (link.expiresAt > 0 && link.expiresAt <= Date.now())) {
          return { action: "deny", reason: "grant_expired", layer: "grant" }
        }
        if (link.status !== "active") return { action: "deny", reason: "grant_inactive", layer: "grant" }
      }
    }

    // principal 자체의 허용 규칙. 나열되지 않은 도구는 허용하지 않는다.
    for (const pattern of patterns) {
      const decision = toolLevel
        ? decideToolLevel(principal.capabilities, tool)
        : decideRuleset(principal.capabilities, tool, pattern, "deny")
      apply(decision, first ? "principal" : "parent_run")
    }

    // 이 principal이 받은 모든 활성 grant 경로를 교집합으로 본다(합집합 금지).
    if (principal.ownerId !== HUMAN_LOCAL) {
      const received = listGrantsByDelegatee(principal.id).filter((grant) => grant.status === "active")
      if (received.length === 0) return { action: "deny", reason: "no_grant", layer: "grant" }
      for (const grant of received) {
        const chain = listGrantChain(grant.id)
        if (chain.length === 0) return { action: "deny", reason: "grant_missing", layer: "grant" }
        for (const link of chain) {
          if (link.status === "expired" || (link.expiresAt > 0 && link.expiresAt <= Date.now())) {
            return { action: "deny", reason: "grant_expired", layer: "grant" }
          }
          if (link.status !== "active") return { action: "deny", reason: "grant_inactive", layer: "grant" }
          for (const pattern of patterns) {
            const decision = toolLevel
              ? decideToolLevel(link.capabilities, tool)
              : decideRuleset(link.capabilities, tool, pattern, "deny")
            if (decision === "deny") grantDenied = true
            apply(decision, "grant")
          }
          if (!checkScope(link, paths)) return { action: "deny", reason: "out_of_scope", layer: "scope" }
        }
      }
    } else if (current.grantId) {
      // 루트가 아닌 run은 위에서 받은 grant 경로를 본다. 루트 run은 grant가 없다.
      const grant = getGrant(current.grantId)
      if (!grant) return { action: "deny", reason: "grant_missing", layer: "grant" }
    }

    if (current.parentRunId) {
      const parent = getTaskRunById(current.parentRunId)
      if (!parent) return { action: "deny", reason: "parent_run_missing", layer: "parent_run" }
      current = parent
    } else {
      current = null
    }
    first = false
  }

  if (action === "allow") return { action, reason: "allowed" }
  if (action === "ask") return { action, reason: "layer_decision", layer }
  if (layer === "scope") return { action, reason: "out_of_scope", layer }
  if (grantDenied) return { action, reason: "grant_capability", layer }
  return { action, reason: "capability_denied", layer }
}

/** 기존 호출 호환: 거부 사유만 돌려준다. ask는 기존 권한 엔진이 처리하도록 통과시킨다. */
export function taskAuthorityDenial(taskId: string, tool: string, input: AuthorityInput = {}): string | null {
  const decision = taskAuthorityDecision(taskId, tool, input)
  return decision.action === "deny" ? decision.reason : null
}

/**
 * principal을 폐기하고 그 principal이 받은 grant와 하위 grant를 연쇄 폐기한다.
 * 실행 중인 run은 aborted, 실행 중인 태스크는 cancelled로 남긴다.
 */
export function revokePrincipal(
  id: string,
  reason = "revoked",
): { revoked: boolean; principalId: string; grantIds: string[]; runIds: string[]; taskIds: string[] } {
  expireDueGrants()
  const existing = readPrincipal(id)
  if (!existing) throw new Error("principal_not_found")
  if (existing.status === "revoked") {
    return { revoked: false, principalId: id, grantIds: [], runIds: [], taskIds: [] }
  }
  const now = Date.now()
  const affected = withDb((db) => {
    db.query(
      "UPDATE agent_principals SET status = 'revoked', revoked_reason = ?, revoked_at = ? WHERE id = ? AND status = 'active'",
    ).run(reason, now, id)

    const all = db
      .query("SELECT id, task_id, delegator_principal_id, delegatee_principal_id, parent_grant_id FROM delegation_grants")
      .all() as Array<{
      id: string
      task_id: string
      delegator_principal_id: string
      delegatee_principal_id: string
      parent_grant_id: string | null
    }>
    const selected = new Set(
      all
        .filter((grant) => grant.delegatee_principal_id === id || grant.delegator_principal_id === id)
        .map((grant) => grant.id),
    )
    let changed = true
    while (changed) {
      changed = false
      for (const grant of all) {
        if (grant.parent_grant_id && selected.has(grant.parent_grant_id) && !selected.has(grant.id)) {
          selected.add(grant.id)
          changed = true
        }
      }
    }
    const grantIds = [...selected]
    for (const grantId of grantIds) {
      db.query("UPDATE delegation_grants SET status = 'revoked', ended_at = ? WHERE id = ? AND status = 'active'").run(
        now,
        grantId,
      )
    }

    const runs = db.query("SELECT id, task_id, principal_id, grant_id, status FROM agent_runs").all() as Array<{
      id: string
      task_id: string
      principal_id: string
      grant_id: string | null
      status: string
    }>
    const affectedRuns = runs.filter(
      (run) => run.principal_id === id || (run.grant_id !== null && selected.has(run.grant_id)),
    )
    for (const run of affectedRuns) {
      db.query("UPDATE agent_runs SET status = 'aborted', ended_at = ? WHERE id = ? AND status = 'running'").run(
        now,
        run.id,
      )
    }

    const tasks = db.query("SELECT id, principal_id, status FROM tasks").all() as Array<{
      id: string
      principal_id: string | null
      status: TaskStatus
    }>
    const taskIds = new Set<string>(affectedRuns.map((run) => run.task_id))
    for (const task of tasks) {
      if (task.principal_id === id) taskIds.add(task.id)
    }
    for (const taskId of taskIds) {
      db.query(
        "UPDATE tasks SET status = 'cancelled', error = 'principal_revoked', updated_at = ?, ended_at = ? WHERE id = ? AND status = 'running'",
      ).run(now, now, taskId)
    }

    return {
      grantIds,
      runIds: affectedRuns.map((run) => run.id),
      taskIds: [...taskIds],
    }
  })

  for (const taskId of affected.taskIds) {
    const task = getTask(taskId)
    if (!task) continue
    recordTaskAudit({
      eventType: "principal.revoked",
      taskId,
      parentSessionId: task.parentSessionId,
      agent: task.agent,
      errorCode: reason,
      principal: task.agent,
      principalId: id,
    })
  }
  return { revoked: true, principalId: id, ...affected }
}

/** 태스크의 principal을 폐기한다. run이 없는 기존 행은 폐기할 대상이 없다. */
export function revokeTaskPrincipal(
  taskId: string,
  reason = "revoked",
): { revoked: boolean; principalId: string | null; grantIds: string[]; runIds: string[]; taskIds: string[] } {
  const run = getTaskRun(taskId)
  if (!run || !getPrincipal(run.principalId)) {
    return { revoked: false, principalId: run?.principalId ?? null, grantIds: [], runIds: [], taskIds: [] }
  }
  return { ...revokePrincipal(run.principalId, reason), principalId: run.principalId }
}

/** 실행 중인 세션의 루트 run. 없으면 null. */
export function getActiveRun(sessionId: string): TaskRun | null {
  const row = withDb(
    (db) =>
      db
        .query("SELECT * FROM agent_runs WHERE session_id = ? AND status = 'running' ORDER BY created_at DESC LIMIT 1")
        .get(sessionId) as RunRow | null,
  )
  return row ? toRun(row) : null
}

export function getTaskRunById(id: string): TaskRun | null {
  const row = withDb((db) => db.query("SELECT * FROM agent_runs WHERE id = ?").get(id) as RunRow | null)
  return row ? toRun(row) : null
}

/** 세션의 run 이력(오래된 순). */
export function listSessionRuns(sessionId: string): TaskRun[] {
  const rows = withDb(
    (db) =>
      db
        .query("SELECT * FROM agent_runs WHERE session_id = ? ORDER BY created_at ASC, id ASC")
        .all(sessionId) as RunRow[],
  )
  return rows.map(toRun)
}

/**
 * 세션 루트 run을 시작한다. 같은 세션에 실행 중인 run이 있으면 aborted로 닫는다(1세션 1활성 run).
 * 루트 principal은 로컬 사람 소유이며, 이전 활성 루트 principal이 있으면 재사용한다.
 */
export function beginSessionRun(input: { sessionId: string; agent?: string; role?: string }): TaskRun {
  const now = Date.now()
  const policy = policyRevision()
  const closed: TaskRun[] = []
  let created = false
  const run = withDb((db) => {
    const active = db
      .query("SELECT * FROM agent_runs WHERE session_id = ? AND status = 'running' ORDER BY created_at DESC LIMIT 1")
      .get(input.sessionId) as RunRow | null
    if (active) return toRun(active)
    const running = db
      .query("SELECT * FROM agent_runs WHERE session_id = ? AND status = 'running'")
      .all(input.sessionId) as RunRow[]
    if (running.length > 0) {
      db.query("UPDATE agent_runs SET status = 'aborted', ended_at = ? WHERE session_id = ? AND status = 'running'").run(
        now,
        input.sessionId,
      )
      closed.push(...running.map(toRun))
    }

    const previous = db
      .query(
        "SELECT r.principal_id, p.* FROM agent_runs r JOIN agent_principals p ON p.id = r.principal_id WHERE r.session_id = ? AND r.kind = 'session' ORDER BY r.created_at DESC, r.id DESC LIMIT 1",
      )
      .get(input.sessionId) as (PrincipalRow & { principal_id: string }) | null
    let principal: TaskPrincipal
    if (previous && previous.status === "active" && previous.owner_id === HUMAN_LOCAL) {
      principal = toPrincipal(previous)
    } else {
      principal = insertPrincipal(db, {
        ownerId: HUMAN_LOCAL,
        definition: input.agent ?? "root",
        role: input.role ?? "root",
        capabilities: [{ permission: "*", pattern: "*", action: "allow" }],
      })
    }

    const id = `run_${randomUUID()}`
    // agent_runs.task_id는 기존 스키마에서 NOT NULL UNIQUE다. 세션 run은 합성 id를 쓴다.
    const taskId = `session:${input.sessionId}:${id}`
    db.query(
      "INSERT INTO agent_runs (id, task_id, kind, principal_id, session_id, parent_run_id, grant_id, policy_revision, status, created_at, ended_at) VALUES (?, ?, 'session', ?, ?, NULL, NULL, ?, 'running', ?, NULL)",
    ).run(id, taskId, principal.id, input.sessionId, policy, now)
    created = true
    const row = db.query("SELECT * FROM agent_runs WHERE id = ?").get(id) as RunRow
    return toRun(row)
  })

  for (const old of closed) {
    recordTaskAudit({
      eventType: "run.aborted",
      taskId: old.taskId,
      parentSessionId: old.sessionId,
      agent: input.agent ?? "root",
      principalId: old.principalId,
      runId: old.id,
      parentRunId: old.parentRunId,
      grantId: old.grantId,
    })
  }
  if (created) {
    recordTaskAudit({
      eventType: "run.started",
      taskId: run.taskId,
      parentSessionId: run.sessionId,
      agent: input.agent ?? "root",
      principalId: run.principalId,
      runId: run.id,
      parentRunId: run.parentRunId,
      grantId: run.grantId,
    })
  }
  return run
}

/** 세션 run이 없으면 시작한다. 직접 createTask를 호출하는 테스트·도구 호환용. */
export function ensureSessionRun(sessionId: string): TaskRun {
  return getActiveRun(sessionId) ?? beginSessionRun({ sessionId })
}

/** 세션 루트 run을 끝낸다. 이미 끝난 run은 첫 결과를 유지한다. */
export function endSessionRun(sessionId: string, status: "completed" | "aborted" = "completed"): boolean {
  const now = Date.now()
  const ended = withDb((db) => {
    const run = db
      .query("SELECT * FROM agent_runs WHERE session_id = ? AND status = 'running' ORDER BY created_at DESC LIMIT 1")
      .get(sessionId) as RunRow | null
    if (!run) return null
    const changed = db
      .query("UPDATE agent_runs SET status = ?, ended_at = ? WHERE id = ? AND status = 'running'")
      .run(status, now, run.id).changes
    return changed === 1 ? toRun(run) : null
  })
  if (!ended) return false
  recordTaskAudit({
    eventType: status === "completed" ? "run.ended" : "run.aborted",
    taskId: ended.taskId,
    parentSessionId: ended.sessionId,
    principalId: ended.principalId,
    runId: ended.id,
    parentRunId: ended.parentRunId,
    grantId: ended.grantId,
  })
  return true
}

/** 새 위임 태스크를 만든다. id와 principal은 모델 입력이 아니라 런타임이 발급한다. */
export function createTask(input: {
  parentSessionId: string
  parentTaskId?: string | null
  agent: string
  description: string
  prompt: string
  background?: boolean
  depth?: number
  /** 이 위임이 쓸 수 있는 권한 규칙 또는 예전 도구 이름 목록. 생략하면 전체 허용. */
  capabilities?: CapabilityRule[] | string[]
  /** 이 grant가 행동할 수 있는 절대 경로 루트. 생략하면 경로 제한 없음. */
  scope?: GrantScope | string[]
  /** 상위 grant에 추가로 걸 제약. 부모 제약은 그대로 포함해야 한다. */
  constraints?: GrantConstraint[]
  /** 루트 grant 수명. 하위 grant는 부모 만료를 넘지 않는다. 테스트에서 짧게 쓸 수 있다. */
  grantTtlMs?: number
}): TaskRecord {
  const id = `tsk_${randomUUID()}`
  const runId = `run_${randomUUID()}`
  const grantId = `grt_${randomUUID()}`
  const now = Date.now()
  const requestedDepth = input.depth && input.depth > 0 ? input.depth : null
  let depth = requestedDepth ?? 1
  if (depth > MAX_DELEGATION_DEPTH) throw new Error("depth_exceeded")
  const capabilities = normalizeCapabilities(input.capabilities)
  const scope = normalizeScope(input.scope)
  const constraints = normalizeConstraints(input.constraints)
  const ttl = input.grantTtlMs ?? ROOT_GRANT_TTL_MS
  if (!Number.isFinite(ttl) || ttl <= 0) throw new Error("invalid_grant_ttl")
  const policy = policyRevision()
  // 부모 grant가 이미 만료됐다면 새 grant를 발급하지 않는다.
  expireDueGrants(now)

  // 부모 태스크가 없으면 세션 루트 run 아래에 발급한다. 루트 run이 없으면 지금 만든다.
  const fallbackRoot = input.parentTaskId ? null : ensureSessionRun(input.parentSessionId)

  let principal: TaskPrincipal
  let parentRunAuditId: string | null = fallbackRoot?.id ?? null
  withDb((db) => {
    // 부모 태스크의 run/principal/grant를 찾아 하위 권한을 부모에 연결한다.
    const parent = input.parentTaskId
      ? (db
          .query("SELECT agent, run_id, depth FROM tasks WHERE id = ?")
          .get(input.parentTaskId) as { agent: string; run_id: string | null; depth: number } | null)
      : null
    if (input.parentTaskId && !parent) throw new Error("parent_missing")
    const parentRun = parent?.run_id
      ? (db
          .query("SELECT * FROM agent_runs WHERE id = ?")
          .get(parent.run_id) as RunRow | null)
      : input.parentTaskId
        ? null
        : fallbackRoot
          ? (db.query("SELECT * FROM agent_runs WHERE id = ?").get(fallbackRoot.id) as RunRow | null)
          : null
    if (!parentRun) throw new Error("parent_run_missing")
    if (parentRun.status !== "running") throw new Error("parent_run_inactive")
    const parentPrincipal = db
      .query("SELECT * FROM agent_principals WHERE id = ?")
      .get(parentRun.principal_id) as PrincipalRow | null
    if (!parentPrincipal) throw new Error("parent_principal_missing")
    if (parentPrincipal.status !== "active") throw new Error("parent_principal_revoked")
    if (!principalChainActive(toPrincipal(parentPrincipal))) throw new Error("parent_principal_revoked")
    const parentGrant = parentRun.grant_id
      ? (db.query("SELECT * FROM delegation_grants WHERE id = ?").get(parentRun.grant_id) as GrantRow | null)
      : null
    if (parent && !parentGrant) throw new Error("parent_grant_missing")
    if (parentGrant) {
      if (parentGrant.status === "expired") throw new Error("parent_grant_expired")
      if (parentGrant.status !== "active") throw new Error("parent_grant_inactive")
      if (parentGrant.expires_at > 0 && parentGrant.expires_at <= now) throw new Error("parent_grant_expired")
      const parentCapabilities = parseCapabilities(parentGrant.capabilities)
      const escalation = capabilityEscalation(capabilities, parentCapabilities)
      if (escalation) throw new Error("capability_escalation")
      if (!scopeInside(scope, parseScope(parentGrant.scope))) throw new Error("scope_escalation")
      const parentConstraints = parseConstraints(parentGrant.constraints)
      const missing = parentConstraints.find((required) => !constraints.some((given) => sameConstraint(given, required)))
      if (missing) throw new Error("constraint_weakened")
      if (parentGrant.policy_revision > policy) throw new Error("revision_regressed")
    }

    const expectedDepth = parent ? parent.depth + 1 : 1
    depth = requestedDepth ?? expectedDepth
    if (depth !== expectedDepth) throw new Error("depth_mismatch")
    if (depth > MAX_DELEGATION_DEPTH) throw new Error("depth_exceeded")

    const ownerId = parentPrincipal.id
    principal = insertPrincipal(db, {
      ownerId,
      definition: input.agent,
      role: input.agent,
      capabilities,
    })
    const parentRunId = parentRun.id
    parentRunAuditId = parentRunId
    const parentGrantId = parentGrant?.id ?? null
    const expiresAt =
      parentGrant && parentGrant.expires_at > 0 ? Math.min(parentGrant.expires_at, now + ttl) : now + ttl
    if (expiresAt <= now) throw new Error("expired")
    if (parentGrant && expiresAt > parentGrant.expires_at) throw new Error("expiry_extended")

    db.query(
      "INSERT INTO tasks (id, parent_session_id, parent_task_id, agent, description, prompt, status, background, depth, result, error, messages, run_id, grant_id, principal_id, created_at, updated_at, ended_at) VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?, NULL, NULL, NULL, ?, ?, ?, ?, ?, NULL)",
    ).run(
      id,
      input.parentSessionId,
      input.parentTaskId ?? null,
      input.agent,
      input.description,
      input.prompt,
      input.background ? 1 : 0,
      depth,
      runId,
      grantId,
      principal.id,
      now,
      now,
    )
    // 위임 실행은 자기 task id를 실행 문맥으로 쓴다. 세션당 하나의 루트 run만 활성으로 둔다.
    db.query(
      "INSERT INTO agent_runs (id, task_id, kind, principal_id, session_id, parent_run_id, grant_id, policy_revision, status, created_at, ended_at) VALUES (?, ?, 'task', ?, ?, ?, ?, ?, 'running', ?, NULL)",
    ).run(runId, id, principal.id, id, parentRunId, grantId, policy, now)
    db.query(
      "INSERT INTO delegation_grants (id, task_id, delegator_principal_id, delegatee_principal_id, parent_grant_id, parent_run_id, child_run_id, capabilities, scope, constraints, depth, expires_at, policy_revision, status, created_at, ended_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, NULL)",
    ).run(
      grantId,
      id,
      ownerId,
      principal.id,
      parentGrantId,
      parentRunId,
      runId,
      JSON.stringify(capabilities),
      JSON.stringify(scope),
      JSON.stringify(constraints),
      depth,
      expiresAt,
      policy,
      now,
    )
  })

  recordTaskAudit({
    eventType: "principal.created",
    taskId: id,
    parentSessionId: input.parentSessionId,
    agent: input.agent,
    principal: input.agent,
    principalId: principal.id,
  })
  recordTaskAudit({
    eventType: "grant.issued",
    taskId: id,
    parentSessionId: input.parentSessionId,
    agent: input.agent,
    principal: input.agent,
    principalId: principal.id,
  })
  recordTaskAudit({
    eventType: "run.started",
    taskId: id,
    parentSessionId: input.parentSessionId,
    agent: input.agent,
    principal: input.agent,
    principalId: principal.id,
    runId,
    parentRunId: parentRunAuditId,
    grantId,
  })
  return {
    id,
    parentSessionId: input.parentSessionId,
    parentTaskId: input.parentTaskId ?? null,
    agent: input.agent,
    description: input.description,
    prompt: input.prompt,
    status: "running",
    background: input.background === true,
    depth,
    result: null,
    error: null,
    messages: null,
    runId,
    grantId,
    principalId: principal.id,
    createdAt: now,
    updatedAt: now,
    endedAt: null,
  }
}

export function getTask(id: string): TaskRecord | null {
  const row = withDb((db) => db.query("SELECT * FROM tasks WHERE id = ?").get(id) as TaskRow | null)
  return row ? toTask(row) : null
}

/**
 * CX-03: 태스크 결과는 그 태스크를 위임한 부모 run(태스크)의 세션에만 전달한다.
 * 중첩 태스크도 즉시 부모 run을 기준으로 보고, 부모가 없으면 전달하지 않는다.
 */
export function taskDeliverable(id: string, sessionId: string): boolean {
  const task = getTask(id)
  if (!task) return false
  if (!task.parentTaskId) return task.parentSessionId === sessionId
  const parent = getTask(task.parentTaskId)
  return parent?.parentSessionId === sessionId
}

/** 부모 세션에 속한 태스크만 최신순으로 돌려준다(다른 세션의 task_id 탈취 방지). */
export function listTasks(parentSessionId: string, limit = 50): TaskRecord[] {
  const rows = withDb(
    (db) =>
      db
        .query("SELECT * FROM tasks WHERE parent_session_id = ? ORDER BY created_at DESC, id DESC LIMIT ?")
        .all(parentSessionId, Math.max(1, Math.min(limit, 200))) as TaskRow[],
  )
  return rows.map(toTask)
}

/** 태스크를 다시 실행 상태로 바꾼다. 실패·완료된 태스크의 대화를 이어갈 때 쓴다. */
export function restartTask(
  id: string,
  input: { description?: string; prompt: string; background: boolean; messages: Message[] | null },
): void {
  const now = Date.now()
  const policy = policyRevision()
  expireDueGrants(now)
  withDb((db) => {
    const run = db.query("SELECT * FROM agent_runs WHERE task_id = ?").get(id) as RunRow | null
    if (run) {
      // 실행 중인 run은 다른 실행과 겹치지 않게 재개하지 않는다(1 task 1활성 run).
      if (run.status === "running") throw new Error("run_active")
      const row = db.query("SELECT * FROM agent_principals WHERE id = ?").get(run.principal_id) as PrincipalRow | null
      if (row && row.status !== "active") throw new Error("principal_revoked")
      const grant = run.grant_id
        ? (db.query("SELECT * FROM delegation_grants WHERE id = ?").get(run.grant_id) as GrantRow | null)
        : null
      if (grant) {
        // 부모 grant가 만료됐다면 자식만 새로 열 수 없다.
        const parentGrant = grant.parent_grant_id
          ? (db
              .query("SELECT * FROM delegation_grants WHERE id = ?")
              .get(grant.parent_grant_id) as GrantRow | null)
          : null
        if (
          parentGrant &&
          (parentGrant.status !== "active" || (parentGrant.expires_at > 0 && parentGrant.expires_at <= now))
        ) {
          throw new Error("parent_grant_expired")
        }
        const expiresAt =
          parentGrant && parentGrant.expires_at > 0
            ? Math.min(parentGrant.expires_at, now + ROOT_GRANT_TTL_MS)
            : now + ROOT_GRANT_TTL_MS
        db.query(
          "UPDATE delegation_grants SET status = 'active', expires_at = ?, policy_revision = ?, ended_at = NULL WHERE task_id = ?",
        ).run(expiresAt, policy, id)
      }
    }
    db.query(
      "UPDATE tasks SET status = 'running', description = COALESCE(?, description), prompt = ?, background = ?, messages = ?, result = NULL, error = NULL, updated_at = ?, ended_at = NULL WHERE id = ?",
    ).run(
      input.description ?? null,
      input.prompt,
      input.background ? 1 : 0,
      input.messages ? JSON.stringify(input.messages) : null,
      now,
      id,
    )
    // 재개한 실행은 같은 run/grant를 다시 열고, 현재 정책 리비전으로 갱신한다.
    db.query(
      "UPDATE agent_runs SET status = 'running', policy_revision = ?, ended_at = NULL WHERE task_id = ?",
    ).run(policy, id)
  })
}

export function finishTask(
  id: string,
  status: Exclude<TaskStatus, "running">,
  input: { result?: string | null; error?: string | null; messages?: Message[] | null } = {},
): void {
  const now = Date.now()
  withDb((db) => {
    db.query(
      "UPDATE tasks SET status = ?, result = ?, error = ?, messages = COALESCE(?, messages), updated_at = ?, ended_at = ? WHERE id = ?",
    ).run(
      status,
      input.result ?? null,
      input.error ?? null,
      input.messages ? JSON.stringify(input.messages) : null,
      now,
      now,
      id,
    )
    // 실행 중인 run만 전이한다. 이미 끝난 run의 첫 결과를 덮어쓰지 않는다.
    db.query("UPDATE agent_runs SET status = ?, ended_at = ? WHERE task_id = ? AND status = 'running'").run(
      status,
      now,
      id,
    )
    const grantStatus = status === "completed" ? "completed" : "ended"
    db.query("UPDATE delegation_grants SET status = ?, ended_at = ? WHERE task_id = ? AND status = 'active'").run(
      grantStatus,
      now,
      id,
    )
  })
}

/** 태스크에 발급한 실행 run. 기존 DB 행처럼 run이 없으면 null. */
export function getTaskRun(taskId: string): TaskRun | null {
  const row = withDb(
    (db) => db.query("SELECT * FROM agent_runs WHERE task_id = ?").get(taskId) as RunRow | null,
  )
  return row ? toRun(row) : null
}

/** 태스크에 발급한 grant 목록. 현재는 위임당 하나다. */
export function listTaskGrants(taskId: string): DelegationGrant[] {
  const rows = withDb(
    (db) =>
      db.query("SELECT * FROM delegation_grants WHERE task_id = ? ORDER BY created_at ASC").all(taskId) as GrantRow[],
  )
  return rows.map(toGrant)
}

/** 감사 행에는 프롬프트·도구 인자·도구 출력을 넣지 않는다(AU-INV-3). */
export function recordTaskAudit(input: {
  eventType: TaskAuditEventType
  taskId: string
  parentSessionId: string
  agent?: string | null
  tool?: string | null
  decision?: "allow" | "deny" | "ask" | null
  errorCode?: string | null
  principal?: string | null
  principalId?: string | null
  permitNonce?: string | null
  policyRevision?: string | null
  /** 세션 루트 run처럼 tasks 조인으로 찾을 수 없는 실행의 링크를 직접 지정한다. */
  runId?: string | null
  parentRunId?: string | null
  grantId?: string | null
}): void {
  try {
    withDb((db) => {
      // 감사 행을 태스크의 run/grant에 연결한다. 기존 DB 행처럼 run이 없으면 NULL로 남긴다.
      const run = db
        .query(
          "SELECT t.principal_id AS task_principal_id, r.id AS run_id, r.parent_run_id, r.grant_id FROM tasks t LEFT JOIN agent_runs r ON r.id = t.run_id WHERE t.id = ?",
        )
        .get(input.taskId) as {
        task_principal_id: string | null
        run_id: string | null
        parent_run_id: string | null
        grant_id: string | null
      } | null
      db.query(
        "INSERT INTO task_audit (event_type, task_id, parent_session_id, agent, tool, decision, error_code, principal, principal_id, permit_nonce, policy_revision, run_id, parent_run_id, grant_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(
        input.eventType,
        input.taskId,
        input.parentSessionId,
        input.agent ?? null,
        input.tool ?? null,
        input.decision ?? null,
        input.errorCode ?? null,
        input.principal ?? null,
        input.principalId ?? run?.task_principal_id ?? null,
        input.permitNonce ?? null,
        input.policyRevision ?? policyRevision(),
        input.runId ?? run?.run_id ?? null,
        input.parentRunId ?? run?.parent_run_id ?? null,
        input.grantId ?? run?.grant_id ?? null,
        Date.now(),
      )
    })
  } catch {
    // 감사 기록 실패는 실행을 막지 않는다(업스트림 AU 정책과 같은 방향).
  }
}

export function listTaskAudit(taskId: string, limit = 100): TaskAuditEvent[] {
  const rows = withDb(
    (db) =>
      db
        .query("SELECT * FROM task_audit WHERE task_id = ? ORDER BY id ASC LIMIT ?")
        .all(taskId, Math.max(1, Math.min(limit, 500))) as AuditRow[],
  )
  return rows.map(toAudit)
}
