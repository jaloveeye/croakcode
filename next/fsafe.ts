import { constants as fsConstants, closeSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { repoCacheDir } from "./paths"

/** 양의 정수 환경 변수(바이트). 잘못됐거나 범위 밖이면 기본값을 쓴다. */
function envBytes(name: string, fallback: number): number {
  const raw = Number(process.env[name])
  return Number.isInteger(raw) && raw > 0 && raw <= 64 * 1024 * 1024 ? raw : fallback
}

/** read 도구가 한 번에 반환하는 최대 바이트(표시 한도). OpenCode·DSH와 같은 50 KiB. */
export const MAX_READ_BYTES = envBytes("CROAKCODE_MAX_READ_BYTES", 50 * 1024)
/** edit/apply_patch가 통째로 읽는 파일 상한. read 표시 한도와 분리한다. */
export const MAX_EDIT_BYTES = envBytes("CROAKCODE_MAX_EDIT_BYTES", 2 * 1024 * 1024)
/** write 한 번에 쓸 수 있는 최대 바이트. */
export const MAX_WRITE_BYTES = envBytes("CROAKCODE_MAX_WRITE_BYTES", 2 * 1024 * 1024)
const MAX_RANGE_SCAN_BYTES = 8 * 1024 * 1024
const WRITE_DENY_DIRS = [".git", ".hg", ".svn"]

const DENY_DIRS = [
  ".ssh",
  ".aws",
  ".gnupg",
  ".kube",
  ".docker",
  ".azure",
  ".config/croak",
  ".config/gcloud",
  ".config/gh",
  ".password-store",
  ".terraform",
  ".git",
  ".hg",
  ".svn",
]
const DENY_FILES = [
  ".env",
  ".env.*",
  ".envrc",
  "*.env",
  "*.pem",
  "*.key",
  "*.p12",
  "*.pfx",
  "*.jks",
  "*.keystore",
  "*.ppk",
  "*.kdbx",
  "id_rsa*",
  "id_dsa*",
  "id_ed25519*",
  "id_ecdsa*",
  ".npmrc",
  ".yarnrc",
  ".yarnrc.yml",
  ".netrc",
  ".pypirc",
  ".git-credentials",
  ".authinfo",
  ".htpasswd",
  "credentials",
  "credentials.json",
  "service-account*.json",
]

export class SafeError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

function fail(code: string, message: string): never {
  throw new SafeError(code, message)
}

function globToRegex(glob: string): RegExp {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&")
  return new RegExp("^" + escaped.replace(/\*/g, ".*") + "$")
}

const FILE_RES = DENY_FILES.map((glob) => [glob, globToRegex(glob)] as const)

export function deniedPath(value: string): string | null {
  const segs = value.trim().replace(/\\/g, "/").split("/").filter(Boolean)
  const lowered = segs.map((segment) => segment.toLowerCase())
  for (const dir of DENY_DIRS) {
    const parts = dir.toLowerCase().split("/")
    for (let i = 0; i + parts.length <= lowered.length; i++) {
      if (parts.every((p, j) => lowered[i + j] === p)) return dir
    }
  }
  const base = lowered.at(-1) ?? ""
  for (const [glob, re] of FILE_RES) if (re.test(base)) return glob
  return null
}

function toPosix(value: string): string {
  return sep === "/" ? value : value.split(sep).join("/")
}

/** cwd 밖으로 나가거나 비밀 경로 세그먼트를 건드리면 실패한다. */
export function resolveInside(cwd: string, raw: string): string {
  const value = (raw ?? "").trim()
  if (value.includes("\0")) fail("path_invalid", "NUL 문자는 허용되지 않는다")
  const rel = value === "" ? "." : value
  if (isAbsolute(rel)) fail("path_invalid", "절대 경로는 허용되지 않는다")
  const abs = resolve(cwd, rel)
  const fromCwd = relative(cwd, abs)
  if (fromCwd === ".." || fromCwd.startsWith(`..${sep}`) || isAbsolute(fromCwd)) {
    fail("path_invalid", "현재 디렉터리 밖은 허용되지 않는다")
  }
  const denied = deniedPath(toPosix(fromCwd) || ".")
  if (denied) fail("path_denied", `비밀 경로는 허용되지 않는다 (${denied})`)
  return abs
}

function deniedWritePath(rel: string): string | null {
  const segs = toPosix(rel).split("/").filter(Boolean)
  for (const dir of WRITE_DENY_DIRS) if (segs.includes(dir)) return dir
  return null
}

/** `real`이 `realCwd`와 같거나 그 안에 있는지 확인한다(실경로 기준). */
function isInside(realCwd: string, real: string): boolean {
  const from = relative(realCwd, real)
  return !(from === ".." || from.startsWith(`..${sep}`) || isAbsolute(from))
}

/** 상위 디렉터리 중 실제로 존재하는 가장 가까운 디렉터리를 찾는다. */
function nearestExistingDir(path: string): string {
  let probe = path
  for (;;) {
    try {
      if (!statSync(probe).isDirectory()) fail("write_failed", "상위 경로가 디렉터리가 아니다")
      return probe
    } catch (error) {
      if (error instanceof SafeError) throw error
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") fail("write_failed", "상위 디렉터리를 찾을 수 없다")
    }
    const parent = dirname(probe)
    if (parent === probe) fail("write_failed", "상위 디렉터리를 찾을 수 없다")
    probe = parent
  }
}

/**
 * 쓰기 대상의 상위 디렉터리가 실제로(심볼릭 링크 해석 후) cwd 안에 있는지 확인한다.
 * 상위 디렉터리가 아직 없어도, 존재하는 가장 가까운 조상이 cwd 안이면 통과한다.
 * `create`이면 빠진 디렉터리를 만들어 실제 경로를 다시 검증한다.
 */
function verifyWriteParent(cwd: string, abs: string, create: boolean): void {
  let realCwd: string
  try {
    realCwd = realpathSync(cwd)
  } catch {
    fail("write_failed", "작업 디렉터리를 찾을 수 없다")
  }
  const parent = dirname(abs)
  const existing = nearestExistingDir(parent)
  let realExisting: string
  try {
    realExisting = realpathSync(existing)
  } catch {
    fail("write_failed", "상위 디렉터리를 찾을 수 없다")
  }
  if (!isInside(realCwd, realExisting)) fail("path_invalid", "현재 디렉터리 밖은 허용되지 않는다")
  if (!create) return
  try {
    mkdirSync(parent, { recursive: true })
  } catch {
    fail("write_failed", "상위 디렉터리를 만들 수 없다")
  }
  let realParent: string
  try {
    realParent = realpathSync(parent)
  } catch {
    fail("write_failed", "상위 디렉터리를 찾을 수 없다")
  }
  if (!isInside(realCwd, realParent)) fail("path_invalid", "현재 디렉터리 밖은 허용되지 않는다")
}

function isText(value: unknown): value is string {
  return typeof value === "string"
}

function assertText(value: unknown, code: string, message: string): asserts value is string {
  if (!isText(value)) fail(code, message)
  if (value.includes("\0")) fail(code, "NUL 문자는 허용되지 않는다")
}

/**
 * 쓰기 대상 경로를 검증한다. cwd 밖 탈출·비밀 경로·VCS 내부·심볼릭 링크를 거부하고,
 * 상위 디렉터리가 실제로 cwd 안에 있는지(심볼릭 링크 우회) 확인한다.
 */
export function validateWriteTarget(cwd: string, rawPath: string, content: string): string {
  assertText(content, "write_invalid", "내용이 문자열이 아니다")
  if (Buffer.byteLength(content, "utf8") > MAX_WRITE_BYTES) fail("write_too_large", "내용이 너무 크다")
  const abs = resolveInside(cwd, rawPath)
  if (abs === resolve(cwd)) fail("path_invalid", "디렉터리에는 쓸 수 없다")
  const fromCwd = relative(cwd, abs)
  const denied = deniedWritePath(fromCwd)
  if (denied) fail("path_denied", `VCS 내부 경로는 쓸 수 없다 (${denied})`)

  // 상위 디렉터리가 아직 없어도, 존재하는 가장 가까운 조상이 cwd 안이면 통과한다.
  verifyWriteParent(cwd, abs, false)

  try {
    const stat = lstatSync(abs)
    if (stat.isSymbolicLink()) fail("write_failed", "심볼릭 링크에는 쓸 수 없다")
    if (!stat.isFile()) fail("write_failed", "일반 파일이 아니다")
  } catch (error) {
    if (error instanceof SafeError) throw error
    // 없는 파일은 새로 만든다
  }
  return abs
}

function atomicWrite(abs: string, content: string): number {
  let mode = 0o600
  try {
    mode = statSync(abs).mode & 0o777
  } catch {
    // 새 파일
  }
  const tmp = join(dirname(abs), `.croak-write-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  try {
    writeFileSync(tmp, content, { encoding: "utf8", mode, flag: "wx" })
    renameSync(tmp, abs)
  } catch {
    try {
      unlinkSync(tmp)
    } catch {
      // 임시 파일 정리 실패는 무시한다
    }
    fail("write_failed", "파일을 쓸 수 없다")
  }
  return Buffer.byteLength(content, "utf8")
}

/** cwd 안의 텍스트 파일을 원자적으로 덮어쓴다(없으면 만든다). 상위 디렉터리가 없으면 cwd 안에 만든다. */
export function writeFileBounded(cwd: string, rawPath: string, content: string): number {
  const abs = validateWriteTarget(cwd, rawPath, content)
  verifyWriteParent(cwd, abs, true)
  return atomicWrite(abs, content)
}

/** cwd 안의 텍스트 파일에서 문자열을 바꾼다. 여러 곳 일치는 replaceAll 없이는 거부한다. */
export function editFileBounded(
  cwd: string,
  rawPath: string,
  oldString: string,
  newString: string,
  replaceAll = false,
): number {
  assertText(oldString, "edit_invalid", "찾을 문자열이 올바르지 않다")
  assertText(newString, "edit_invalid", "바꿀 문자열이 올바르지 않다")
  if (oldString.length === 0) fail("edit_invalid", "찾을 문자열이 비어 있다")
  const abs = validateWriteTarget(cwd, rawPath, "")
  const text = readFileForEdit(abs)

  let matches = 0
  let first = -1
  for (let i = text.indexOf(oldString); i >= 0; i = text.indexOf(oldString, i + oldString.length)) {
    matches += 1
    if (first < 0) first = i
  }
  if (matches === 0) fail("edit_no_match", "일치하는 oldString이 없다. 현재 파일의 해당 범위를 다시 읽고 줄 번호를 제외한 공백·들여쓰기·줄바꿈까지 맞춰라.")
  if (matches > 1 && !replaceAll) fail("edit_ambiguous", `oldString이 ${matches}곳에서 일치한다. 앞뒤 줄을 oldString과 newString에 함께 넣어 한 곳을 지정하라. 모두 바꾸라는 요청일 때만 replaceAll=true를 사용하라.`)

  const next = replaceAll ? text.split(oldString).join(newString) : text.slice(0, first) + newString + text.slice(first + oldString.length)
  validateWriteTarget(cwd, rawPath, next)
  atomicWrite(abs, next)
  return matches
}

/** 삭제 대상 경로를 검증한다(존재·일반 파일·비심볼릭 링크·cwd 내부·비밀/VCS 경로). */
export function validateDeleteTarget(cwd: string, rawPath: string): string {
  const abs = validateWriteTarget(cwd, rawPath, "")
  let stat: ReturnType<typeof lstatSync>
  try {
    stat = lstatSync(abs)
  } catch {
    fail("delete_failed", "삭제할 파일이 없다")
  }
  if (stat.isSymbolicLink()) fail("delete_failed", "심볼릭 링크는 삭제할 수 없다")
  if (!stat.isFile()) fail("delete_failed", "일반 파일이 아니다")
  return abs
}

/** cwd 안의 텍스트 파일을 삭제한다. 검증에 실패하면 아무것도 지우지 않는다. */
export function deleteFileBounded(cwd: string, rawPath: string): void {
  const abs = validateDeleteTarget(cwd, rawPath)
  try {
    unlinkSync(abs)
  } catch {
    fail("delete_failed", "파일을 삭제할 수 없다")
  }
}

export function validateFilename(raw: string): string {
  if (!raw) fail("filename_invalid", "파일 이름이 비어 있다")
  if (raw.includes("/") || raw.includes("\\")) fail("filename_invalid", "경로 구분자는 허용되지 않는다")
  if (raw === "." || raw === "..") fail("filename_invalid", "상대 경로 표기는 허용되지 않는다")
  if (raw.includes("\0")) fail("filename_invalid", "NUL 문자는 허용되지 않는다")
  if (basename(raw) !== raw) fail("filename_invalid", "최상위 파일 이름만 허용된다")
  const denied = deniedPath(raw)
  if (denied) fail("filename_denied", `비밀 파일 이름은 허용되지 않는다 (${denied})`)
  const cwdDenied = deniedPath(join(process.cwd(), raw))
  if (cwdDenied) fail("filename_denied", `비밀 경로 세그먼트는 허용되지 않는다 (${cwdDenied})`)
  return raw
}

/**
 * repo_clone 관리 캐시의 절대 경로만 읽기 허용한다.
 * 캐시 밖 절대 경로와 비밀 파일은 거부한다.
 */
function validateRepoCacheRead(value: string): string {
  let real: string
  let root: string
  try {
    root = realpathSync(repoCacheDir())
    real = realpathSync(value)
  } catch {
    fail("read_failed", "파일을 찾을 수 없다")
  }
  const fromRoot = relative(root, real)
  if (fromRoot === ".." || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)) {
    fail("path_invalid", "repo_clone 캐시 밖 절대 경로는 허용되지 않는다")
  }
  const denied = deniedPath(toPosix(fromRoot))
  if (denied) fail("path_denied", `비밀 경로는 허용되지 않는다 (${denied})`)
  return real
}

/**
 * 읽기 대상 경로를 검증한다. cwd 안 상대 경로와 repo_clone 관리 캐시의 절대 경로만 허용한다.
 * 실제 경로도 해당 루트 안이어야 한다.
 */
export function validateReadTarget(cwd: string, rawPath: string): string {
  const value = (rawPath ?? "").trim()
  if (!value) fail("path_invalid", "filePath가 비어 있다")
  if (isAbsolute(value)) return validateRepoCacheRead(value)
  const abs = resolveInside(cwd, value)
  let real: string
  let realCwd: string
  try {
    real = realpathSync(abs)
    realCwd = realpathSync(cwd)
  } catch {
    fail("read_failed", "파일을 찾을 수 없다")
  }
  const fromCwd = relative(realCwd, real)
  if (fromCwd === ".." || fromCwd.startsWith(`..${sep}`) || isAbsolute(fromCwd)) {
    fail("path_invalid", "현재 디렉터리 밖은 허용되지 않는다")
  }
  const denied = deniedPath(toPosix(fromCwd))
  if (denied) fail("path_denied", `비밀 경로는 허용되지 않는다 (${denied})`)
  return real
}

function withReadFile<T>(filename: string, read: (fd: number, size: number) => T): T {
  let fd: number
  try {
    fd = openSync(filename, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK)
  } catch {
    fail("read_failed", "파일을 열 수 없다")
  }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile()) fail("read_failed", "일반 파일이 아니다")
    return read(fd, stat.size)
  } finally {
    try {
      closeSync(fd)
    } catch {
      // 닫기 실패는 무시한다
    }
  }
}

function decodeFile(bytes: Uint8Array, decoder = new TextDecoder("utf-8", { fatal: true }), stream = false): string {
  if (bytes.includes(0)) fail("read_failed", "NUL 문자가 포함되어 있다")
  try {
    return decoder.decode(bytes, { stream })
  } catch {
    fail("read_failed", "UTF-8로 해석할 수 없다")
  }
}

function readBounded(fd: number, size: number, maxBytes: number): string {
  if (size > maxBytes) fail("read_failed", "파일이 너무 크다")
  const limit = maxBytes + 1
  const buffer = Buffer.alloc(limit)
  let total = 0
  while (total < limit) {
    const n = readSync(fd, buffer, total, limit - total, total)
    if (n === 0) break
    total += n
  }
  if (total > maxBytes) fail("read_failed", "파일이 너무 크다")
  return decodeFile(buffer.subarray(0, total))
}

/** read 도구 반환용. 기본값은 read 표시 한도(MAX_READ_BYTES)다. */
export function readFileBounded(filename: string, maxBytes = MAX_READ_BYTES): string {
  return withReadFile(filename, (fd, size) => readBounded(fd, size, maxBytes))
}

/** 편집/패치용. read 표시 한도와 별개로 파일 전체를 MAX_EDIT_BYTES까지 읽는다. */
export function readFileForEdit(filename: string): string {
  return withReadFile(filename, (fd, size) => {
    if (size > MAX_EDIT_BYTES) {
      fail("read_failed", `파일이 너무 크다 (편집 한도 ${Math.floor(MAX_EDIT_BYTES / 1024)} KiB)`)
    }
    const buffer = Buffer.alloc(size)
    let total = 0
    while (total < size) {
      const n = readSync(fd, buffer, total, size - total, total)
      if (n === 0) break
      total += n
    }
    return decodeFile(buffer.subarray(0, total))
  })
}

/** 필요한 마지막 줄까지만 검사한다. 끝까지 읽지 않았으면 전체 줄 수를 반환하지 않는다. */
export function readFileRange(
  filename: string,
  offset: number,
  limit: number,
  truncateAtLine = false,
  maxBytes = MAX_READ_BYTES,
): { lines: string[]; total?: number } {
  return withReadFile(filename, (fd, size) => {
    if (size <= maxBytes) {
      const lines = readBounded(fd, size, maxBytes).split("\n")
      return { lines: lines.slice(offset - 1, offset - 1 + limit), total: lines.length }
    }

    const buffer = Buffer.alloc(8 * 1024)
    const selected = Buffer.alloc(maxBytes)
    const decoder = new TextDecoder("utf-8", { fatal: true })
    let selectedBytes = 0
    let completedBytes = 0
    let scanned = 0
    let line = 1
    for (;;) {
      const length = readSync(fd, buffer, 0, Math.min(buffer.length, MAX_RANGE_SCAN_BYTES + 1 - scanned), scanned)
      if (length === 0) {
        decodeFile(buffer.subarray(0, 0), decoder)
        const lines = line < offset ? [] : decodeFile(selected.subarray(0, selectedBytes)).split("\n")
        return { lines, total: line }
      }
      const chunk = buffer.subarray(0, length)
      let start = 0
      while (start < length) {
        const newline = chunk.indexOf(10, start)
        const end = newline < 0 ? length : newline + 1
        if (scanned + end > MAX_RANGE_SCAN_BYTES) fail("read_failed", "줄 범위 탐색 한도(8 MiB)를 넘었다")
        if (line >= offset) {
          const bytes = end - start
          if (selectedBytes + bytes > maxBytes) {
            if (truncateAtLine && completedBytes > 0) {
              decodeFile(chunk.subarray(0, start), decoder, true)
              return { lines: decodeFile(selected.subarray(0, completedBytes - 1)).split("\n") }
            }
            fail("read_failed", `요청한 줄 범위가 ${Math.floor(maxBytes / 1024)} KiB를 넘는다. limit을 줄여 다시 요청한다`)
          }
          chunk.copy(selected, selectedBytes, start, end)
          selectedBytes += bytes
          if (newline >= 0) completedBytes = selectedBytes
        }
        if (newline >= 0) {
          if (line - offset + 1 === limit) {
            decodeFile(chunk.subarray(0, end), decoder)
            return { lines: decodeFile(selected.subarray(0, selectedBytes - 1)).split("\n") }
          }
          line += 1
        }
        start = end
      }
      decodeFile(chunk, decoder, true)
      scanned += length
    }
  })
}
