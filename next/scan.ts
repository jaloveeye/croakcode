import { accessSync, constants, lstatSync, readdirSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { deniedPath, readFileBounded, readFileRange, resolveInside, SafeError, validateReadTarget } from "./fsafe"
import { runShellArgv } from "./shell"
import { saveToolOutput } from "./truncate"

/** 한 번의 탐색 출력 상한(바이트). */
export const MAX_OUTPUT_BYTES = 16 * 1024
export const MAX_LIST_ENTRIES = 200
export const MAX_FIND_RESULTS = 200
export const MAX_GREP_MATCHES = 100
const MAX_SCAN_FILES = 2000
const MAX_GREP_FILE_BYTES = 8 * 1024 * 1024
const GREP_TIMEOUT_MS = 5_000
const GREP_BATCH_FILES = 100
const MAX_DEPTH = 12
const SKIP_DIRS = new Set(["node_modules", "dist", "coverage", ".cache", ".next", "target"])

export type ListResult = { entries: string[]; truncated: boolean }
export type FindResult = { files: string[]; truncated: boolean }
export type GrepHit = { file: string; line: number; text: string }
export type GrepResult = { hits: GrepHit[]; scanned: number; truncated: boolean }

function fail(code: string, message: string): never {
  throw new SafeError(code, message)
}

export function normalizeGlob(glob: string): string {
  const value = (glob ?? "").trim().replace(/\\/g, "/")
  if (!value) fail("glob_invalid", "패턴이 비어 있다")
  if (value.startsWith("/")) fail("glob_invalid", "절대 경로 패턴은 허용되지 않는다")
  if (value.split("/").includes("..")) fail("glob_invalid", "상위 경로 표기는 허용되지 않는다")
  return value.replace(/^\.\//, "")
}

/** `*`(구분자 제외), `**`(임의 경로), `?`(한 글자)를 지원하는 최소 glob. */
export function globToRegExp(glob: string): RegExp {
  let out = "^"
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i]
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        i++
        if (glob[i + 1] === "/") {
          i++
          out += "(?:.*/)?"
        } else {
          out += ".*"
        }
      } else {
        out += "[^/]*"
      }
    } else if (ch === "?") {
      out += "[^/]"
    } else if ("\\^$.|+()[]{}".includes(ch)) {
      out += `\\${ch}`
    } else {
      out += ch
    }
  }
  return new RegExp(`${out}$`)
}

function* walk(cwd: string): Generator<string> {
  let scanned = 0
  const stack: string[] = [""]
  while (stack.length > 0) {
    const relDir = stack.pop() as string
    const absDir = relDir ? join(cwd, relDir) : cwd
    let dirents
    try {
      dirents = readdirSync(absDir, { withFileTypes: true })
    } catch {
      continue
    }
    dirents.sort((a, b) => a.name.localeCompare(b.name))
    for (const d of dirents) {
      if (d.isSymbolicLink()) continue
      const rel = relDir ? `${relDir}/${d.name}` : d.name
      if (deniedPath(rel)) continue
      if (d.isDirectory()) {
        if (SKIP_DIRS.has(d.name) || d.name.startsWith(".")) continue
        if (rel.split("/").length >= MAX_DEPTH) continue
        stack.push(rel)
      } else if (d.isFile()) {
        if (scanned >= MAX_SCAN_FILES) return
        scanned++
        yield rel
      }
    }
  }
}

export function listDir(cwd: string, dir = "."): ListResult {
  const abs = resolveInside(cwd, dir)
  let dirents
  try {
    dirents = readdirSync(abs, { withFileTypes: true })
  } catch {
    fail("list_failed", "디렉터리를 읽을 수 없다")
  }
  const entries = dirents
    .filter((d) => !d.isSymbolicLink() && !deniedPath(d.name))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((d) => (d.isDirectory() ? `${d.name}/` : d.name))
  return { entries: entries.slice(0, MAX_LIST_ENTRIES), truncated: entries.length > MAX_LIST_ENTRIES }
}

export function findFiles(cwd: string, glob: string): FindResult {
  const re = globToRegExp(normalizeGlob(glob))
  const files: string[] = []
  for (const rel of walk(cwd)) {
    if (!re.test(rel)) continue
    files.push(rel)
    if (files.length >= MAX_FIND_RESULTS) return { files, truncated: true }
  }
  return { files, truncated: false }
}

function grepPattern(pattern: string): string {
  const needle = (pattern ?? "").trim()
  if (!needle) fail("grep_invalid", "검색어가 비어 있다")
  if (needle.includes("\0")) fail("grep_invalid", "NUL 문자는 허용되지 않는다")
  return needle
}

export function grepFiles(cwd: string, pattern: string, include?: string): GrepResult {
  const needle = grepPattern(pattern)
  const lower = needle.toLowerCase()
  const includeRe = include && include.trim() ? globToRegExp(normalizeGlob(include)) : null
  const hits: GrepHit[] = []
  let scanned = 0
  for (const rel of walk(cwd)) {
    if (includeRe && !includeRe.test(rel)) continue
    let content: string
    try {
      content = readFileBounded(join(cwd, rel))
    } catch {
      continue
    }
    scanned++
    const lines = content.split("\n")
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].toLowerCase().includes(lower)) continue
      hits.push({ file: rel, line: i + 1, text: lines[i] })
      if (hits.length >= MAX_GREP_MATCHES) return { hits, scanned, truncated: true }
    }
  }
  return { hits, scanned, truncated: false }
}

function ripgrepPath(): string | undefined {
  const binary = process.platform === "win32" ? "rg.exe" : "rg"
  const installed = Bun.which(binary)
  if (installed) return installed
  const cache = process.env.XDG_CACHE_HOME || join(homedir(), ".cache")
  for (const product of ["croakcode", "opencode"]) {
    const candidate = join(cache, product, "bin", binary)
    try {
      if (!lstatSync(candidate).isFile()) continue
      accessSync(candidate, constants.X_OK)
      return candidate
    } catch { /* 다음 설치 경로 */ }
  }
}

/** 모델 도구는 이전 croakcode와 같은 ripgrep 정규식 엔진으로 허용된 파일만 검색한다. */
export async function grepRegexFiles(cwd: string, pattern: string, include?: string, signal?: AbortSignal): Promise<GrepResult> {
  const expression = grepPattern(pattern)
  const rg = ripgrepPath()
  if (!rg) {
    if (/[|\\^$*+?.()[\]{}]/.test(expression)) {
      fail("grep_failed", "정규식 검색에는 ripgrep(rg)이 필요하다")
    }
    return grepFiles(cwd, expression, include)
  }
  const includeRe = include?.trim() ? globToRegExp(normalizeGlob(include)) : null
  const files: string[] = []
  for (const file of walk(cwd)) {
    if (includeRe && !includeRe.test(file)) continue
    try {
      const info = lstatSync(join(cwd, file))
      if (info.isFile() && info.size <= MAX_GREP_FILE_BYTES) files.push(`./${file}`)
    } catch { /* 탐색 중 파일이 사라질 수 있다 */ }
  }

  const hits: GrepHit[] = []
  const deadline = Date.now() + GREP_TIMEOUT_MS
  let scanned = 0
  for (let index = 0; index < files.length; index += GREP_BATCH_FILES) {
    signal?.throwIfAborted()
    const timeoutMs = deadline - Date.now()
    if (timeoutMs <= 0) fail("grep_failed", "검색 시간이 5초를 넘었다. path나 include로 범위를 좁혀 다시 검색한다")
    const batch = files.slice(index, index + GREP_BATCH_FILES)
    const allowed = new Set(batch)
    const result = await runShellArgv(cwd, [
      rg, "--no-config", "--no-follow", "--no-mmap", "--json", "--ignore-case", "--sort", "path",
      "--max-count", String(MAX_GREP_MATCHES + 1), `--regexp=${expression}`, "--", ...batch,
    ], timeoutMs, {}, signal)
    if (result.timedOut) fail("grep_failed", "검색 시간이 5초를 넘었다. path나 include로 범위를 좁혀 다시 검색한다")
    if (!result.truncated && result.code !== 0 && result.code !== 1) {
      fail("grep_failed", "ripgrep 검색에 실패했다. 정규식과 검색 범위를 확인한다")
    }
    scanned += batch.length
    // 출력이 잘렸다면 마지막 JSON 레코드는 불완전할 수 있다.
    for (const line of result.output.split("\n").slice(0, -1)) {
      let event: { type?: string; data?: { path?: { text?: string }; line_number?: number } }
      try {
        event = JSON.parse(line)
      } catch {
        if (result.truncated) break
        fail("grep_failed", "ripgrep 출력 형식을 해석할 수 없다")
      }
      const path = event.data?.path?.text
      const reported = process.platform === "win32" ? path?.replaceAll("\\", "/") : path
      const lineNumber = event.data?.line_number
      if (event.type !== "match" || !reported || !allowed.has(reported) || typeof lineNumber !== "number") continue
      const file = reported.slice(2)
      try {
        // 경로가 바뀌었거나 파일이 바이너리라면 외부 프로세스의 원문을 그대로 돌려주지 않는다.
        const actual = validateReadTarget(cwd, file)
        const text = readFileRange(actual, lineNumber, 1).lines[0]
        if (text !== undefined) hits.push({ file, line: lineNumber, text: text.slice(0, 2000) })
      } catch { /* 허용된 텍스트로 다시 읽을 수 있는 결과만 남긴다 */ }
      if (hits.length === MAX_GREP_MATCHES) return { hits, scanned, truncated: true }
    }
    if (result.truncated) return { hits, scanned, truncated: true }
  }
  return { hits, scanned, truncated: false }
}

export type ClampResult = { text: string; truncated: boolean; outputPath?: string }

/**
 * 세션 출력용: 바이트 상한까지만 남기고 잘랐는지 알려준다.
 * `save`가 켜져 있으면 원문 전체를 보관하고 경로를 함께 돌려준다.
 */
export function clampOutput(
  text: string,
  max = MAX_OUTPUT_BYTES,
  options?: { save?: boolean; label?: string },
): ClampResult {
  const bytes = Buffer.from(text, "utf8")
  if (bytes.length <= max) return { text, truncated: false }
  const sliced = bytes.subarray(0, max).toString("utf8").replace(/\uFFFD+$/, "")
  if (options?.save) return { text: sliced, truncated: true, outputPath: saveToolOutput(text, options.label) }
  return { text: sliced, truncated: true }
}

/** 잘린 도구 출력에 안내 문구를 붙인다. 원문 파일 경로가 있으면 함께 알린다. */
export function clampNotice(result: ClampResult): string {
  if (!result.truncated) return result.text
  return result.text + (result.outputPath
    ? `\n... (출력이 길어 잘렸다. 전체 출력: ${result.outputPath})`
    : "\n... (출력이 길어 잘렸다)")
}
