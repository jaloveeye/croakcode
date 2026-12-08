import { existsSync, readFileSync, statSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import type { Status, Theme } from "./tui-config"
import { tuiText, type TuiLanguage } from "./tui-i18n"
import { dataDir } from "./paths"

/** 기존 croakcode 홈 화면의 개구리 아이콘(`upstream/packages/opencode/src/cli/logo.ts`). 초록으로 칠한다. */
const FROG = ["▄▀▀▄▄▀▀▄", "█ ▀  ▀ █", "▀▄ ▀▀ ▄▀", " ▀▀  ▀▀ "]

const ESC = "\x1b["
const RESET = `${ESC}0m`
const BOLD = `${ESC}1m`
const DIM = `${ESC}2m`
const REVERSE = `${ESC}7m`
const FG = (n: number) => `${ESC}38;5;${n}m`
const BG = (n: number) => `${ESC}48;5;${n}m`
const MONEY = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" })

/** 색상 유무와 무관하게 폭 계산에 쓰는 개구리 평문. */
export function frogRows(): string[] {
  return [...FROG]
}

function charWidth(code: number): number {
  if (code === 0 || (code >= 0x0300 && code <= 0x036f)) return 0
  return (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe4f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x1f300 && code <= 0x1faff)
    ? 2
    : 1
}

function width(text: string): number {
  let total = 0
  for (const ch of text) total += charWidth(ch.codePointAt(0) ?? 0)
  return total
}

function truncate(text: string, limit: number): string {
  if (width(text) <= limit) return text
  if (limit <= 0) return ""
  let out = ""
  let used = 0
  for (const ch of text) {
    const w = charWidth(ch.codePointAt(0) ?? 0)
    if (used + w > Math.max(0, limit - 1)) break
    out += ch
    used += w
  }
  return `${out}…`
}

export type CardRow = { label: string; value: string; accent: boolean }
export type LaunchpadCard = { rows: CardRow[]; note: string; footer: string }

export type LaunchpadInput = {
  model: string
  agent: string
  cwd: string
  session: string
}

/** 기존 홈 화면처럼 로고 오른쪽에 모델·에이전트·작업 디렉터리를 라벨 카드로 둔다. */
export function launchpadCard(input: LaunchpadInput, language: TuiLanguage = "ko"): LaunchpadCard {
  const L = (ko: string, en: string) => tuiText(language, ko, en)
  return {
    rows: [
      { label: L("모델", "Model"), value: input.model, accent: true },
      { label: L("에이전트", "Agent"), value: input.agent, accent: false },
      { label: L("디렉터리", "Workdir"), value: input.cwd, accent: false },
      { label: L("세션", "Session"), value: input.session, accent: false },
    ],
    note: L("터미널에서 대화로 코드를 고친다", "Chat with code in your terminal"),
    footer: "based on opencode",
  }
}

/** 개구리 4줄 + 한 칸 띄우고 라벨 카드 네 줄을 나란히 붙인 줄들을 만든다. */
export function renderLaunchpadHeader(card: LaunchpadCard, color: boolean, theme: Theme, offset = 0): string[] {
  const pad = " ".repeat(offset)
  const labelWidth = Math.max(...card.rows.map((row) => width(row.label)))
  const frog = frogRows()
  const out: string[] = []
  for (let i = 0; i < frog.length; i++) {
    const row = card.rows[i]
    let right = ""
    if (row) {
      const head = `${row.label.padEnd(labelWidth)}  `
      const label = color ? `${DIM}${head}${RESET}` : head
      const value = color && row.accent ? `${FG(theme.title)}${row.value}${RESET}` : row.value
      right = `${label}${value}`
    }
    const left = pad + (color ? `${FG(theme.idle)}${frog[i]}${RESET}` : frog[i]!) + " "
    out.push(`${left}${right}`)
  }
  const note = `${pad}${" ".repeat(width(frog[0]!) + 1)}${color ? `${DIM}${card.note}${RESET}` : card.note}`
  out.push(note)
  const footer = `${pad}${color ? `${DIM}${card.footer}${RESET}` : card.footer}`
  out.push(footer)
  return out
}

export type SidebarRow = { text: string; header?: boolean; muted?: boolean }

/**
 * 세션 사이드바를 기존 croakcode 처럼 구역 제목(대문자·흐림) → 섹션 머리글(굵게) →
 * 들여쓴 값 순서로 만든다. 값이 없는 섹션은 그리지 않는다.
 */
export function sidebarSections(status: Status, language: TuiLanguage = "ko"): SidebarRow[] {
  const rows: SidebarRow[] = []
  const section = (title: string, first = false) => {
    if (!first) rows.push({ text: "" })
    rows.push({ text: title.toUpperCase(), muted: true })
  }
  const header = (title: string) => {
    rows.push({ text: "" })
    rows.push({ text: title, header: true })
  }
  const line = (text: string) => rows.push({ text: `  ${text}`, muted: true })

  section("session", true)
  if (status.model) {
    header("Model")
    line(`${status.model}${status.reasoning ? `/${status.reasoning}` : ""}`)
  }
  header("Agent")
  line(status.agent ?? tuiText(language, "기본 에이전트", "default agent"))
  line(`inbound ${status.inbound}`)
  line(`${status.peers} peers`)
  if (status.thinking) line(`thinking ${status.thinking}`)

  const tokens = status.usage
    ? status.usage.input + status.usage.output + status.usage.reasoning + status.usage.cache.read + status.usage.cache.write
    : 0
  section("context")
  line(`${tokens.toLocaleString()} tokens`)
  line(`${status.contextLimit ? Math.round((tokens / status.contextLimit) * 100) : 0}% used`)
  line(`${MONEY.format(status.cost ?? 0)} spent`)

  if (status.mcp && status.mcp.length > 0) {
    section("mcp")
    for (const server of status.mcp) {
      const state =
        server.state === "connected" ? `Connected (${server.tools})` : server.state === "needs_auth" ? "Needs auth" : "Failed"
      line(`${server.name} ${state}`)
    }
  }

  section("lsp")
  if (status.lsp && status.lsp.length > 0) {
    for (const server of status.lsp) line(`${server.id} ${server.root}`)
  } else {
    line("LSPs will activate as files are read")
  }

  if (status.todos && status.todos.total > 0) {
    section("todo")
    line(`${status.todos.done}/${status.todos.total} done`)
    for (const todo of status.todoItems ?? []) {
      const mark =
        todo.status === "completed"
          ? "[x]"
          : todo.status === "in_progress"
            ? "[~]"
            : todo.status === "cancelled"
              ? "[-]"
              : "[ ]"
      rows.push({ text: `  ${mark} ${todo.content}`, muted: todo.status !== "in_progress" })
    }
  }

  if (status.files && status.files.length > 0) {
    section("modified files")
    for (const entry of status.files) {
      const counts = [entry.additions > 0 ? `+${entry.additions}` : "", entry.deletions > 0 ? `-${entry.deletions}` : ""]
        .filter(Boolean)
        .join(" ")
      line(`${entry.file}${counts ? ` ${counts}` : ""}`)
    }
  }
  return rows
}

/** 사이드바 하단의 버전 표기(기존 croakcode 는 `CroakCode x.y.z`). */
export function sidebarFooter(version: string): string {
  return `CroakCode ${version}`
}

/** 브랜치가 있으면 `/work/app:main`, 없으면 `~` 축약 경로. */
export function directoryLabel(cwd: string, home: string, branch?: string): string {
  const short = home && (cwd === home || cwd.startsWith(`${home}/`)) ? `~${cwd.slice(home.length)}` : cwd
  return branch ? `${short}:${branch}` : short
}

export type StatusLineInput = {
  name: string
  model?: string
  reasoning?: string
  phase?: Status["phase"]
  elapsed: number
  busyFrame: string
  todos?: { done: number; total: number }
  peers: number
  inbound: string
}

export function statusLeft(input: StatusLineInput, language: TuiLanguage = "ko"): string {
  const modelRaw = input.model ? ` · ${input.model}${input.reasoning ? `/${input.reasoning}` : ""}` : ""
  return ` ${input.name}${modelRaw}`
}

/** 상단 상태줄과 입력창 위 고정 줄이 같은 단계 이름을 쓰도록 한곳에서 고른다. */
export function phaseText(
  phase: StatusLineInput["phase"],
  elapsed: number,
  language: TuiLanguage = "ko",
): string {
  const L = (ko: string, en: string) => tuiText(language, ko, en)
  if (phase === "responding") return L("응답 중", "responding")
  if (phase === "tool") return L("도구 실행 중", "running tool")
  if (elapsed >= 2) return L("생각 중", "thinking")
  return L("요청 중", "requesting")
}

export function statusRight(input: StatusLineInput, language: TuiLanguage = "ko"): string {
  const phase = phaseText(input.phase, input.elapsed, language)
  const act = input.phase ? `${input.busyFrame} ${phase}${input.elapsed > 0 ? ` ${input.elapsed}s` : ""}` : `○ idle`
  const todoRaw = input.todos && input.todos.total > 0 ? ` · ${input.todos.done}/${input.todos.total} todos` : ""
  return `${act} · ${input.peers} peers · ${input.inbound}${todoRaw} `
}

/** 상태줄 한 줄. 왼쪽 이름은 테마 이름색, 오른쪽은 busy/idle 색으로 칠한다. */
export function renderStatusLine(
  left: string,
  right: string,
  limit: number,
  color: boolean,
  theme: Theme,
  busy: boolean,
): string {
  const gap = Math.max(0, limit - width(left) - width(right))
  if (!color) return `${REVERSE}${truncate(left, limit)}${" ".repeat(gap)}${right}${RESET}`
  const seg = (fg: string, text: string) => `${BG(theme.barBg)}${fg}${text}${RESET}`
  const actWidth = width(right.split(" · ")[0] ?? "")
  return (
    `${BG(theme.barBg)}${seg(FG(theme.barName), truncate(left, limit))}${" ".repeat(gap)}` +
    `${seg(FG(busy ? theme.busy : theme.idle), right.slice(0, actWidth))}` +
    `${seg(FG(theme.barText), right.slice(actWidth))}${RESET}`
  )
}

/** `~` 축약 경로(사이드바/상태줄 공통). */
export function shortenPath(path: string, home: string): string {
  return home && (path === home || path.startsWith(`${home}/`)) ? `~${path.slice(home.length)}` : path
}

/** 가장 가까운 `.git`(디렉터리 또는 worktree 파일)이 있는 디렉터리. */
export function findGitDir(cwd: string): string | null {
  let current = resolve(cwd)
  for (;;) {
    if (existsSync(join(current, ".git"))) return current
    const parent = dirname(current)
    if (parent === current) return null
    current = parent
  }
}

/** `.git/HEAD`(또는 worktree 의 `gitdir:` 대상)에서 브랜치 이름을 읽는다. */
export function readGitBranch(cwd: string): string | undefined {
  const root = findGitDir(cwd)
  if (!root) return undefined
  let dir = join(root, ".git")
  try {
    if (statSync(dir).isFile()) {
      const pointer = readFileSync(dir, "utf8").trim()
      if (pointer.startsWith("gitdir:")) dir = resolve(root, pointer.slice("gitdir:".length).trim())
    }
  } catch {
    return undefined
  }
  try {
    const head = readFileSync(join(dir, "HEAD"), "utf8").trim()
    return head.startsWith("ref: refs/heads/") ? head.slice("ref: refs/heads/".length) : head.slice(0, 7)
  } catch {
    return undefined
  }
}

/** 홈 화면 하단 힌트에 쓸 프로젝트/전역 지시문 파일 수(`AGENTS.md`/`CLAUDE.md`). */
export function countInstructionFiles(cwd: string, home: string): number {
  let count = 0
  let current = resolve(cwd)
  for (;;) {
    for (const name of ["AGENTS.md", "CLAUDE.md"]) if (existsSync(join(current, name))) count += 1
    if (current === resolve(home)) break
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  for (const name of ["AGENTS.md", "CLAUDE.md"]) if (existsSync(join(dataDir(), name))) count += 1
  return count
}
