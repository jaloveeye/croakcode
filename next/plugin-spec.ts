import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { chmod, mkdir, readFile, stat, writeFile } from "node:fs/promises"
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { dataDir, ensurePrivateDir } from "./paths"

export type PluginKind = "server" | "tui"
export type PluginSource = "file" | "npm"
export type PluginTarget = { kind: PluginKind; opts?: Record<string, unknown> }
export type PluginPackage = { dir: string; pkg: string; json: Record<string, unknown> }

const INDEX_FILES = ["index.ts", "index.tsx", "index.js", "index.mjs", "index.cjs"]

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function isAbsoluteSpec(value: string): boolean {
  return isAbsolute(value) || /^[A-Za-z]:[\\/]/.test(value)
}

export function isPathPluginSpec(spec: string): boolean {
  return spec.startsWith("file://") || spec.startsWith(".") || isAbsoluteSpec(spec)
}

export function parsePluginSpecifier(spec: string): { pkg: string; version: string } {
  const value = spec.trim()
  if (!value) return { pkg: value, version: "" }
  if (isPathPluginSpec(value)) return { pkg: value, version: "" }
  if (value.startsWith("@")) {
    const slash = value.indexOf("/")
    if (slash < 0) return { pkg: value, version: "" }
    const at = value.indexOf("@", slash)
    if (at < 0) return { pkg: value, version: "latest" }
    return { pkg: value.slice(0, at), version: value.slice(at + 1) }
  }
  const at = value.indexOf("@")
  if (at <= 0) return { pkg: value, version: "latest" }
  const pkg = value.slice(0, at)
  const version = value.slice(at + 1)
  if (version.startsWith("npm:")) {
    const real = version.slice("npm:".length)
    const parsed = parsePluginSpecifier(real)
    if (parsed.pkg !== real) return { pkg: parsed.pkg, version: parsed.version }
    return { pkg: real, version: "latest" }
  }
  return { pkg, version }
}

export async function resolvePathPluginTarget(spec: string, cwd = process.cwd()): Promise<string> {
  const raw = spec.startsWith("file://") ? fileURLToPath(spec) : spec
  const file = isAbsoluteSpec(raw) ? raw : resolve(cwd, raw)
  let info: Awaited<ReturnType<typeof stat>> | undefined
  try {
    info = await stat(file)
  } catch {
    info = undefined
  }
  if (!info?.isDirectory()) {
    if (spec.startsWith("file://")) return spec
    return pathToFileURL(file).href
  }
  if (existsSync(join(file, "package.json"))) return pathToFileURL(file).href
  for (const name of INDEX_FILES) {
    const index = join(file, name)
    if (existsSync(index)) return pathToFileURL(index).href
  }
  throw new Error(`플러그인 디렉터리에 package.json 이나 index 파일이 없다: ${file}`)
}

function sanitize(name: string): string {
  if (process.platform !== "win32") return name
  return Array.from(name, (char) => ("<>:\"|?*".includes(char) || char.charCodeAt(0) < 32 ? "_" : char)).join("")
}

/** 설치된 npm 플러그인의 캐시 디렉터리. 설치하지 않고 위치만 계산한다. */
export function installedPluginDirectory(spec: string): string {
  const pkg = parsePluginSpecifier(spec).pkg
  return join(dataDir(), "packages", sanitize(spec), "node_modules", ...pkg.split("/"))
}

function run(command: string, args: string[], cwd: string): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { cwd, stdio: ["ignore", "ignore", "pipe"], env: process.env })
    let stderr = ""
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    child.on("error", reject)
    child.on("close", (code) => {
      if (code === 0) resolvePromise()
      else reject(new Error(`${command} ${args.join(" ")} 실패 (exit ${code})${stderr.trim() ? `: ${stderr.trim()}` : ""}`))
    })
  })
}

/** npm 스펙을 데이터 디렉터리의 격리된 캐시에 설치하고 패키지 디렉터리를 돌려준다. */
export async function installPluginTarget(spec: string): Promise<string> {
  if (isPathPluginSpec(spec)) return resolvePathPluginTarget(spec)
  const dir = join(dataDir(), "packages", sanitize(spec))
  ensurePrivateDir(dir)
  const manifest = join(dir, "package.json")
  if (!existsSync(manifest)) {
    await writeFile(manifest, JSON.stringify({ private: true }, null, 2) + "\n", { mode: 0o600 })
  }
  const pkg = parsePluginSpecifier(spec).pkg
  const installed = join(dir, "node_modules", ...pkg.split("/"))
  if (!existsSync(installed)) {
    try {
      await run("bun", ["add", "--ignore-scripts", "--exact", spec], dir)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        // bun 이 없을 때만 npm 으로 다시 시도한다.
        if (!/ENOENT|not found/i.test(String(error))) throw error
      }
      await run("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", "--save-exact", spec], dir)
    }
  }
  try {
    await chmod(manifest, 0o600)
  } catch {
    // Windows 등 chmod 미지원 환경은 무시한다.
  }
  if (!existsSync(installed)) throw new Error(`설치한 플러그인 패키지를 찾을 수 없다: ${pkg}`)
  return installed
}

export async function resolvePluginTarget(spec: string): Promise<string> {
  if (isPathPluginSpec(spec)) return resolvePathPluginTarget(spec)
  return installPluginTarget(spec)
}

export async function readPluginPackage(target: string): Promise<PluginPackage> {
  const file = target.startsWith("file://") ? fileURLToPath(target) : target
  let info: Awaited<ReturnType<typeof stat>> | undefined
  try {
    info = await stat(file)
  } catch {
    info = undefined
  }
  const dir = info?.isDirectory() ? file : dirname(file)
  const pkg = join(dir, "package.json")
  const json = JSON.parse(await readFile(pkg, "utf8")) as unknown
  if (!isRecord(json)) throw new Error(`package.json 이 객체가 아니다: ${pkg}`)
  return { dir, pkg, json }
}

function exportValue(value: unknown): string | undefined {
  if (typeof value === "string") return value.trim() || undefined
  if (!isRecord(value)) return
  for (const key of ["import", "default"]) {
    const next = value[key]
    if (typeof next === "string" && next.trim()) return next.trim()
  }
}

function exportOptions(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value) || !isRecord(value.config)) return
  return value.config
}

function packageTargets(pkg: PluginPackage): PluginTarget[] {
  const spec = typeof pkg.json.name === "string" && pkg.json.name.trim() ? pkg.json.name.trim() : basename(pkg.dir)
  const targets: PluginTarget[] = []
  const exports = isRecord(pkg.json.exports) ? pkg.json.exports : undefined
  const server = exports?.["./server"]
  if (exportValue(server)) targets.push({ kind: "server", opts: exportOptions(server) })
  else if (typeof pkg.json.main === "string" && pkg.json.main.trim()) targets.push({ kind: "server" })

  const tui = exports?.["./tui"]
  if (exportValue(tui)) targets.push({ kind: "tui", opts: exportOptions(tui) })

  if (!targets.some((item) => item.kind === "tui") && readPackageThemes(spec, pkg).length > 0) {
    targets.push({ kind: "tui" })
  }
  return targets
}

export type ManifestResult =
  | { ok: true; targets: PluginTarget[] }
  | { ok: false; code: "manifest_read_failed"; file: string; error: unknown }
  | { ok: false; code: "manifest_no_targets"; file: string }

export async function readPluginManifest(target: string): Promise<ManifestResult> {
  let pkg: PluginPackage
  try {
    pkg = await readPluginPackage(target)
  } catch (error) {
    const direct = target.startsWith("file://") ? fileURLToPath(target) : target
    try {
      if ((await stat(direct)).isFile()) return { ok: true, targets: [{ kind: "server" }] }
    } catch {
      // 아래에서 원래 오류를 돌려준다.
    }
    return { ok: false, code: "manifest_read_failed", file: target, error }
  }
  let targets: PluginTarget[]
  try {
    targets = packageTargets(pkg)
  } catch (error) {
    return { ok: false, code: "manifest_read_failed", file: pkg.pkg, error }
  }
  if (targets.length === 0) return { ok: false, code: "manifest_no_targets", file: pkg.pkg }
  return { ok: true, targets }
}

function packageFile(spec: string, raw: string, kind: string, pkg: PluginPackage): string {
  const resolved = raw.startsWith("file://")
    ? fileURLToPath(raw)
    : isAbsoluteSpec(raw)
      ? raw
      : resolve(pkg.dir, raw)
  const rel = relative(resolve(pkg.dir), resolve(resolved))
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`플러그인 ${spec}의 ${kind} 엔트리가 패키지 밖을 가리킨다`)
  }
  return resolved
}

async function directoryIndex(dir: string): Promise<string | undefined> {
  for (const name of INDEX_FILES) {
    const file = join(dir, name)
    if (existsSync(file)) return file
  }
}

/** 설정에 적힌 스펙과 설치 위치에서 실제 import 할 파일 URL 을 찾는다. */
export async function pluginEntrypoint(spec: string, target: string, kind: PluginKind): Promise<string | undefined> {
  const direct = target.startsWith("file://") ? fileURLToPath(target) : target
  let info: Awaited<ReturnType<typeof stat>> | undefined
  try {
    info = await stat(direct)
  } catch {
    info = undefined
  }
  const dir = info?.isDirectory() ? direct : info ? dirname(direct) : undefined
  let pkg: PluginPackage | undefined
  try {
    pkg = await readPluginPackage(target)
  } catch {
    pkg = undefined
  }

  if (pkg) {
    const exports = isRecord(pkg.json.exports) ? pkg.json.exports : undefined
    const exported = exportValue(exports?.[`./${kind}`])
    if (exported) return pathToFileURL(packageFile(spec, exported, kind, pkg)).href
    if (kind === "server" && typeof pkg.json.main === "string" && pkg.json.main.trim()) {
      return pathToFileURL(packageFile(spec, pkg.json.main.trim(), kind, pkg)).href
    }
  }

  if (info?.isFile()) return target.startsWith("file://") ? target : pathToFileURL(direct).href
  if (dir) {
    const index = await directoryIndex(dir)
    if (index) return pathToFileURL(index).href
  }
  return undefined
}

function packageBasename(dir: string): string {
  return basename(dir)
}

/** 테마 파일 목록을 검증해 절대 경로로 돌려준다. */
export function readPackageThemes(spec: string, pkg: PluginPackage): string[] {
  const field = pkg.json["oc-themes"]
  if (field === undefined) return []
  if (!Array.isArray(field)) throw new TypeError(`플러그인 ${spec}의 oc-themes 가 배열이 아니다`)
  const out: string[] = []
  for (const item of field) {
    if (typeof item !== "string" || !item.trim()) {
      throw new TypeError(`플러그인 ${spec}의 oc-themes 항목이 잘못됐다`)
    }
    if (item.startsWith("file://") || isAbsoluteSpec(item)) {
      throw new TypeError(`플러그인 ${spec}의 oc-themes 는 상대 경로여야 한다: ${item}`)
    }
    out.push(packageFile(spec, item, "oc-themes", pkg))
  }
  return [...new Set(out)]
}

export { packageBasename }
