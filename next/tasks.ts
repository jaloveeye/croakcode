import { randomUUID } from "node:crypto"
import type { Message } from "./chat"
import { openDb } from "./store"
import { policyRevision } from "./policy"

/** 위임 태스크의 실행 상태. 세션이 끝나도 행은 남는다. */
export type TaskStatus = "running" | "completed" | "failed" | "cancelled"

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
  createdAt: number
  updatedAt: number
  endedAt: number | null
}

/** 위임 실행 run. 하위 실행은 부모 세션 문맥에서 돌므로 sessionId는 위임한 세션이다. */
export type TaskRun = {
  id: string
  taskId: string
  principalId: string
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
  parentRunId: string | null
  childRunId: string
  depth: number
  policyRevision: string
  status: "active" | "ended" | "completed"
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

export type TaskAuditEvent = {
  id: number
  eventType: TaskAuditEventType
  taskId: string
  parentSessionId: string
  agent: string | null
  tool: string | null
  decision: "allow" | "deny" | "ask" | null
  errorCode: string | null
  /** 도구를 실행한 위임 주체(하위 에이전트) id. */
  principal: string | null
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
  created_at: number
  updated_at: number
  ended_at: number | null
}

type RunRow = {
  id: string
  task_id: string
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
  parent_run_id: string | null
  child_run_id: string
  depth: number
  policy_revision: string
  status: "active" | "ended" | "completed"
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

function toGrant(row: GrantRow): DelegationGrant {
  return {
    id: row.id,
    taskId: row.task_id,
    delegatorPrincipalId: row.delegator_principal_id,
    delegateePrincipalId: row.delegatee_principal_id,
    parentRunId: row.parent_run_id ?? null,
    childRunId: row.child_run_id,
    depth: row.depth,
    policyRevision: row.policy_revision,
    status: row.status,
    createdAt: row.created_at,
    endedAt: row.ended_at ?? null,
  }
}

/** 새 위임 태스크를 만든다. id는 모델 입력이 아니라 런타임이 발급한다. */
export function createTask(input: {
  parentSessionId: string
  parentTaskId?: string | null
  agent: string
  description: string
  prompt: string
  background?: boolean
  depth?: number
}): TaskRecord {
  const id = `tsk_${randomUUID()}`
  const runId = `run_${randomUUID()}`
  const grantId = `grt_${randomUUID()}`
  const now = Date.now()
  const policy = policyRevision()
  withDb((db) => {
    // 부모 태스크의 run을 찾아 하위 run의 parent_run_id로 잇는다. 부모가 없으면 루트 위임이다.
    const parent = input.parentTaskId
      ? (db
          .query("SELECT agent, run_id FROM tasks WHERE id = ?")
          .get(input.parentTaskId) as { agent: string; run_id: string | null } | null)
      : null
    const parentRunId = parent?.run_id ?? null
    db.query(
      "INSERT INTO tasks (id, parent_session_id, parent_task_id, agent, description, prompt, status, background, depth, result, error, messages, run_id, grant_id, created_at, updated_at, ended_at) VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?, NULL, NULL, NULL, ?, ?, ?, ?, NULL)",
    ).run(
      id,
      input.parentSessionId,
      input.parentTaskId ?? null,
      input.agent,
      input.description,
      input.prompt,
      input.background ? 1 : 0,
      input.depth ?? 0,
      runId,
      grantId,
      now,
      now,
    )
    db.query(
      "INSERT INTO agent_runs (id, task_id, principal_id, session_id, parent_run_id, grant_id, policy_revision, status, created_at, ended_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'running', ?, NULL)",
    ).run(runId, id, input.agent, input.parentSessionId, parentRunId, grantId, policy, now)
    db.query(
      "INSERT INTO delegation_grants (id, task_id, delegator_principal_id, delegatee_principal_id, parent_run_id, child_run_id, depth, policy_revision, status, created_at, ended_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, NULL)",
    ).run(
      grantId,
      id,
      parent?.agent ?? "human:local",
      input.agent,
      parentRunId,
      runId,
      input.depth ?? 0,
      policy,
      now,
    )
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
    depth: input.depth ?? 0,
    result: null,
    error: null,
    messages: null,
    runId,
    grantId,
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
  withDb((db) => {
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
    db.query(
      "UPDATE delegation_grants SET status = 'active', policy_revision = ?, ended_at = NULL WHERE task_id = ?",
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
    db.query("UPDATE agent_runs SET status = ?, ended_at = ? WHERE task_id = ?").run(status, now, id)
    const grantStatus = status === "completed" ? "completed" : "ended"
    db.query("UPDATE delegation_grants SET status = ?, ended_at = ? WHERE task_id = ?").run(grantStatus, now, id)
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
  permitNonce?: string | null
  policyRevision?: string | null
}): void {
  try {
    withDb((db) => {
      // 감사 행을 태스크의 run/grant에 연결한다. 기존 DB 행처럼 run이 없으면 NULL로 남긴다.
      const run = db
        .query(
          "SELECT r.id AS run_id, r.parent_run_id, r.grant_id FROM tasks t LEFT JOIN agent_runs r ON r.id = t.run_id WHERE t.id = ?",
        )
        .get(input.taskId) as { run_id: string | null; parent_run_id: string | null; grant_id: string | null } | null
      db.query(
        "INSERT INTO task_audit (event_type, task_id, parent_session_id, agent, tool, decision, error_code, principal, permit_nonce, policy_revision, run_id, parent_run_id, grant_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(
        input.eventType,
        input.taskId,
        input.parentSessionId,
        input.agent ?? null,
        input.tool ?? null,
        input.decision ?? null,
        input.errorCode ?? null,
        input.principal ?? null,
        input.permitNonce ?? null,
        input.policyRevision ?? policyRevision(),
        run?.run_id ?? null,
        run?.parent_run_id ?? null,
        run?.grant_id ?? null,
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
