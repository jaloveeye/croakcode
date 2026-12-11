import { Database } from "bun:sqlite"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync } from "node:fs"
import { join, resolve } from "node:path"
import { dataDir, dbFile, legacyDbFiles } from "./paths"
import { createLegacyWriter, legacyMirrorFile, legacySessionFile, type LegacyReplaceReason, type LegacyWriter } from "./legacy_write"
import { toolAttemptID, type Call, type Message } from "./chat"
import { MAX_ATTACHMENTS, MAX_IMAGE_BYTES, type ImageAttachment } from "./image"
import type { TurnOutcome } from "./turn-timing"

export { legacyMirrorFile, legacySessionFile }

const BUSY_TIMEOUT_MS = 5_000
const LEGACY_TABLES = ["session", "message", "part"] as const

export type SessionStatus = "running" | "busy" | "idle" | "closed" | TurnOutcome

function ensureColumn(db: Database, table: string, column: string, ddl: string): void {
  const columns = db.query(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
  if (!columns.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`)
}

/** 세션 제목을 한 줄로 정리한다. 제어문자·개행은 공백으로 바꾼다. */
function cleanTitle(raw: string): string {
  return raw.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 200)
}

/** sessions.db 를 열고 (없으면 만들고) 스키마를 보장한다. 구버전 DB는 컬럼을 추가해 마이그레이션한다. */
export function openDb(): Database {
  const dir = dataDir()
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const db = new Database(dbFile(), { create: true })
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`)
  db.exec("PRAGMA journal_mode = WAL")
  db.exec("CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, status TEXT NOT NULL, error TEXT)")
  db.exec(
    "CREATE TABLE IF NOT EXISTS messages (session_id TEXT NOT NULL, seq INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY (session_id, seq))",
  )
  db.exec("CREATE TABLE IF NOT EXISTS nonces (nonce TEXT PRIMARY KEY, exp INTEGER NOT NULL)")
  // 완료한 도구 호출이 메시지로 남을 때까지 실행 시작 기록만 보관한다. 인자·permit·결과 본문은 저장하지 않는다.
  db.exec(
    "CREATE TABLE IF NOT EXISTS pending_tool_calls (session_id TEXT NOT NULL, id TEXT NOT NULL, tool TEXT NOT NULL, started_at INTEGER NOT NULL, reviewed_at INTEGER, PRIMARY KEY (session_id, id))",
  )
  ensureColumn(db, "pending_tool_calls", "reviewed_at", "reviewed_at INTEGER")
  // 위임 태스크는 세션과 별도로 남긴다. 감사 테이블에는 프롬프트·도구 인자·출력을 넣지 않는다.
  db.exec(
    "CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, parent_session_id TEXT NOT NULL, parent_task_id TEXT, agent TEXT NOT NULL, description TEXT NOT NULL, prompt TEXT NOT NULL, status TEXT NOT NULL, background INTEGER NOT NULL DEFAULT 0, depth INTEGER NOT NULL DEFAULT 0, result TEXT, error TEXT, messages TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, ended_at INTEGER)",
  )
  db.exec("CREATE INDEX IF NOT EXISTS tasks_parent_idx ON tasks (parent_session_id, created_at)")
  // 위임 run/grant 레지스트리. 태스크(위임) 하나에 principal, 실행 run, 권한 grant를 발급한다.
  // 하위 실행은 부모 세션 문맥에서 돌므로 session_id는 위임한 세션을 가리킨다.
  db.exec(
    "CREATE TABLE IF NOT EXISTS agent_principals (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, definition TEXT NOT NULL, role TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', capabilities TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL, revoked_reason TEXT, revoked_at INTEGER)",
  )
  db.exec("CREATE INDEX IF NOT EXISTS agent_principals_owner_idx ON agent_principals (owner_id)")
  db.exec(
    "CREATE TABLE IF NOT EXISTS agent_runs (id TEXT PRIMARY KEY, task_id TEXT NOT NULL UNIQUE, kind TEXT NOT NULL DEFAULT 'task', principal_id TEXT NOT NULL, session_id TEXT NOT NULL, parent_run_id TEXT, grant_id TEXT, policy_revision TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL, ended_at INTEGER)",
  )
  db.exec("CREATE INDEX IF NOT EXISTS agent_runs_session_idx ON agent_runs (session_id, created_at)")
  db.exec("CREATE INDEX IF NOT EXISTS agent_runs_status_idx ON agent_runs (session_id, status)")
  db.exec("CREATE INDEX IF NOT EXISTS agent_runs_parent_idx ON agent_runs (parent_run_id)")
  db.exec(
    "CREATE TABLE IF NOT EXISTS delegation_grants (id TEXT PRIMARY KEY, task_id TEXT NOT NULL UNIQUE, delegator_principal_id TEXT NOT NULL, delegatee_principal_id TEXT NOT NULL, parent_grant_id TEXT, parent_run_id TEXT, child_run_id TEXT NOT NULL, capabilities TEXT NOT NULL DEFAULT '[]', scope TEXT NOT NULL DEFAULT '{\"paths\":[]}', constraints TEXT NOT NULL DEFAULT '[]', depth INTEGER NOT NULL, expires_at INTEGER NOT NULL DEFAULT 0, policy_revision TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL, ended_at INTEGER)",
  )
  db.exec("CREATE INDEX IF NOT EXISTS delegation_grants_parent_idx ON delegation_grants (parent_run_id)")
  db.exec("CREATE INDEX IF NOT EXISTS delegation_grants_parent_grant_idx ON delegation_grants (parent_grant_id)")
  db.exec("CREATE INDEX IF NOT EXISTS delegation_grants_delegatee_idx ON delegation_grants (delegatee_principal_id)")
  db.exec(
    "CREATE TABLE IF NOT EXISTS task_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, event_type TEXT NOT NULL, task_id TEXT NOT NULL, parent_session_id TEXT NOT NULL, agent TEXT, tool TEXT, decision TEXT, error_code TEXT, principal TEXT, principal_id TEXT, permit_nonce TEXT, policy_revision TEXT, run_id TEXT, parent_run_id TEXT, grant_id TEXT, created_at INTEGER NOT NULL)",
  )
  db.exec("CREATE INDEX IF NOT EXISTS task_audit_task_idx ON task_audit (task_id, id)")
  ensureColumn(db, "tasks", "run_id", "run_id TEXT")
  ensureColumn(db, "tasks", "grant_id", "grant_id TEXT")
  ensureColumn(db, "tasks", "principal_id", "principal_id TEXT")
  ensureColumn(db, "task_audit", "principal", "principal TEXT")
  ensureColumn(db, "task_audit", "principal_id", "principal_id TEXT")
  ensureColumn(db, "task_audit", "permit_nonce", "permit_nonce TEXT")
  ensureColumn(db, "task_audit", "policy_revision", "policy_revision TEXT")
  ensureColumn(db, "task_audit", "run_id", "run_id TEXT")
  ensureColumn(db, "task_audit", "parent_run_id", "parent_run_id TEXT")
  ensureColumn(db, "task_audit", "grant_id", "grant_id TEXT")
  ensureColumn(db, "delegation_grants", "parent_grant_id", "parent_grant_id TEXT")
  // 기존 grant는 기능 제한이 없던 동작을 보존하도록 전체 허용으로 채운다.
  ensureColumn(db, "delegation_grants", "capabilities", "capabilities TEXT NOT NULL DEFAULT '[\"*\"]'")
  ensureColumn(db, "delegation_grants", "expires_at", "expires_at INTEGER NOT NULL DEFAULT 0")
  ensureColumn(db, "delegation_grants", "scope", "scope TEXT NOT NULL DEFAULT '{\"paths\":[]}'")
  ensureColumn(db, "delegation_grants", "constraints", "constraints TEXT NOT NULL DEFAULT '[]'")
  ensureColumn(db, "agent_runs", "kind", "kind TEXT NOT NULL DEFAULT 'task'")
  // 이전 버전에서 만든 grant는 기능 제한 없이 24시간 수명으로 마이그레이션한다.
  db.exec("UPDATE delegation_grants SET expires_at = created_at + 86400000 WHERE expires_at = 0")
  ensureColumn(db, "sessions", "kind", "kind TEXT NOT NULL DEFAULT 'run'")
  ensureColumn(db, "sessions", "cwd", "cwd TEXT")
  ensureColumn(db, "sessions", "created_at", "created_at INTEGER NOT NULL DEFAULT 0")
  ensureColumn(db, "sessions", "updated_at", "updated_at INTEGER NOT NULL DEFAULT 0")
  ensureColumn(db, "sessions", "parent_id", "parent_id TEXT")
  ensureColumn(db, "sessions", "agent", "agent TEXT")
  ensureColumn(db, "sessions", "title", "title TEXT")
  ensureColumn(db, "sessions", "last_turn_outcome", "last_turn_outcome TEXT")
  // 사용자가 승인 대화상자에서 "프로젝트에서 항상 허용"을 고른 규칙. 프로젝트(cwd)별로만 적용한다.
  db.exec(
    "CREATE TABLE IF NOT EXISTS approval_rules (id INTEGER PRIMARY KEY AUTOINCREMENT, cwd TEXT NOT NULL, permission TEXT NOT NULL, pattern TEXT NOT NULL, action TEXT NOT NULL, created_at INTEGER NOT NULL, UNIQUE(cwd, permission, pattern))",
  )
  db.exec("CREATE INDEX IF NOT EXISTS approval_rules_cwd_idx ON approval_rules (cwd, id)")
  // 프로젝트(cwd/git worktree)와 그 안의 추가 작업 디렉터리(워크스페이스)를 기록한다.
  // 세션의 cwd는 그대로 두고, 프로젝트 API·/projects 명령이 이 레지스트리를 읽는다.
  db.exec(
    "CREATE TABLE IF NOT EXISTS project (id TEXT PRIMARY KEY, worktree TEXT NOT NULL, vcs TEXT, name TEXT, remote TEXT, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, time_initialized INTEGER)",
  )
  db.exec("CREATE INDEX IF NOT EXISTS project_worktree_idx ON project (worktree)")
  db.exec(
    "CREATE TABLE IF NOT EXISTS workspace (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, type TEXT NOT NULL DEFAULT 'local', name TEXT NOT NULL DEFAULT '', branch TEXT, directory TEXT, time_created INTEGER NOT NULL, time_used INTEGER NOT NULL)",
  )
  db.exec("CREATE INDEX IF NOT EXISTS workspace_project_idx ON workspace (project_id, time_used)")
  return db
}

/**
 * 기존 croakcode(upstream)의 croakcode.db 를 읽기 전용으로 연다.
 * 파일이 없거나 기대하는 session/message/part 테이블이 없으면 null.
 */
function openLegacyDb(): Database | null {
  for (const file of legacyDbFiles()) {
    if (!existsSync(file)) continue
    let db: Database
    try {
      db = new Database(file, { readonly: true })
      db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`)
    } catch {
      continue
    }
    try {
      const tables = new Set(
        (db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map(
          (row) => row.name,
        ),
      )
      if (!LEGACY_TABLES.every((name) => tables.has(name))) {
        db.close()
        continue
      }
      return db
    } catch {
      db.close()
      continue
    }
  }
  return null
}

/** 게이트 permit nonce를 원자적으로 한 번만 허용한다. 만료된 행은 함께 정리한다. */
export function claimNonce(value: string, exp: number): boolean {
  const db = openDb()
  try {
    db.query("DELETE FROM nonces WHERE exp < ?").run(Date.now() - 30_000)
    return db.query("INSERT OR IGNORE INTO nonces (nonce, exp) VALUES (?, ?)").run(value, exp).changes === 1
  } finally {
    try {
      db.close()
    } catch {
      // 닫기 실패는 무시한다
    }
  }
}

export type ApprovalScope = "project" | "workspace" | "global"

export type StoredApprovalRule = {
  id: number
  permission: string
  pattern: string
  action: "allow" | "deny"
  scope: ApprovalScope
  createdAt: number
}

/** 전역 규칙은 실제 cwd와 겹치지 않는 sentinel에 저장한다. approvalScope 는 항상 절대 경로다. */
export const GLOBAL_APPROVAL_SCOPE = "*"

/** 워크스페이스 규칙도 실제 cwd 와 겹치지 않게 접두사를 붙여 같은 테이블에 둔다. */
function workspaceApprovalScope(directory: string): string {
  return `ws:${resolve(directory)}`
}

function approvalScope(cwd: string): string {
  return resolve(cwd)
}

function readApprovalRules(scopeValue: string, scope: ApprovalScope): StoredApprovalRule[] {
  const db = openDb()
  try {
    const rows = db
      .query("SELECT id, permission, pattern, action, created_at FROM approval_rules WHERE cwd = ? ORDER BY id")
      .all(scopeValue) as Array<{
      id: number
      permission: string
      pattern: string
      action: string
      created_at: number
    }>
    return rows
      .filter((row) => row.action === "allow" || row.action === "deny")
      .map((row) => ({
        id: row.id,
        permission: row.permission,
        pattern: row.pattern,
        action: row.action as "allow" | "deny",
        scope,
        createdAt: row.created_at,
      }))
  } finally {
    db.close()
  }
}

/** 프로젝트(cwd)에 저장된 승인 규칙을 선언 순서대로 읽는다. */
export function listApprovalRules(cwd: string): StoredApprovalRule[] {
  return readApprovalRules(approvalScope(cwd), "project")
}

/** 모든 프로젝트에 적용되는 승인 규칙을 읽는다. */
export function listGlobalApprovalRules(): StoredApprovalRule[] {
  return readApprovalRules(GLOBAL_APPROVAL_SCOPE, "global")
}

/** 특정 워크스페이스(추가 작업 디렉터리)에만 적용되는 승인 규칙을 읽는다. */
export function listWorkspaceApprovalRules(directory: string): StoredApprovalRule[] {
  return readApprovalRules(workspaceApprovalScope(directory), "workspace")
}

/**
 * 실제 판정에 쓰는 규칙 목록. 전역 → 프로젝트 → 워크스페이스 순으로 두어
 * 뒤에 오는 좁은 범위의 규칙이 같은 권한·패턴을 덮게 한다.
 */
export function listEffectiveApprovalRules(cwd: string, workspaceDirectory?: string | null): StoredApprovalRule[] {
  return [
    ...listGlobalApprovalRules(),
    ...listApprovalRules(cwd),
    ...(workspaceDirectory ? listWorkspaceApprovalRules(workspaceDirectory) : []),
  ]
}

function writeApprovalRule(
  scopeValue: string,
  permission: string,
  pattern: string,
  action: "allow" | "deny",
): void {
  const db = openDb()
  try {
    db.query(
      "INSERT INTO approval_rules (cwd, permission, pattern, action, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(cwd, permission, pattern) DO UPDATE SET action = excluded.action, created_at = excluded.created_at",
    ).run(scopeValue, permission, pattern, action, Date.now())
  } finally {
    db.close()
  }
}

/** 같은 프로젝트·권한·패턴의 규칙은 하나만 남기고 마지막 결정으로 갱신한다. */
export function addApprovalRule(
  cwd: string,
  permission: string,
  pattern: string,
  action: "allow" | "deny" = "allow",
): void {
  writeApprovalRule(approvalScope(cwd), permission, pattern, action)
}

/** 같은 전역·권한·패턴의 규칙은 하나만 남기고 마지막 결정으로 갱신한다. */
export function addGlobalApprovalRule(
  permission: string,
  pattern: string,
  action: "allow" | "deny" = "allow",
): void {
  writeApprovalRule(GLOBAL_APPROVAL_SCOPE, permission, pattern, action)
}

/** 같은 워크스페이스·권한·패턴의 규칙은 하나만 남기고 마지막 결정으로 갱신한다. */
export function addWorkspaceApprovalRule(
  directory: string,
  permission: string,
  pattern: string,
  action: "allow" | "deny" = "allow",
): void {
  writeApprovalRule(workspaceApprovalScope(directory), permission, pattern, action)
}

function scopeValue(cwd: string, scope: ApprovalScope, workspaceDirectory?: string | null): string | null {
  if (scope === "global") return GLOBAL_APPROVAL_SCOPE
  if (scope === "workspace") return workspaceDirectory ? workspaceApprovalScope(workspaceDirectory) : null
  return approvalScope(cwd)
}

/** 규칙 하나를 지운다. 스코프를 생략하면 기존처럼 프로젝트 규칙만 지운다. */
export function removeApprovalRule(
  cwd: string,
  id: number,
  scope: ApprovalScope = "project",
  workspaceDirectory?: string | null,
): boolean {
  const value = scopeValue(cwd, scope, workspaceDirectory)
  if (!value) return false
  const db = openDb()
  try {
    return db.query("DELETE FROM approval_rules WHERE cwd = ? AND id = ?").run(value, id).changes === 1
  } finally {
    db.close()
  }
}

/** 이 프로젝트(또는 워크스페이스/전역)의 승인 규칙을 모두 지운다. */
export function clearApprovalRules(
  cwd: string,
  scope: ApprovalScope = "project",
  workspaceDirectory?: string | null,
): number {
  const value = scopeValue(cwd, scope, workspaceDirectory)
  if (!value) return 0
  const db = openDb()
  try {
    return db.query("DELETE FROM approval_rules WHERE cwd = ?").run(value).changes
  } finally {
    db.close()
  }
}

export type Store = {
  sessionId: string
  persist(body: Message): void
  setStatus(status: "running" | "completed" | "error", error?: string | null): void
  claim(nonce: string, exp: number): boolean
  close(): void
}

/** `run` 한 번 실행을 기록하는 저장소. */
export function createStore(cwd = process.cwd()): Store {
  const db = openDb()
  const sessionId = `ses_${randomUUID()}`
  const now = Date.now()
  db.query(
    "INSERT INTO sessions (id, status, error, kind, cwd, created_at, updated_at) VALUES (?, 'running', NULL, 'run', ?, ?, ?)",
  ).run(sessionId, cwd, now, now)
  let seq = 0
  const insert = db.query("INSERT INTO messages (session_id, seq, body) VALUES (?, ?, ?)")
  const status = db.query("UPDATE sessions SET status = ?, error = ?, updated_at = ? WHERE id = ?")
  const nonce = db.query("INSERT OR IGNORE INTO nonces (nonce, exp) VALUES (?, ?)")
  const prune = db.query("DELETE FROM nonces WHERE exp < ?")
  return {
    sessionId,
    persist(body: Message) {
      insert.run(sessionId, seq, JSON.stringify(body))
      seq += 1
    },
    setStatus(next, error = null) {
      status.run(next, error, Date.now(), sessionId)
    },
    claim(value: string, exp: number) {
      prune.run(Date.now() - 30_000)
      const result = nonce.run(value, exp)
      return result.changes === 1
    },
    close() {
      try {
        db.close()
      } catch {
        // 닫기 실패는 무시한다
      }
    },
  }
}

export type ToolAttempt = { id: string; tool: string; startedAt: number; reviewedAt: number | null }

export type HistoryStore = {
  id: string
  persist(body: Message): void
  /** 여러 메시지를 하나의 트랜잭션으로 저장한다. 커밋 뒤에만 legacy 기록과 seq를 진행한다. */
  persistBatch(messages: Message[]): void
  /** 자동/수동 세션 제목을 저장한다. */
  setTitle(title: string): void
  /** 이력 전체를 주어진 메시지로 교체한다(/undo·/redo·/compact). */
  replace(messages: Message[], reason?: LegacyReplaceReason): void
  setStatus(status: SessionStatus, error?: string): void
  setTurnOutcome(outcome: TurnOutcome): void
  setAgent(agent: string): void
  /** 도구 실행 시작을 기록하고 시도 id를 돌려준다. 완료 메시지가 저장되면 지워진다. */
  beginToolAttempt(tool: string): string
  /** 아직 완료 메시지가 남지 않은 도구 실행 기록을 오래된 순으로 돌려준다. */
  pendingTools(): ToolAttempt[]
  close(): void
}

export type HistoryStoreOptions = {
  /** 새 메시지를 이 기존 croakcode DB에도 기록한다. */
  legacyFile?: string
  /** legacy 세션이 없으면 project/session 행을 만들어 새로 mirror 한다. */
  legacyCreate?: boolean
  /** 새 legacy 세션의 제목. */
  legacyTitle?: string
  /** 새 legacy 세션의 부모 세션 id. */
  legacyParentId?: string | null
  /** legacy 세션을 새로 만들 때 함께 기록할 기존 이력. */
  legacySeed?: Message[]
  /** next/ 세션의 초기 제목. */
  title?: string
}

/**
 * 대화형 세션 이력을 기록한다. id를 주면 기존 세션을 이어 쓰고, agent를 주면 역할을 저장한다.
 * `legacyFile` 을 주면 기존 croakcode DB에도 기록한다. `legacyCreate` 면 세션을 새로 만들고
 * `legacySeed` 이력까지 채운 뒤 새 메시지를 append 한다. legacy 기록 실패는 대화를 막지 않는다.
 */
export function createHistoryStore(
  cwd: string,
  id?: string,
  agent?: string,
  options: HistoryStoreOptions = {},
): HistoryStore {
  const db = openDb()
  const now = Date.now()
  let sessionId = id
  let seq = 0
  if (sessionId) {
    const row = db.query("SELECT id FROM sessions WHERE id = ?").get(sessionId) as { id: string } | null
    if (!row) {
      db.close()
      throw new Error("history_not_found")
    }
    const max = db.query("SELECT COALESCE(MAX(seq), -1) AS m FROM messages WHERE session_id = ?").get(sessionId) as {
      m: number
    }
    seq = max.m + 1
    db.query("UPDATE sessions SET status = 'running', error = NULL, updated_at = ?, agent = COALESCE(?, agent) WHERE id = ?").run(
      now,
      agent ?? null,
      sessionId,
    )
  } else {
    sessionId = `ses_${randomUUID()}`
    db.query(
      "INSERT INTO sessions (id, status, error, kind, cwd, created_at, updated_at, agent) VALUES (?, 'running', NULL, 'session', ?, ?, ?, ?)",
    ).run(sessionId, cwd, now, now, agent ?? null)
  }
  let writer: LegacyWriter | null = null
  if (options.legacyFile) {
    try {
      writer = createLegacyWriter(options.legacyFile, sessionId, cwd, agent, {
        createSession: options.legacyCreate,
        title: options.legacyTitle ?? options.title,
        parentId: options.legacyParentId,
      })
      if (writer.created && options.legacySeed?.length) {
        writer.replace(options.legacySeed, "compact")
      }
    } catch {
      writer = null
    }
  }
  const insert = db.query("INSERT INTO messages (session_id, seq, body) VALUES (?, ?, ?)")
  const clear = db.query("DELETE FROM messages WHERE session_id = ?")
  const insertPending = db.query("INSERT INTO pending_tool_calls (session_id, id, tool, started_at) VALUES (?, ?, ?, ?)")
  const clearPending = db.query("DELETE FROM pending_tool_calls WHERE session_id = ? AND id = ?")
  const listPending = db.query(
    `SELECT id, tool, started_at AS startedAt, reviewed_at AS reviewedAt
       FROM pending_tool_calls WHERE session_id = ? AND reviewed_at IS NULL ORDER BY started_at, id`,
  )
  // 메시지 한 줄을 넣고, 완료된 도구 메시지면 같은 트랜잭션에서 시작 기록을 지운다.
  const insertMessage = (body: Message, at: number) => {
    insert.run(sessionId, at, JSON.stringify(body))
    const attempt = body[toolAttemptID]
    if (body.role === "tool" && attempt) clearPending.run(sessionId, attempt)
  }
  const status = db.query("UPDATE sessions SET status = ?, error = ?, updated_at = ? WHERE id = ?")
  const lastTurn = db.query("UPDATE sessions SET last_turn_outcome = ?, updated_at = ? WHERE id = ?")
  const role = db.query("UPDATE sessions SET agent = ?, updated_at = ? WHERE id = ?")
  const titleUpdate = db.query("UPDATE sessions SET title = ?, updated_at = ? WHERE id = ?")
  const initialTitle = options.title ? cleanTitle(options.title) : ""
  if (initialTitle) titleUpdate.run(initialTitle, now, sessionId)
  const persistBatch = (messages: Message[]) => {
    if (messages.length === 0) return
    let next = seq
    db.transaction(() => {
      for (const body of messages) {
        insertMessage(body, next)
        next += 1
      }
    })()
    seq = next
    for (const body of messages) {
      try {
        writer?.persist(body)
      } catch {
        // legacy 기록 실패가 대화를 막지 않는다.
      }
    }
  }
  return {
    id: sessionId,
    persist(body: Message) {
      persistBatch([body])
    },
    persistBatch,
    setTitle(title) {
      const next = cleanTitle(title)
      titleUpdate.run(next, Date.now(), sessionId)
      try {
        writer?.setTitle(next)
      } catch {
        // legacy 기록 실패가 대화를 막지 않는다.
      }
    },
    replace(messages, reason) {
      db.transaction(() => {
        clear.run(sessionId)
        for (const [index, body] of messages.entries()) insertMessage(body, index)
        status.run("running", null, Date.now(), sessionId)
      })()
      seq = messages.length
      try {
        writer?.replace(messages, reason)
      } catch {
        // legacy 기록 실패가 대화를 막지 않는다.
      }
    },
    setStatus(next, error) {
      status.run(next, error ?? null, Date.now(), sessionId)
    },
    setTurnOutcome(outcome) {
      lastTurn.run(outcome, Date.now(), sessionId)
    },
    setAgent(next) {
      role.run(next, Date.now(), sessionId)
      writer?.setAgent(next)
    },
    beginToolAttempt(tool) {
      const attempt = randomUUID()
      insertPending.run(sessionId, attempt, tool, Date.now())
      return attempt
    },
    pendingTools() {
      return listPending.all(sessionId) as ToolAttempt[]
    },
    close() {
      try {
        writer?.close()
      } finally {
        try {
          db.close()
        } catch {
          // 닫기 실패는 무시한다
        }
      }
    },
  }
}

export type HistoryKind = "session" | "run"
export type HistorySource = "next" | "legacy"

export type HistoryMeta = {
  id: string
  title: string | null
  status: string
  cwd: string
  createdAt: number
  updatedAt: number
  messages: number
  kind: HistoryKind
  parentId: string | null
  agent: string | null
  source: HistorySource
  lastTurnOutcome?: TurnOutcome | null
}

export type LoadedHistory = {
  id: string
  title: string | null
  status: string
  cwd: string
  messages: Message[]
  kind: HistoryKind
  parentId: string | null
  agent: string | null
  source: HistorySource
}

function listNextHistory(limit: number): HistoryMeta[] {
  const db = openDb()
  try {
    return db
      .query(
        `SELECT s.id, s.title, s.status, COALESCE(s.cwd, '') AS cwd, s.created_at AS createdAt, s.updated_at AS updatedAt,
                (SELECT COUNT(*) FROM messages m WHERE m.session_id = s.id) AS messages,
                s.kind AS kind, s.parent_id AS parentId, s.agent AS agent, s.last_turn_outcome AS lastTurnOutcome
           FROM sessions s
          WHERE s.kind IN ('session', 'run')
          ORDER BY s.updated_at DESC, s.rowid DESC
          LIMIT ?`,
      )
      .all(limit)
      .map((row) => ({ ...(row as Omit<HistoryMeta, "source">), source: "next" as const }))
  } finally {
    db.close()
  }
}

function listLegacyHistory(limit: number): HistoryMeta[] {
  const db = openLegacyDb()
  if (!db) return []
  try {
    const rows = db
      .query(
        `SELECT s.id, s.title, COALESCE(s.directory, '') AS cwd, s.time_created AS createdAt, s.time_updated AS updatedAt,
                (SELECT COUNT(*) FROM message m WHERE m.session_id = s.id) AS messages
           FROM session s
          ORDER BY s.time_updated DESC
          LIMIT ?`,
      )
      .all(limit) as Array<Omit<HistoryMeta, "status" | "kind" | "parentId" | "agent" | "source">>
    return rows.map((row) => ({
      ...row,
      status: "closed",
      kind: "session",
      parentId: null,
      agent: null,
      title: typeof row.title === "string" && row.title.trim() ? cleanTitle(row.title) : null,
      source: "legacy",
    }))
  } catch {
    return []
  } finally {
    db.close()
  }
}

/** next/와 기존 croakcode DB의 세션을 최신순으로 합친다. 같은 id는 next/를 우선한다. */
export function listHistory(limit = 20): HistoryMeta[] {
  const seen = new Set<string>()
  const merged: HistoryMeta[] = []
  for (const row of [...listNextHistory(limit), ...listLegacyHistory(limit)]) {
    if (seen.has(row.id)) continue
    seen.add(row.id)
    merged.push(row)
  }
  return merged.sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt)).slice(0, limit)
}

function loadNextHistory(id: string): LoadedHistory | null {
  const db = openDb()
  try {
    const row = db
      .query(
        `SELECT id, title, status, COALESCE(cwd, '') AS cwd, kind, parent_id AS parentId, agent
           FROM sessions WHERE id = ? AND kind IN ('session', 'run')`,
      )
      .get(id) as {
      id: string
      title: string | null
      status: string
      cwd: string
      kind: HistoryKind
      parentId: string | null
      agent: string | null
    } | null
    if (!row) return null
    const rows = db.query("SELECT body FROM messages WHERE session_id = ? ORDER BY seq").all(id) as Array<{
      body: string
    }>
    const messages: Message[] = []
    for (const item of rows) {
      try {
        messages.push(JSON.parse(item.body) as Message)
      } catch {
        // 손상된 메시지는 건너뛴다
      }
    }
    return { ...row, messages, source: "next" }
  } finally {
    db.close()
  }
}

type LegacyPart = {
  type?: unknown
  text?: unknown
  callID?: unknown
  tool?: unknown
  state?: { status?: unknown; input?: unknown; output?: unknown; error?: unknown } | null
}

type LegacyMessageData = { role?: unknown; content?: unknown }

function parseJson(value: unknown): unknown {
  if (typeof value !== "string") return null
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

function legacyToolOutput(part: LegacyPart): string {
  const state = part.state ?? {}
  if (typeof state.output === "string") return state.output
  if (state.output !== undefined) {
    try {
      return JSON.stringify(state.output)
    } catch {
      return String(state.output)
    }
  }
  if (typeof state.error === "string") return `오류: ${state.error}`
  if (state.status === "running" || state.status === "pending") return "[croak] 도구가 완료되지 않았다."
  return "[croak] 도구 결과가 없다."
}

function legacyParts(db: Database, sessionId: string): Map<string, LegacyPart[]> {
  const byMessage = new Map<string, LegacyPart[]>()
  const rows = db
    .query("SELECT message_id AS messageId, data FROM part WHERE session_id = ? ORDER BY time_created, id")
    .all(sessionId) as Array<{ messageId: string; data: string }>
  for (const row of rows) {
    const parsed = parseJson(row.data)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue
    const list = byMessage.get(row.messageId) ?? []
    list.push(parsed as LegacyPart)
    byMessage.set(row.messageId, list)
  }
  return byMessage
}

function legacyMessages(db: Database, sessionId: string): Message[] {
  const parts = legacyParts(db, sessionId)
  const rows = db
    .query("SELECT id, data FROM message WHERE session_id = ? ORDER BY time_created, id")
    .all(sessionId) as Array<{ id: string; data: string }>
  const messages: Message[] = []

  for (const row of rows) {
    const parsed = parseJson(row.data)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue
    const data = parsed as LegacyMessageData
    const role = data.role
    if (role !== "user" && role !== "assistant" && role !== "system") continue

    const list = parts.get(row.id) ?? []
    const text = list
      .map((part) => (part.type === "text" && typeof part.text === "string" ? part.text : ""))
      .filter((item) => item.length > 0)
      .join("\n")
    const fallback = typeof data.content === "string" ? data.content : ""

    if (role !== "assistant") {
      const content = text || fallback
      if (content.length > 0) messages.push({ role, content })
      continue
    }

    const calls: Call[] = []
    for (const [index, part] of list.entries()) {
      if (part.type !== "tool") continue
      const name = typeof part.tool === "string" ? part.tool : ""
      if (name.length === 0) continue
      const callID = typeof part.callID === "string" && part.callID.length > 0 ? part.callID : `call_${row.id}_${index}`
      calls.push({
        id: callID,
        type: "function",
        function: { name, arguments: JSON.stringify(part.state?.input ?? {}) },
      })
    }

    const content = text || fallback
    if (content.length > 0 || calls.length > 0) {
      messages.push({
        role: "assistant",
        content: content.length > 0 ? content : null,
        ...(calls.length > 0 ? { tool_calls: calls } : {}),
      })
    }

    for (const [index, part] of list.entries()) {
      if (part.type !== "tool") continue
      const name = typeof part.tool === "string" ? part.tool : ""
      if (name.length === 0) continue
      const callID =
        typeof part.callID === "string" && part.callID.length > 0 ? part.callID : `call_${row.id}_${index}`
      messages.push({ role: "tool", content: legacyToolOutput(part), tool_call_id: callID })
    }
  }

  return messages
}

function loadLegacyHistory(id: string): LoadedHistory | null {
  const db = openLegacyDb()
  if (!db) return null
  try {
    const row = db
      .query(
        `SELECT id, title, COALESCE(directory, '') AS cwd, time_created AS createdAt, time_updated AS updatedAt
           FROM session WHERE id = ?`,
      )
      .get(id) as { id: string; title: string | null; cwd: string; createdAt: number; updatedAt: number } | null
    if (!row) return null
    return {
      id: row.id,
      title: typeof row.title === "string" && row.title.trim() ? cleanTitle(row.title) : null,
      status: "closed",
      cwd: row.cwd,
      messages: legacyMessages(db, id),
      kind: "session",
      parentId: null,
      agent: null,
      source: "legacy",
    }
  } catch {
    return null
  } finally {
    db.close()
  }
}

/** next/ DB를 먼저 보고, 없으면 기존 croakcode DB에서 읽는다. `run` 이력도 포함한다. */
export function loadHistory(id: string): LoadedHistory | null {
  return loadNextHistory(id) ?? loadLegacyHistory(id)
}

export function latestHistory(): LoadedHistory | null {
  const newest = listHistory(1)[0]
  return newest ? loadHistory(newest.id) : null
}

/**
 * 기존 croakcode DB의 세션을 next/ DB로 가져온다.
 * 같은 id가 이미 next/에 있으면 그대로 쓴다. 원본 DB는 건드리지 않는다.
 */
export function importLegacyHistory(id: string, cwd?: string): LoadedHistory | null {
  const existing = loadNextHistory(id)
  if (existing) return existing
  const legacy = loadLegacyHistory(id)
  if (!legacy) return null
  const db = openDb()
  try {
    const now = Date.now()
    db.transaction(() => {
      db.query(
        "INSERT OR IGNORE INTO sessions (id, status, error, kind, cwd, created_at, updated_at, parent_id, title) VALUES (?, 'closed', NULL, 'session', ?, ?, ?, NULL, ?)",
      ).run(legacy.id, cwd ?? legacy.cwd, now, now, legacy.title)
      const existing = db.query("SELECT 1 AS found FROM messages WHERE session_id = ? LIMIT 1").get(id)
      if (existing) return
      const insert = db.query("INSERT INTO messages (session_id, seq, body) VALUES (?, ?, ?)")
      for (const [seq, message] of legacy.messages.entries()) insert.run(id, seq, JSON.stringify(message))
    })()
  } finally {
    db.close()
  }
  return loadNextHistory(id)
}

/**
 * 세션을 새 id로 복제한다(포크). 원본 세션과 메시지는 변경하지 않는다.
 * `atMessage` 를 주면 1부터 세는 그 순번 메시지까지만 복제해 메시지 단위로 분기한다.
 * 기존 croakcode DB의 세션도 복제할 수 있다.
 */
export function forkHistory(id: string, cwd?: string, agent?: string, atMessage?: number): LoadedHistory {
  const source = loadHistory(id)
  if (!source) throw new Error("history_not_found")
  const point = atMessage === undefined ? source.messages.length : atMessage
  if (!Number.isSafeInteger(point) || point < 1 || point > source.messages.length) {
    throw new Error("fork_point_invalid")
  }
  const messages = source.messages.slice(0, point)
  const db = openDb()
  const forkedId = `ses_${randomUUID()}`
  const now = Date.now()
  const targetCwd = cwd ?? source.cwd
  const targetAgent = agent ?? source.agent
  try {
    db.transaction(() => {
      db.query(
        "INSERT INTO sessions (id, status, error, kind, cwd, created_at, updated_at, parent_id, agent, title) VALUES (?, 'running', NULL, 'session', ?, ?, ?, ?, ?, ?)",
      ).run(forkedId, targetCwd, now, now, source.id, targetAgent, source.title)
      const insert = db.query("INSERT INTO messages (session_id, seq, body) VALUES (?, ?, ?)")
      for (const [seq, message] of messages.entries()) insert.run(forkedId, seq, JSON.stringify(message))
    })()
  } finally {
    db.close()
  }
  return {
    id: forkedId,
    title: source.title,
    status: "running",
    cwd: targetCwd,
    messages,
    kind: "session",
    parentId: source.id,
    agent: targetAgent,
    source: "next",
  }
}

const MAX_IMPORT_MESSAGES = 10_000
const EXPORT_V2_VERSION = "0.1.0-next"
const EXPORT_V2_PROVIDER = "litellm-head"
const EXPORT_V2_MODEL = "croak"

export type ExportData = {
  version: 1
  info: {
    id: string
    status: string
    cwd: string
    kind: HistoryKind
    parentId: string | null
    agent: string | null
  }
  messages: Message[]
}

export type ExportV2Message = {
  info: Record<string, unknown>
  parts: Array<Record<string, unknown>>
}

/** upstream croakcode의 MessageV2(info+parts) 형식과 호환되는 export. */
export type ExportV2Data = {
  version: 2
  info: Record<string, unknown>
  messages: ExportV2Message[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function redactExportMessage(message: Message): Message {
  const content = typeof message.content === "string" && message.content.length > 0 ? `[redacted:${message.role}]` : message.content
  const toolCalls = message.tool_calls?.map((call) => ({
    ...call,
    function: { ...call.function, arguments: "{}" },
  }))
  return {
    ...message,
    content,
    images: undefined,
    unrunReason: undefined,
    ...(toolCalls ? { tool_calls: toolCalls } : {}),
  }
}

/** 세션을 내보낼 수 있는 JSON 구조로 만든다. 없으면 null. */
export function exportHistory(id: string, sanitize = false): ExportData | null {
  const loaded = loadHistory(id)
  if (!loaded) return null
  return {
    version: 1,
    info: {
      id: loaded.id,
      status: loaded.status,
      cwd: loaded.cwd,
      kind: loaded.kind,
      parentId: loaded.parentId,
      agent: loaded.agent,
      title: loaded.title,
    },
    messages: sanitize ? loaded.messages.map(redactExportMessage) : loaded.messages,
  }
}

function historyTimes(id: string): { created: number; updated: number } {
  const db = openDb()
  try {
    const row = db.query("SELECT created_at AS created, updated_at AS updated FROM sessions WHERE id = ?").get(id) as
      | { created: number; updated: number }
      | null
    const now = Date.now()
    if (!row || (!row.created && !row.updated)) return { created: now, updated: now }
    return {
      created: Number.isFinite(row.created) && row.created >= 0 ? row.created : now,
      updated: Number.isFinite(row.updated) && row.updated >= 0 ? row.updated : now,
    }
  } finally {
    db.close()
  }
}

function firstUserText(messages: Message[]): string | undefined {
  for (const message of messages) {
    if (message.role !== "user" || typeof message.content !== "string") continue
    const text = message.content.trim()
    if (text) return text.slice(0, 120)
  }
  return undefined
}

function safeTimestamp(base: number, offset: number): number {
  const value = Math.floor(base) + offset
  return Number.isFinite(value) && value >= 0 ? value : Math.max(0, Date.now() + offset)
}

function parseJsonRecord(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown
    return isRecord(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

/** assistant 바로 뒤에 붙은 tool 메시지에서 callID별 결과를 모은다. */
function collectToolResults(messages: Message[], assistantIndex: number): Map<string, string> {
  const results = new Map<string, string>()
  for (let index = assistantIndex + 1; index < messages.length; index++) {
    const message = messages[index]!
    if (message.role !== "tool") break
    if (typeof message.tool_call_id !== "string" || message.tool_call_id.length === 0) continue
    if (!results.has(message.tool_call_id)) results.set(message.tool_call_id, message.content ?? "")
  }
  return results
}

function buildV2Messages(
  sessionID: string,
  messages: Message[],
  context: { created: number; cwd: string; agent: string },
): ExportV2Message[] {
  const output: ExportV2Message[] = []
  // upstream은 메시지/파트 id를 전역 키로 쓰므로 세션 id를 섞어 다른 세션 export와 충돌하지 않게 한다.
  const idBase = sessionID.replace(/^ses_/, "").replace(/[^A-Za-z0-9_-]/g, "_") || randomUUID()
  let lastUserId: string | undefined
  for (const [index, message] of messages.entries()) {
    if (message.role !== "user" && message.role !== "assistant") continue
    const messageID = `msg_${idBase}_${index + 1}`
    const created = safeTimestamp(context.created, index)
    const parts: Array<Record<string, unknown>> = []
    const partID = () => `prt_${idBase}_${index + 1}_${parts.length + 1}`

    if (message.role === "user") {
      if (typeof message.content === "string" && message.content.length > 0) {
        parts.push({
          id: partID(),
          sessionID,
          messageID,
          type: "text",
          text: message.content,
          time: { start: created, end: created },
        })
      }
      for (const image of message.images ?? []) {
        parts.push({
          id: partID(),
          sessionID,
          messageID,
          type: "file",
          mime: image.mime,
          ...(image.filename ? { filename: image.filename } : {}),
          url: `data:${image.mime};base64,${image.data}`,
        })
      }
      if (parts.length === 0) continue
      output.push({
        info: {
          id: messageID,
          sessionID,
          role: "user",
          time: { created },
          agent: context.agent,
          model: { providerID: EXPORT_V2_PROVIDER, modelID: EXPORT_V2_MODEL },
        },
        parts,
      })
      lastUserId = messageID
      continue
    }

    if (typeof message.content === "string" && message.content.length > 0) {
      parts.push({
        id: partID(),
        sessionID,
        messageID,
        type: "text",
        text: message.content,
        time: { start: created, end: created + 1 },
      })
    }
    const results = collectToolResults(messages, index)
    for (const call of message.tool_calls ?? []) {
      const result = results.get(call.id)
      const input = parseJsonRecord(call.function.arguments)
      parts.push({
        id: partID(),
        sessionID,
        messageID,
        type: "tool",
        callID: call.id,
        tool: call.function.name,
        state:
          result !== undefined
            ? {
                status: "completed",
                input,
                output: result,
                title: call.function.name,
                metadata: {},
                time: { start: created, end: created + 1 },
              }
            : { status: "pending", input, raw: call.function.arguments },
        metadata: {},
      })
    }
    if (parts.length === 0) continue
    output.push({
      info: {
        id: messageID,
        sessionID,
        role: "assistant",
        time: { created, completed: created + 1 },
        parentID: lastUserId ?? messageID,
        modelID: EXPORT_V2_MODEL,
        providerID: EXPORT_V2_PROVIDER,
        mode: "primary",
        agent: context.agent,
        path: { cwd: context.cwd, root: context.cwd },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        finish: "stop",
      },
      parts,
    })
  }
  return output
}

/** 세션을 upstream croakcode의 MessageV2(info+parts) 형식으로 내보낸다. 없으면 null. */
export function exportHistoryV2(id: string, sanitize = false): ExportV2Data | null {
  const loaded = loadHistory(id)
  if (!loaded) return null
  const messages = sanitize ? loaded.messages.map(redactExportMessage) : loaded.messages
  const times = historyTimes(id)
  const cwd = loaded.cwd || process.cwd()
  const agent = loaded.agent ?? "orchestrator"
  const title = loaded.title?.trim() || firstUserText(messages) || `세션 ${loaded.id}`
  return {
    version: 2,
    info: {
      id: loaded.id,
      slug: loaded.id,
      projectID: "next",
      directory: sanitize ? "[redacted:session-directory]" : cwd,
      ...(loaded.parentId ? { parentID: loaded.parentId } : {}),
      title: sanitize ? "[redacted:session-title]" : title,
      ...(loaded.agent ? { agent: loaded.agent } : {}),
      version: EXPORT_V2_VERSION,
      time: times,
    },
    messages: buildV2Messages(loaded.id, messages, { created: times.created, cwd, agent }),
  }
}

function normalizeImportMessage(raw: unknown, index: number): Message {
  if (!isRecord(raw)) throw new Error(`import_invalid_message:${index}`)
  const role = raw.role
  if (role !== "system" && role !== "user" && role !== "assistant" && role !== "tool") {
    throw new Error(`import_invalid_message:${index}`)
  }
  const content = raw.content
  if (content !== null && typeof content !== "string") throw new Error(`import_invalid_message:${index}`)
  let toolCalls: Call[] | undefined
  if (raw.tool_calls !== undefined) {
    if (!Array.isArray(raw.tool_calls)) throw new Error(`import_invalid_message:${index}`)
    toolCalls = raw.tool_calls.map((item, callIndex) => {
      if (!isRecord(item) || typeof item.id !== "string" || item.type !== "function") {
        throw new Error(`import_invalid_message:${index}:${callIndex}`)
      }
      const fn = item.function
      if (!isRecord(fn) || typeof fn.name !== "string" || typeof fn.arguments !== "string") {
        throw new Error(`import_invalid_message:${index}:${callIndex}`)
      }
      return { id: item.id, type: "function" as const, function: { name: fn.name, arguments: fn.arguments } }
    })
  }
  const toolCallId = raw.tool_call_id
  if (toolCallId !== undefined && typeof toolCallId !== "string") throw new Error(`import_invalid_message:${index}`)
  let images: ImageAttachment[] | undefined
  if (raw.images !== undefined) {
    if (!Array.isArray(raw.images) || raw.images.length > MAX_ATTACHMENTS) {
      throw new Error(`import_invalid_message:${index}`)
    }
    images = raw.images.map((item, imageIndex): ImageAttachment => {
      if (
        !isRecord(item) ||
        typeof item.mime !== "string" ||
        !/^image\/[a-z0-9.+-]+$/i.test(item.mime) ||
        typeof item.data !== "string" ||
        item.data.length > Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 4 ||
        typeof item.size !== "number" ||
        item.size < 0 ||
        item.size > MAX_IMAGE_BYTES ||
        (item.filename !== undefined && typeof item.filename !== "string")
      ) {
        throw new Error(`import_invalid_message:${index}:${imageIndex}`)
      }
      return {
        mime: item.mime,
        data: item.data,
        size: item.size,
        ...(typeof item.filename === "string" ? { filename: item.filename } : {}),
      }
    })
  }
  return {
    role,
    content,
    ...(images ? { images } : {}),
    ...(toolCalls ? { tool_calls: toolCalls } : {}),
    ...(toolCallId !== undefined ? { tool_call_id: toolCallId } : {}),
    ...(role === "tool" && typeof raw.unrunReason === "string" ? { unrunReason: raw.unrunReason } : {}),
  }
}

function v2Message(value: unknown): value is ExportV2Message {
  return isRecord(value) && isRecord(value.info) && Array.isArray(value.parts)
}

function v2Text(parts: unknown[]): string {
  const chunks: string[] = []
  for (const part of parts) {
    if (isRecord(part) && part.type === "text" && typeof part.text === "string" && part.text.length > 0) {
      chunks.push(part.text)
    }
  }
  return chunks.join("\n")
}

/** upstream file part의 data URL을 next 이미지 첨부로 바꾼다. 지원하지 않으면 undefined. */
function v2Image(part: Record<string, unknown>): ImageAttachment | undefined {
  const mime = typeof part.mime === "string" ? part.mime.toLowerCase() : ""
  if (!/^image\/(png|jpe?g|gif|webp)$/.test(mime)) return undefined
  const url = typeof part.url === "string" ? part.url : ""
  const match = /^data:[^,]*;base64,(.*)$/is.exec(url)
  if (!match) return undefined
  const data = match[1]!.replace(/\s+/g, "")
  if (!data || data.length > Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 4) return undefined
  const normalized = data.replace(/=+$/, "")
  if (!normalized) return undefined
  let bytes: Buffer
  try {
    bytes = Buffer.from(data, "base64")
  } catch {
    return undefined
  }
  if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) return undefined
  if (Buffer.from(normalized, "base64").toString("base64").replace(/=+$/, "") !== normalized) return undefined
  return {
    mime,
    data,
    size: bytes.length,
    ...(typeof part.filename === "string" && part.filename.length > 0 ? { filename: part.filename } : {}),
  }
}

/** 공유 API의 평면 배열([session, message, part, ...])을 info+messages 구조로 묶는다. */
function shareDataToV2(items: unknown[]): { info: Record<string, unknown>; messages: ExportV2Message[] } {
  let session: Record<string, unknown> | undefined
  const order: string[] = []
  const messages = new Map<string, Record<string, unknown>>()
  const parts = new Map<string, unknown[]>()
  for (const item of items) {
    if (!isRecord(item) || typeof item.type !== "string" || !isRecord(item.data)) continue
    if (item.type === "session") {
      session = item.data
    } else if (item.type === "message") {
      const id = item.data.id
      if (typeof id !== "string" || id.length === 0) continue
      if (!messages.has(id)) order.push(id)
      messages.set(id, item.data)
    } else if (item.type === "part") {
      const messageID = item.data.messageID
      if (typeof messageID !== "string" || messageID.length === 0) continue
      const list = parts.get(messageID) ?? []
      list.push(item.data)
      parts.set(messageID, list)
    }
  }
  if (!session || messages.size === 0) throw new Error("import_invalid")
  return {
    info: session,
    messages: order.map((id) => ({ info: messages.get(id)!, parts: parts.get(id) ?? [] })),
  }
}

function looksLikeV2(data: Record<string, unknown>): boolean {
  if (data.version === 2) return true
  const messages = data.messages
  if (Array.isArray(messages) && messages.length > 0) return messages.some(v2Message)
  const info = data.info
  return (
    isRecord(info) &&
    (typeof info.directory === "string" || typeof info.slug === "string" || typeof info.projectID === "string")
  )
}

function convertV2(raw: unknown): { info: Record<string, unknown>; messages: Message[] } {
  const data = Array.isArray(raw) ? shareDataToV2(raw) : raw
  if (!isRecord(data)) throw new Error("import_invalid")
  const info = isRecord(data.info) ? data.info : {}
  const rawMessages = data.messages
  if (!Array.isArray(rawMessages) || rawMessages.length > MAX_IMPORT_MESSAGES) throw new Error("import_invalid_messages")
  const messages: Message[] = []
  for (const [index, item] of rawMessages.entries()) {
    if (!v2Message(item)) throw new Error(`import_invalid_message:${index}`)
    const role = item.info.role
    if (role === "user") {
      const text = v2Text(item.parts)
      const images: ImageAttachment[] = []
      for (const part of item.parts) {
        if (!isRecord(part) || part.type !== "file") continue
        const image = v2Image(part)
        if (!image) continue
        images.push(image)
        if (images.length > MAX_ATTACHMENTS) throw new Error(`import_invalid_message:${index}`)
      }
      if (!text && images.length === 0) continue
      messages.push({
        role: "user",
        content: text || null,
        ...(images.length > 0 ? { images } : {}),
      })
    } else if (role === "assistant") {
      const text = v2Text(item.parts)
      const calls: Call[] = []
      const results: Message[] = []
      const seen = new Set<string>()
      for (const part of item.parts) {
        if (!isRecord(part) || part.type !== "tool") continue
        const callID = part.callID
        if (typeof callID !== "string" || callID.length === 0 || seen.has(callID)) continue
        seen.add(callID)
        const state = isRecord(part.state) ? part.state : {}
        const input = isRecord(state.input) ? state.input : {}
        let args = "{}"
        try {
          args = JSON.stringify(input)
        } catch {
          args = "{}"
        }
        const tool = typeof part.tool === "string" && part.tool.length > 0 ? part.tool : "unknown"
        calls.push({ id: callID, type: "function", function: { name: tool, arguments: args } })
        const content =
          typeof state.output === "string" ? state.output : typeof state.error === "string" ? state.error : ""
        results.push({ role: "tool", content, tool_call_id: callID })
      }
      if (!text && calls.length === 0) continue
      messages.push({
        role: "assistant",
        content: text || null,
        ...(calls.length > 0 ? { tool_calls: calls } : {}),
      })
      messages.push(...results)
    } else if (role === "system") {
      const text = v2Text(item.parts)
      if (text) messages.push({ role: "system", content: text })
    } else {
      throw new Error(`import_invalid_message:${index}`)
    }
    if (messages.length > MAX_IMPORT_MESSAGES) throw new Error("import_invalid_messages")
  }
  return { info, messages }
}

function insertImportedHistory(
  info: Record<string, unknown>,
  messages: Message[],
  cwdFallback?: string,
): LoadedHistory {
  if (messages.length > MAX_IMPORT_MESSAGES) throw new Error("import_invalid_messages")
  const id = typeof info.id === "string" && info.id.length > 0 ? info.id : `ses_${randomUUID()}`
  if (loadHistory(id)) throw new Error("history_exists")
  const kind: HistoryKind = info.kind === "run" ? "run" : "session"
  const cwd =
    typeof info.cwd === "string"
      ? info.cwd
      : typeof info.directory === "string"
        ? info.directory
        : (cwdFallback ?? process.cwd())
  const parentId =
    typeof info.parentId === "string" ? info.parentId : typeof info.parentID === "string" ? info.parentID : null
  const agent = typeof info.agent === "string" ? info.agent : null
  const title = typeof info.title === "string" && info.title.trim() ? cleanTitle(info.title) : null
  const db = openDb()
  try {
    const now = Date.now()
    db.transaction(() => {
      db.query(
        "INSERT INTO sessions (id, status, error, kind, cwd, created_at, updated_at, parent_id, agent, title) VALUES (?, 'closed', NULL, ?, ?, ?, ?, ?, ?, ?)",
      ).run(id, kind, cwd, now, now, parentId, agent, title)
      const insert = db.query("INSERT INTO messages (session_id, seq, body) VALUES (?, ?, ?)")
      for (const [seq, message] of messages.entries()) insert.run(id, seq, JSON.stringify(message))
    })()
  } finally {
    db.close()
  }
  const loaded = loadHistory(id)
  if (!loaded) throw new Error("import_failed")
  return loaded
}

/** next/ export JSON 또는 upstream v2·공유 데이터를 새 세션으로 가져온다. 같은 id가 이미 있으면 거부한다. */
export function importHistory(data: unknown, cwdFallback?: string): LoadedHistory {
  if (Array.isArray(data)) {
    const converted = convertV2(data)
    return insertImportedHistory(converted.info, converted.messages, cwdFallback)
  }
  if (!isRecord(data)) throw new Error("import_invalid")
  if (data.version !== undefined && data.version !== 1 && data.version !== 2) {
    throw new Error("import_unsupported_version")
  }
  if (data.version === 2 || (data.version === undefined && looksLikeV2(data))) {
    const converted = convertV2(data)
    return insertImportedHistory(converted.info, converted.messages, cwdFallback)
  }
  const rawMessages = data.messages
  if (!Array.isArray(rawMessages) || rawMessages.length > MAX_IMPORT_MESSAGES) throw new Error("import_invalid_messages")
  const messages = rawMessages.map((message, index) => normalizeImportMessage(message, index))
  const info = isRecord(data.info) ? data.info : {}
  return insertImportedHistory(info, messages, cwdFallback)
}

/** next/ DB에서 세션과 메시지를 지운다. 기존 croakcode DB는 읽기 전용이라 지우지 않는다. */
export function deleteHistory(id: string): boolean {
  const db = openDb()
  try {
    const row = db.query("SELECT id FROM sessions WHERE id = ? AND kind IN ('session', 'run')").get(id)
    if (!row) return false
    db.transaction(() => {
      db.query("DELETE FROM messages WHERE session_id = ?").run(id)
      db.query("DELETE FROM pending_tool_calls WHERE session_id = ?").run(id)
      db.query("DELETE FROM sessions WHERE id = ?").run(id)
    })()
    return true
  } finally {
    db.close()
  }
}

export function listToolAttempts(sessionID: string): ToolAttempt[] {
  const db = openDb()
  try {
    return db.query(
      `SELECT id, tool, started_at AS startedAt, reviewed_at AS reviewedAt
         FROM pending_tool_calls WHERE session_id = ? ORDER BY started_at, id`,
    ).all(sessionID) as ToolAttempt[]
  } finally {
    db.close()
  }
}

export function acknowledgeToolAttempt(sessionID: string, attemptID: string): boolean {
  const db = openDb()
  try {
    return db.query(
      "UPDATE pending_tool_calls SET reviewed_at = COALESCE(reviewed_at, ?) WHERE session_id = ? AND id = ?",
    ).run(Date.now(), sessionID, attemptID).changes === 1
  } finally {
    db.close()
  }
}

/** next/ DB 파일 경로. */
export function databasePath(): string {
  return dbFile()
}

/** 스키마를 만들거나 구버전 컬럼을 보강한다. */
export function migrateDb(): void {
  openDb().close()
}

/** 읽기 전용 SQL을 실행해 JSON 또는 TSV 문자열로 돌려준다. */
export function queryDb(sql: string, format: "json" | "tsv" = "tsv"): string {
  openDb().close()
  const db = new Database(dbFile(), { readonly: true })
  try {
    const rows = db.query(sql).all() as Array<Record<string, unknown>>
    if (format === "json") return JSON.stringify(rows, (_key, value) => (typeof value === "bigint" ? value.toString() : value), 2)
    if (rows.length === 0) return ""
    const keys = Object.keys(rows[0] as Record<string, unknown>)
    const lines = [keys.join("\t")]
    for (const row of rows) {
      lines.push(keys.map((key) => (row[key] === null || row[key] === undefined ? "" : String(row[key]))).join("\t"))
    }
    return lines.join("\n")
  } finally {
    db.close()
  }
}

export type HistoryStats = {
  sessions: number
  messages: number
  runs: number
  sessionsByStatus: Record<string, number>
  sessionsByAgent: Record<string, number>
  /** 저장된 assistant 메시지의 토큰 합계. total 은 input + output 이다. */
  tokens: {
    input: number
    output: number
    reasoning: number
    cacheRead: number
    cacheWrite: number
    total: number
  }
  /** 저장된 assistant 메시지의 USD 비용 합계. */
  cost: number
  /** assistant 메시지의 tool_calls 이름별 호출 수. */
  tools: Record<string, number>
  /** 모델 별칭별 assistant 메시지 수·토큰·비용. */
  models: Record<string, { messages: number; tokens: number; cost: number }>
  /** 작업 디렉터리(cwd)별 집계. 세션 수 내림차순, 같으면 경로순이다. */
  projects: Array<{
    cwd: string
    sessions: number
    messages: number
    runs: number
    tokens: {
      input: number
      output: number
      reasoning: number
      cacheRead: number
      cacheWrite: number
      total: number
    }
    cost: number
    tools: Record<string, number>
    models: Record<string, { messages: number; tokens: number; cost: number }>
  }>
  earliest: number | null
  latest: number | null
  days: number | null
}

/** 이력 JSON 한 건에서 토큰/도구/모델 집계에 필요한 값만 안전하게 읽는다. */
function usageOf(body: Record<string, unknown>): { input: number; output: number; reasoning: number; cacheRead: number; cacheWrite: number } {
  const raw = isRecord(body.usage) ? body.usage : {}
  const cache = isRecord(raw.cache) ? raw.cache : {}
  const num = (value: unknown): number =>
    typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0
  return {
    input: num(raw.input),
    output: num(raw.output),
    reasoning: num(raw.reasoning),
    cacheRead: num(cache.read),
    cacheWrite: num(cache.write),
  }
}

/** next/ DB의 세션/메시지 집계. days를 주면 최근 N일만, project(cwd)를 주면 그 디렉터리만 센다. */
export function statsHistory(days?: number, project?: string): HistoryStats {
  const db = openDb()
  try {
    const cutoff = (() => {
      if (days === undefined) return 0
      if (days === 0) {
        const start = new Date()
        start.setHours(0, 0, 0, 0)
        return start.getTime()
      }
      return Date.now() - days * 24 * 60 * 60 * 1000
    })()
    const filter = `s.kind IN ('session', 'run') AND s.updated_at >= ?${project === undefined ? "" : " AND s.cwd = ?"}`
    const params = project === undefined ? [cutoff] : [cutoff, project]
    const rows = db
      .query(
        `SELECT s.id, s.status, s.kind, s.agent, COALESCE(s.cwd, '') AS cwd,
                s.created_at AS createdAt, s.updated_at AS updatedAt
           FROM sessions s
          WHERE ${filter}`,
      )
      .all(...params) as Array<{
      id: string
      status: string
      kind: HistoryKind
      agent: string | null
      cwd: string
      createdAt: number
      updatedAt: number
    }>
    const messages = (
      db
        .query(
          `SELECT COUNT(*) AS n FROM messages m
             JOIN sessions s ON s.id = m.session_id
            WHERE ${filter}`,
        )
        .get(...params) as { n: number }
    ).n
    const statuses: Record<string, number> = {}
    const agents: Record<string, number> = {}
    const tools: Record<string, number> = {}
    const models: Record<string, { messages: number; tokens: number; cost: number }> = {}
    const tokens = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
    let cost = 0
    const projectMap = new Map<string, HistoryStats["projects"][number]>()
    const projectOf = (cwd: string): HistoryStats["projects"][number] => {
      let entry = projectMap.get(cwd)
      if (!entry) {
        entry = {
          cwd,
          sessions: 0,
          messages: 0,
          runs: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          cost: 0,
          tools: {},
          models: {},
        }
        projectMap.set(cwd, entry)
      }
      return entry
    }
    for (const row of rows) projectOf(row.cwd).sessions += 1
    const messageGroups = db
      .query(
        `SELECT COALESCE(s.cwd, '') AS cwd, COUNT(*) AS n FROM messages m
           JOIN sessions s ON s.id = m.session_id
          WHERE ${filter}
          GROUP BY s.cwd`,
      )
      .all(...params) as Array<{ cwd: string; n: number }>
    for (const row of messageGroups) projectOf(row.cwd).messages = row.n
    const bodies = db
      .query(
        `SELECT m.body AS body, COALESCE(s.cwd, '') AS cwd FROM messages m
           JOIN sessions s ON s.id = m.session_id
          WHERE ${filter}`,
      )
      .all(...params) as Array<{ body: string; cwd: string }>
    for (const row of bodies) {
      let body: Record<string, unknown>
      try {
        const parsed: unknown = JSON.parse(row.body)
        if (!isRecord(parsed)) continue
        body = parsed
      } catch {
        continue
      }
      if (body.role !== "assistant") continue
      const usage = usageOf(body)
      tokens.input += usage.input
      tokens.output += usage.output
      tokens.reasoning += usage.reasoning
      tokens.cacheRead += usage.cacheRead
      tokens.cacheWrite += usage.cacheWrite
      const messageCost = typeof body.cost === "number" && Number.isFinite(body.cost) && body.cost > 0 ? body.cost : 0
      cost += messageCost
      const projectEntry = projectOf(row.cwd)
      projectEntry.tokens.input += usage.input
      projectEntry.tokens.output += usage.output
      projectEntry.tokens.reasoning += usage.reasoning
      projectEntry.tokens.cacheRead += usage.cacheRead
      projectEntry.tokens.cacheWrite += usage.cacheWrite
      projectEntry.cost += messageCost
      const model = typeof body.model === "string" && body.model.length > 0 ? body.model : null
      if (model) {
        const entry = (models[model] ??= { messages: 0, tokens: 0, cost: 0 })
        entry.messages += 1
        entry.tokens += usage.input + usage.output
        entry.cost += messageCost
        const projectModel = (projectEntry.models[model] ??= { messages: 0, tokens: 0, cost: 0 })
        projectModel.messages += 1
        projectModel.tokens += usage.input + usage.output
        projectModel.cost += messageCost
      }
      if (Array.isArray(body.tool_calls)) {
        for (const call of body.tool_calls) {
          if (!isRecord(call) || !isRecord(call.function)) continue
          const name = call.function.name
          if (typeof name === "string" && name.length > 0) {
            tools[name] = (tools[name] ?? 0) + 1
            projectEntry.tools[name] = (projectEntry.tools[name] ?? 0) + 1
          }
        }
      }
    }
    tokens.total = tokens.input + tokens.output
    let runs = 0
    let earliest: number | null = null
    let latest: number | null = null
    for (const row of rows) {
      statuses[row.status] = (statuses[row.status] ?? 0) + 1
      const agent = row.agent ?? "orchestrator"
      agents[agent] = (agents[agent] ?? 0) + 1
      const projectEntry = projectOf(row.cwd)
      if (row.kind === "run") {
        runs += 1
        projectEntry.runs += 1
      }
      if (earliest === null || row.createdAt < earliest) earliest = row.createdAt
      if (latest === null || row.updatedAt > latest) latest = row.updatedAt
    }
    const projects = [...projectMap.values()]
      .map((entry) => {
        entry.tokens.total = entry.tokens.input + entry.tokens.output
        return entry
      })
      .sort((a, b) => b.sessions - a.sessions || a.cwd.localeCompare(b.cwd))
    return {
      sessions: rows.length,
      messages,
      runs,
      sessionsByStatus: statuses,
      sessionsByAgent: agents,
      tokens,
      cost,
      tools,
      models,
      projects,
      earliest,
      latest,
      days: days ?? null,
    }
  } finally {
    db.close()
  }
}
