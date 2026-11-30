/**
 * 원격 git 저장소를 관리 캐시에 복제/갱신하는 `repo_clone` 도구.
 *
 * - 원격 URL, host/path, GitHub owner/repo 축약을 받는다. 로컬 경로와 file:// 는 거부한다.
 * - 캐시 경로는 dataDir()/repos/<host>/<owner>/<repo> 이며 cwd 밖이다.
 * - 읽기 도구는 이 캐시의 절대 경로만 추가로 읽을 수 있다(fsafe).
 * - 셸을 거치지 않고 git 인자를 배열로 넘기며, 프롬프트/시스템 설정을 막는다.
 */
import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { lookup } from "node:dns/promises"
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { isIP } from "node:net"
import { dirname, isAbsolute, join, relative, sep } from "node:path"
import { privateHost } from "./webfetch"
import { ensurePrivateDir, repoCacheDir } from "./paths"

const TIMEOUT_MS = 120_000
const MAX_GIT_OUTPUT = 1024 * 1024

export type RepoReference = {
  host: string
  segments: string[]
  path: string
  remote: string
  label: string
}

export type RepoCloneArgs = {
  repository: string
  refresh?: boolean
  branch?: string
}

export type RepoCloneResult = {
  repository: string
  host: string
  remote: string
  localPath: string
  status: "cached" | "cloned" | "refreshed"
  head?: string
  branch?: string
}

export type GitResult = { code: number; stdout: string; stderr: string }
export type GitRunner = (args: string[], cwd: string, timeoutMs: number) => Promise<GitResult>

export class RepoCloneError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

function fail(code: string, message: string): never {
  throw new RepoCloneError(code, message)
}

function splitHostPort(host: string): { name: string } | undefined {
  if (!host || host.startsWith("-") || /[\s/\\]/.test(host)) return undefined
  let name = host
  let port: string | undefined
  if (host.startsWith("[")) {
    const end = host.indexOf("]")
    if (end < 0) return undefined
    name = host.slice(1, end)
    const rest = host.slice(end + 1)
    if (rest) {
      if (!rest.startsWith(":")) return undefined
      port = rest.slice(1)
    }
  } else {
    const colon = host.lastIndexOf(":")
    if (colon >= 0) {
      if (host.indexOf(":") !== colon) return undefined
      name = host.slice(0, colon)
      port = host.slice(colon + 1)
    }
  }
  if (!name) return undefined
  if (port !== undefined && (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535)) return undefined
  return { name: name.replace(/\.$/, "").toLowerCase() }
}

function safeHost(host: string): boolean {
  const parsed = splitHostPort(host)
  if (!parsed) return false
  const bare = parsed.name
  if (!bare || bare === "." || bare === ".." || bare.includes("..")) return false
  if (bare === "localhost" || bare.endsWith(".localhost") || bare.endsWith(".local")) return false
  if (isIP(bare)) return false
  return true
}

function safeSegment(segment: string): boolean {
  if (!segment || segment === "." || segment === "..") return false
  if (segment.startsWith("-")) return false
  return !/[\s/\\:\0]/.test(segment)
}

function trimGitSuffix(value: string): string {
  return value.replace(/\.git$/, "")
}

function normalizeInput(input: string): string {
  return input.trim().replace(/^git\+/, "").replace(/#.*$/, "").replace(/\/+$/, "")
}

function githubRemote(path: string): string {
  const base = process.env.CROAKCODE_REPO_CLONE_GITHUB_BASE_URL
  if (!base) return `https://github.com/${path}.git`
  return new URL(`${path}.git`, base.endsWith("/") ? base : `${base}/`).href
}

function build(host: string, segments: string[], remote: string): RepoReference {
  const cleanHost = host.toLowerCase()
  const cleanSegments = segments.map(trimGitSuffix).filter(Boolean)
  if (!safeHost(cleanHost) || cleanSegments.length === 0 || cleanSegments.some((s) => !safeSegment(s))) {
    fail("repository_invalid", "저장소 참조가 올바르지 않다")
  }
  const path = cleanSegments.join("/")
  return {
    host: cleanHost,
    segments: cleanSegments,
    path,
    remote,
    label: cleanHost === "github.com" && cleanSegments.length === 2 ? path : `${cleanHost}/${path}`,
  }
}

/** git URL, host/path, GitHub owner/repo 축약을 원격 참조로 바꾼다. */
export function parseRemoteRepository(input: string): RepoReference {
  const cleaned = normalizeInput(input ?? "")
  if (!cleaned) fail("repository_invalid", "repository가 비어 있다")
  if (cleaned.length > 512) fail("repository_invalid", "repository가 너무 길다")
  if (cleaned.includes("\0") || /[\s\\]/.test(cleaned)) fail("repository_invalid", "repository에 허용되지 않는 문자가 있다")
  if (/(^|\/)\.\.?(\/|$)/.test(cleaned)) fail("repository_invalid", "상위 경로 표기는 허용되지 않는다")
  if (cleaned.startsWith("/") || cleaned.startsWith("~") || cleaned.startsWith(".")) {
    fail("repository_invalid", "로컬 경로 저장소는 지원하지 않는다")
  }
  if (/^file:/i.test(cleaned)) fail("repository_invalid", "file:// 저장소는 지원하지 않는다")

  const githubShorthand = cleaned.match(/^github:([^/\s]+)\/([^/\s]+)$/)
  if (githubShorthand) {
    return build(
      "github.com",
      [githubShorthand[1], githubShorthand[2]],
      githubRemote(`${githubShorthand[1]}/${githubShorthand[2]}`),
    )
  }

  if (!cleaned.includes("://")) {
    const scp = cleaned.match(/^(?:([^@/\s]+)@)?([^:/\s]+):(.+)$/)
    if (scp) {
      const host = scp[2]
      if (!safeHost(host)) fail("repository_invalid", "저장소 호스트가 올바르지 않다")
      const segments = scp[3].split("/").map(trimGitSuffix).filter(Boolean)
      return build(host, segments, cleaned)
    }
    const direct = cleaned.split("/").map(trimGitSuffix)
    if (direct.length >= 2 && (direct[0].includes(".") || direct[0].includes(":") || direct[0] === "localhost")) {
      return build(direct[0], direct.slice(1), `https://${direct[0]}/${direct.slice(1).join("/")}.git`)
    }
    if (direct.length === 2) return build("github.com", direct, githubRemote(direct.join("/")))
    fail("repository_invalid", "저장소는 git URL, host/path, owner/repo 중 하나여야 한다")
  }

  let url: URL
  try {
    url = new URL(cleaned)
  } catch {
    fail("repository_invalid", "저장소 URL이 올바르지 않다")
  }
  const protocol = url.protocol.replace(/:$/, "")
  if (protocol !== "https" && protocol !== "ssh" && protocol !== "git") {
    fail("repository_invalid", "https, ssh, git URL만 지원한다")
  }
  if (protocol === "https" || protocol === "git") {
    if (url.username || url.password) fail("repository_invalid", "URL에 자격 증명을 넣을 수 없다")
  } else if (url.password) {
    fail("repository_invalid", "URL에 비밀번호를 넣을 수 없다")
  }
  if (url.search || url.hash) fail("repository_invalid", "URL에 질의/프래그먼트를 넣을 수 없다")
  const host = url.host
  if (!safeHost(host)) fail("repository_invalid", "저장소 호스트가 올바르지 않다")
  const segments = url.pathname.split("/").map(trimGitSuffix).filter(Boolean)
  if (segments.length === 0) fail("repository_invalid", "저장소 경로가 비어 있다")
  const remote = host.toLowerCase() === "github.com" ? githubRemote(segments.join("/")) : cleaned
  return build(host, segments, remote)
}

export function validateRepoBranch(branch: string): string {
  const value = (branch ?? "").trim()
  if (!value) fail("branch_invalid", "branch가 비어 있다")
  if (!/^[A-Za-z0-9/_.-]+$/.test(value) || value.startsWith("-") || value.includes("..")) {
    fail("branch_invalid", "branch는 영문/숫자와 / _ . - 만 쓸 수 있고 -로 시작하거나 ..를 포함할 수 없다")
  }
  return value
}

export function repoCachePath(reference: RepoReference, cacheDir = repoCacheDir()): string {
  // host:port 의 콜론은 Windows 경로에서 쓸 수 없고, host/port 를 디렉터리로 나누면 경로 충돌이 난다.
  return join(cacheDir, encodeURIComponent(reference.host), ...reference.segments)
}

function sameRepository(left: RepoReference, right: RepoReference): boolean {
  return left.host === right.host && left.path === right.path
}

function originMatches(origin: string, reference: RepoReference): boolean {
  // GitHub 미러 베이스처럼 참조와 실제 remote 문자열이 같은 경우를 먼저 인정한다.
  if (normalizeInput(origin) === reference.remote) return true
  try {
    return sameRepository(parseRemoteRepository(origin), reference)
  } catch {
    return false
  }
}

async function defaultResolveHost(host: string): Promise<string[]> {
  const addresses = await lookup(host, { all: true })
  return addresses.map((entry) => entry.address)
}

/**
 * 사설/루프백으로 해석되는 호스트를 거부한다.
 *
 * DNS 확인에 실패하면 기본적으로 거부해, 사설 IP로 해석되지만 일시적으로 조회가 안 되는 호스트가
 * 검사를 우회하지 못하게 한다. SSH config 별칭처럼 의도적으로 해석 불가능한 호스트는
 * `CROAKCODE_ALLOW_UNRESOLVED_REPO_CLONE=1`로 허용한다.
 * HTTPS 저장소는 확인한 IP를 git/libcurl에 고정해, 확인 후 다시 조회하는 DNS rebinding을 막는다.
 * SSH/git 프로토콜은 git이 직접 이름을 풀므로 이 고정이 적용되지 않는다.
 */
export async function assertPublicHost(
  reference: RepoReference,
  resolveHost: (host: string) => Promise<string[]> = defaultResolveHost,
): Promise<string[] | undefined> {
  if (process.env.CROAKCODE_ALLOW_PRIVATE_REPO_CLONE === "1") return undefined
  const parsed = splitHostPort(reference.host)
  if (!parsed) return undefined
  let addresses: string[]
  try {
    addresses = await resolveHost(parsed.name)
  } catch {
    addresses = []
  }
  if (addresses.length === 0) {
    if (process.env.CROAKCODE_ALLOW_UNRESOLVED_REPO_CLONE === "1") return undefined
    fail(
      "repository_unresolved",
      "저장소 호스트를 확인할 수 없다. SSH 별칭이면 CROAKCODE_ALLOW_UNRESOLVED_REPO_CLONE=1을 설정한다",
    )
  }
  if (addresses.some((address) => privateHost(address))) {
    fail("repository_private", "사설 네트워크로 해석되는 저장소 호스트는 허용되지 않는다")
  }
  return addresses
}

/** HTTPS 원격의 호스트:포트에 확인한 IP를 고정하는 libcurl 설정을 만든다. */
export function curlResolvePin(reference: RepoReference, addresses: string[]): string | undefined {
  if (addresses.length === 0) return undefined
  let url: URL
  try {
    url = new URL(reference.remote)
  } catch {
    return undefined
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined
  const port = url.port || (url.protocol === "https:" ? "443" : "80")
  const resolved = addresses.map((address) => (isIP(address) === 6 ? `[${address}]` : address)).join(",")
  return `${url.hostname}:${port}:${resolved}`
}

function gitConfigEnv(config: Record<string, string>): NodeJS.ProcessEnv {
  const entries = Object.entries(config)
  if (entries.length === 0) return {}
  const env: NodeJS.ProcessEnv = { GIT_CONFIG_COUNT: String(entries.length) }
  entries.forEach(([key, value], index) => {
    env[`GIT_CONFIG_KEY_${index}`] = key
    env[`GIT_CONFIG_VALUE_${index}`] = value
  })
  return env
}

function pinnedRunGit(reference: RepoReference, addresses: string[]): GitRunner {
  const pin = curlResolvePin(reference, addresses)
  if (!pin) return defaultRunGit
  const config = { "http.curloptResolve": pin, "http.followRedirects": "false" }
  return (args, cwd, timeoutMs) => defaultRunGit(args, cwd, timeoutMs, config)
}

async function defaultRunGit(
  args: string[],
  cwd: string,
  timeoutMs: number,
  config: Record<string, string> = {},
): Promise<GitResult> {
  return await new Promise((resolve) => {
    let child
    try {
      child = spawn("git", args, {
        cwd,
        shell: false,
        env: {
          ...process.env,
          ...gitConfigEnv(config),
          GIT_TERMINAL_PROMPT: "0",
          GIT_CONFIG_NOSYSTEM: "1",
          ...(process.env.GIT_SSH_COMMAND ? {} : { GIT_SSH_COMMAND: "ssh -o BatchMode=yes" }),
        },
        stdio: ["ignore", "pipe", "pipe"],
      })
    } catch {
      resolve({ code: -1, stdout: "", stderr: "git을 실행할 수 없다" })
      return
    }
    let stdout = ""
    let stderr = ""
    let killed = false
    const timer = setTimeout(() => {
      killed = true
      child.kill("SIGKILL")
    }, timeoutMs)
    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < MAX_GIT_OUTPUT) stdout += chunk.toString("utf8")
    })
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < MAX_GIT_OUTPUT) stderr += chunk.toString("utf8")
    })
    child.on("error", (error) => {
      clearTimeout(timer)
      resolve({ code: -1, stdout, stderr: error.message })
    })
    child.on("close", (code) => {
      clearTimeout(timer)
      resolve({
        code: killed ? -1 : (code ?? -1),
        stdout: stdout.slice(0, MAX_GIT_OUTPUT),
        stderr: killed ? "git 명령 시간이 초과됐다" : stderr.slice(0, MAX_GIT_OUTPUT),
      })
    })
  })
}

const LOCK_STALE_MS = 5 * 60_000
const LOCK_WAIT_MS = LOCK_STALE_MS + 60_000
const LOCK_RETRY_MS = 100
const LOCK_HEARTBEAT_MS = 30_000
const locks = new Map<string, Promise<void>>()

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve()
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  const next = previous.then(() => gate)
  locks.set(key, next)
  await previous
  try {
    return await fn()
  } finally {
    release()
    if (locks.get(key) === next) locks.delete(key)
  }
}

/**
 * 같은 캐시 경로를 여러 croakcode 프로세스가 동시에 갱신하지 못하게 디렉터리 잠금을 잡는다.
 * 잠금 디렉터리 생성은 원자적이며, 소유자 토큰으로 자기 잠금만 해제한다.
 */
async function withFileLock<T>(target: string, fn: () => Promise<T>): Promise<T> {
  const lockDir = `${target}.lock`
  const ownerFile = join(lockDir, "owner")
  const token = randomUUID()
  const started = Date.now()
  for (;;) {
    let created = false
    try {
      mkdirSync(lockDir, { mode: 0o700 })
      created = true
      writeFileSync(ownerFile, token, { mode: 0o600, flag: "wx" })
      break
    } catch (error) {
      if (created) {
        rmSync(lockDir, { recursive: true, force: true })
        fail("cache_lock_failed", `캐시 잠금 소유자 파일을 만들 수 없다: ${(error as Error).message}`)
      }
      const code = (error as NodeJS.ErrnoException).code
      if (code !== "EEXIST") fail("cache_lock_failed", `캐시 잠금을 만들 수 없다: ${(error as Error).message}`)
      try {
        const stat = lstatSync(lockDir)
        if (stat.isSymbolicLink() || !stat.isDirectory()) {
          fail("cache_invalid", "캐시 잠금 경로가 올바르지 않다")
        }
        if (Date.now() - stat.mtimeMs > LOCK_STALE_MS) {
          // rename으로 잠금 회수를 원자적으로 선점한다. 여러 프로세스가 동시에 오래된 잠금을
          // 지우다가 새 소유자의 잠금을 지우는 경합을 막는다.
          const stale = `${lockDir}.stale-${token}`
          try {
            renameSync(lockDir, stale)
            rmSync(stale, { recursive: true, force: true })
          } catch (renameError) {
            const renameCode = (renameError as NodeJS.ErrnoException).code
            if (renameCode !== "ENOENT" && renameCode !== "EEXIST") {
              fail("cache_lock_failed", `오래된 캐시 잠금을 회수할 수 없다: ${(renameError as Error).message}`)
            }
          }
          continue
        }
      } catch (statError) {
        if ((statError as NodeJS.ErrnoException).code === "ENOENT") continue
        if (statError instanceof RepoCloneError) throw statError
        fail("cache_lock_failed", `캐시 잠금을 확인할 수 없다: ${(statError as Error).message}`)
      }
      if (Date.now() - started >= LOCK_WAIT_MS) {
        fail("cache_lock_timeout", "다른 프로세스가 캐시를 갱신 중이다. 잠시 후 다시 시도한다")
      }
      await sleep(LOCK_RETRY_MS)
    }
  }
  // 오래 걸리는 clone/fetch 중에도 잠금이 살아 있음을 알려, 다른 프로세스가 활성 잠금을 회수하지 않게 한다.
  const heartbeat = setInterval(() => {
    try {
      const now = new Date()
      utimesSync(lockDir, now, now)
    } catch {
      // 잠금이 이미 회수됐으면 다음 정리에서 확인한다.
    }
  }, LOCK_HEARTBEAT_MS)
  heartbeat.unref()
  try {
    return await fn()
  } finally {
    clearInterval(heartbeat)
    try {
      if (readFileSync(ownerFile, "utf8") === token) rmSync(lockDir, { recursive: true, force: true })
    } catch {
      // 이미 사라졌거나 다른 프로세스가 정리했으면 무시한다.
    }
  }
}

function tail(value: string): string {
  return value.trim().split("\n").slice(-8).join("\n").slice(0, 2000)
}

function gitFailure(action: string, result: GitResult): never {
  fail("git_failed", `${action} 실패: ${tail(result.stderr) || tail(result.stdout) || `exit ${result.code}`}`)
}

async function status(localPath: string, run: GitRunner): Promise<{ head?: string; branch?: string }> {
  const head = await run(["rev-parse", "HEAD"], localPath, TIMEOUT_MS)
  const branch = await run(["symbolic-ref", "--quiet", "--short", "HEAD"], localPath, TIMEOUT_MS)
  return {
    head: head.code === 0 ? head.stdout.trim() : undefined,
    branch: branch.code === 0 ? branch.stdout.trim() : undefined,
  }
}

async function ensureRepository(
  args: RepoCloneArgs,
  reference: RepoReference,
  localPath: string,
  run: GitRunner,
): Promise<RepoCloneResult> {
  const branch = args.branch ? validateRepoBranch(args.branch) : undefined
  const exists = existsSync(localPath)
  if (exists) {
    const stat = lstatSync(localPath)
    if (stat.isSymbolicLink()) fail("cache_invalid", "캐시 경로가 심볼릭 링크다")
    if (!stat.isDirectory()) fail("cache_invalid", "캐시 경로가 디렉터리가 아니다")
  }
  const hasGit = exists && existsSync(join(localPath, ".git"))
  let reuse = false
  if (hasGit) {
    const origin = await run(["config", "--get", "remote.origin.url"], localPath, TIMEOUT_MS)
    reuse = origin.code === 0 && originMatches(origin.stdout.trim(), reference)
  }
  if (exists && !reuse) rmSync(localPath, { recursive: true, force: true })

  let state: RepoCloneResult["status"] = "cached"
  if (!reuse) {
    mkdirSync(dirname(localPath), { recursive: true, mode: 0o700 })
    const tmp = `${localPath}.tmp-${randomUUID()}`
    rmSync(tmp, { recursive: true, force: true })
    try {
      const clone = await run(
        ["clone", "--depth", "100", ...(branch ? ["--branch", branch] : []), "--", reference.remote, tmp],
        dirname(localPath),
        TIMEOUT_MS,
      )
      if (clone.code !== 0) gitFailure("clone", clone)
      if (existsSync(localPath)) rmSync(tmp, { recursive: true, force: true })
      else renameSync(tmp, localPath)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
    state = "cloned"
  } else {
    const current = await status(localPath, run)
    const branchMatches = branch ? current.branch === branch : true
    if (args.refresh === true || !branchMatches) {
      const fetch = await run(["fetch", "--all", "--prune"], localPath, TIMEOUT_MS)
      if (fetch.code !== 0) gitFailure("fetch", fetch)
      if (branch) {
        const checkout = await run(["checkout", "-B", branch, `origin/${branch}`], localPath, TIMEOUT_MS)
        if (checkout.code !== 0) gitFailure("checkout", checkout)
      }
      let target = branch ? `origin/${branch}` : current.branch ? `origin/${current.branch}` : "HEAD"
      if (!branch && !current.branch) {
        const remoteHead = await run(["symbolic-ref", "refs/remotes/origin/HEAD"], localPath, TIMEOUT_MS)
        if (remoteHead.code === 0 && remoteHead.stdout.trim()) {
          target = remoteHead.stdout.trim().replace(/^refs\/remotes\//, "")
        }
      }
      const reset = await run(["reset", "--hard", target], localPath, TIMEOUT_MS)
      if (reset.code !== 0) gitFailure("reset", reset)
      state = "refreshed"
    }
  }

  const final = await status(localPath, run)
  return {
    repository: reference.label,
    host: reference.host,
    remote: reference.remote,
    localPath,
    status: state,
    head: final.head,
    branch: final.branch,
  }
}

function ensureCacheDir(dir: string): void {
  try {
    ensurePrivateDir(dir)
  } catch (error) {
    fail("cache_invalid", `캐시 디렉터리 권한을 제한할 수 없다: ${(error as Error).message}`)
  }
}

/** 캐시 루트부터 저장소 상위 디렉터리까지 모두 0700으로 맞춘다. */
function ensureCacheParents(cacheDir: string, localPath: string): void {
  ensureCacheDir(cacheDir)
  const parent = dirname(localPath)
  const rel = relative(cacheDir, parent)
  if (isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`)) {
    fail("cache_invalid", "캐시 경로가 캐시 루트 밖이다")
  }
  let current = cacheDir
  for (const segment of rel.split(sep).filter(Boolean)) {
    current = join(current, segment)
    ensureCacheDir(current)
  }
}

/** 관리 캐시에 저장소를 준비하고 결과를 모델용 텍스트로 만든다. */
export async function repoClone(
  args: RepoCloneArgs,
  options: { cacheDir?: string; run?: GitRunner; resolveHost?: (host: string) => Promise<string[]> } = {},
): Promise<string> {
  const reference = parseRemoteRepository(args.repository)
  const cacheDir = options.cacheDir ?? repoCacheDir()
  const localPath = repoCachePath(reference, cacheDir)
  ensureCacheParents(cacheDir, localPath)
  // 테스트/내장 runner 주입 시에는 실제 DNS 조회를 하지 않는다.
  let addresses: string[] | undefined
  if (options.run === undefined || options.resolveHost !== undefined) {
    addresses = await assertPublicHost(reference, options.resolveHost)
  }
  const run = options.run ?? (addresses ? pinnedRunGit(reference, addresses) : defaultRunGit)
  const result = await withLock(localPath, () =>
    withFileLock(localPath, () => ensureRepository(args, reference, localPath, run)),
  )
  ensureCacheDir(localPath)
  return [
    `Repository ready: ${result.repository}`,
    `Status: ${result.status}`,
    `Local path: ${result.localPath}`,
    ...(result.branch ? [`Branch: ${result.branch}`] : []),
    ...(result.head ? [`HEAD: ${result.head}`] : []),
    "이 캐시 경로는 read/glob/grep에서 절대 경로로 읽을 수 있다.",
  ].join("\n")
}
