import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { loadConfig } from "./config"

let root = ""
let savedData: string | undefined

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "croak-config-"))
  savedData = process.env.XDG_DATA_HOME
  process.env.XDG_DATA_HOME = join(root, "data")
})

afterEach(() => {
  if (savedData === undefined) delete process.env.XDG_DATA_HOME
  else process.env.XDG_DATA_HOME = savedData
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
    const config = loadConfig(project)
    expect(config.model).toBe("project-model")
    expect(config.agent).toBe("orchestrator")
    expect(config.instructions).toEqual(["PROJECT.md"])
    expect(config.provider).toEqual({ croak: { timeout: 10 } })
    expect(config.agents?.shared?.description).toBe("프로젝트")
    expect(config.agents?.extra?.mode).toBe("subagent")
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
