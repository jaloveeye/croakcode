import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { discoverSkills, renderSkill, requireSkill, skillFiles, SkillError } from "./skills"

let root: string
const previous = process.env.CROAKCODE_DISABLE_GLOBAL_SKILLS

function skill(name: string, body: string, description = "") {
  const dir = join(root, ".croakcode", "skills", name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, "SKILL.md"),
    `---\nname: ${name}\n${description ? `description: ${description}\n` : ""}---\n${body}\n`,
  )
  return dir
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "croak-skill-"))
  process.env.CROAKCODE_DISABLE_GLOBAL_SKILLS = "1"
})

afterEach(() => {
  if (previous === undefined) delete process.env.CROAKCODE_DISABLE_GLOBAL_SKILLS
  else process.env.CROAKCODE_DISABLE_GLOBAL_SKILLS = previous
  rmSync(root, { recursive: true, force: true })
})

describe("skills", () => {
  test("프로젝트 스킬의 frontmatter를 읽고 이름순으로 정렬한다", () => {
    skill("review", "Review the diff.", "Review code")
    skill("alpha", "Alpha body.")
    const skills = discoverSkills(root)
    expect(skills.map((s) => s.name)).toEqual(["alpha", "review"])
    const review = skills.find((s) => s.name === "review")!
    expect(review.description).toBe("Review code")
    expect(review.content).toBe("Review the diff.")
    expect(review.location).toBe(join(root, ".croakcode", "skills", "review", "SKILL.md"))
  })

  test("frontmatter가 없으면 디렉터리 이름을 스킬 이름으로 쓴다", () => {
    const dir = join(root, ".claude", "skills", "plain")
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "SKILL.md"), "Just do it.\n")
    const skill = discoverSkills(root).find((s) => s.name === "plain")!
    expect(skill.content).toBe("Just do it.")
    expect(skill.description).toBe("")
  })

  test("CRLF와 BOM이 있는 frontmatter도 읽는다", () => {
    const dir = join(root, ".croakcode", "skills", "windows")
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "SKILL.md"), "\uFEFF---\r\nname: windows\r\ndescription: CRLF\r\n---\r\nBody.\r\n")
    const skill = discoverSkills(root).find((s) => s.name === "windows")!
    expect(skill.description).toBe("CRLF")
    expect(skill.content).toBe("Body.")
  })

  test("requireSkill 은 없는 스킬과 잘못된 이름을 구분해 거부한다", () => {
    skill("review", "body")
    expect(requireSkill(root, "review").name).toBe("review")
    expect(() => requireSkill(root, "missing")).toThrow(SkillError)
    try {
      requireSkill(root, "missing")
    } catch (error) {
      expect((error as SkillError).code).toBe("skill_not_found")
      expect((error as SkillError).message).toContain("review")
    }
    for (const name of ["", "../escape", "a/b", "x".repeat(80), 42]) {
      expect(() => requireSkill(root, name)).toThrow(SkillError)
    }
  })

  test("64KB를 넘거나 NUL이 있거나 심볼릭 링크인 스킬은 건너뛴다", () => {
    const big = join(root, ".croakcode", "skills", "big")
    mkdirSync(big, { recursive: true })
    writeFileSync(join(big, "SKILL.md"), `---\nname: big\n---\n${"x".repeat(70 * 1024)}`)
    const nul = join(root, ".croakcode", "skills", "nul")
    mkdirSync(nul, { recursive: true })
    writeFileSync(join(nul, "SKILL.md"), "---\nname: nul\n---\na\u0000b")
    const linked = join(root, ".croakcode", "skills", "linked")
    mkdirSync(linked, { recursive: true })
    symlinkSync(big, join(linked, "SKILL.md"))
    expect(discoverSkills(root)).toEqual([])
  })

  test("skillFiles 는 상대 경로를 최대 10개까지 보여준다", () => {
    const dir = skill("review", "body")
    mkdirSync(join(dir, "assets"))
    writeFileSync(join(dir, "assets", "run.sh"), "echo hi")
    for (let index = 0; index < 15; index++) writeFileSync(join(dir, `ref-${index}.md`), "x")
    const tree = skillFiles(requireSkill(root, "review"))
    expect(tree.length).toBe(10)
    expect(tree).toContain(join("assets", "run.sh"))
    expect(tree).not.toContain("SKILL.md")
  })

  test("renderSkill 은 내용, 기준 디렉터리, 파일 목록을 함께 돌려준다", () => {
    const dir = skill("review", "body")
    writeFileSync(join(dir, "notes.md"), "note")
    const rendered = renderSkill(requireSkill(root, "review"))
    expect(rendered).toContain('<skill_content name="review">')
    expect(rendered).toContain("body")
    expect(rendered).toContain(`Base directory for this skill: ${dir}`)
    expect(rendered).toContain(join(dir, "notes.md"))
  })
})
