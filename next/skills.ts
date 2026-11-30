import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, isAbsolute, join, relative } from "node:path"

export type Skill = {
  name: string
  description: string
  location: string
  content: string
}

export class SkillError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

const MAX_SKILL_BYTES = 64 * 1024
const MAX_DEPTH = 6
const MAX_FILES = 10
const NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/
const SKIP_DIRS = new Set(["node_modules", ".git", ".hg", ".svn", "dist", "build", ".cache"])

function fail(code: string, message: string): never {
  throw new SkillError(code, message)
}

function parseFrontmatter(raw: string, file: string): { name: string; description: string; body: string } {
  const text = raw.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n")
  if (!text.startsWith("---")) return { name: basename(dirname(file)), description: "", body: text }
  const end = text.indexOf("\n---", 3)
  if (end < 0) fail("skill_invalid", `스킬 frontmatter가 닫히지 않았다: ${file}`)
  const header = text.slice(3, end)
  const bodyStart = text.indexOf("\n", end + 4)
  const body = bodyStart < 0 ? "" : text.slice(bodyStart + 1)
  const fields: Record<string, string> = {}
  for (const line of header.split("\n")) {
    const match = /^([a-zA-Z][a-zA-Z0-9_-]*):\s*(.*)$/.exec(line.trim())
    if (!match) continue
    const value = match[2]!.trim().replace(/^["']|["']$/g, "")
    if (value) fields[match[1]!] = value
  }
  return { name: fields.name || basename(dirname(file)), description: fields.description ?? "", body }
}

function readSkill(file: string): Skill | null {
  let stat
  try {
    stat = lstatSync(file)
  } catch {
    return null
  }
  if (!stat.isFile() || stat.isSymbolicLink()) return null
  if (stat.size > MAX_SKILL_BYTES) return null
  let text: string
  try {
    const bytes = readFileSync(file)
    if (bytes.includes(0)) return null
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    return null
  }
  const parsed = parseFrontmatter(text, file)
  const name = parsed.name.trim()
  if (!NAME_RE.test(name)) return null
  return { name, description: parsed.description, location: file, content: parsed.body.trim() }
}

function walk(root: string, out: string[], depth = 0): void {
  if (depth > MAX_DEPTH || !existsSync(root)) return
  let entries
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue
      walk(join(root, entry.name), out, depth + 1)
    } else if (entry.isFile() && entry.name === "SKILL.md") {
      out.push(join(root, entry.name))
    }
  }
}

function roots(cwd: string): string[] {
  const list = [
    join(cwd, ".croakcode"),
    join(cwd, ".claude", "skills"),
    join(cwd, ".agents", "skills"),
  ]
  if (process.env.CROAKCODE_DISABLE_GLOBAL_SKILLS !== "1") {
    const home = homedir()
    list.push(
      join(home, ".claude", "skills"),
      join(home, ".agents", "skills"),
      join(home, ".config", "croakcode", "skill"),
      join(home, ".config", "croakcode", "skills"),
    )
  }
  const extra = process.env.CROAKCODE_SKILL_PATH ?? ""
  for (const item of extra.split(":")) {
    const path = item.trim()
    if (!path) continue
    list.push(isAbsolute(path) ? path : join(cwd, path))
  }
  return list
}

/** cwd와 전역 설정에서 SKILL.md를 찾아 이름순으로 돌려준다. 같은 이름은 먼저 찾은 쪽을 쓴다. */
export function discoverSkills(cwd: string): Skill[] {
  const files: string[] = []
  for (const root of roots(cwd)) walk(root, files)
  const byName = new Map<string, Skill>()
  for (const file of files) {
    const skill = readSkill(file)
    if (skill && !byName.has(skill.name)) byName.set(skill.name, skill)
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name))
}

export function requireSkill(cwd: string, rawName: unknown): Skill {
  const name = typeof rawName === "string" ? rawName.trim() : ""
  if (!name) fail("skill_invalid", "skill name이 비어 있다")
  if (!NAME_RE.test(name)) fail("skill_invalid", "skill name 형식이 올바르지 않다")
  const skills = discoverSkills(cwd)
  const found = skills.find((skill) => skill.name === name)
  if (!found) {
    fail("skill_not_found", `스킬을 찾을 수 없다: ${name} (사용 가능: ${skills.map((s) => s.name).join(", ") || "없음"})`)
  }
  return found
}

/** 스킬 디렉터리의 파일 이름을 최대 10개 샘플링한다(내용은 읽지 않는다). */
export function skillFiles(skill: Skill): string[] {
  const dir = dirname(skill.location)
  const files: string[] = []
  const collect = (current: string, depth: number): void => {
    if (files.length >= 200 || depth > 3) return
    let entries
    try {
      entries = readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
    } catch {
      return
    }
    for (const entry of entries) {
      if (files.length >= 200) break
      if (entry.isSymbolicLink()) continue
      const full = join(current, entry.name)
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue
        collect(full, depth + 1)
      } else if (entry.isFile() && entry.name !== "SKILL.md") {
        files.push(relative(dir, full))
      }
    }
  }
  collect(dir, 0)
  return files.sort((a, b) => a.localeCompare(b)).slice(0, MAX_FILES)
}

export function renderSkill(skill: Skill, files = skillFiles(skill)): string {
  return [
    `<skill_content name="${skill.name}">`,
    `# Skill: ${skill.name}`,
    ...(skill.description ? ["", skill.description] : []),
    "",
    skill.content,
    "",
    `Base directory for this skill: ${dirname(skill.location)}`,
    "Relative paths in this skill (e.g., scripts/, reference/) are relative to this base directory.",
    "",
    "<skill_files>",
    ...files.map((file) => `<file>${join(dirname(skill.location), file)}</file>`),
    "</skill_files>",
    "</skill_content>",
  ].join("\n")
}
