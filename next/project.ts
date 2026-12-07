import { createHash } from "node:crypto"
import { spawnSync } from "node:child_process"
import { existsSync, realpathSync, statSync } from "node:fs"
import { basename, isAbsolute, resolve, sep } from "node:path"
import { openDb } from "./store"

export type ProjectRecord = {
  id: string
  worktree: string
  vcs: "git" | null
  name: string | null
  remote: string | null
  time: { created: number; updated: number; initialized: number | null }
  sandboxes: string[]
}

export type WorkspaceRecord = {
  id: string
  projectID: string
  type: string
  name: string
  branch: string | null
  directory: string | null
  timeCreated: number
  timeUsed: number
}

export type ResolvedProject = {
  id: string
  worktree: string
  vcs: "git" | null
  directory: string
  remote: string | null
}

type ProjectRow = {
  id: string
  worktree: string
  vcs: string | null
  name: string | null
  remote: string | null
  time_created: number
  time_updated: number
  time_initialized: number | null
}

type WorkspaceRow = {
  id: string
  project_id: string
  type: string
  name: string
  branch: string | null
  directory: string | null
  time_created: number
  time_used: number
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 24)
}

function normalizeRemote(value: string): string | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol === "file:") return null
    const pathname = parsed.pathname.replace(/^\/+/, "").replace(/\.git\/?$/, "").replace(/\/+$/, "")
    if (!parsed.hostname || !pathname) return null
    return `${parsed.hostname.toLowerCase()}/${pathname}`
  } catch {
    const scp = /^([^@/:]+@)?([^/:]+):(.+)$/.exec(trimmed)
    if (!scp) return null
    const pathname = (scp[3] as string).replace(/^\/+/, "").replace(/\.git\/?$/, "").replace(/\/+$/, "")
    if (!scp[2] || !pathname) return null
    return `${(scp[2] as string).toLowerCase()}/${pathname}`
  }
}

function git(args: string[], cwd: string): string | null {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", timeout: 5000 })
  if (result.error || result.status !== 0) return null
  const text = (result.stdout ?? "").trim()
  return text || null
}

function normalizeDirectory(directory: string): string {
  const absolute = resolve(directory)
  try {
    return realpathSync(absolute)
  } catch {
    return absolute
  }
}

/**
 * 디렉터리를 프로젝트로 해석한다. git 저장소면 worktree 루트와 origin remote를 쓰고,
 * 아니면 디렉터리 자체를 프로젝트 경계로 둔다. DB에는 쓰지 않는다.
 */
export function resolveProject(directory: string): ResolvedProject {
  const input = normalizeDirectory(directory)
  const root = git(["rev-parse", "--show-toplevel"], input)
  const worktree = root ? normalizeDirectory(root) : input
  const remote = root ? normalizeRemote(git(["remote", "get-url", "origin"], worktree) ?? "") : null
  const id = `prj_${hash(remote ? `git-remote:${remote}` : `dir:${worktree}`)}`
  return {
    id,
    worktree,
    vcs: root ? "git" : null,
    directory: input,
    remote,
  }
}

function sandboxes(projectID: string): string[] {
  return listWorkspaces(projectID)
    .map((workspace) => workspace.directory)
    .filter((directory): directory is string => typeof directory === "string" && directory.length > 0)
}

function fromRow(row: ProjectRow): ProjectRecord {
  return {
    id: row.id,
    worktree: row.worktree,
    vcs: row.vcs === "git" ? "git" : null,
    name: row.name,
    remote: row.remote,
    time: {
      created: row.time_created,
      updated: row.time_updated,
      initialized: row.time_initialized,
    },
    sandboxes: sandboxes(row.id),
  }
}

function fromWorkspaceRow(row: WorkspaceRow): WorkspaceRecord {
  return {
    id: row.id,
    projectID: row.project_id,
    type: row.type,
    name: row.name,
    branch: row.branch,
    directory: row.directory,
    timeCreated: row.time_created,
    timeUsed: row.time_used,
  }
}

/** 디렉터리를 프로젝트 레지스트리에 upsert 하고 저장된 값을 돌려준다. */
export function registerProject(directory: string): ProjectRecord {
  const resolved = resolveProject(directory)
  const now = Date.now()
  const db = openDb()
  try {
    db.query(
      "INSERT INTO project (id, worktree, vcs, name, remote, time_created, time_updated, time_initialized) VALUES (?, ?, ?, ?, ?, ?, ?, NULL) ON CONFLICT(id) DO UPDATE SET worktree = excluded.worktree, vcs = excluded.vcs, remote = excluded.remote, time_updated = excluded.time_updated",
    ).run(resolved.id, resolved.worktree, resolved.vcs, basename(resolved.worktree) || null, resolved.remote, now, now)
    const row = db
      .query(
        "SELECT id, worktree, vcs, name, remote, time_created, time_updated, time_initialized FROM project WHERE id = ?",
      )
      .get(resolved.id) as ProjectRow | null
    if (!row) throw new Error(`프로젝트를 저장하지 못했다: ${resolved.id}`)
    return fromRow(row)
  } finally {
    db.close()
  }
}

export function listProjects(): ProjectRecord[] {
  const db = openDb()
  try {
    const rows = db
      .query(
        "SELECT id, worktree, vcs, name, remote, time_created, time_updated, time_initialized FROM project ORDER BY time_updated DESC, id",
      )
      .all() as ProjectRow[]
    return rows.map(fromRow)
  } finally {
    db.close()
  }
}

export function getProject(id: string): ProjectRecord | null {
  const db = openDb()
  try {
    const row = db
      .query(
        "SELECT id, worktree, vcs, name, remote, time_created, time_updated, time_initialized FROM project WHERE id = ?",
      )
      .get(id) as ProjectRow | null
    return row ? fromRow(row) : null
  } finally {
    db.close()
  }
}

/** 세션 cwd가 이 프로젝트의 worktree 안(또는 등록된 워크스페이스)인지 본다. */
export function projectContains(project: ProjectRecord, directory: string): boolean {
  const target = normalizeDirectory(directory)
  const roots = [project.worktree, ...project.sandboxes].map(normalizeDirectory)
  return roots.some((root) => target === root || target.startsWith(root.endsWith(sep) ? root : root + sep))
}

function workspaceID(projectID: string, directory: string, type: string): string {
  return `wrk_${hash(`${projectID}:${type}:${directory}`)}`
}

/** 프로젝트에 로컬 작업 디렉터리를 추가한다. 같은 디렉터리는 한 번만 기록한다. */
export function addWorkspace(
  projectID: string,
  directory: string,
  options: { type?: string; name?: string; branch?: string | null } = {},
): WorkspaceRecord {
  const project = getProject(projectID)
  if (!project) throw new Error(`프로젝트를 찾을 수 없다: ${projectID}`)
  const absolute = normalizeDirectory(isAbsolute(directory) ? directory : resolve(project.worktree, directory))
  let kind = "directory"
  try {
    kind = statSync(absolute).isDirectory() ? "directory" : "file"
  } catch {
    throw new Error(`워크스페이스 경로가 없다: ${absolute}`)
  }
  if (kind !== "directory") throw new Error(`워크스페이스는 디렉터리여야 한다: ${absolute}`)
  const type = options.type?.trim() || "local"
  const id = workspaceID(projectID, absolute, type)
  const now = Date.now()
  const branch = options.branch === undefined ? git(["rev-parse", "--abbrev-ref", "HEAD"], absolute) : options.branch
  const name = options.name?.trim() || basename(absolute) || absolute
  const db = openDb()
  try {
    db.query(
      "INSERT INTO workspace (id, project_id, type, name, branch, directory, time_created, time_used) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, branch = excluded.branch, directory = excluded.directory, time_used = excluded.time_used",
    ).run(id, projectID, type, name, branch, absolute, now, now)
    const row = db
      .query(
        "SELECT id, project_id, type, name, branch, directory, time_created, time_used FROM workspace WHERE id = ?",
      )
      .get(id) as WorkspaceRow
    return fromWorkspaceRow(row)
  } finally {
    db.close()
  }
}

export function listWorkspaces(projectID?: string): WorkspaceRecord[] {
  const db = openDb()
  try {
    const rows = (
      projectID === undefined
        ? db
            .query(
              "SELECT id, project_id, type, name, branch, directory, time_created, time_used FROM workspace ORDER BY time_used DESC, id",
            )
            .all()
        : db
            .query(
              "SELECT id, project_id, type, name, branch, directory, time_created, time_used FROM workspace WHERE project_id = ? ORDER BY time_used DESC, id",
            )
            .all(projectID)
    ) as WorkspaceRow[]
    return rows.map(fromWorkspaceRow)
  } finally {
    db.close()
  }
}

/** 디렉터리를 포함하는 등록된 워크스페이스 중 가장 깊은 것을 고른다. */
export function workspaceContaining(directory: string, projectID?: string): WorkspaceRecord | null {
  const target = normalizeDirectory(directory)
  let best: WorkspaceRecord | null = null
  let bestDepth = -1
  for (const workspace of listWorkspaces(projectID)) {
    if (!workspace.directory) continue
    const root = normalizeDirectory(workspace.directory)
    if (target !== root && !target.startsWith(root.endsWith(sep) ? root : root + sep)) continue
    const depth = root.length
    if (depth > bestDepth) {
      best = workspace
      bestDepth = depth
    }
  }
  return best
}

export function getWorkspace(id: string): WorkspaceRecord | null {
  const db = openDb()
  try {
    const row = db
      .query(
        "SELECT id, project_id, type, name, branch, directory, time_created, time_used FROM workspace WHERE id = ?",
      )
      .get(id) as WorkspaceRow | null
    return row ? fromWorkspaceRow(row) : null
  } finally {
    db.close()
  }
}

export function removeWorkspace(projectID: string, id: string): boolean {
  const db = openDb()
  try {
    return db.query("DELETE FROM workspace WHERE project_id = ? AND id = ?").run(projectID, id).changes === 1
  } finally {
    db.close()
  }
}

/** 현재 cwd가 포함된 프로젝트를 등록하고, 있으면 그 디렉터리를 워크스페이스로도 남긴다. */
export function registerCurrent(directory: string): { project: ProjectRecord; workspace: WorkspaceRecord | null } {
  const project = registerProject(directory)
  if (!existsSync(directory)) return { project, workspace: null }
  const resolved = resolveProject(directory)
  const workspace = resolved.directory === resolved.worktree ? null : addWorkspace(project.id, resolved.directory)
  return { project, workspace }
}
