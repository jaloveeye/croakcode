import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs"
import { homedir } from "node:os"
import { delimiter, isAbsolute, join, relative } from "node:path"
import INITIALIZE_TEMPLATE from "../upstream/packages/opencode/src/command/template/initialize.txt"
import REVIEW_TEMPLATE from "../upstream/packages/opencode/src/command/template/review.txt"
import { loadConfig, type ConfigCommand } from "./config"
import { discoverSkills } from "./skills"

export type CommandSource = "builtin" | "global" | "project" | "config" | "skill"

export type Command = {
  name: string
  description: string
  template: string
  agent?: string
  model?: string
  subtask?: boolean
  hints: string[]
  source: CommandSource
  location?: string
}

const MAX_COMMAND_BYTES = 64 * 1024
const MAX_DEPTH = 4
const MAX_FILES = 100
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/
const SKIP_DIRS = new Set(["node_modules", ".git", ".hg", ".svn", "dist", "build", ".cache"])
const ARG_RE = /(?:\[Image\s+\d+\]|"[^"]*"|'[^']*'|[^\s"']+)/gi
const PLACEHOLDER_RE = /\$(\d+)/g

type Frontmatter = {
  description: string
  agent?: string
  model?: string
  subtask?: boolean
  body: string
}

function parseFrontmatter(raw: string): Frontmatter {
  const text = raw.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n")
  const match = /^---\n(?:([\s\S]*?)\n)?---(?:\n|$)/.exec(text)
  if (!match) return { description: "", body: text }
  const fields: Record<string, string> = {}
  for (const line of (match[1] ?? "").split("\n")) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith("#")) continue
    const pair = /^([a-zA-Z][a-zA-Z0-9_-]*):\s*(.*)$/.exec(trimmed)
    if (!pair) continue
    const value = pair[2]!.trim().replace(/^["']|["']$/g, "")
    if (value) fields[pair[1]!] = value
  }
  const bodyStart = match[0].length
  const subtask = fields.subtask?.toLowerCase()
  return {
    description: fields.description ?? "",
    agent: fields.agent,
    model: fields.model,
    subtask: subtask === "true" || subtask === "yes" || subtask === "1" ? true : subtask === "false" ? false : undefined,
    body: text.slice(bodyStart),
  }
}

/** 명령 인자를 셸과 비슷하게 나눈다. 따옴표로 묶은 공백은 유지한다. */
export function commandArguments(argumentText: string): string[] {
  return Array.from(argumentText.matchAll(ARG_RE)).map((match) => match[0].replace(/^["']|["']$/g, ""))
}

/** `$ARGUMENTS`, `$1`… 플레이스홀더를 실제 입력으로 바꾼다. 마지막 번호는 남은 인자를 모두 받는다. */
export function expandCommand(template: string, argumentText: string): string {
  const args = commandArguments(argumentText)
  const placeholders = Array.from(template.matchAll(PLACEHOLDER_RE))
  let last = 0
  for (const match of placeholders) {
    const position = Number(match[1])
    if (position > last) last = position
  }
  let expanded = template.replace(PLACEHOLDER_RE, (_, digits: string) => {
    const position = Number(digits)
    const index = position - 1
    if (index >= args.length) return ""
    if (position === last) return args.slice(index).join(" ")
    return args[index] ?? ""
  })
  expanded = expanded.replaceAll("$ARGUMENTS", () => argumentText)
  if (placeholders.length === 0 && !template.includes("$ARGUMENTS") && argumentText.trim()) {
    expanded += "\n\n" + argumentText
  }
  return expanded.trim()
}

export function commandHints(template: string): string[] {
  const numbered = Array.from(new Set(Array.from(template.matchAll(PLACEHOLDER_RE), (match) => match[0]))).sort()
  if (template.includes("$ARGUMENTS")) numbered.push("$ARGUMENTS")
  return numbered
}

function builtins(cwd: string): Command[] {
  const initTemplate = INITIALIZE_TEMPLATE.replaceAll("${path}", () => cwd)
  const reviewTemplate = REVIEW_TEMPLATE.replaceAll("${path}", () => cwd)
  return [
    {
      name: "init",
      description: "AGENTS.md 를 조사해 작성하거나 갱신한다",
      template: initTemplate,
      hints: commandHints(initTemplate),
      source: "builtin",
    },
    {
      name: "review",
      description: "변경 사항을 리뷰한다 [커밋|브랜치|PR], 기본값은 커밋되지 않은 변경",
      template: reviewTemplate,
      subtask: true,
      hints: commandHints(reviewTemplate),
      source: "builtin",
    },
  ]
}

function validName(name: string): boolean {
  return NAME_RE.test(name) && !name.includes("..") && !name.includes("//") && !name.endsWith("/")
}

function commandName(root: string, file: string): string | null {
  const name = relative(root, file).replaceAll("\\", "/").replace(/\.md$/i, "")
  return validName(name) ? name : null
}

function readCommand(file: string, source: CommandSource, root: string): Command | null {
  let stat
  try {
    stat = lstatSync(file)
  } catch {
    return null
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_COMMAND_BYTES) return null
  let text: string
  try {
    const bytes = readFileSync(file)
    if (bytes.includes(0)) return null
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    return null
  }
  const name = commandName(root, file)
  if (!name) return null
  const parsed = parseFrontmatter(text)
  const template = parsed.body.trim()
  if (!template) return null
  return {
    name,
    description: parsed.description,
    template,
    agent: parsed.agent,
    model: parsed.model,
    subtask: parsed.subtask,
    hints: commandHints(template),
    source,
    location: file,
  }
}

function walk(dir: string, source: CommandSource, out: Command[], depth = 0, base = dir): void {
  if (depth > MAX_DEPTH || !existsSync(dir)) return
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (out.length >= MAX_FILES) return
    if (entry.isSymbolicLink()) continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue
      walk(path, source, out, depth + 1, base)
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
      const command = readCommand(path, source, base)
      if (command) out.push(command)
    }
  }
}

function configCommand(name: string, spec: ConfigCommand): Command | null {
  const template = spec.template.trim()
  if (!template) return null
  return {
    name,
    description: spec.description?.trim() ?? "",
    template,
    agent: spec.agent,
    model: spec.model,
    subtask: spec.subtask,
    hints: commandHints(template),
    source: "config",
  }
}

/** 프로젝트·전역 설정에서 슬래시 명령을 찾는다. 나중에 찾은 명령이 같은 이름을 덮어쓴다. */
export function discoverCommands(cwd: string): Command[] {
  const commands = new Map<string, Command>()
  for (const command of builtins(cwd)) commands.set(command.name, command)

  const roots: Array<{ path: string; source: CommandSource }> = []
  if (process.env.CROAKCODE_DISABLE_GLOBAL_COMMANDS !== "1") {
    const bases = [join(homedir(), ".config", "croakcode"), join(homedir(), ".croakcode")]
    if (process.env.CROAK_CONFIG_DIR) bases.push(process.env.CROAK_CONFIG_DIR)
    for (const base of bases) {
      roots.push({ path: join(base, "command"), source: "global" })
      roots.push({ path: join(base, "commands"), source: "global" })
    }
  }
  roots.push({ path: join(cwd, ".croakcode", "command"), source: "project" })
  roots.push({ path: join(cwd, ".croakcode", "commands"), source: "project" })
  roots.push({ path: join(cwd, ".opencode", "command"), source: "project" })
  roots.push({ path: join(cwd, ".opencode", "commands"), source: "project" })
  const extra = process.env.CROAKCODE_COMMAND_PATH ?? ""
  for (const item of extra.split(delimiter)) {
    const path = item.trim()
    if (!path) continue
    roots.push({ path: isAbsolute(path) ? path : join(cwd, path), source: "project" })
  }

  for (const root of roots) {
    const found: Command[] = []
    walk(root.path, root.source, found)
    for (const command of found) commands.set(command.name, command)
  }

  // opencode.json `command` 항목이 파일 명령보다 우선한다. template 이 있는 항목만 인정한다.
  const configured = loadConfig(cwd).commands ?? {}
  for (const [name, spec] of Object.entries(configured)) {
    if (!validName(name)) continue
    const command = configCommand(name, spec)
    if (command) commands.set(name, command)
  }

  // 스킬은 같은 이름의 명령이 없을 때만 슬래시 명령으로 등록한다(upstream Command 순서와 같다).
  for (const skill of discoverSkills(cwd)) {
    if (!validName(skill.name) || commands.has(skill.name)) continue
    commands.set(skill.name, {
      name: skill.name,
      description: skill.description,
      template: skill.content,
      hints: commandHints(skill.content),
      source: "skill",
      location: skill.location,
    })
  }
  return Array.from(commands.values()).sort((a, b) => a.name.localeCompare(b.name))
}

export function findCommand(cwd: string, name: string): Command | undefined {
  if (!validName(name)) return undefined
  return discoverCommands(cwd).find((command) => command.name === name)
}
