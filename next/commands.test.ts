import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { discoverCommands, expandCommand, findCommand, commandHints } from "./commands"

let root: string
let config: string
const previous = {
  disable: process.env.CROAKCODE_DISABLE_GLOBAL_COMMANDS,
  config: process.env.CROAK_CONFIG_DIR,
  path: process.env.CROAKCODE_COMMAND_PATH,
  skills: process.env.CROAKCODE_DISABLE_GLOBAL_SKILLS,
}

function command(name: string, body: string, frontmatter = "") {
  const file = join(root, ".croakcode", "command", `${name}.md`)
  mkdirSync(join(file, ".."), { recursive: true })
  writeFileSync(file, `---\n${frontmatter}---\n${body}\n`)
  return file
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "croak-command-"))
  config = mkdtempSync(join(tmpdir(), "croak-command-config-"))
  process.env.CROAKCODE_DISABLE_GLOBAL_COMMANDS = "1"
  process.env.CROAK_CONFIG_DIR = config
  process.env.CROAKCODE_DISABLE_GLOBAL_SKILLS = "1"
  delete process.env.CROAKCODE_COMMAND_PATH
})

afterEach(() => {
  for (const [key, value] of [
    ["CROAKCODE_DISABLE_GLOBAL_COMMANDS", previous.disable],
    ["CROAK_CONFIG_DIR", previous.config],
    ["CROAKCODE_COMMAND_PATH", previous.path],
    ["CROAKCODE_DISABLE_GLOBAL_SKILLS", previous.skills],
  ] as const) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  rmSync(root, { recursive: true, force: true })
  rmSync(config, { recursive: true, force: true })
})

describe("commands", () => {
  test("내장 init/review 명령을 항상 제공하고 cwd를 템플릿에 넣는다", () => {
    const commands = discoverCommands(root)
    expect(commands.map((item) => item.name)).toEqual(["init", "review"])
    const init = commands.find((item) => item.name === "init")!
    expect(init.source).toBe("builtin")
    expect(init.description).toContain("AGENTS.md")
    expect(init.template).toContain("`AGENTS.md`")
    expect(init.template).toContain(`at \`${root}\``)
    expect(init.template).toContain("$ARGUMENTS")
    const review = commands.find((item) => item.name === "review")!
    expect(review.subtask).toBe(true)
    expect(review.template).toContain("You are a code reviewer")
    expect(review.hints).toContain("$ARGUMENTS")
  })

  test("프로젝트 명령의 frontmatter와 본문을 읽고 이름순으로 정렬한다", () => {
    command("hello", "Hello $ARGUMENTS", "description: 인사\nagent: tester\nmodel: croak\n")
    command("aaa", "First")
    const commands = discoverCommands(root)
    expect(commands.map((item) => item.name)).toEqual(["aaa", "hello", "init", "review"])
    const hello = commands.find((item) => item.name === "hello")!
    expect(hello.description).toBe("인사")
    expect(hello.agent).toBe("tester")
    expect(hello.model).toBe("croak")
    expect(hello.template).toBe("Hello $ARGUMENTS")
    expect(hello.source).toBe("project")
    expect(hello.location).toBe(join(root, ".croakcode", "command", "hello.md"))
  })

  test("하위 디렉터리와 commands 디렉터리도 읽으며 프로젝트 명령이 내장 명령을 덮어쓴다", () => {
    command("git/commit", "commit it")
    command("init", "custom init", "description: 직접 만든 init\n")
    mkdirSync(join(root, ".croakcode", "commands"), { recursive: true })
    writeFileSync(join(root, ".croakcode", "commands", "ship.md"), "---\ndescription: 배포\n---\nShip it\n")
    const commands = discoverCommands(root)
    expect(commands.find((item) => item.name === "git/commit")?.template).toBe("commit it")
    expect(commands.find((item) => item.name === "ship")?.description).toBe("배포")
    const init = commands.filter((item) => item.name === "init")
    expect(init).toHaveLength(1)
    expect(init[0]!.source).toBe("project")
    expect(init[0]!.template).toBe("custom init")
  })

  test(".opencode/command 와 전역 설정 디렉터리도 읽는다", () => {
    const legacy = join(root, ".opencode", "command", "legacy.md")
    mkdirSync(join(legacy, ".."), { recursive: true })
    writeFileSync(legacy, "legacy body")
    const global = join(config, "command", "global.md")
    mkdirSync(join(global, ".."), { recursive: true })
    writeFileSync(global, "---\ndescription: 전역\n---\nglobal body")
    delete process.env.CROAKCODE_DISABLE_GLOBAL_COMMANDS
    const commands = discoverCommands(root)
    expect(commands.find((item) => item.name === "legacy")?.source).toBe("project")
    expect(commands.find((item) => item.name === "global")?.source).toBe("global")
    expect(findCommand(root, "global")?.template).toBe("global body")
    expect(findCommand(root, "missing")).toBeUndefined()
    expect(findCommand(root, "../escape")).toBeUndefined()
  })

  test("스킬을 슬래시 명령으로 등록하되 같은 이름의 명령이 우선한다", () => {
    const file = join(root, ".croakcode", "skills", "review-helper", "SKILL.md")
    mkdirSync(join(file, ".."), { recursive: true })
    writeFileSync(file, "---\nname: review-helper\ndescription: 리뷰 도우미\n---\nCheck $ARGUMENTS carefully.\n")
    const skill = findCommand(root, "review-helper")!
    expect(skill.source).toBe("skill")
    expect(skill.description).toBe("리뷰 도우미")
    expect(skill.template).toBe("Check $ARGUMENTS carefully.")
    expect(skill.location).toBe(file)

    command("review-helper", "command wins")
    const override = findCommand(root, "review-helper")!
    expect(override.source).toBe("project")
    expect(override.template).toBe("command wins")
  })

  test("CROAKCODE_COMMAND_PATH 로 추가 디렉터리를 읽는다", () => {
    const extra = join(root, "extra")
    mkdirSync(extra, { recursive: true })
    writeFileSync(join(extra, "extra.md"), "extra body")
    process.env.CROAKCODE_COMMAND_PATH = extra
    expect(findCommand(root, "extra")?.template).toBe("extra body")
  })

  test("CRLF와 BOM이 있는 frontmatter도 읽는다", () => {
    const file = join(root, ".croakcode", "command", "windows.md")
    mkdirSync(join(file, ".."), { recursive: true })
    writeFileSync(file, "\uFEFF---\r\ndescription: CRLF\r\nsubtask: true\r\n---\r\nBody.\r\n")
    const windows = findCommand(root, "windows")!
    expect(windows.description).toBe("CRLF")
    expect(windows.subtask).toBe(true)
    expect(windows.template).toBe("Body.")
  })

  test("빈 본문·64KB 초과·NUL·심볼릭 링크 명령은 건너뛴다", () => {
    command("empty", "")
    const big = command("big", "x".repeat(70 * 1024))
    const nul = command("nul", "a\u0000b")
    const linked = join(root, ".croakcode", "command", "linked.md")
    symlinkSync(big, linked)
    expect(discoverCommands(root).map((item) => item.name)).toEqual(["init", "review"])
    expect(findCommand(root, "empty")).toBeUndefined()
    expect(findCommand(root, "big")).toBeUndefined()
    expect(findCommand(root, "nul")).toBeUndefined()
    expect(findCommand(root, "linked")).toBeUndefined()
  })

  test("croakcode.json command 항목을 읽고 파일 명령보다 우선한다", () => {
    command("deploy", "file deploy")
    writeFileSync(
      join(root, "croakcode.json"),
      JSON.stringify({
        command: {
          deploy: { template: "config deploy $ARGUMENTS", description: "설정 배포", agent: "developer" },
          ship: { template: "Ship it", subtask: true },
          bad: { description: "템플릿 없음" },
          "../escape": { template: "nope" },
        },
      }),
    )
    const commands = discoverCommands(root)
    const deploy = commands.find((item) => item.name === "deploy")!
    expect(deploy.template).toBe("config deploy $ARGUMENTS")
    expect(deploy.description).toBe("설정 배포")
    expect(deploy.agent).toBe("developer")
    expect(deploy.source).toBe("config")
    expect(deploy.hints).toEqual(["$ARGUMENTS"])
    expect(commands.find((item) => item.name === "ship")?.subtask).toBe(true)
    expect(commands.find((item) => item.name === "bad")).toBeUndefined()
    expect(commands.find((item) => item.name === "../escape")).toBeUndefined()
    expect(commands.filter((item) => item.name === "deploy")).toHaveLength(1)
  })
})

describe("expandCommand", () => {
  test("$ARGUMENTS 는 입력을 그대로 넣는다", () => {
    expect(expandCommand("Review $ARGUMENTS", 'abc "d e"')).toBe('Review abc "d e"')
  })

  test("$& 같은 치환 패턴도 입력 그대로 보존한다", () => {
    expect(expandCommand("Review $ARGUMENTS", "$& $$ $` $'")).toBe("Review $& $$ $` $'")
  })

  test("$1 은 첫 인자, 마지막 번호는 남은 인자를 모두 받는다", () => {
    expect(expandCommand("$1 / $2", "a b c")).toBe("a / b c")
    expect(expandCommand("$1 $2 $3", "a b c d")).toBe("a b c d")
  })

  test("인용한 인자는 번호 플레이스홀더에서 따옴표를 벗긴다", () => {
    expect(expandCommand("$1|$2", '"hello world" second')).toBe("hello world|second")
  })

  test("플레이스홀더가 없으면 입력을 본문 끝에 붙인다", () => {
    expect(expandCommand("Do it.", "carefully")).toBe("Do it.\n\ncarefully")
    expect(expandCommand("Do it.", "  ")).toBe("Do it.")
  })

  test("없는 번호는 빈 문자열이 되고 앞뒤 공백은 정리한다", () => {
    expect(expandCommand("[$1][$2]", "only")).toBe("[only][]")
  })

  test("hints 는 번호와 $ARGUMENTS 를 중복 없이 돌려준다", () => {
    expect(commandHints("$2 $1 $1 $ARGUMENTS")).toEqual(["$1", "$2", "$ARGUMENTS"])
    expect(commandHints("plain")).toEqual([])
  })
})
