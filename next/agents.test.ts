import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  AGENTS,
  AgentError,
  DEFAULT_AGENT,
  MAX_DELEGATION_DEPTH,
  agentAllows,
  canDelegate,
  createAgentFile,
  listAgents,
  resolveAgent,
} from "./agents"
import { toolsForAgent } from "./session"

let root = ""
let savedData: string | undefined

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "croak-agents-"))
  savedData = process.env.XDG_DATA_HOME
  process.env.XDG_DATA_HOME = join(root, "data")
})

afterEach(() => {
  if (savedData === undefined) delete process.env.XDG_DATA_HOME
  else process.env.XDG_DATA_HOME = savedData
  rmSync(root, { recursive: true, force: true })
})

function names(tools: unknown[]): string[] {
  return tools.map((tool) => {
    const fn = (tool as { function?: { name?: string } }).function
    return fn?.name ?? ""
  })
}

describe("agents", () => {
  test("역할 이름은 중복이 없고 기본 역할이 존재한다", () => {
    const names = listAgents().map((agent) => agent.name)
    expect(new Set(names).size).toBe(AGENTS.length)
    expect(names).toContain(DEFAULT_AGENT)
    expect(resolveAgent().name).toBe(DEFAULT_AGENT)
    expect(resolveAgent("  planner  ").name).toBe("planner")
  })

  test("모르는 역할은 AgentError 로 거부한다", () => {
    expect(() => resolveAgent("nope")).toThrow(AgentError)
    try {
      resolveAgent("nope")
    } catch (error) {
      expect((error as AgentError).code).toBe("agent_unknown")
      expect((error as Error).message).toContain("orchestrator")
    }
  })

  test("읽기 전용 역할은 쓰기·셸·위임을 금지한다", () => {
    for (const name of ["planner", "explorer", "code-reviewer", "adversarial-reviewer", "designer", "product-planner"]) {
      const agent = resolveAgent(name)
      for (const tool of ["write", "edit", "apply_patch", "shell", "task", "repo_clone", "mcp"]) {
        expect(agentAllows(agent, tool)).toBe(false)
      }
      expect(agentAllows(agent, "read")).toBe(true)
    }
  })

  test("개발 제한 역할은 셸·위임·LSP·MCP 실행도 금지한다", () => {
    const agent = resolveAgent("developer-restricted")
    for (const tool of ["shell", "task", "lsp", "mcp"]) expect(agentAllows(agent, tool)).toBe(false)
    expect(agentAllows(agent, "read")).toBe(true)
    expect(agentAllows(resolveAgent("tester"), "mcp")).toBe(false)
  })

  test("위임 가능 여부는 역할과 깊이 상한을 함께 본다", () => {
    const orchestrator = resolveAgent("orchestrator")
    expect(canDelegate(orchestrator, 0)).toBe(true)
    expect(canDelegate(orchestrator, MAX_DELEGATION_DEPTH - 1)).toBe(true)
    expect(canDelegate(orchestrator, MAX_DELEGATION_DEPTH)).toBe(false)
    expect(canDelegate(resolveAgent("developer-full"), 0)).toBe(false)
    expect(canDelegate(resolveAgent("explorer"), 0)).toBe(false)
  })

  test("toolsForAgent 는 역할 제한·깊이·세션 전용 도구를 반영한다", () => {
    const root = names(toolsForAgent(resolveAgent("orchestrator"), 0))
    expect(root).toContain("task")
    expect(root).toContain("ListAgents")
    expect(root).toContain("SendMessage")

    const deep = names(toolsForAgent(resolveAgent("orchestrator"), MAX_DELEGATION_DEPTH))
    expect(deep).not.toContain("task")

    const child = names(toolsForAgent(resolveAgent("developer-full"), 1, false))
    expect(child).toContain("write")
    expect(child).not.toContain("task")
    expect(child).not.toContain("ListAgents")
    expect(child).not.toContain("SendMessage")
  })
})

describe("agent create", () => {
  test("upstream permission frontmatter 를 읽어 금지·승인 도구로 펼친다", () => {
    const dir = join(root, ".croakcode", "agent")
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, "reviewer.md"),
      [
        "---",
        "description: 검토 역할",
        "mode: primary",
        "permission:",
        "  bash: deny",
        "  edit: deny",
        "  task: ask",
        "---",
        "REVIEW PROMPT",
        "",
      ].join("\n"),
    )
    const agent = resolveAgent("reviewer", root)
    expect(agent.mode).toBe("primary")
    expect(agentAllows(agent, "shell")).toBe(false)
    expect(agentAllows(agent, "write")).toBe(false)
    expect(agentAllows(agent, "edit")).toBe(false)
    expect(agentAllows(agent, "apply_patch")).toBe(false)
    expect(agentAllows(agent, "read")).toBe(true)
    expect(agent.ask).toContain("task")
  })

  test("에이전트 파일을 만들고 다시 목록에서 읽으며 덮어쓰지 않는다", () => {
    const file = createAgentFile({
      cwd: root,
      description: "Review API changes and report regressions",
      name: "api-reviewer",
      mode: "subagent",
      permissions: ["read", "grep", "task"],
    })
    expect(file).toBe(join(root, ".croakcode", "agents", "api-reviewer.md"))
    expect(existsSync(file)).toBe(true)
    const text = readFileSync(file, "utf8")
    expect(text).toContain("description: \"Review API changes and report regressions\"")
    expect(text).toContain("mode: subagent")
    expect(text).toContain("  bash: deny")
    expect(text).toContain("  edit: deny")
    expect(text).not.toContain("  read: deny")
    expect(text).not.toContain("  task: deny")

    const agent = resolveAgent("api-reviewer", root)
    expect(agent.mode).toBe("subagent")
    expect(agentAllows(agent, "read")).toBe(true)
    expect(agentAllows(agent, "task")).toBe(true)
    expect(agentAllows(agent, "shell")).toBe(false)
    expect(agentAllows(agent, "write")).toBe(false)
    expect(() => createAgentFile({ cwd: root, description: "again", name: "api-reviewer" })).toThrow(AgentError)
  })

  test("한글 설명은 안정적인 해시 이름으로 만들고 잘못된 권한은 거부한다", () => {
    const file = createAgentFile({ cwd: root, description: "결제 모듈을 검토한다", permissions: [] })
    expect(file).toMatch(/agent-[0-9a-f]{8}\.md$/)
    const agent = resolveAgent(file.split("/").at(-1)!.replace(/\.md$/, ""), root)
    expect(agentAllows(agent, "read")).toBe(false)
    expect(agentAllows(agent, "shell")).toBe(false)
    expect(() => createAgentFile({ cwd: root, description: "x", permissions: ["nope"] })).toThrow(AgentError)
  })
})

describe("custom agents", () => {
  test(".croakcode/agent/*.md 의 frontmatter 와 본문을 읽는다", () => {
    const dir = join(root, ".croakcode", "agent")
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, "custom.md"),
      "---\ndescription: 사용자 역할\nmode: subagent\ntools: [read, grep]\nask: [shell]\n---\nCUSTOM PROMPT\n",
    )
    const agent = resolveAgent("custom", root)
    expect(agent.name).toBe("custom")
    expect(agent.description).toBe("사용자 역할")
    expect(agent.mode).toBe("subagent")
    expect(agent.prompt).toBe("CUSTOM PROMPT")
    expect(agentAllows(agent, "read")).toBe(true)
    expect(agentAllows(agent, "grep")).toBe(true)
    expect(agentAllows(agent, "write")).toBe(false)
    expect(agentAllows(agent, "shell")).toBe(false)
    expect(agent.ask).toEqual(["shell"])
    expect(listAgents(root).some((item) => item.name === "custom")).toBe(true)
  })

  test("설치본 ~/.croakcode/agent 정의를 읽고 프로젝트 정의가 같은 이름을 덮는다", () => {
    const saved = process.env.CROAKCODE_LEGACY_CONFIG_DIR
    try {
      const legacy = join(root, "legacy")
      process.env.CROAKCODE_LEGACY_CONFIG_DIR = legacy
      mkdirSync(join(legacy, "agent"), { recursive: true })
      writeFileSync(join(legacy, "agent", "shared.md"), "---\ndescription: 전역\n---\nGLOBAL PROMPT\n")
      mkdirSync(join(root, ".croakcode", "agent"), { recursive: true })
      writeFileSync(join(root, ".croakcode", "agent", "shared.md"), "---\ndescription: 프로젝트\n---\nPROJECT PROMPT\n")
      expect(resolveAgent("shared", root).prompt).toBe("PROJECT PROMPT")
    } finally {
      if (saved === undefined) delete process.env.CROAKCODE_LEGACY_CONFIG_DIR
      else process.env.CROAKCODE_LEGACY_CONFIG_DIR = saved
    }
  })

  test("maxToolRounds 는 markdown·JSON 에서 읽고 상위 우선순위의 잘못된 값은 무시한다", () => {
    const dir = join(root, ".croakcode", "agent")
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "rounds.md"), "---\ndescription: 라운드\nmaxToolRounds: 4\n---\nROUNDS PROMPT\n")
    expect(resolveAgent("rounds", root).maxToolRounds).toBe(4)

    writeFileSync(
      join(root, "croakcode.json"),
      JSON.stringify({ agent: { rounds: { description: "설정", maxToolRounds: "8" } } }),
    )
    expect(resolveAgent("rounds", root).maxToolRounds).toBe(4)

    writeFileSync(
      join(root, "croakcode.json"),
      JSON.stringify({ agent: { rounds: { description: "설정", maxToolRounds: 200 } } }),
    )
    expect(resolveAgent("rounds", root).maxToolRounds).toBe(200)

    writeFileSync(
      join(root, "croakcode.json"),
      JSON.stringify({ agent: { rounds: { description: "설정", maxToolRounds: 201 } } }),
    )
    expect(resolveAgent("rounds", root).maxToolRounds).toBe(4)
    writeFileSync(
      join(root, "croakcode.json"),
      JSON.stringify({ agent: { rounds: { description: "설정", maxToolRounds: 0 } } }),
    )
    expect(resolveAgent("rounds", root).maxToolRounds).toBe(0)
  })

  test("explorationLimit 은 markdown·JSON 에서 읽고 잘못된 값은 무시한다", () => {
    const dir = join(root, ".croakcode", "agent")
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "explore.md"), "---\ndescription: 탐색\nexplorationLimit: 6\n---\nEXPLORE PROMPT\n")
    expect(resolveAgent("explore", root).explorationLimit).toBe(6)

    writeFileSync(
      join(root, "croakcode.json"),
      JSON.stringify({ agent: { explore: { description: "설정", explorationLimit: "8" } } }),
    )
    expect(resolveAgent("explore", root).explorationLimit).toBe(6)

    writeFileSync(
      join(root, "croakcode.json"),
      JSON.stringify({ agent: { explore: { description: "설정", explorationLimit: 24 } } }),
    )
    expect(resolveAgent("explore", root).explorationLimit).toBe(24)

    writeFileSync(
      join(root, "croakcode.json"),
      JSON.stringify({ agent: { explore: { description: "설정", explorationLimit: 201 } } }),
    )
    expect(resolveAgent("explore", root).explorationLimit).toBe(6)

    writeFileSync(
      join(root, "croakcode.json"),
      JSON.stringify({ agent: { explore: { description: "설정", explorationLimit: 0 } } }),
    )
    expect(resolveAgent("explore", root).explorationLimit).toBe(0)
  })

  test("croakcode.json agent 정의도 역할로 읽고 파일 정의보다 우선한다", () => {
    const dir = join(root, ".croakcode", "agent")
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "merged.md"), "---\ndescription: 파일 정의\n---\nFILE PROMPT\n")
    writeFileSync(
      join(root, "croakcode.json"),
      JSON.stringify({
        model: "croak-small",
        default_agent: "merged",
        agent: {
          merged: { description: "설정 정의", mode: "primary", prompt: "CONFIG PROMPT", deny: ["write"] },
        },
      }),
    )
    const agent = resolveAgent("merged", root)
    expect(agent.description).toBe("설정 정의")
    expect(agent.prompt).toBe("CONFIG PROMPT")
    expect(agent.mode).toBe("primary")
    expect(agentAllows(agent, "write")).toBe(false)
  })
})
