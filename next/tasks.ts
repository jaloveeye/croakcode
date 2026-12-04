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
  createdAt: number
  updatedAt: number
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
  created_at: number
  updated_at: number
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
    createdAt: row.created_at,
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
  const now = Date.now()
  withDb((db) => {
    db.query(
      "INSERT INTO tasks (id, parent_session_id, parent_task_id, agent, description, prompt, status, background, depth, result, error, messages, created_at, updated_at, ended_at) VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?, NULL, NULL, NULL, ?, ?, NULL)",
    ).run(
      id,
      input.parentSessionId,
      input.parentTaskId ?? null,
      input.agent,
      input.description,
      input.prompt,
      input.background ? 1 : 0,
      input.depth ?? 0,
      now,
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
  })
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
      db.query(
        "INSERT INTO task_audit (event_type, task_id, parent_session_id, agent, tool, decision, error_code, principal, permit_nonce, policy_revision, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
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
