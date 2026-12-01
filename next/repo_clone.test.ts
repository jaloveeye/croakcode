import { afterEach, describe, expect, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { validateReadTarget } from "./fsafe"
import {
  assertPublicHost,
  curlResolvePin,
  parseRemoteRepository,
  repoCachePath,
  repoClone,
  repoLockPath,
  RepoCloneError,
  validateRepoBranch,
  type GitResult,
  type GitRunner,
} from "./repo_clone"

const dirs: string[] = []
const originalXdg = process.env.XDG_DATA_HOME

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  if (originalXdg === undefined) delete process.env.XDG_DATA_HOME
  else process.env.XDG_DATA_HOME = originalXdg
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "croak-repo-"))
  dirs.push(dir)
  return dir
}

function ok(stdout = ""): GitResult {
  return { code: 0, stdout, stderr: "" }
}

function fakeGit(options: { remote: string; branch?: string; remoteHead?: string; failClone?: boolean }) {
  const calls: { args: string[]; cwd: string }[] = []
  let branch = options.branch ?? "main"
  const run: GitRunner = async (args, cwd) => {
    calls.push({ args, cwd })
    if (args[0] === "clone") {
      if (options.failClone) return { code: 128, stdout: "", stderr: "fatal: repository not found" }
      const dest = args[args.length - 1]
      mkdirSync(join(dest, ".git"), { recursive: true })
      return ok()
    }
    if (args[0] === "config") return ok(`${options.remote}\n`)
    if (args[0] === "rev-parse") return ok("abcdef1234567890\n")
    if (args[0] === "symbolic-ref" && args[1] === "--quiet") return ok(`${branch}\n`)
    if (args[0] === "symbolic-ref" && args[1] === "refs/remotes/origin/HEAD") {
      return ok(`${options.remoteHead ?? "refs/remotes/origin/main"}\n`)
    }
    if (args[0] === "symbolic-ref") return ok("refs/remotes/origin/main\n")
    if (args[0] === "checkout") {
      branch = args[2]
      return ok()
    }
    return ok()
  }
  return { run, calls }
}

describe("repo_clone", () => {
  test("GitHub 축약과 원격 URL, host/path를 파싱한다", () => {
    expect(parseRemoteRepository("owner/repo")).toMatchObject({
      host: "github.com",
      path: "owner/repo",
      remote: "https://github.com/owner/repo.git",
      label: "owner/repo",
    })
    expect(parseRemoteRepository("github:owner/repo.git")).toMatchObject({
      host: "github.com",
      segments: ["owner", "repo"],
    })
    expect(parseRemoteRepository("https://gitlab.com/group/proj.git")).toMatchObject({
      host: "gitlab.com",
      path: "group/proj",
      remote: "https://gitlab.com/group/proj.git",
    })
    expect(parseRemoteRepository("git@github.com:owner/repo.git")).toMatchObject({
      host: "github.com",
      remote: "git@github.com:owner/repo.git",
    })
    expect(parseRemoteRepository("gitlab.com/group/proj")).toMatchObject({
      host: "gitlab.com",
      remote: "https://gitlab.com/group/proj.git",
    })
  })

  test("로컬 경로, file://, IP/localhost, 자격 증명, 잘못된 branch를 거부한다", () => {
    for (const value of ["", "/tmp/repo", "./repo", "~/repo", "file:///tmp/repo", "https://user:pass@example.com/a/b", "ssh://user:pass@example.com/a/b", "git://user:pass@example.com/a/b", "https://127.0.0.1/a/b", "https://localhost/a/b", "https://a..b/c/d"]) {
      expect(() => parseRemoteRepository(value)).toThrow(RepoCloneError)
    }
    expect(() => parseRemoteRepository("https://example.com/a/../b")).toThrow(RepoCloneError)
    expect(() => validateRepoBranch("-x")).toThrow(RepoCloneError)
    expect(() => validateRepoBranch("a..b")).toThrow(RepoCloneError)
    expect(validateRepoBranch("release/1.0")).toBe("release/1.0")
  })

  test("host:port 캐시 경로와 프로토콜이 다른 같은 저장소를 재사용한다", async () => {
    const cacheDir = tempDir()
    const portReference = parseRemoteRepository("https://gitlab.com:8443/group/proj.git")
    expect(portReference.host).toBe("gitlab.com:8443")
    expect(repoCachePath(portReference, cacheDir)).toBe(join(cacheDir, "gitlab.com%3A8443", "group", "proj"))
    const pathCollision = parseRemoteRepository("https://gitlab.com/8443/group/proj.git")
    expect(repoCachePath(pathCollision, cacheDir)).not.toBe(repoCachePath(portReference, cacheDir))
    expect(parseRemoteRepository("https://gitlab.com/group/proj.git#main").path).toBe("group/proj")

    const ssh = "git@github.com:owner/repo.git"
    const git = fakeGit({ remote: ssh })
    expect(await repoClone({ repository: ssh }, { cacheDir, run: git.run })).toContain("Status: cloned")
    expect(await repoClone({ repository: "owner/repo" }, { cacheDir, run: git.run })).toContain("Status: cached")
  })

  test("복제, 캐시 재사용, 갱신, 브랜치 전환을 수행한다", async () => {
    const cacheDir = tempDir()
    const reference = parseRemoteRepository("owner/repo")
    const git = fakeGit({ remote: reference.remote })

    const first = await repoClone({ repository: "owner/repo" }, { cacheDir, run: git.run })
    expect(first).toContain("Status: cloned")
    expect(first).toContain(`Local path: ${repoCachePath(reference, cacheDir)}`)
    expect(git.calls.some((c) => c.args[0] === "clone" && c.args.includes(reference.remote))).toBe(true)

    const second = await repoClone({ repository: "owner/repo" }, { cacheDir, run: git.run })
    expect(second).toContain("Status: cached")

    const refreshed = await repoClone({ repository: "owner/repo", refresh: true }, { cacheDir, run: git.run })
    expect(refreshed).toContain("Status: refreshed")
    expect(git.calls.some((c) => c.args.join(" ") === "fetch --all --prune")).toBe(true)
    expect(git.calls.some((c) => c.args[0] === "reset" && c.args[2] === "origin/main")).toBe(true)

    const switched = await repoClone({ repository: "owner/repo", branch: "dev" }, { cacheDir, run: git.run })
    expect(switched).toContain("Status: refreshed")
    expect(switched).toContain("Branch: dev")
    expect(git.calls.some((c) => c.args[0] === "checkout" && c.args[1] === "-B" && c.args[2] === "dev")).toBe(true)
  })

  test("사설로 해석되는 호스트는 복제 전에 거부한다", async () => {
    const cacheDir = tempDir()
    const git = fakeGit({ remote: "https://github.com/owner/repo.git" })
    await expect(
      repoClone(
        { repository: "owner/repo" },
        { cacheDir, run: git.run, resolveHost: async () => ["10.0.0.5"] },
      ),
    ).rejects.toThrow("사설 네트워크")
    expect(git.calls).toHaveLength(0)
  })

  test("확인한 공인 IP를 HTTPS git에 고정하고 SSH/git 프로토콜에는 적용하지 않는다", async () => {
    const privateFlag = process.env.CROAKCODE_ALLOW_PRIVATE_REPO_CLONE
    const unresolvedFlag = process.env.CROAKCODE_ALLOW_UNRESOLVED_REPO_CLONE
    delete process.env.CROAKCODE_ALLOW_PRIVATE_REPO_CLONE
    delete process.env.CROAKCODE_ALLOW_UNRESOLVED_REPO_CLONE
    try {
      const reference = parseRemoteRepository("https://gitlab.com:8443/group/proj.git")
      expect(await assertPublicHost(reference, async () => ["203.0.113.7"])).toEqual(["203.0.113.7"])
      expect(curlResolvePin(reference, ["203.0.113.7", "2001:db8::1"])).toBe(
        "gitlab.com:8443:203.0.113.7,[2001:db8::1]",
      )
      expect(curlResolvePin(parseRemoteRepository("https://gitlab.com/group/proj.git"), ["203.0.113.7"])).toBe(
        "gitlab.com:443:203.0.113.7",
      )
      expect(curlResolvePin(parseRemoteRepository("git@github.com:owner/repo.git"), ["203.0.113.7"])).toBeUndefined()
      expect(curlResolvePin(parseRemoteRepository("git://gitlab.com/group/proj.git"), ["203.0.113.7"])).toBeUndefined()
      await expect(assertPublicHost(reference, async () => [])).rejects.toThrow("호스트를 확인할 수 없다")
    } finally {
      if (privateFlag === undefined) delete process.env.CROAKCODE_ALLOW_PRIVATE_REPO_CLONE
      else process.env.CROAKCODE_ALLOW_PRIVATE_REPO_CLONE = privateFlag
      if (unresolvedFlag === undefined) delete process.env.CROAKCODE_ALLOW_UNRESOLVED_REPO_CLONE
      else process.env.CROAKCODE_ALLOW_UNRESOLVED_REPO_CLONE = unresolvedFlag
    }
  })

  test("DNS 확인 실패는 기본적으로 거부하고 명시적 허용 시에만 진행한다", async () => {
    const original = process.env.CROAKCODE_ALLOW_UNRESOLVED_REPO_CLONE
    delete process.env.CROAKCODE_ALLOW_UNRESOLVED_REPO_CLONE
    try {
      const cacheDir = tempDir()
      const git = fakeGit({ remote: "https://github.com/owner/repo.git" })
      await expect(
        repoClone(
          { repository: "owner/repo" },
          { cacheDir, run: git.run, resolveHost: async () => Promise.reject(new Error("ENOTFOUND")) },
        ),
      ).rejects.toThrow("호스트를 확인할 수 없다")
      expect(git.calls).toHaveLength(0)

      process.env.CROAKCODE_ALLOW_UNRESOLVED_REPO_CLONE = "1"
      expect(
        await repoClone(
          { repository: "owner/repo" },
          { cacheDir, run: git.run, resolveHost: async () => Promise.reject(new Error("ENOTFOUND")) },
        ),
      ).toContain("Status: cloned")
    } finally {
      if (original === undefined) delete process.env.CROAKCODE_ALLOW_UNRESOLVED_REPO_CLONE
      else process.env.CROAKCODE_ALLOW_UNRESOLVED_REPO_CLONE = original
    }
  })

  test("기존 캐시 디렉터리 권한도 0700으로 낮춘다", async () => {
    if (process.platform === "win32") return
    const cacheDir = tempDir()
    chmodSync(cacheDir, 0o755)
    const reference = parseRemoteRepository("owner/repo")
    const ownerDir = join(cacheDir, reference.host, reference.segments[0])
    mkdirSync(ownerDir, { recursive: true })
    chmodSync(ownerDir, 0o755)
    const git = fakeGit({ remote: reference.remote })
    await repoClone({ repository: "owner/repo" }, { cacheDir, run: git.run })
    const localPath = repoCachePath(reference, cacheDir)
    for (const dir of [cacheDir, join(cacheDir, reference.host), ownerDir, localPath]) {
      expect(statSync(dir).mode & 0o777).toBe(0o700)
    }
  })

  test("오래된 캐시 잠금은 제거하고 진행한다", async () => {
    const cacheDir = tempDir()
    const lockRoot = tempDir()
    const reference = parseRemoteRepository("owner/repo")
    const lockDir = repoLockPath(repoCachePath(reference, cacheDir), lockRoot)
    mkdirSync(lockDir, { recursive: true })
    utimesSync(lockDir, new Date(0), new Date(0))
    const git = fakeGit({ remote: reference.remote })
    expect(
      await repoClone({ repository: "owner/repo" }, { cacheDir, lock: { dir: lockRoot }, run: git.run }),
    ).toContain("Status: cloned")
    expect(existsSync(lockDir)).toBe(false)
  })

  test("오래된 breaker가 남아 있어도 잠금을 회수한다", async () => {
    const cacheDir = tempDir()
    const lockRoot = tempDir()
    const reference = parseRemoteRepository("owner/repo")
    const lockDir = repoLockPath(repoCachePath(reference, cacheDir), lockRoot)
    const breaker = `${lockDir}.breaker`
    mkdirSync(lockDir, { recursive: true })
    mkdirSync(breaker)
    utimesSync(lockDir, new Date(0), new Date(0))
    utimesSync(breaker, new Date(0), new Date(0))
    const git = fakeGit({ remote: reference.remote })
    expect(
      await repoClone(
        { repository: "owner/repo" },
        { cacheDir, lock: { dir: lockRoot, baseDelayMs: 5 }, run: git.run },
      ),
    ).toContain("Status: cloned")
    expect(existsSync(breaker)).toBe(false)
  })

  test("잠금은 저장소 캐시 밖에 두고 meta.json과 heartbeat를 만든 뒤 해제한다", async () => {
    const cacheDir = tempDir()
    const reference = parseRemoteRepository("owner/repo")
    const localPath = repoCachePath(reference, cacheDir)
    const lockDir = repoLockPath(localPath, join(cacheDir, ".locks"))
    const git = fakeGit({ remote: reference.remote })
    let meta: { token?: unknown; pid?: unknown; hostname?: unknown } | undefined
    let heartbeat = false
    const run: GitRunner = async (args, cwd) => {
      if (args[0] === "clone") {
        heartbeat = existsSync(join(lockDir, "heartbeat"))
        try {
          meta = JSON.parse(readFileSync(join(lockDir, "meta.json"), "utf8"))
        } catch {
          meta = undefined
        }
      }
      return git.run(args, cwd)
    }
    await repoClone({ repository: "owner/repo" }, { cacheDir, run })
    expect(lockDir.startsWith(localPath)).toBe(false)
    expect(heartbeat).toBe(true)
    expect(typeof meta?.token).toBe("string")
    expect(meta?.pid).toBe(process.pid)
    expect(typeof meta?.hostname).toBe("string")
    expect(existsSync(lockDir)).toBe(false)
  })

  test("활성 잠금이 있으면 기다리다가 timeout으로 실패하고 git을 실행하지 않는다", async () => {
    const cacheDir = tempDir()
    const reference = parseRemoteRepository("owner/repo")
    const lockRoot = join(cacheDir, ".locks")
    const lockDir = repoLockPath(repoCachePath(reference, cacheDir), lockRoot)
    mkdirSync(lockDir, { recursive: true })
    writeFileSync(join(lockDir, "heartbeat"), "")
    const git = fakeGit({ remote: reference.remote })
    await expect(
      repoClone(
        { repository: "owner/repo" },
        { cacheDir, run: git.run, lock: { dir: lockRoot, timeoutMs: 60, baseDelayMs: 5, maxDelayMs: 10 } },
      ),
    ).rejects.toThrow("갱신 중")
    expect(git.calls).toHaveLength(0)
  })

  test("갱신은 로컬 브랜치보다 origin/HEAD를 먼저 따른다", async () => {
    const cacheDir = tempDir()
    const reference = parseRemoteRepository("owner/repo")
    const git = fakeGit({
      remote: reference.remote,
      branch: "feature",
      remoteHead: "refs/remotes/origin/main",
    })
    expect(await repoClone({ repository: "owner/repo" }, { cacheDir, run: git.run })).toContain("Status: cloned")
    expect(await repoClone({ repository: "owner/repo", refresh: true }, { cacheDir, run: git.run })).toContain(
      "Status: refreshed",
    )
    expect(git.calls.some((call) => call.args.join(" ") === "reset --hard origin/main")).toBe(true)
    expect(git.calls.some((call) => call.args.join(" ") === "reset --hard origin/feature")).toBe(false)
  })

  test("커스텀 GitHub 베이스도 캐시를 재사용한다", async () => {
    const original = process.env.CROAKCODE_REPO_CLONE_GITHUB_BASE_URL
    process.env.CROAKCODE_REPO_CLONE_GITHUB_BASE_URL = "https://mirror.example.com/"
    try {
      const cacheDir = tempDir()
      const git = fakeGit({ remote: "https://mirror.example.com/owner/repo.git" })
      expect(await repoClone({ repository: "owner/repo" }, { cacheDir, run: git.run })).toContain("Status: cloned")
      expect(await repoClone({ repository: "owner/repo" }, { cacheDir, run: git.run })).toContain("Status: cached")
    } finally {
      if (original === undefined) delete process.env.CROAKCODE_REPO_CLONE_GITHUB_BASE_URL
      else process.env.CROAKCODE_REPO_CLONE_GITHUB_BASE_URL = original
    }
  })

  test("clone 실패는 git 출력과 함께 오류가 된다", async () => {
    const cacheDir = tempDir()
    const git = fakeGit({ remote: "https://github.com/owner/repo.git", failClone: true })
    await expect(repoClone({ repository: "owner/repo" }, { cacheDir, run: git.run })).rejects.toThrow(
      "clone 실패: fatal: repository not found",
    )
  })

  test("관리 캐시의 절대 경로만 읽기 허용한다", () => {
    const xdg = tempDir()
    process.env.XDG_DATA_HOME = xdg
    const cache = join(xdg, "croakcode-next", "repos", "github.com", "owner", "repo")
    mkdirSync(cache, { recursive: true })
    writeFileSync(join(cache, "README.md"), "hello")
    writeFileSync(join(cache, ".env"), "SECRET=1")
    expect(validateReadTarget(tempDir(), join(cache, "README.md"))).toBe(join(cache, "README.md"))
    expect(() => validateReadTarget(tempDir(), join(cache, ".env"))).toThrow("비밀 경로")
    writeFileSync(join(xdg, "outside.txt"), "outside")
    expect(() => validateReadTarget(tempDir(), join(xdg, "outside.txt"))).toThrow("캐시 밖")
  })
})
