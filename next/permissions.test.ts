import { describe, expect, test } from "bun:test"
import {
  evaluatePermission,
  isToolAlwaysDenied,
  matchingPermission,
  matchingPermissionValue,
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

  test("일치한 규칙의 범위를 그대로 돌려준다", () => {
    const global = { permission: "edit", pattern: "*.md", action: "allow" as const, scope: "global" }
    const project = { permission: "edit", pattern: "docs/*", action: "allow" as const, scope: "project" }
    const rules = [global, project]
    expect(matchingPermission(rules, "write", { filePath: "docs/a.md" })).toBe(project)
    expect(matchingPermission(rules, "write", { filePath: "readme.md" })).toBe(global)
    expect(matchingPermission(rules, "write", { filePath: "src/a.ts" })).toBeUndefined()
  })

  test("shell 별칭과 정확한 permission 키를 구별한다", () => {
    const bashRule = { permission: "bash", pattern: "git *", action: "allow" as const }
    const shellRule = { permission: "shell", pattern: "git *", action: "deny" as const }
    expect(matchingPermission([bashRule], "shell", { command: "git", args: ["status"] })).toBe(bashRule)
    expect(matchingPermission([shellRule], "shell", { command: "git", args: ["status"] })).toBe(shellRule)
    expect(matchingPermissionValue([bashRule, shellRule], "bash", "git status")).toBe(bashRule)
    expect(matchingPermissionValue([bashRule, shellRule], "shell", "git status")).toBe(shellRule)
    expect(matchingPermissionValue([bashRule, shellRule], "edit", "git status")).toBeUndefined()
  })
})

describe("isToolAlwaysDenied", () => {
  test("shell 은 bash 별칭 규칙도 본다", () => {
    expect(isToolAlwaysDenied(permissionRules({ bash: "deny" }), "shell")).toBe(true)
    expect(isToolAlwaysDenied(permissionRules({ shell: "deny" }), "shell")).toBe(true)
    expect(isToolAlwaysDenied(permissionRules({ bash: "ask" }), "shell")).toBe(false)
  })

  test("apply_patch 는 edit 별칭 규칙도 본다", () => {
    expect(isToolAlwaysDenied(permissionRules({ edit: "deny" }), "apply_patch")).toBe(true)
    expect(isToolAlwaysDenied(permissionRules({ apply_patch: "deny" }), "apply_patch")).toBe(true)
    expect(isToolAlwaysDenied(permissionRules({ edit: "allow" }), "apply_patch")).toBe(false)
  })

  test("뒤에 나온 와일드카드가 이긴다", () => {
    const rules = permissionRules({ edit: { "*.md": "allow", "*": "deny" } })
    expect(isToolAlwaysDenied(rules, "edit")).toBe(true)
  })

  test("와일드카드 뒤의 allow 는 예외 가능성으로 false", () => {
    const rules = permissionRules({ edit: { "*": "deny", "*.md": "allow" } })
    expect(isToolAlwaysDenied(rules, "edit")).toBe(false)
  })

  test("좁은 deny 는 전체 거부를 숨기지 않는다", () => {
    const rules = permissionRules({ edit: { "secret/*": "deny" } })
    expect(isToolAlwaysDenied(rules, "edit")).toBe(false)
  })

  test("무조건 패턴이 아닌 deny 는 와일드카드로 보지 않는다", () => {
    const rules = permissionRules({ edit: { "**": "deny" } })
    expect(isToolAlwaysDenied(rules, "edit")).toBe(false)
  })
})
