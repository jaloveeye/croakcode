import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { buildOverview, renderOverview } from "./overview"
import { SafeError } from "./fsafe"

let root = ""

function touch(path: string, content = "") {
  const full = join(root, path)
  mkdirSync(join(full, ".."), { recursive: true })
  writeFileSync(full, content)
}

function code(fn: () => unknown): string {
  try {
    fn()
  } catch (error) {
    return error instanceof SafeError ? error.code : "unknown"
  }
  return "ok"
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "croak-overview-"))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe("repo overview", () => {
  test("생태계·패키지 매니저·의존성 파일·진입점·스크립트를 감지한다", () => {
    touch(
      "package.json",
      JSON.stringify({
        main: "src/index.ts",
        module: "src/index.ts",
        types: "src/index.d.ts",
        bin: { croak: "src/cli.ts" },
        exports: { ".": "./src/index.ts" },
        scripts: { test: "bun test", build: "bun build", prepare: "x" },
      }),
    )
    touch("bun.lock", "")
    touch("src/index.ts", "export {}")
    touch("src/cli.ts", "")
    const overview = buildOverview(root)
    expect(overview.ecosystems).toEqual(["Node.js"])
    expect(overview.packageManager).toBe("bun")
    expect(overview.dependencyFiles).toEqual(["package.json", "bun.lock"])
    expect(overview.entrypoints).toContain("main: src/index.ts")
    expect(overview.entrypoints).toContain("bin: croak")
    expect(overview.entrypoints).toContain("exports: .")
    expect(overview.entrypoints).toContain("src/index.ts")
    expect(overview.scripts).toEqual(["build", "prepare", "test"])
  })

  test("구조는 깊이를 지키고 디렉터리를 먼저 보여주며 무시 디렉터리를 건너뛴다", () => {
    touch("src/a.ts", "")
    touch("src/nested/b.ts", "")
    touch("b.txt", "")
    mkdirSync(join(root, "node_modules", "pkg"), { recursive: true })
    writeFileSync(join(root, "node_modules", "pkg", "index.js"), "")
    touch(".env", "SECRET=1")

    const one = buildOverview(root, { depth: 1 })
    expect(one.structure).toEqual(["src/", "b.txt"])
    expect(one.structure.join("\n")).not.toContain("node_modules")
    expect(one.structure.join("\n")).not.toContain(".env")

    const two = buildOverview(root, { depth: 2 })
    expect(two.structure).toContain("  a.ts")
    expect(two.structure).toContain("  nested/")
    expect(two.structure).not.toContain("    b.ts")
  })

  test("path 로 하위 디렉터리를 검사하고 cwd 밖·심볼릭 링크·파일은 거부한다", () => {
    touch("pkg/package.json", JSON.stringify({ name: "inner" }))
    touch("pkg/index.js", "")
    const overview = buildOverview(root, { path: "pkg" })
    expect(overview.root).toBe("pkg")
    expect(overview.entrypoints).toContain("index.js")

    expect(code(() => buildOverview(root, { path: "../x" }))).toBe("path_invalid")
    expect(code(() => buildOverview(root, { path: "/tmp" }))).toBe("path_invalid")
    expect(code(() => buildOverview(root, { path: "pkg/package.json" }))).toBe("overview_invalid")
    mkdirSync(join(root, "real"))
    symlinkSync(join(root, "real"), join(root, "link"))
    expect(code(() => buildOverview(root, { path: "link" }))).toBe("overview_invalid")
  })

  test("구조 200줄을 넘으면 truncated 로 표시한다", () => {
    for (let index = 0; index < 220; index++) touch(`many/f-${index}.txt`, "")
    const overview = buildOverview(root, { depth: 2 })
    expect(overview.truncated).toBe(true)
    expect(overview.structure.length).toBe(200)
    expect(renderOverview(overview)).toContain("200줄까지만 표시")
  })

  test("깊이는 1~6으로 제한된다", () => {
    expect(buildOverview(root, { depth: 99 }).depth).toBe(6)
    expect(buildOverview(root, { depth: -3 }).depth).toBe(1)
    expect(buildOverview(root, { depth: 2.9 }).depth).toBe(2)
    expect(buildOverview(root).depth).toBe(3)
  })
})
