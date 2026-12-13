import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  editFileBounded,
  MAX_READ_BYTES,
  MAX_WRITE_BYTES,
  readFileBounded,
  readFileRange,
  SafeError,
  validateReadTarget,
  validateWriteTarget,
  writeFileBounded,
} from "./fsafe"

let root = ""
let cwd = ""
let outside = ""

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "croak-fsafe-"))
  cwd = join(root, "work")
  outside = join(root, "outside")
  mkdirSync(cwd)
  mkdirSync(outside)
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function codeOf(fn: () => unknown): string {
  try {
    fn()
  } catch (error) {
    if (error instanceof SafeError) return error.code
    throw error
  }
  throw new Error("expected SafeError")
}

describe("readFileRange", () => {
  test("끝에 도달하면 전체 줄 수와 줄바꿈 뒤 빈 줄을 반환한다", () => {
    const filename = join(cwd, "large.txt")
    writeFileSync(filename, "x".repeat(MAX_READ_BYTES) + "\n끝\n")
    expect(readFileRange(filename, 2, 4)).toEqual({ lines: ["끝", ""], total: 3 })
    expect(readFileRange(filename, 4, 1)).toEqual({ lines: [], total: 3 })
    expect(codeOf(() => readFileBounded(filename))).toBe("read_failed")
  })

  test("큰 범위와 바이너리 내용을 반환하지 않는다", () => {
    const filename = join(cwd, "large.txt")
    writeFileSync(filename, "x".repeat(MAX_READ_BYTES + 1) + "\n둘째 줄\n")
    expect(() => readFileRange(filename, 1, 1)).toThrow("넘는다")
    writeFileSync(filename, "\0" + "x".repeat(MAX_READ_BYTES) + "\n둘째 줄\n")
    expect(() => readFileRange(filename, 2, 1)).toThrow("NUL")
  })
})

describe("writeFileBounded", () => {
  test("새 파일을 만들고 다시 쓰면 덮어쓴다", () => {
    expect(writeFileBounded(cwd, "a.txt", "하나")).toBe(Buffer.byteLength("하나"))
    expect(readFileSync(join(cwd, "a.txt"), "utf8")).toBe("하나")
    writeFileBounded(cwd, "a.txt", "둘")
    expect(readFileSync(join(cwd, "a.txt"), "utf8")).toBe("둘")
  })

  test("하위 디렉터리 파일도 쓸 수 있다", () => {
    mkdirSync(join(cwd, "src"))
    writeFileBounded(cwd, "src/app.ts", "export {}\n")
    expect(readFileSync(join(cwd, "src/app.ts"), "utf8")).toBe("export {}\n")
  })

  test("기존 파일 권한을 보존한다", () => {
    const path = join(cwd, "perm.txt")
    writeFileSync(path, "old")
    chmodSync(path, 0o640)
    writeFileBounded(cwd, "perm.txt", "new")
    expect(statSync(path).mode & 0o777).toBe(0o640)
  })

  test("절대 경로·상위 탈출·비밀 경로·VCS 내부를 거부한다", () => {
    expect(codeOf(() => writeFileBounded(cwd, join(outside, "x"), "x"))).toBe("path_invalid")
    expect(codeOf(() => writeFileBounded(cwd, "../x", "x"))).toBe("path_invalid")
    expect(codeOf(() => writeFileBounded(cwd, ".env", "x"))).toBe("path_denied")
    mkdirSync(join(cwd, ".git", "hooks"), { recursive: true })
    expect(codeOf(() => writeFileBounded(cwd, ".git/hooks/pre-commit", "x"))).toBe("path_denied")
  })

  test("없는 상위 디렉터리는 cwd 안에 만들어 쓴다", () => {
    expect(writeFileBounded(cwd, "web/public/report/index.html", "<h1/>")).toBe(Buffer.byteLength("<h1/>"))
    expect(readFileSync(join(cwd, "web/public/report/index.html"), "utf8")).toBe("<h1/>")
    // 경로 중간에 파일이 있으면 디렉터리로 만들 수 없어 거부한다.
    writeFileSync(join(cwd, "blocker"), "file")
    expect(codeOf(() => writeFileBounded(cwd, "blocker/a.txt", "x"))).toBe("write_failed")
  })

  test("디렉터리 대상·심볼릭 링크를 거부한다", () => {
    expect(codeOf(() => writeFileBounded(cwd, ".", "x"))).toBe("path_invalid")
    writeFileSync(join(outside, "secret.txt"), "secret")
    symlinkSync(join(outside, "secret.txt"), join(cwd, "link.txt"))
    expect(codeOf(() => writeFileBounded(cwd, "link.txt", "x"))).toBe("write_failed")
  })

  test("심볼릭 링크 상위 디렉터리로 cwd 밖에 쓰지 못한다", () => {
    symlinkSync(outside, join(cwd, "out"))
    expect(codeOf(() => writeFileBounded(cwd, "out/escape.txt", "x"))).toBe("path_invalid")
    expect(existsSync(join(outside, "escape.txt"))).toBe(false)
  })

  test("읽기에서 env 변형과 VCS 내부를 거부한다", () => {
    writeFileSync(join(cwd, ".env.local"), "SECRET=1")
    writeFileSync(join(cwd, "app.env"), "SECRET=1")
    mkdirSync(join(cwd, ".git"), { recursive: true })
    writeFileSync(join(cwd, ".git", "config"), "[remote]")
    expect(codeOf(() => validateReadTarget(cwd, ".env.local"))).toBe("path_denied")
    expect(codeOf(() => validateReadTarget(cwd, "app.env"))).toBe("path_denied")
    expect(codeOf(() => validateReadTarget(cwd, ".git/config"))).toBe("path_denied")
  })

  test("크기 상한과 NUL 문자를 거부한다", () => {
    expect(codeOf(() => writeFileBounded(cwd, "big.txt", "x".repeat(MAX_WRITE_BYTES + 1)))).toBe("write_too_large")
    expect(codeOf(() => writeFileBounded(cwd, "nul.txt", "a\0b"))).toBe("write_invalid")
    expect(codeOf(() => validateWriteTarget(cwd, "nul2.txt", "a\0b"))).toBe("write_invalid")
  })
})

describe("editFileBounded", () => {
  test("정확히 한 곳을 바꾼다", () => {
    writeFileSync(join(cwd, "e.txt"), "alpha beta alpha\n")
    expect(editFileBounded(cwd, "e.txt", "beta", "BETA")).toBe(1)
    expect(readFileSync(join(cwd, "e.txt"), "utf8")).toBe("alpha BETA alpha\n")
  })

  test("여러 곳 일치는 replaceAll 없이 거부하고 replaceAll 로 바꾼다", () => {
    writeFileSync(join(cwd, "e.txt"), "x x x")
    expect(codeOf(() => editFileBounded(cwd, "e.txt", "x", "y"))).toBe("edit_ambiguous")
    expect(() => editFileBounded(cwd, "e.txt", "x", "y")).toThrow(/3곳.*앞뒤 줄.*한 곳/)
    expect(readFileSync(join(cwd, "e.txt"), "utf8")).toBe("x x x")
    expect(editFileBounded(cwd, "e.txt", "x", "y", true)).toBe(3)
    expect(readFileSync(join(cwd, "e.txt"), "utf8")).toBe("y y y")
  })

  test("일치 없음·빈 oldString·심볼릭 링크를 거부한다", () => {
    writeFileSync(join(cwd, "e.txt"), "abc")
    expect(codeOf(() => editFileBounded(cwd, "e.txt", "zzz", "y"))).toBe("edit_no_match")
    expect(() => editFileBounded(cwd, "e.txt", "zzz", "y")).toThrow(/해당 범위.*들여쓰기/)
    expect(codeOf(() => editFileBounded(cwd, "e.txt", "", "y"))).toBe("edit_invalid")
    writeFileSync(join(outside, "secret.txt"), "abc")
    symlinkSync(join(outside, "secret.txt"), join(cwd, "link.txt"))
    expect(codeOf(() => editFileBounded(cwd, "link.txt", "abc", "y"))).toBe("write_failed")
  })

  test("상위 디렉터리가 없으면 편집은 만들지 않고 실패한다", () => {
    expect(codeOf(() => editFileBounded(cwd, "missing/e.txt", "a", "b"))).toBe("read_failed")
    expect(existsSync(join(cwd, "missing"))).toBe(false)
  })

  test("편집 결과가 상한을 넘으면 거부한다", () => {
    writeFileSync(join(cwd, "e.txt"), "start")
    const huge = "x".repeat(MAX_WRITE_BYTES + 1)
    expect(codeOf(() => editFileBounded(cwd, "e.txt", "start", huge))).toBe("write_too_large")
    expect(readFileSync(join(cwd, "e.txt"), "utf8")).toBe("start")
  })

  test("read 표시 한도를 넘어도 편집 한도 안이면 통째로 편집한다", () => {
    const content = "a".repeat(MAX_READ_BYTES + 2000) + "\n끝 줄\n"
    writeFileSync(join(cwd, "big.txt"), content)
    expect(editFileBounded(cwd, "big.txt", "끝 줄", "THE END")).toBe(1)
    expect(readFileSync(join(cwd, "big.txt"), "utf8")).toBe(content.replace("끝 줄", "THE END"))
  })
})
