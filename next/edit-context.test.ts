import { describe, expect, test } from "bun:test"
import { diffContext, diffStat, editReferences, MAX_EDIT_CONTEXT_BYTES, patchContext } from "./edit-context"
import { parsePatch } from "./patch"

describe("diffContext", () => {
  test("바뀐 줄과 앞뒤 문맥을 unified diff 로 보여준다", () => {
    const before = ["one", "two", "three", "four", "five"].join("\n") + "\n"
    const after = ["one", "two", "THREE", "four", "five"].join("\n") + "\n"
    const diff = diffContext("src/a.ts", before, after)
    expect(diff).toContain("--- a/src/a.ts")
    expect(diff).toContain("+++ b/src/a.ts")
    expect(diff).toContain("@@ -1,5 +1,5 @@")
    expect(diff).toContain(" two")
    expect(diff).toContain("-three")
    expect(diff).toContain("+THREE")
    expect(diff).toContain(" four")
  })

  test("새 파일은 /dev/null 에서 시작하는 추가 diff 를 만든다", () => {
    const diff = diffContext("note.txt", "", "first\nsecond\n")
    expect(diff).toContain("--- /dev/null")
    expect(diff).toContain("+++ b/note.txt")
    expect(diff).toContain("@@ -0,0 +1,2 @@")
    expect(diff).toContain("+first")
    expect(diff).toContain("+second")
  })

  test("바뀐 내용이 없으면 빈 문자열을 돌려준다", () => {
    expect(diffContext("note.txt", "same\n", "same\n")).toBe("")
  })

  test("큰 변경은 줄 수 상한 안에서 자른다", () => {
    const before = Array.from({ length: 200 }, (_, i) => `old ${i}`).join("\n")
    const after = Array.from({ length: 200 }, (_, i) => `new ${i}`).join("\n")
    const diff = diffContext("big.txt", before, after, { context: 0, maxLines: 20 })
    expect(diff).toContain("... (")
    expect(diff.split("\n").length).toBeLessThanOrEqual(20)
  })

  test("바이트 상한도 지킨다", () => {
    const diff = diffContext("big.txt", "", "가".repeat(1000), { maxBytes: 200 })
    expect(Buffer.byteLength(diff, "utf8")).toBeLessThanOrEqual(200 + Buffer.byteLength("\n... (출력이 길어 잘렸다)", "utf8"))
    expect(diff).toContain("... (출력이 길어 잘렸다)")
    expect(MAX_EDIT_CONTEXT_BYTES).toBe(64 * 1024)
  })
})

describe("diffStat", () => {
  test("추가·삭제·수정 줄 수를 센다", () => {
    expect(diffStat("", "a\nb\n")).toEqual({ additions: 2, deletions: 0 })
    expect(diffStat("a\nb\n", "")).toEqual({ additions: 0, deletions: 2 })
    expect(diffStat("a\nb\nc\n", "a\nB\n")).toEqual({ additions: 1, deletions: 2 })
  })

  test("떨어진 두 구간도 각각 센다", () => {
    const before = ["a", "b", "c", "d", "e"].join("\n") + "\n"
    const after = ["A", "b", "c", "d", "E"].join("\n") + "\n"
    expect(diffStat(before, after)).toEqual({ additions: 2, deletions: 2 })
  })

  test("같은 내용은 0 이다", () => {
    expect(diffStat("same\n", "same\n")).toEqual({ additions: 0, deletions: 0 })
  })
})

describe("patchContext", () => {
  test("추가·수정·삭제 hunk 를 파일별 컨텍스트로 보여준다", () => {
    const hunks = parsePatch(`*** Begin Patch
*** Add File: added.txt
+hello
*** Update File: edit.txt
@@ first
-old
+new
*** Delete File: gone.txt
*** End Patch`)
    const diff = patchContext(hunks)
    expect(diff).toContain("--- /dev/null")
    expect(diff).toContain("+++ b/added.txt")
    expect(diff).toContain("+hello")
    expect(diff).toContain("--- a/edit.txt")
    expect(diff).toContain("-old")
    expect(diff).toContain("+new")
    expect(diff).toContain("--- a/gone.txt")
    expect(diff).toContain("(파일 삭제)")
  })

  test("여러 수정 chunk 는 각각의 문맥을 남긴다", () => {
    const hunks = parsePatch(`*** Begin Patch
*** Update File: edit.txt
@@ first
-a
+A
@@ second
-b
+B
*** End Patch`)
    const diff = patchContext(hunks)
    expect(diff.match(/@@ /g)?.length).toBe(2)
    expect(diff).toContain("-a")
    expect(diff).toContain("+A")
    expect(diff).toContain("-b")
    expect(diff).toContain("+B")
  })
})

describe("editReferences", () => {
  test("변경 뒤 줄 번호로 먼 선언과 호출을 보여주고 변경 전 값은 제외한다", () => {
    const before = ["def parse(log):", ...Array(5).fill("    # context"), "    return old",
      ...Array(8).fill(""), "count, ok = parse(log)", "if not ok: failed = True"].join("\r\n")
    const after = before.replace("return old", "n = 1\r\n    return n")
    const refs = editReferences(before, after)
    expect(refs).toContain("1: def parse(log):")
    expect(refs).toContain("17: count, ok = parse(log)")
    expect(refs).toContain("18: if not ok: failed = True")
    expect(refs).not.toContain("return old")
    expect(refs).not.toContain("return n")
  })

  test("이름 변경 뒤 남아 있는 호출과 새 호출을 구분하고 주석과 유사 이름을 제외한다", () => {
    const before = ["export function foo() {}", ...Array(6).fill(""), "// foo()", "notfoo()", "foo()", "bar()"].join("\n")
    const refs = editReferences(before, before.replace("function foo", "function bar"))
    expect(refs).toContain("10: foo()")
    expect(refs).toContain("11: bar()")
    expect(refs).not.toContain("// foo")
    expect(refs).not.toContain("notfoo")
  })

  test("많은 호출과 다중 바이트 문자가 있어도 제한 안에서 온전한 줄만 반환한다", () => {
    const before = ["fn work() {}", ...Array(40).fill('work("' + "가".repeat(100) + '")')].join("\n")
    const refs = editReferences(before, before.replace("{}", "{ true }"))
    expect(refs).toContain("work(")
    expect(Buffer.byteLength(refs)).toBeLessThanOrEqual(1536)
    expect(refs.split("\n").length).toBeLessThanOrEqual(11)
    expect(refs).toEndWith('")')
    expect(editReferences(before, before)).toBe("")
    expect(editReferences("x", "y")).toBe("")
  })
})
