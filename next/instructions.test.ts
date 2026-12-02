import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { discoverInstructions, instructionPrompt, MAX_INSTRUCTION_BYTES } from "./instructions"

let root = ""
let savedData: string | undefined

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "croak-instructions-"))
  savedData = process.env.XDG_DATA_HOME
  process.env.XDG_DATA_HOME = join(root, "data")
})

afterEach(() => {
  if (savedData === undefined) delete process.env.XDG_DATA_HOME
  else process.env.XDG_DATA_HOME = savedData
  rmSync(root, { recursive: true, force: true })
})

describe("instructions", () => {
  test("가까운 디렉터리부터 AGENTS.md 와 CLAUDE.md 를 읽고 전역 지시문을 뒤에 붙인다", () => {
    const project = join(root, "project")
    const nested = join(project, "src")
    mkdirSync(nested, { recursive: true })
    mkdirSync(join(root, "data", "croakcode-next"), { recursive: true })
    writeFileSync(join(project, "AGENTS.md"), "PROJECT RULES")
    writeFileSync(join(nested, "CLAUDE.md"), "NESTED RULES")
    writeFileSync(join(root, "data", "croakcode-next", "AGENTS.md"), "GLOBAL RULES")

    const files = discoverInstructions(nested)
    expect(files.map((file) => file.path)).toEqual([
      join(nested, "CLAUDE.md"),
      join(project, "AGENTS.md"),
      join(root, "data", "croakcode-next", "AGENTS.md"),
    ])
    expect(files.map((file) => file.content)).toEqual(["NESTED RULES", "PROJECT RULES", "GLOBAL RULES"])

    const prompt = instructionPrompt(nested)
    expect(prompt).toContain("[프로젝트 지시문]")
    expect(prompt).toContain("## " + join(nested, "CLAUDE.md"))
    expect(prompt).toContain("GLOBAL RULES")
  })

  test("빈 파일과 너무 큰 파일은 건너뛰고 extra 경로를 포함한다", () => {
    const project = join(root, "project")
    mkdirSync(project, { recursive: true })
    writeFileSync(join(project, "AGENTS.md"), "   \n")
    writeFileSync(join(project, "CLAUDE.md"), "x".repeat(MAX_INSTRUCTION_BYTES + 1))
    writeFileSync(join(project, "EXTRA.md"), "EXTRA RULES")

    expect(discoverInstructions(project)).toEqual([])
    const files = discoverInstructions(project, ["EXTRA.md"])
    expect(files.map((file) => file.content)).toEqual(["EXTRA RULES"])
    expect(instructionPrompt(project)).toBe("")
  })
})
