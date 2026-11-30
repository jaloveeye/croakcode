import { lstatSync, readdirSync } from "node:fs"
import { join, relative } from "node:path"
import { deniedPath, readFileBounded, resolveInside, SafeError } from "./fsafe"

export type Overview = {
  root: string
  depth: number
  structure: string[]
  truncated: boolean
  dependencyFiles: string[]
  packageManager?: string
  ecosystems: string[]
  entrypoints: string[]
  scripts: string[]
}

export const OVERVIEW_DEPENDENCY_FILES = [
  "package.json",
  "package-lock.json",
  "bun.lock",
  "bun.lockb",
  "pnpm-lock.yaml",
  "yarn.lock",
  "requirements.txt",
  "pyproject.toml",
  "go.mod",
  "Cargo.toml",
  "Gemfile",
  "build.gradle",
  "build.gradle.kts",
  "pom.xml",
  "composer.json",
] as const

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "__pycache__",
  ".venv",
  "dist",
  "build",
  ".next",
  "target",
  "vendor",
  "coverage",
  ".cache",
])
const STRUCTURE_LIMIT = 200
const MAX_DEPTH = 6
const MAX_SCRIPTS = 20
const COMMON_ENTRYPOINTS = [
  "index.ts",
  "index.tsx",
  "index.js",
  "index.mjs",
  "main.ts",
  "main.js",
  "src/index.ts",
  "src/index.tsx",
  "src/index.js",
  "src/main.ts",
  "src/main.js",
]

function fail(code: string, message: string): never {
  throw new SafeError(code, message)
}

function isFile(path: string): boolean {
  try {
    const stat = lstatSync(path)
    return stat.isFile() && !stat.isSymbolicLink()
  } catch {
    return false
  }
}

function packageManager(files: Set<string>): string | undefined {
  if (files.has("bun.lock") || files.has("bun.lockb")) return "bun"
  if (files.has("pnpm-lock.yaml")) return "pnpm"
  if (files.has("yarn.lock")) return "yarn"
  if (files.has("package-lock.json")) return "npm"
  return undefined
}

function ecosystems(files: Set<string>): string[] {
  return [
    ...(files.has("package.json") ? ["Node.js"] : []),
    ...(files.has("pyproject.toml") || files.has("requirements.txt") ? ["Python"] : []),
    ...(files.has("go.mod") ? ["Go"] : []),
    ...(files.has("Cargo.toml") ? ["Rust"] : []),
    ...(files.has("Gemfile") ? ["Ruby"] : []),
    ...(files.has("build.gradle") || files.has("build.gradle.kts") || files.has("pom.xml") ? ["Java/Kotlin"] : []),
    ...(files.has("composer.json") ? ["PHP"] : []),
  ]
}

function readPackageJson(root: string): Record<string, unknown> {
  try {
    const value = JSON.parse(readFileBounded(join(root, "package.json")))
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function entrypoints(root: string, topLevel: Set<string>, pkg: Record<string, unknown>): string[] {
  const found: string[] = []
  for (const key of ["main", "module", "types", "bin"]) {
    if (typeof pkg[key] === "string") found.push(`${key}: ${pkg[key]}`)
  }
  if (pkg.bin && typeof pkg.bin === "object" && !Array.isArray(pkg.bin)) {
    for (const name of Object.keys(pkg.bin as Record<string, unknown>).slice(0, 10)) found.push(`bin: ${name}`)
  }
  if (pkg.exports && typeof pkg.exports === "object" && !Array.isArray(pkg.exports)) {
    for (const name of Object.keys(pkg.exports as Record<string, unknown>).slice(0, 10)) found.push(`exports: ${name}`)
  }
  for (const file of COMMON_ENTRYPOINTS) {
    const first = file.split("/")[0]!
    if (!topLevel.has(first)) continue
    if (isFile(join(root, file))) found.push(file)
  }
  return [...new Set(found)]
}

function scripts(pkg: Record<string, unknown>): string[] {
  if (!pkg.scripts || typeof pkg.scripts !== "object" || Array.isArray(pkg.scripts)) return []
  return Object.entries(pkg.scripts as Record<string, unknown>)
    .filter((entry): entry is [string, string] => typeof entry[1] === "string")
    .map(([name]) => name)
    .sort((a, b) => a.localeCompare(b))
    .slice(0, MAX_SCRIPTS)
}

function tree(root: string, depth: number): { lines: string[]; truncated: boolean } {
  const lines: string[] = []
  let truncated = false
  const visit = (dir: string, level: number): void => {
    if (level >= depth) return
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    const items = entries
      .filter((entry) => !entry.isSymbolicLink() && !deniedPath(entry.name))
      .filter((entry) => !(entry.isDirectory() && IGNORED_DIRS.has(entry.name)))
      .map((entry) => ({ name: entry.name, directory: entry.isDirectory() }))
      .sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name))
    for (const item of items) {
      if (lines.length >= STRUCTURE_LIMIT) {
        truncated = true
        return
      }
      lines.push(`${"  ".repeat(level)}${item.name}${item.directory ? "/" : ""}`)
      if (item.directory) visit(join(dir, item.name), level + 1)
    }
  }
  visit(root, 0)
  return { lines, truncated }
}

/** cwd 안의 디렉터리를 훑어 생태계·의존성 파일·진입점·구조를 요약한다. */
export function buildOverview(cwd: string, options: { path?: string; depth?: number } = {}): Overview {
  const root = resolveInside(cwd, options.path ?? ".")
  let stat
  try {
    stat = lstatSync(root)
  } catch {
    fail("overview_missing", "디렉터리가 없다")
  }
  if (stat.isSymbolicLink()) fail("overview_invalid", "심볼릭 링크 디렉터리는 검사할 수 없다")
  if (!stat.isDirectory()) fail("overview_invalid", "디렉터리만 검사할 수 있다")

  const rawDepth = options.depth
  const depth =
    typeof rawDepth === "number" && Number.isFinite(rawDepth) ? Math.min(MAX_DEPTH, Math.max(1, Math.trunc(rawDepth))) : 3

  const top = new Set<string>()
  try {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || deniedPath(entry.name)) continue
      top.add(entry.name)
    }
  } catch {
    fail("overview_invalid", "디렉터리를 읽을 수 없다")
  }

  const dependencyFiles = OVERVIEW_DEPENDENCY_FILES.filter((file) => top.has(file))
  const pkg = top.has("package.json") ? readPackageJson(root) : {}
  const structure = tree(root, depth)

  return {
    root: relative(cwd, root) || ".",
    depth,
    structure: structure.lines,
    truncated: structure.truncated,
    dependencyFiles,
    packageManager: packageManager(top),
    ecosystems: ecosystems(top),
    entrypoints: entrypoints(root, top, pkg),
    scripts: scripts(pkg),
  }
}

export function renderOverview(overview: Overview): string {
  const lines = [
    `저장소 개요: ${overview.root} (깊이 ${overview.depth})`,
    `생태계: ${overview.ecosystems.join(", ") || "감지되지 않음"}`,
    `패키지 매니저: ${overview.packageManager ?? "감지되지 않음"}`,
    `의존성 파일: ${overview.dependencyFiles.join(", ") || "없음"}`,
    `진입점: ${overview.entrypoints.join(", ") || "없음"}`,
    `스크립트: ${overview.scripts.join(", ") || "없음"}`,
    "구조:",
    ...overview.structure,
  ]
  if (overview.truncated) lines.push(`... (${STRUCTURE_LIMIT}줄까지만 표시)`)
  return lines.join("\n")
}
