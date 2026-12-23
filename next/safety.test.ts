import { describe, expect, test } from "bun:test"
import { destructivePatch, destructiveShell, destructiveWrite } from "./safety"

describe("destructive safety guards", () => {
  test("기존 내용을 비우거나 빈 컨테이너로 덮어쓰는 쓰기를 감지한다", () => {
    expect(destructiveWrite("important content\n", "")).toBe(true)
    expect(destructiveWrite("important content\n", "  \n")).toBe(true)
    expect(destructiveWrite("important content\n", "{}")).toBe(true)
    expect(destructiveWrite("important content\n", "[]")).toBe(true)
    expect(destructiveWrite("important content\n", "null")).toBe(true)
  })

  test("새 파일, 동일 내용, 일반 수정은 파괴적 쓰기로 보지 않는다", () => {
    expect(destructiveWrite(null, "")).toBe(false)
    expect(destructiveWrite("", "new")).toBe(false)
    expect(destructiveWrite("important content\n", "important content\n")).toBe(false)
    expect(destructiveWrite("const a = 1\n", "const a = 2\n")).toBe(false)
  })

  test("파일을 지우거나 비우는 셸 명령을 감지한다", () => {
    expect(destructiveShell(["rm", "-rf", "assets"])).toBe(true)
    expect(destructiveShell(["/bin/rm", "token.txt"])).toBe(true)
    expect(destructiveShell(["truncate", "-s", "0", "app.log"])).toBe(true)
    expect(destructiveShell(["sh", "-c", "rm -rf ."])).toBe(true)
    expect(destructiveShell(["bash", "-c", "printf '' > file"])).toBe(true)
    expect(destructiveShell(["find", ".", "-delete"])).toBe(true)
    expect(destructiveShell(["dd", "if=/dev/zero", "of=file"])).toBe(true)
    expect(destructiveShell(["cp", "/dev/null", "file"])).toBe(true)
  })

  test("일반 셸 명령은 파괴적으로 보지 않는다", () => {
    expect(destructiveShell(["ls", "-la"])).toBe(false)
    expect(destructiveShell(["cp", "-p", "app.log", "app.log.bak"])).toBe(false)
    expect(destructiveShell(["sh", "-c", "ls -la"])).toBe(false)
    expect(destructiveShell(["sh", "-c", "ls 2>/dev/null"])).toBe(false)
  })

  test("삭제 패치만 파괴적으로 본다", () => {
    expect(destructivePatch("*** Begin Patch\n*** Delete File: a.txt\n*** End Patch")).toBe(true)
    expect(destructivePatch("*** Begin Patch\n*** Update File: a.txt\n@@\n-a\n+b\n*** End Patch")).toBe(false)
  })
})
