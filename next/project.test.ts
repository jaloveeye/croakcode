import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  addWorkspace,
  getProject,
  getWorkspace,
  listProjects,
  listWorkspaces,
  projectContains,
  registerCurrent,
  registerProject,
  removeWorkspace,
  resolveProject,
  workspaceContaining,
} from "./project"

let root = ""
let prev: string | undefined

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "croak-project-"))
  prev = process.env.XDG_DATA_HOME
  process.env.XDG_DATA_HOME = join(root, "data")
})

afterEach(() => {
  if (prev === undefined) delete process.env.XDG_DATA_HOME
  else process.env.XDG_DATA_HOME = prev
  rmSync(root, { recursive: true, force: true })
})

function git(cwd: string, args: string[]): void {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" })
  expect(result.status, result.stderr).toBe(0)
}

describe("project registry", () => {
  test("git 저장소는 worktree와 remote 로 같은 프로젝트를 식별한다", () => {
    const repo = join(root, "repo")
    const nested = join(repo, "src", "nested")
    mkdirSync(nested, { recursive: true })
    git(repo, ["init", "--quiet"])
    git(repo, ["remote", "add", "origin", "https://github.com/example/croakcode.git"])

    const first = registerProject(nested)
    expect(first.worktree).toBe(repo)
    expect(first.vcs).toBe("git")
    expect(first.remote).toBe("github.com/example/croakcode")
    expect(first.id.startsWith("prj_")).toBe(true)

    const second = registerProject(repo)
    expect(second.id).toBe(first.id)
    expect(resolveProject(nested).id).toBe(first.id)
    expect(listProjects()).toHaveLength(1)
    expect(getProject(first.id)?.worktree).toBe(repo)
  })

  test("git 이 아닌 디렉터리도 안정적인 프로젝트 id 로 등록한다", () => {
    const dir = join(root, "plain")
    mkdirSync(dir, { recursive: true })
    const first = registerProject(dir)
    const second = registerProject(dir)
    expect(second.id).toBe(first.id)
    expect(first.vcs).toBeNull()
    expect(first.worktree).toBe(dir)
    expect(listProjects()).toHaveLength(1)
  })

  test("워크스페이스는 프로젝트 안의 추가 디렉터리로 저장·삭제한다", () => {
    const project = registerProject(root)
    const extra = join(root, "extra-worktree")
    mkdirSync(extra, { recursive: true })

    const workspace = addWorkspace(project.id, extra, { name: "extra" })
    expect(workspace.projectID).toBe(project.id)
    expect(workspace.directory).toBe(extra)
    expect(workspace.name).toBe("extra")
    expect(getWorkspace(workspace.id)?.directory).toBe(extra)
    expect(workspaceContaining(join(extra, "nested", "file.txt"), project.id)?.id).toBe(workspace.id)
    expect(workspaceContaining(root, project.id)).toBeNull()
    expect(listWorkspaces(project.id).map((item) => item.id)).toEqual([workspace.id])
    expect(getProject(project.id)?.sandboxes).toEqual([extra])
    expect(projectContains(project, join(extra, "file.txt"))).toBe(true)
    expect(projectContains(project, join(root, "..", "outside"))).toBe(false)

    expect(removeWorkspace(project.id, workspace.id)).toBe(true)
    expect(listWorkspaces(project.id)).toEqual([])
    expect(removeWorkspace(project.id, workspace.id)).toBe(false)
  })

  test("하위 디렉터리에서 시작하면 프로젝트와 워크스페이스를 함께 남긴다", () => {
    git(root, ["init", "--quiet"])
    const sub = join(root, "packages", "app")
    mkdirSync(sub, { recursive: true })
    const { project, workspace } = registerCurrent(sub)
    expect(project.worktree).toBe(root)
    expect(workspace?.directory).toBe(sub)
    expect(listProjects().map((item) => item.id)).toEqual([project.id])
    expect(listWorkspaces(project.id).map((item) => item.directory)).toEqual([sub])
  })
})
