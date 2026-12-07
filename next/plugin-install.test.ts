import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"
import { nodeValue, parseJsonc } from "./jsonc-edit"
import { createPlugTask, defaultPatchDeps, type PlugDeps } from "./plugin-install"

let root = ""

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "croak-plugin-install-"))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function write(file: string, value: string): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, value)
}

function packageWith(manifest: Record<string, unknown>): string {
  const dir = join(root, "package")
  write(join(dir, "package.json"), JSON.stringify(manifest, null, 2))
  write(join(dir, "server.js"), "export default {}")
  write(join(dir, "tui.js"), "export default {}")
  return dir
}

function deps(target: string, global = join(root, "global")): PlugDeps {
  const logs: string[] = []
  return {
    resolve: async () => target,
    readText: defaultPatchDeps.readText,
    write: defaultPatchDeps.write,
    exists: defaultPatchDeps.exists,
    files: defaultPatchDeps.files,
    global,
    log: {
      error: (message) => logs.push(`error:${message}`),
      info: (message) => logs.push(`info:${message}`),
      success: (message) => logs.push(`ok:${message}`),
    },
  }
}

function read(file: string): unknown {
  return nodeValue(parseJsonc(readFileSync(file, "utf8")))
}

describe("plugin install", () => {
  test("server/tui 엔트리와 exports options 를 읽어 프로젝트 설정에 쓴다", async () => {
    const target = packageWith({
      name: "acme",
      exports: {
        "./server": { import: "./server.js", config: { custom: true, other: false } },
        "./tui": { import: "./tui.js", config: { compact: true } },
      },
    })
    const run = createPlugTask({ mod: "acme@1.2.3" }, deps(target))
    expect(await run({ directory: root })).toBe(true)

    expect(read(join(root, ".croakcode", "croakcode.jsonc"))).toEqual({
      plugin: [["acme@1.2.3", { custom: true, other: false }]],
    })
    expect(read(join(root, ".croakcode", "tui.jsonc"))).toEqual({
      plugin: [["acme@1.2.3", { compact: true }]],
    })
  })

  test("main 만 있는 패키지는 server 로 등록한다", async () => {
    const target = packageWith({ name: "acme", main: "./server.js" })
    const run = createPlugTask({ mod: "acme@1.2.3" }, deps(target))
    expect(await run({ directory: root })).toBe(true)
    expect(read(join(root, ".croakcode", "croakcode.jsonc"))).toEqual({ plugin: ["acme@1.2.3"] })
  })

  test("--global 은 전역 디렉터리에 쓰고 --force 는 버전을 교체한다", async () => {
    const target = packageWith({ name: "acme", main: "./server.js" })
    const global = join(root, "global")
    const dep = deps(target, global)
    expect(await createPlugTask({ mod: "acme@1.0.0", global: true }, dep)({ directory: root })).toBe(true)
    expect(await createPlugTask({ mod: "acme@2.0.0", global: true, force: true }, dep)({ directory: root })).toBe(true)

    expect(read(join(global, "croakcode.jsonc"))).toEqual({ plugin: ["acme@2.0.0"] })
    expect(existsSync(join(root, ".croakcode"))).toBe(false)
  })

  test("잘못된 JSON 은 건드리지 않고 false 를 돌려준다", async () => {
    const target = packageWith({ name: "acme", main: "./server.js" })
    const file = join(root, ".croakcode", "croakcode.jsonc")
    const bad = '{"plugin": ["acme@1.0.0",}'
    write(file, bad)
    expect(await createPlugTask({ mod: "acme@2.0.0", force: true }, deps(target))({ directory: root })).toBe(false)
    expect(readFileSync(file, "utf8")).toBe(bad)
  })

  test("지원 엔트리가 없는 패키지는 설정을 만들지 않는다", async () => {
    const target = packageWith({ name: "acme" })
    expect(await createPlugTask({ mod: "acme@1.0.0" }, deps(target))({ directory: root })).toBe(false)
    expect(existsSync(join(root, ".croakcode", "croakcode.jsonc"))).toBe(false)
  })

  test("잘못된 oc-themes 는 매니페스트 오류로 거부한다", async () => {
    const target = packageWith({ name: "acme", "oc-themes": [123] })
    expect(await createPlugTask({ mod: "acme@1.0.0" }, deps(target))({ directory: root })).toBe(false)
    expect(existsSync(join(root, ".croakcode", "croakcode.jsonc"))).toBe(false)
  })

  test("파일 경로 플러그인도 설정에 등록한다", async () => {
    const file = join(root, "local-plugin.ts")
    write(file, "export const server = () => ({})")
    const run = createPlugTask({ mod: pathToFileURL(file).href }, deps(pathToFileURL(file).href))
    expect(await run({ directory: root })).toBe(true)
    expect(read(join(root, ".croakcode", "croakcode.jsonc"))).toEqual({ plugin: [pathToFileURL(file).href] })
  })
})
