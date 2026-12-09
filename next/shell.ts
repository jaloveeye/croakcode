import { basename } from "node:path"
import { SafeError } from "./fsafe"
import { saveToolOutput } from "./truncate"

/** 사용자 승인 없이 실행할 수 있는 argv 허용목록(정확히 일치해야 한다). */
export const SHELL_ALLOWLIST: readonly (readonly string[])[] = [
  ["bun", "--version"],
  ["bun", "test"],
  ["bun", "run", "test"],
  ["bun", "run", "test:next"],
  ["bun", "run", "test:e2e-tui"],
  ["bun", "run", "build:next"],
  ["npm", "test"],
]

export const SHELL_TIMEOUT_MS = 60_000
export const SHELL_MAX_OUTPUT_BYTES = 16 * 1024
/** 보관 파일에 남길 원문 상한. 넘는 부분은 버린다. */
const SHELL_SPILL_BYTES = 8 * 1024 * 1024
const MAX_ARGS = 128

export type ShellResult = {
  code: number | null
  output: string
  truncated: boolean
  timedOut: boolean
  /** 잘린 출력의 원문을 보관한 파일. 상한을 넘지 않았으면 없다. */
  outputPath?: string
}

export type ShellRequest = {
  argv: string[]
  /** 허용목록에 정확히 일치해 사용자 승인 없이 실행할 수 있는가? */
  allowlisted: boolean
}

function fail(code: string, message: string): never {
  throw new SafeError(code, message)
}

function allowed(argv: readonly string[], allow: readonly (readonly string[])[]): boolean {
  return allow.some((prefix) => prefix.length === argv.length && prefix.every((part, i) => part === argv[i]))
}

/**
 * argv의 형태를 검증한다. 경로 구분자·NUL·비문자열 인자는 거부하지만,
 * 허용목록 밖 명령 자체는 거부하지 않는다(세션 계층이 사용자 승인을 받는다).
 */
function normalizeArgv(command: unknown, args: unknown): string[] {
  if (typeof command !== "string") fail("shell_invalid", "명령이 문자열이 아니다")
  const program = command.trim()
  if (!program) fail("shell_invalid", "명령이 비어 있다")
  if (program.includes("\0") || program.includes("/") || program.includes("\\") || basename(program) !== program) {
    fail("shell_invalid", "명령 이름에는 경로 구분자를 쓸 수 없다")
  }
  if (args !== undefined && !Array.isArray(args)) fail("shell_invalid", "args는 문자열 배열이어야 한다")
  const list = (args ?? []) as unknown[]
  if (list.length > MAX_ARGS) fail("shell_invalid", "인자가 너무 많다")
  const argv = [program]
  for (const arg of list) {
    if (typeof arg !== "string") fail("shell_invalid", "인자는 문자열이어야 한다")
    if (arg.includes("\0")) fail("shell_invalid", "인자에 NUL 문자는 허용되지 않는다")
    argv.push(arg)
  }
  return argv
}

/** argv를 정규화하고 허용목록 일치 여부를 함께 돌려준다. */
export function validateShellRequest(command: unknown, args: unknown, allow = SHELL_ALLOWLIST): ShellRequest {
  const argv = normalizeArgv(command, args)
  return { argv, allowlisted: allowed(argv, allow) }
}

/**
 * `!명령 인자...` 입력을 argv로 나눈다. 따옴표와 백슬래시 이스케이프를 지원하지만
 * 셸을 거치지 않으므로 파이프·리다이렉션·변수 확장은 하지 않는다.
 */
export function parseShellInput(input: string): string[] {
  const argv: string[] = []
  let current = ""
  let started = false
  let quote: "'" | '"' | null = null
  const text = input.trim()
  if (!text) fail("shell_invalid", "명령이 비어 있다")
  const push = () => {
    if (!started) return
    argv.push(current)
    current = ""
    started = false
  }
  for (let i = 0; i < text.length; i++) {
    const char = text[i] as string
    if (quote === "'") {
      if (char === "'") quote = null
      else current += char
      continue
    }
    if (quote === '"') {
      if (char === '"') {
        quote = null
      } else if (char === "\\" && (text[i + 1] === '"' || text[i + 1] === "\\")) {
        current += text[++i] ?? ""
      } else {
        current += char
      }
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      started = true
    } else if (/\s/.test(char)) {
      push()
    } else if (char === "\\" && i + 1 < text.length) {
      current += text[++i] ?? ""
      started = true
    } else {
      current += char
      started = true
    }
  }
  if (quote) fail("shell_invalid", "따옴표가 닫히지 않았다")
  push()
  if (argv.length === 0) fail("shell_invalid", "명령이 비어 있다")
  if (argv.some((arg) => ["|", "||", "&&", ";", ">", ">>", "<"].includes(arg))) {
    fail("shell_invalid", "파이프·리다이렉션은 지원하지 않는다. 명령을 하나만 실행하라")
  }
  return argv
}

/**
 * 사용자 승인 없이 실행 가능한 argv만 통과시킨다. 기존 호출부와 테스트의
 * 안전 기본값을 유지하려고 남겨 둔 엄격한 검증이다.
 */
export function validateShell(command: unknown, args: unknown, allow = SHELL_ALLOWLIST): string[] {
  const request = validateShellRequest(command, args, allow)
  if (!request.allowlisted) fail("shell_denied", `허용되지 않은 명령이다: ${request.argv.join(" ")}`)
  return request.argv
}

async function readCapped(
  stream: ReadableStream<Uint8Array>,
  cap: number,
): Promise<{ text: string; truncated: boolean; spill: Uint8Array[]; spillTruncated: boolean }> {
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  const spill: Uint8Array[] = []
  let total = 0
  let seen = 0
  let spilled = 0
  let spillTruncated = false
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      seen += value.length
      if (spilled < SHELL_SPILL_BYTES) {
        const room = SHELL_SPILL_BYTES - spilled
        const take = value.subarray(0, room)
        spill.push(take)
        spilled += take.length
        if (take.length < value.length) spillTruncated = true
      } else {
        spillTruncated = true
      }
      if (total < cap) {
        const room = cap - total
        chunks.push(value.subarray(0, room))
        total += Math.min(room, value.length)
      }
      if (total >= cap && (spilled >= SHELL_SPILL_BYTES || spillTruncated)) {
        await reader.cancel()
        break
      }
    }
  } finally {
    try {
      reader.releaseLock()
    } catch {
      // 이미 취소된 리더
    }
  }
  return { text: Buffer.concat(chunks).toString("utf8"), truncated: seen > cap, spill, spillTruncated }
}

/** 이미 검증·승인된 argv를 실행한다. 셸을 거치지 않고 환경변수를 최소화한다. */
export async function runShellArgv(
  cwd: string,
  argv: readonly string[],
  timeoutMs = SHELL_TIMEOUT_MS,
  extraEnv: Record<string, string> = {},
  signal?: AbortSignal,
): Promise<ShellResult> {
  signal?.throwIfAborted()
  if (argv.length === 0) fail("shell_invalid", "명령이 비어 있다")
  const [program, ...args] = argv
  const env = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) => key === "PATH" || key === "HOME" || key === "TMPDIR" || key === "LANG" || key === "LC_ALL",
      ),
    ),
    ...extraEnv,
  }
  // 취소 가능한 Unix 명령은 자체 프로세스 그룹을 사용한다. 자손이 출력 파이프를
  // 열고 있더라도 그룹을 종료하면 출력 읽기가 함께 끝난다.
  const ownProcessGroup = signal !== undefined && process.platform !== "win32"
  let proc: ReturnType<typeof Bun.spawn>
  try {
    proc = Bun.spawn([program as string, ...args], {
      cwd,
      env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      detached: ownProcessGroup,
    })
  } catch {
    fail("shell_failed", "명령을 실행할 수 없다")
  }

  const terminate = () => {
    try {
      if (ownProcessGroup) process.kill(-proc.pid, "SIGKILL")
      else proc.kill("SIGKILL")
    } catch {
      // 이미 종료된 프로세스
    }
  }
  signal?.addEventListener("abort", terminate, { once: true })
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    terminate()
  }, timeoutMs)

  try {
    const [stdout, stderr, code] = await Promise.all([
      readCapped(proc.stdout as ReadableStream<Uint8Array>, SHELL_MAX_OUTPUT_BYTES),
      readCapped(proc.stderr as ReadableStream<Uint8Array>, SHELL_MAX_OUTPUT_BYTES),
      proc.exited,
    ])
    signal?.throwIfAborted()
    const truncated = stdout.truncated || stderr.truncated
    let outputPath: string | undefined
    if (truncated) {
      const full = Buffer.concat([...stdout.spill, ...stderr.spill]).toString("utf8")
      const note = stdout.spillTruncated || stderr.spillTruncated
        ? `\n... (보관 한도 ${SHELL_SPILL_BYTES} bytes를 넘어 일부만 보관했다)`
        : ""
      outputPath = saveToolOutput(full + note, "shell")
    }
    return {
      code: timedOut ? null : code,
      output: stdout.text + stderr.text,
      truncated,
      timedOut,
      outputPath,
    }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener("abort", terminate)
  }
}

/** 허용목록에 있는 명령을 실행한다. `validateShell`을 통과한 argv만 spawn 한다. */
export async function runShell(
  cwd: string,
  command: unknown,
  args: unknown,
  allow = SHELL_ALLOWLIST,
  timeoutMs = SHELL_TIMEOUT_MS,
): Promise<ShellResult> {
  return runShellArgv(cwd, validateShell(command, args, allow), timeoutMs)
}
