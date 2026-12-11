import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { loadConfig, type ConfigProvenance } from "./config"

let root = ""
let savedData: string | undefined
let savedLegacy: string | undefined

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "croak-config-"))
  savedData = process.env.XDG_DATA_HOME
  savedLegacy = process.env.CROAKCODE_LEGACY_CONFIG_DIR
  process.env.XDG_DATA_HOME = join(root, "data")
  process.env.CROAKCODE_LEGACY_CONFIG_DIR = join(root, "legacy")
})

afterEach(() => {
  if (savedData === undefined) delete process.env.XDG_DATA_HOME
  else process.env.XDG_DATA_HOME = savedData
  if (savedLegacy === undefined) delete process.env.CROAKCODE_LEGACY_CONFIG_DIR
  else process.env.CROAKCODE_LEGACY_CONFIG_DIR = savedLegacy
  rmSync(root, { recursive: true, force: true })
})

function write(path: string, value: unknown): void {
  mkdirSync(join(path, ".."), { recursive: true })
  writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value))
}

describe("config", () => {
  test("전역 설정을 읽고 프로젝트 설정이 model/default_agent/instructions 를 덮는다", () => {
    const global = join(root, "data", "croakcode-next", "croakcode.json")
    const project = join(root, "project")
    write(global, {
      model: "global-model",
      default_agent: "planner",
      instructions: ["GLOBAL.md"],
      provider: { croak: { baseURL: "https://global" } },
      agent: { shared: { description: "전역" } },
    })
    write(join(project, "croakcode.json"), {
      model: "project-model",
      default_agent: "orchestrator",
      instructions: ["PROJECT.md"],
      provider: { croak: { timeout: 10 } },
      agent: { shared: { description: "프로젝트" }, extra: { mode: "subagent" } },
    })
    const provenance: ConfigProvenance = {}
    const config = loadConfig(project, undefined, provenance)
    expect(provenance.model).toBe("project")
    expect(config.model).toBe("project-model")
    expect(config.agent).toBe("orchestrator")
    expect(config.instructions).toEqual(["PROJECT.md"])
    expect(config.provider).toEqual({ croak: { timeout: 10 } })
    expect(config.agents?.shared?.description).toBe("프로젝트")
    expect(config.agents?.extra?.mode).toBe("subagent")
  })

  test("설치 스크립트의 기존 전역 설정을 읽고 next 데이터 디렉터리 설정이 덮는다", () => {
    const legacy = join(root, "legacy", "croakcode.jsonc")
    const next = join(root, "data", "croakcode-next", "config.json")
    const project = join(root, "project")
    write(legacy, { model: "legacy-model", instructions: ["LEGACY.md"] })
    write(next, { model: "next-model" })
    const provenance: ConfigProvenance = {}
    const config = loadConfig(project, undefined, provenance)
    expect(provenance.model).toBe("global")
    expect(config.model).toBe("next-model")
    expect(config.instructions).toEqual(["LEGACY.md"])
  })

  test("permission 은 키별로 병합하고 command 는 template 이 있는 항목만 읽는다", () => {
    const global = join(root, "data", "croakcode-next", "croakcode.json")
    const project = join(root, "project")
    write(global, {
      permission: {
        shell: "ask",
        edit: { "*.md": "allow" },
        websearch: "deny",
      },
    })
    write(join(project, "croakcode.json"), {
      permission: {
        shell: { "git *": "allow" },
        read: "deny",
        broken: "maybe",
      },
      command: {
        deploy: { template: "Deploy $ARGUMENTS", description: "배포", agent: "developer", subtask: true },
        empty: { description: "템플릿 없음" },
        bad: 42,
      },
    })
    const config = loadConfig(project)
    expect(config.permission).toEqual({
      shell: { "git *": "allow" },
      edit: { "*.md": "allow" },
      websearch: "deny",
      read: "deny",
    })
    expect(config.commands?.deploy).toEqual({
      template: "Deploy $ARGUMENTS",
      description: "배포",
      agent: "developer",
      model: undefined,
      subtask: true,
    })
    expect(config.commands?.empty).toBeUndefined()
    expect(config.commands?.bad).toBeUndefined()
  })

  test("contextLimit 은 252K/1M 표기를 읽고 compaction 비율을 검증한다", () => {
    const project = join(root, "project")
    write(join(project, "croakcode.json"), {
      contextLimit: "252K",
      compaction: { auto: false, at: "80%" },
    })
    let config = loadConfig(project)
    expect(config.contextLimit).toBe(252_000)
    expect(config.compaction).toEqual({ auto: false, at: 0.8 })

    write(join(project, "croakcode.json"), { contextLimit: "1M", compaction: { at: 1.2 } })
    config = loadConfig(project)
    expect(config.contextLimit).toBe(1_000_000)
    expect(config.compaction).toBeUndefined()

    write(join(project, "croakcode.json"), { contextLimit: 128000, compaction: { at: 0.75 } })
    config = loadConfig(project)
    expect(config.contextLimit).toBe(128_000)
    expect(config.compaction).toEqual({ at: 0.75 })
  })

  test("상위 디렉터리(워크스페이스) 설정을 상속하고 가까운 설정이 이긴다", () => {
    mkdirSync(join(root, ".git"), { recursive: true })
    const workspace = join(root, "workspace")
    const project = join(workspace, "project")
    write(join(workspace, "croakcode.json"), {
      model: "workspace-model",
      default_agent: "workspace-agent",
      permission: { shell: "allow", read: "ask" },
    })
    write(join(project, "croakcode.json"), {
      model: "project-model",
      permission: { shell: "deny" },
    })
    const config = loadConfig(project)
    expect(config.model).toBe("project-model")
    expect(config.agent).toBe("workspace-agent")
    expect(config.permission).toEqual({ shell: "deny", read: "ask" })
  })

  test("repo root(.git) 위 디렉터리 설정은 읽지 않는다", () => {
    const outer = join(root, "outer")
    const repo = join(outer, "repo")
    const project = join(repo, "sub")
    write(join(outer, "croakcode.json"), { model: "outer-model" })
    write(join(repo, "croakcode.json"), { model: "repo-model" })
    mkdirSync(join(repo, ".git"), { recursive: true })
    write(join(project, "croakcode.json"), { default_agent: "inner-agent" })
    const config = loadConfig(project)
    expect(config.model).toBe("repo-model")
    expect(config.agent).toBe("inner-agent")
  })

  test(".opencode/opencode.json 도 읽고 잘못된 JSON/에이전트 항목은 무시한다", () => {
    const project = join(root, "project")
    write(join(project, ".opencode", "opencode.json"), {
      model: "  open-model  ",
      agent: { good: { prompt: "P" }, bad: 42 },
    })
    write(join(project, "croakcode.json"), "{ nope")
    const config = loadConfig(project)
    expect(config.model).toBe("open-model")
    expect(config.agents?.good?.prompt).toBe("P")
    expect(config.agents?.bad).toBeUndefined()
  })
})

describe("config plugin", () => {
  test("JSONC plugin 항목을 읽고 상대 경로를 설정 파일 기준으로 절대화한다", () => {
    const project = join(root, "project")
    write(
      join(project, ".croakcode", "croakcode.jsonc"),
      `{
  // 설치된 플러그인
  "plugin": [
    "./local-plugin.ts",
    ["acme@1.2.3", { "mode": "safe" }]
  ]
}
`,
    )
    const config = loadConfig(project)
    expect(config.plugins).toHaveLength(2)
    expect(config.plugins?.[0]?.spec.startsWith("file://")).toBe(true)
    expect(config.plugins?.[0]?.scope).toBe("project")
    expect(config.plugins?.[1]).toMatchObject({
      spec: "acme@1.2.3",
      options: { mode: "safe" },
      scope: "project",
    })
  })
})

describe("experimental", () => {
  test("이전 croakcode의 snake_case 실험 플래그를 읽는다", () => {
    const project = join(root, "project")
    write(join(project, "croakcode.json"), {
      experimental: {
        read_before_write: true,
        read_dedup: true,
        stable_prompt_prefix: false,
        deferred_tools: true,
      },
    })
    const config = loadConfig(project)
    expect(config.experimental).toEqual({
      readBeforeWrite: true,
      readDedup: true,
      stablePromptPrefix: false,
      deferredTools: true,
    })
  })
})
