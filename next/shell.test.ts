import { afterAll, describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { SafeError } from "./fsafe"
import { parseShellInput, runShell, runShellArgv, SHELL_MAX_OUTPUT_BYTES, validateShell, validateShellRequest } from "./shell"

const root = mkdtempSync(join(tmpdir(), "croak-shell-"))
afterAll(() => rmSync(root, { recursive: true, force: true }))

describe("shell 허용목록", () => {
  test("정확히 일치하는 argv만 허용한다", () => {
    expect(validateShell("bun", ["--version"])).toEqual(["bun", "--version"])
    expect(() => validateShell("bun", ["--version", "--help"])).toThrow(SafeError)
    expect(() => validateShell("bun", ["test", "evil.ts"])).toThrow(SafeError)
  })

  test("경로 구분자·빈 명령·비문자열 인자를 거부한다", () => {
    expect(() => validateShell("/bin/bun", ["--version"])).toThrow(SafeError)
    expect(() => validateShell("bin\\bun", ["--version"])).toThrow(SafeError)
    expect(() => validateShell("", [])).toThrow(SafeError)
    expect(() => validateShell("bun", ["--version", 1])).toThrow(SafeError)
    expect(() => validateShell("bun", "nope")).toThrow(SafeError)
  })

  test("거부 사유는 shell_denied 로 구분된다", () => {
    try {
      validateShell("rm", ["-rf", "/"])
      throw new Error("should not reach")
    } catch (error) {
      expect(error).toBeInstanceOf(SafeError)
      expect((error as SafeError).code).toBe("shell_denied")
    }
  })
})

describe("shell 일반화", () => {
  test("허용목록 밖 argv는 승인 대상으로 분류한다", () => {
    expect(validateShellRequest("git", ["status"])).toEqual({ argv: ["git", "status"], allowlisted: false })
    expect(validateShellRequest("bun", ["--version"])).toEqual({ argv: ["bun", "--version"], allowlisted: true })
  })

  test("형태가 잘못된 argv는 승인 전에도 거부한다", () => {
    expect(() => validateShellRequest("/bin/sh", ["-c", "id"])).toThrow(SafeError)
    expect(() => validateShellRequest("sh", ["-c", "id\0"])).toThrow(SafeError)
    expect(() => validateShellRequest("sh", "nope")).toThrow(SafeError)
  })

  test("승인된 argv를 셸 없이 실행한다", async () => {
    const result = await runShellArgv(root, ["bun", "-e", "console.log('approved')"])
    expect(result.code).toBe(0)
    expect(result.output.trim()).toBe("approved")
  })
})

describe("! 셸 입력", () => {
  test("따옴표와 백슬래시를 argv로 나눈다", () => {
    expect(parseShellInput("bun -e \"console.log('hi there')\"")).toEqual(["bun", "-e", "console.log('hi there')"])
    expect(parseShellInput("echo 'a b' c\\ d")).toEqual(["echo", "a b", "c d"])
    expect(parseShellInput("printf \"a\\\"b\"")).toEqual(["printf", 'a"b'])
  })

  test("닫히지 않은 따옴표와 셸 연산자를 거부한다", () => {
    expect(() => parseShellInput("echo '열림")).toThrow(SafeError)
    expect(() => parseShellInput("ls | grep x")).toThrow(SafeError)
    expect(() => parseShellInput("ls > out.txt")).toThrow(SafeError)
    expect(() => parseShellInput("   ")).toThrow(SafeError)
  })
})

describe("shell 실행", () => {
  const run = (command: string, args: string[], allow = [[command, ...args]], timeoutMs?: number) =>
    runShell(root, command, args, allow, timeoutMs)

  test("cwd 안에서 실행하고 출력을 돌려준다", async () => {
    const result = await run("bun", ["-e", "console.log(process.cwd())"])
    expect(result.code).toBe(0)
    expect(result.timedOut).toBe(false)
    expect(result.output.trim()).toBe(root)
  })

  test("종료 코드를 보존한다", async () => {
    const result = await run("bun", ["-e", "process.exit(3)"])
    expect(result.code).toBe(3)
  })

  test("민감 환경변수를 자식에게 넘기지 않는다", async () => {
    process.env.CROAK_SHELL_LEAK_TEST = "should-not-leak"
    try {
      const result = await run("bun", ["-e", "console.log(process.env.CROAK_SHELL_LEAK_TEST ?? 'missing')"])
      expect(result.output.trim()).toBe("missing")
    } finally {
      delete process.env.CROAK_SHELL_LEAK_TEST
    }
  })

  test("시간 제한을 넘기면 종료한다", async () => {
    const result = await run("bun", ["-e", "await Bun.sleep(5000)"], undefined, 100)
    expect(result.timedOut).toBe(true)
    expect(result.code).toBeNull()
  })

  test.skipIf(process.platform === "win32")("취소하면 출력 파이프를 쓰는 셸 자손도 종료한다", async () => {
    const controller = new AbortController()
    const ready = join(root, "child-started")
    const result = runShellArgv(
      root,
      ["sh", "-c", 'sleep 3.5 & : > "$1"; wait', "sh", ready],
      5_000,
      {},
      controller.signal,
    )
    const startedBy = performance.now() + 1_500
    while (!existsSync(ready) && performance.now() < startedBy) await Bun.sleep(10)
    const started = existsSync(ready)
    const cancelStarted = performance.now()
    controller.abort()

    await expect(result).rejects.toHaveProperty("name", "AbortError")
    expect(started).toBe(true)
    expect(performance.now() - cancelStarted).toBeLessThan(1500)
  })

  test("출력이 상한을 넘으면 자르고 원문을 보관한다", async () => {
    const previous = process.env.XDG_DATA_HOME
    process.env.XDG_DATA_HOME = join(root, "data")
    try {
      const result = await run("bun", ["-e", "process.stdout.write('x'.repeat(40000))"])
      expect(result.truncated).toBe(true)
      expect(result.output.length).toBeLessThanOrEqual(SHELL_MAX_OUTPUT_BYTES)
      expect(result.outputPath).toBeDefined()
      expect(readFileSync(result.outputPath!, "utf8")).toBe("x".repeat(40000))
    } finally {
      if (previous === undefined) delete process.env.XDG_DATA_HOME
      else process.env.XDG_DATA_HOME = previous
    }
  })
})
