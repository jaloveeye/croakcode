import { createHash } from "node:crypto"
import { chmodSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { copyFile, cp, mkdtemp, open, readFile, rename, rm, stat } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { basename, dirname, isAbsolute, join, resolve } from "node:path"
import { caFile, configDir, requireAuthUrl } from "./auth"
import { VERSION } from "./version"

export const CHECK_INTERVAL_MS = 60 * 60 * 1000
const LOCK_TIMEOUT_MS = 1_000
const LOCK_STALE_MS = 60_000
const ARCHIVE_NAME = /^croakcode-(\d+\.\d+\.\d+)-(linux-x64|linux-arm64|darwin-x64|darwin-arm64|windows-x64)\.(tar\.gz|zip)$/

export type ManifestEntry = { file: string; sha256: string; size: number }
export type Manifest = { product: "croakcode"; latest: string; minimum: string; files: Record<string, ManifestEntry> }
export type UpdateStatus = { kind: "current" | "optional" | "required"; manifest: Manifest }
type Cache = { gate: string; checkedAt: number; manifest: Manifest }
export type Download = (url: string, timeout: number) => Promise<Response>

export type CheckOptions = {
  force?: boolean
  now?: number
  version?: string
  gate?: string
  cachePath?: string
  cacheInterval?: number
  download?: Download
  ca?: string
}

export type InstallOptions = {
  installed?: string
  configPath?: string
  execPath?: string
  home?: string
  download?: Download
  ca?: string
  gate?: string
  platform?: NodeJS.Platform
  arch?: string
}

function parseVersion(value: string): [number, number, number, string[]] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(value)
  if (!match) return null
  return [Number(match[1]), Number(match[2]), Number(match[3]), match[4] ? match[4].split(".") : []]
}

/** semver 의존성 없이 x.y.z(-prerelease)를 비교한다. */
export function compareVersions(left: string, right: string): number {
  const a = parseVersion(left)
  const b = parseVersion(right)
  if (!a || !b) throw new Error("invalid version")
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return (a[i] as number) < (b[i] as number) ? -1 : 1
  }
  if (a[3].length === 0 || b[3].length === 0) {
    if (a[3].length === b[3].length) return 0
    return a[3].length === 0 ? 1 : -1
  }
  for (let i = 0; i < Math.max(a[3].length, b[3].length); i++) {
    const x = a[3][i]
    const y = b[3][i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (x === y) continue
    const nx = /^\d+$/.test(x)
    const ny = /^\d+$/.test(y)
    if (nx && ny) return Number(x) < Number(y) ? -1 : 1
    if (nx !== ny) return nx ? -1 : 1
    return x < y ? -1 : 1
  }
  return 0
}

export function classify(manifest: Manifest, version: string): UpdateStatus {
  if (!parseVersion(version)) throw new Error("invalid installed version")
  const kind = compareVersions(version, manifest.minimum) < 0 ? "required" : compareVersions(version, manifest.latest) < 0 ? "optional" : "current"
  return { kind, manifest }
}

export function parseManifest(value: unknown): Manifest {
  if (!value || typeof value !== "object") throw new Error("invalid update manifest")
  const m = value as Record<string, unknown>
  if (
    m.product !== "croakcode" ||
    typeof m.latest !== "string" ||
    typeof m.minimum !== "string" ||
    !parseVersion(m.latest) ||
    !parseVersion(m.minimum) ||
    compareVersions(m.minimum, m.latest) > 0 ||
    !m.files ||
    typeof m.files !== "object" ||
    Array.isArray(m.files)
  ) {
    throw new Error("invalid update manifest")
  }
  return m as Manifest
}

export function target(platform: NodeJS.Platform = process.platform, arch: string = process.arch): string {
  const os = platform === "win32" ? "windows" : platform === "linux" ? "linux" : platform === "darwin" ? "darwin" : ""
  if (!os || !["x64", "arm64"].includes(arch) || (os === "windows" && arch !== "x64")) throw new Error("unsupported platform")
  return `${os}-${arch}`
}

export function entryFor(manifest: Manifest, platform: NodeJS.Platform = process.platform, arch: string = process.arch): ManifestEntry {
  const id = target(platform, arch)
  const entry = manifest.files[id]
  const match = typeof entry?.file === "string" ? ARCHIVE_NAME.exec(entry.file) : null
  if (
    !match ||
    match[1] !== manifest.latest ||
    match[2] !== id ||
    match[3] !== (id === "windows-x64" ? "zip" : "tar.gz") ||
    !/^[a-f0-9]{64}$/.test(entry.sha256) ||
    !Number.isSafeInteger(entry.size) ||
    entry.size <= 0 ||
    entry.size > 1024 ** 3
  ) {
    throw new Error("invalid archive in manifest")
  }
  return entry
}

function gateUrl(value: string | undefined): string {
  const gate = (value ?? requireAuthUrl()).trim().replace(/\/+$/, "")
  if (!/^https:\/\/[A-Za-z0-9.-]+(?::[0-9]{1,5})?$/.test(gate)) throw new Error("invalid gate URL")
  return gate
}

function cacheFile(): string {
  return join(configDir(), "update-cache.json")
}

async function systemDownload(url: string, timeout: number, ca?: string): Promise<Response> {
  let certificate = ca
  if (certificate === undefined) {
    try {
      certificate = await readFile(caFile(), "utf8")
    } catch {
      certificate = undefined
    }
  }
  const response = await fetch(url, {
    tls: certificate ? { ca: certificate } : undefined,
    signal: AbortSignal.timeout(timeout),
    redirect: "error",
  } as RequestInit)
  if (!response.ok) throw new Error(`download failed: HTTP ${response.status}`)
  return response
}

export async function check(options: CheckOptions = {}): Promise<UpdateStatus> {
  const gate = gateUrl(options.gate)
  const now = options.now ?? Date.now()
  const version = options.version ?? VERSION
  const path = options.cachePath ?? cacheFile()
  let cache: Cache | undefined
  try {
    const data = JSON.parse(await readFile(path, "utf8")) as Cache
    if (data.gate === gate && typeof data.checkedAt === "number" && data.checkedAt <= now && data.checkedAt > 0) {
      cache = { ...data, manifest: parseManifest(data.manifest) }
    }
  } catch {}
  const interval = options.cacheInterval ?? CHECK_INTERVAL_MS
  if (!options.force && cache && now - cache.checkedAt < interval) return classify(cache.manifest, version)
  const download = options.download ?? ((url, timeout) => systemDownload(url, timeout, options.ca))
  try {
    const response = await download(`${gate}/download/manifest.json`, 15_000)
    const manifest = parseManifest(await response.json())
    const status = classify(manifest, version)
    try {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
      const tmp = `${path}.${process.pid}.tmp`
      writeFileSync(tmp, JSON.stringify({ gate, checkedAt: now, manifest }), { mode: 0o600 })
      renameSync(tmp, path)
    } catch {}
    return status
  } catch (error) {
    if (cache && !options.force) return classify(cache.manifest, version)
    throw error
  }
}

function installedPath(home: string): string {
  return join(home, ".local", "share", "croakcode", process.platform === "win32" ? "croakcode.exe" : "croakcode")
}

function defaultConfig(home: string): string {
  return join(home, ".croakcode")
}

async function command(args: string[]): Promise<string> {
  const proc = Bun.spawn(args, { stdout: "pipe", stderr: "pipe" })
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  if (code !== 0) throw new Error(`archive command failed: ${err.slice(0, 300)}`)
  return out
}

async function acquireLock(path: string): Promise<() => void> {
  const deadline = Date.now() + LOCK_TIMEOUT_MS
  while (true) {
    try {
      writeFileSync(path, `${process.pid}\n`, { flag: "wx", mode: 0o600 })
      return () => rmSync(path, { force: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
      try {
        if (Date.now() - statSync(path).mtimeMs > LOCK_STALE_MS) rmSync(path, { force: true })
      } catch {}
      if (Date.now() >= deadline) throw new Error(`업데이트 잠금 시간 초과: ${path}`)
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
}

function safeArchiveName(name: string, executable: string): boolean {
  if (name.includes("\\") || isAbsolute(name)) return false
  if (name === executable) return true
  if (!name.startsWith("config/")) return false
  return name.split("/").every((part) => part !== "." && part !== "..")
}

export async function install(manifest: Manifest, options: InstallOptions = {}): Promise<{ restartRequired: boolean; installed: string }> {
  const home = options.home ?? homedir()
  const platform = options.platform ?? process.platform
  const installed = resolve(options.installed ?? installedPath(home))
  const exec = resolve(options.execPath ?? process.execPath)
  if (installed.toLowerCase() !== exec.toLowerCase()) {
    throw new Error("release installer로 설치한 croakcode에서만 업데이트할 수 있습니다")
  }
  const entry = entryFor(manifest, platform, options.arch)
  if (platform === "win32") throw new Error("Windows zip 업데이트는 아직 지원하지 않는다")
  const config = resolve(options.configPath ?? defaultConfig(home))
  mkdirSync(dirname(installed), { recursive: true })
  const lock = await acquireLock(join(dirname(installed), ".update.lock"))
  const temp = await mkdtemp(join(tmpdir(), "croak-update-"))
  const archive = join(temp, entry.file)
  const nextBinary = `${installed}.update-new-${process.pid}`
  const nextConfig = `${config}.update-new-${process.pid}`
  const backup = `${config}.update-backup-${Date.now()}-${process.pid}`
  let saved = false
  let copied = false
  try {
    const download = options.download ?? ((url, timeout) => systemDownload(url, timeout, options.ca))
    const response = await download(`${gateUrl(options.gate)}/download/${entry.file}`, 10 * 60_000)
    if (!response.body) throw new Error("empty archive response")
    const file = await open(archive, "wx", 0o600)
    const digest = createHash("sha256")
    let size = 0
    const reader = response.body.getReader()
    try {
      while (true) {
        const { done, value: chunk } = await reader.read()
        if (done) break
        size += chunk.length
        if (size > entry.size) throw new Error("archive exceeds declared size")
        digest.update(chunk)
        await file.write(chunk)
      }
    } finally {
      reader.releaseLock()
      await file.close()
    }
    if (size !== entry.size || digest.digest("hex") !== entry.sha256) throw new Error("archive checksum mismatch")
    const names = (await command(["tar", "-tf", archive])).split(/\r?\n/).filter(Boolean)
    const listing = (await command(["tar", "-tvf", archive])).split(/\r?\n/).filter(Boolean)
    const executable = platform === "win32" ? "bin/croakcode.exe" : "bin/croakcode"
    if (!names.includes(executable) || names.some((name) => !safeArchiveName(name, executable)) || listing.some((line) => !line.startsWith("-"))) {
      throw new Error("unsafe archive contents")
    }
    const extracted = join(temp, "extracted")
    mkdirSync(extracted)
    await command(["tar", "-xf", archive, "-C", extracted])
    const source = join(extracted, "bin", basename(executable))
    if (!(await stat(source)).isFile() || !(await stat(join(extracted, "config"))).isDirectory()) throw new Error("missing release files")
    await copyFile(source, nextBinary)
    if (platform !== "win32") chmodSync(nextBinary, 0o755)
    await cp(join(extracted, "config"), nextConfig, { recursive: true, errorOnExist: true, force: false })
    try {
      await rename(config, backup)
      saved = true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    }
    await rename(nextConfig, config)
    copied = true
    await rename(nextBinary, installed)
    return { restartRequired: false, installed }
  } catch (error) {
    if (copied) await rm(config, { recursive: true, force: true })
    if (saved) await rename(backup, config)
    throw error
  } finally {
    await rm(nextBinary, { force: true })
    await rm(nextConfig, { recursive: true, force: true })
    await rm(temp, { recursive: true, force: true })
    lock()
  }
}
