import { describe, expect, test } from "bun:test"
import {
  evaluatePermission,
  permissionPattern,
  permissionRules,
  wildcardMatch,
} from "./permissions"

describe("permission rules", () => {
  test("문자열 축약과 패턴 객체를 선언 순서대로 펼친다", () => {
    const rules = permissionRules({
      shell: "ask",
      edit: { "*.md": "allow", "secret/*": "deny" },
    })
    expect(rules).toEqual([
      { permission: "shell", pattern: "*", action: "ask" },
      { permission: "edit", pattern: "*.md", action: "allow" },
      { permission: "edit", pattern: "secret/*", action: "deny" },
    ])
  })

  test("와일드카드는 *와 ?를 지원하고 경로 구분자를 슬래시로 맞춘다", () => {
    expect(wildcardMatch("*.md", "docs/readme.md")).toBe(true)
    expect(wildcardMatch("src/?", "src/a")).toBe(true)
    expect(wildcardMatch("src/?", "src/ab")).toBe(false)
    expect(wildcardMatch("src/*", "src\\a\\b")).toBe(true)
    expect(wildcardMatch("a.b", "axb")).toBe(false)
  })

  test("shell 은 bash 키와 argv 문자열을 함께 본다", () => {
    const rules = permissionRules({ bash: { "git *": "allow", "git push*": "deny" } })
    expect(evaluatePermission(rules, "shell", { command: "git", args: ["status"] })).toBe("allow")
    expect(evaluatePermission(rules, "shell", { command: "git", args: ["push", "origin"] })).toBe("deny")
    expect(evaluatePermission(rules, "shell", { command: "rm", args: ["-rf", "/"] })).toBeNull()
  })

  test("write/edit/apply_patch 는 edit 규칙을 공유하고 마지막 일치 규칙이 이긴다", () => {
    const rules = permissionRules({ edit: { "*.md": "allow", "secret.md": "deny" } })
    expect(evaluatePermission(rules, "write", { filePath: "docs/a.md" })).toBe("allow")
    expect(
      evaluatePermission(rules, "apply_patch", {
        patchText: "*** Begin Patch\n*** Update File: secret.md\n@@\n-a\n+b\n*** End Patch",
      }),
    ).toBe("deny")
    expect(permissionPattern("read", { filePath: "a.txt" })).toBe("a.txt")
    expect(permissionPattern("webfetch", { url: "https://example.com" })).toBe("https://example.com")
  })

  test("설정이 없으면 null 로 기존 에이전트 규칙을 덮지 않는다", () => {
    expect(evaluatePermission([], "read", { filePath: "a.txt" })).toBeNull()
    expect(evaluatePermission(permissionRules(undefined), "write", {})).toBeNull()
  })
})
