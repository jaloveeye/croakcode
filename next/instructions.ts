import { readFileSync, statSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { dataDir } from "./paths"

const MAX_INSTRUCTION_BYTES = 64 * 1024
const MAX_INSTRUCTION_FILES = 16
const NAMES = ["AGENTS.md", "CLAUDE.md"]

function regularFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

function readInstruction(path: string): string | null {
  try {
    if (!regularFile(path)) return null
    if (statSync(path).size > MAX_INSTRUCTION_BYTES) return null
    const text = readFileSync(path, "utf8").trim()
    return text ? text : null
  } catch {
    return null
  }
}

/**
 * 프로젝트 지시문 후보를 가까운 디렉터리부터 찾는다. 상위 디렉터리의 `AGENTS.md`와
 * `CLAUDE.md`를 함께 읽고, 전역 데이터 디렉터리의 `AGENTS.md`/`CLAUDE.md`도 포함한다.
 */
export function discoverInstructions(cwd: string, extra: string[] = []): Array<{ path: string; content: string }> {
  const found: Array<{ path: string; content: string }> = []
  const seen = new Set<string>()
  const add = (path: string) => {
    const absolute = resolve(path)
    if (seen.has(absolute) || found.length >= MAX_INSTRUCTION_FILES) return
    const content = readInstruction(absolute)
    if (!content) return
    seen.add(absolute)
    found.push({ path: absolute, content })
  }

  let current = resolve(cwd)
  while (true) {
    for (const name of NAMES) add(join(current, name))
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  for (const name of NAMES) add(join(dataDir(), name))
  for (const name of extra) {
    if (!name.trim()) continue
    add(resolve(cwd, name))
  }
  return found
}

/** 세션 시스템 프롬프트에 붙일 프로젝트/전역 지시문 블록. 없으면 빈 문자열. */
export function instructionPrompt(cwd: string, extra: string[] = []): string {
  const files = discoverInstructions(cwd, extra)
  if (files.length === 0) return ""
  const blocks = files.map((file) => `## ${file.path}\n${file.content}`)
  return ["", "[프로젝트 지시문]", ...blocks].join("\n")
}

export { MAX_INSTRUCTION_BYTES, MAX_INSTRUCTION_FILES }
