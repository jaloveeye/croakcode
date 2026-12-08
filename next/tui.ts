import { spawn, spawnSync } from "node:child_process"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { randomUUID } from "node:crypto"
import { homedir, tmpdir } from "node:os"
import { basename, dirname, join, resolve, sep } from "node:path"
import type { TokenUsage } from "./chat"
import {
  SESSION_SLASH_COMMANDS,
  type ApprovalDecision,
  type ApprovalRequest,
  type Session,
  type SessionChoiceKind,
} from "./session"
import { describeImage, readClipboardImage, type ImageAttachment } from "./image"
import { dataDir, toLocalPath } from "./paths"
import { findFiles } from "./scan"
import {
  DIALOG_ACTIONS,
  EDITOR_ACTIONS,
  VIEWER_ACTIONS,
  WHICH_KEY_ACTIONS,
  keyFromSequence,
  keybindActions,
  loadTuiConfig,
  matchAction,
  resolveTheme,
  themeNames,
  type KeybindAction,
  type Theme,
  type TuiConfig,
} from "./tui-config"
import { detectTuiLanguage, isTuiLanguage, keybindDescription, tuiText, type TuiLanguage } from "./tui-i18n"
import { tuiCommandMatch, tuiSlotLines, type LoadedTuiPlugins } from "./tui-plugins"
import {
  countInstructionFiles,
  directoryLabel,
  frogRows,
  launchpadCard,
  readGitBranch,
  renderLaunchpadHeader,
  phaseText,
  renderStatusLine,
  sidebarFooter,
  statusLeft,
  sidebarSections,
  shortenPath,
  statusRight,
} from "./tui-legacy"
import { VERSION } from "./version"

const ESC = "\x1b["
const SYNC_ON = `${ESC}?2026h`
const SYNC_OFF = `${ESC}?2026l`
const AUTO_APPROVE_ACTIONS: KeybindAction[] = ["permission_mode_toggle"]
const ALT_ON = `${ESC}?1049h`
const ALT_OFF = `${ESC}?1049l`
const CURSOR_HIDE = `${ESC}?25l`
const CURSOR_SHOW = `${ESC}?25h`
// DECSCUSR: 커서 모양을 깜빡이는 세로 막대(|)로 고정한다. codex·claude CLI 처럼
// 입력창에 포커스가 있을 때 터미널이 직접 깜빡이는 세로 막대를 그린다.
const CURSOR_BAR_BLINK = `${ESC}5 q`
const CURSOR_DEFAULT = `${ESC}0 q`
const CLEAR = `${ESC}2J`
const CLEAR_LINE = `${ESC}2K`
const MOUSE_ON = `${ESC}?1000h${ESC}?1002h${ESC}?1006h`
const MOUSE_OFF = `${ESC}?1000l${ESC}?1002l${ESC}?1006l`
const MOUSE_RE = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/
const HOME = `${ESC}H`
const REVERSE = `${ESC}7m`
const REVERSE_OFF = `${ESC}27m`
const RESET = `${ESC}0m`
const DIM = `${ESC}2m`
const BOLD = `${ESC}1m`
const MAX_LOG = 5000
const MAX_STASH = 50
const BUSY_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]
// 기존 croakcode 입력 박스가 보여 주던 예시 문구. 첫 입력을 유도한다.
const PROMPT_PLACEHOLDERS = [
  "코드베이스의 TODO 하나를 고쳐 줘",
  "이 프로젝트는 어떤 기술 스택을 쓰나?",
  "깨진 테스트를 고쳐 줘",
]
const PROMPT_PLACEHOLDERS_EN = [
  "Fix one TODO in this codebase",
  "What stack does this project use?",
  "Fix the failing tests",
]

// 256색 팔레트 일부. 색상 코드는 패딩/절단이 끝난 평문 뒤에 감싼다.
const FG = (n: number) => `${ESC}38;5;${n}m`
const BG = (n: number) => `${ESC}48;5;${n}m`
const MONEY = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" })

function colorEnabled(stdout: NodeJS.WriteStream): boolean {
  if (process.env.NO_COLOR) return false
  if (process.env.FORCE_COLOR && process.env.FORCE_COLOR !== "0") return true
  if (process.env.TERM === "dumb") return false
  return Boolean(stdout.isTTY)
}

export type Status = {
  name: string
  /** 세션 제목(자동/수동). 없으면 이름을 그대로 쓴다. */
  title?: string
  inbound: string
  activity: "idle" | "busy"
  /** busy 중 모델 요청의 세부 단계. 응답/도구 진행을 구분해 보여 준다. */
  phase?: "requesting" | "responding" | "tool"
  peers: number
  todos?: { done: number; total: number }
  todoItems?: Array<{ status: string; content: string }>
  model?: string
  reasoning?: string
  agent?: string
  thinking?: "show" | "hide"
  sessionId?: string
  cwd?: string
  usage?: TokenUsage
  contextLimit?: number
  /** 세션 누적 추정 비용(USD). */
  cost?: number
  mcp?: Array<{ name: string; state: "connected" | "failed" | "needs_auth"; tools: number }>
  lsp?: Array<{ id: string; root: string; status: "connected" | "error" }>
  files?: Array<{ file: string; additions: number; deletions: number }>
}

type Viewer = { title: string; lines: string[]; scroll: number; diff: boolean }
type DialogItem = { label: string; value: string; description?: string; current?: boolean }
type Dialog = {
  title: string
  items: DialogItem[]
  selected: number
  note?: string
  onSelect: (item: DialogItem) => void
  /** esc/q 로 닫을 때. 승인 대기 promise 를 반드시 정리한다. */
  onCancel?: () => void
  /** 단축키 → 항목 인덱스. 승인 대화상자의 y/a/n 처리에 쓴다. */
  quick?: Record<string, number>
}
type LogTone = "text" | "heading" | "code" | "quote" | "list" | "muted" | "table" | "tableHeader" | "tableRule"
type LogRole = "user" | "assistant" | "tool" | "system" | "error" | "work" | "workDetail"
type LogLine = {
  text: string
  diff: boolean
  prefix?: string
  role?: LogRole
  tone?: LogTone
  lang?: string
  /** 같은 메시지의 이어지는 줄이면 역할 표식을 반복하지 않고 들여쓴다. */
  continuation?: boolean
  /** 작업 요약 블록 id. workDetail 줄이 어느 요약에 속하는지 표시한다. */
  workId?: number
  /** 작업 요약을 펼쳤는지. 기본은 접힘. */
  expanded?: boolean
}
type SidebarLine = { text: string; bold?: boolean; muted?: boolean }
type Point = { row: number; col: number }
type Selection = { start: Point; end: Point }

const SIDEBAR_MAX = 42
// 80칸 터미널에서도 본문 로그가 절반 이상 남도록 34칸을 상한으로 둔다.
const SIDEBAR_MAX_SPACIOUS = 34
const SIDEBAR_MIN = 16

function sidebarColumns(width: number, spacious = false): number {
  const room = Math.max(1, width - 8)
  const max = spacious ? SIDEBAR_MAX_SPACIOUS : SIDEBAR_MAX
  const ratio = spacious ? 0.35 : 0.45
  return Math.min(max, room, Math.max(SIDEBAR_MIN, Math.floor(width * ratio)))
}

function compactPath(path: string): string {
  const home = homedir()
  if (home && path === home) return "~"
  if (home && path.startsWith(`${home}/`)) return `~${path.slice(home.length)}`
  return path
}

export type TuiOptions = {
  /** stash JSONL 파일 경로. 없으면 전역 데이터 디렉터리를 쓴다. */
  stashFile?: string
  /** 클립보드 이미지 읽기. 테스트에서 바꿔 끼운다. */
  readClipboard?: () => ImageAttachment | null
  /** 선택한 텍스트를 클립보드에 쓰기. false를 돌려주면 복사 실패로 안내한다. */
  writeClipboard?: (text: string) => boolean | void
  /** 테마/키바인드 설정. 없으면 `tui.json`을 읽는다. */
  config?: TuiConfig
  /** `@` 파일 멘션 후보. 테스트에서 고정 목록을 주입한다. */
  listFiles?: () => string[]
  /** 색상 출력 강제 여부. 없으면 TTY/NO_COLOR 로 판단한다. */
  color?: boolean
  /** `tui.json` plugin 배열에서 로드한 TUI 플러그인. */
  plugins?: LoadedTuiPlugins
  /** `--dangerously-skip-permissions`처럼 자동 승인 모드로 시작한다. */
  autoApprove?: boolean
  /** 빈 세션에서 시작 안내를 보여 줄지 여부. false면 설정과 무관하게 끈다. */
  launchpad?: boolean
}

type ClipboardCommand = { command: string; args: string[]; utf16le?: boolean }

/** 플랫폼별 클립보드 후보. WSL은 Windows 쪽 clip.exe를 우선 쓴다. */
export function clipboardPlan(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = existsSync,
): ClipboardCommand[] {
  if (platform === "darwin") return [{ command: "pbcopy", args: [] }]
  if (platform === "win32") return [{ command: "clip", args: [] }]
  const commands: ClipboardCommand[] = []
  if (env.WSL_DISTRO_NAME || env.WSL_INTEROP) {
    // win32yank은 UTF-8을 그대로 받고, clip.exe는 UTF-16LE 입력을 기대한다.
    commands.push({ command: "win32yank.exe", args: ["-i"] })
    const clip = ["/mnt/c/Windows/System32/clip.exe", "/mnt/c/WINDOWS/system32/clip.exe"].find(exists)
    commands.push({ command: clip ?? "clip.exe", args: [], utf16le: true })
  }
  if (env.WAYLAND_DISPLAY) commands.push({ command: "wl-copy", args: [] })
  if (env.DISPLAY) {
    commands.push(
      { command: "xclip", args: ["-selection", "clipboard"] },
      { command: "xsel", args: ["--clipboard", "--input"] },
    )
  }
  return commands
}

/** OSC 52를 보내도 되는 터미널인지. Windows Terminal/WSL은 raw 코드가 보일 수 있어 끈다. */
export function allowOsc52(env: NodeJS.ProcessEnv = process.env): boolean {
  const override = env.CROAKCODE_OSC52?.trim().toLowerCase()
  if (override === "1" || override === "true" || override === "yes") return true
  if (override === "0" || override === "false" || override === "no") return false
  if (env.WT_SESSION || env.WSL_DISTRO_NAME) return false
  if (!env.TERM || env.TERM === "dumb" || env.TERM === "linux") return false
  return true
}

/** 네이티브 클립보드 도구를 먼저 쓰고, 실패할 때만 OSC 52로 넘어간다. */
export function defaultWriteClipboard(text: string, write: (value: string) => void): boolean {
  for (const command of clipboardPlan()) {
    try {
      const result = spawnSync(command.command, command.args, {
        input: command.utf16le ? Buffer.from(text, "utf16le") : text,
        timeout: 800,
        windowsHide: true,
      })
      if (!result.error && result.status === 0) return true
    } catch {
      // 다음 도구를 시도한다.
    }
  }
  if (!allowOsc52()) return false
  write(`${ESC}]52;c;${Buffer.from(text, "utf8").toString("base64")}\x07`)
  return true
}

function loadStash(file: string): string[] {
  if (!existsSync(file)) return []
  try {
    const entries: string[] = []
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line.trim()) continue
      try {
        const value = JSON.parse(line) as { input?: unknown }
        if (typeof value.input === "string" && value.input.trim()) entries.push(value.input)
      } catch {
        // 손상된 줄은 건너뛴다.
      }
    }
    return entries.slice(-MAX_STASH)
  } catch {
    return []
  }
}

function saveStash(file: string, entries: string[]): void {
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    const body = entries.map((input) => JSON.stringify({ input })).join("\n")
    writeFileSync(file, body ? `${body}\n` : "", { encoding: "utf8", mode: 0o600 })
    chmodSync(file, 0o600)
  } catch {
    // stash 저장 실패는 입력을 막지 않는다.
  }
}

function mouseDisabled(): boolean {
  const value = process.env.CROAKCODE_DISABLE_MOUSE?.trim().toLowerCase()
  return Boolean(value && value !== "0" && value !== "false" && value !== "no")
}

function incompleteEscape(text: string): boolean {
  if (text === "\x1b") return true
  if (text.startsWith("\x1bO")) return text.length < 3
  if (!text.startsWith("\x1b[")) return false
  const rest = text.slice(2)
  return rest.length === 0 || !/[\x40-\x7e]/.test(rest)
}

export type Tui = {
  /** 출력 라인을 로그에 추가하고 다시 그린다. */
  writeLine(line: string): void
  /** 대화 로그 대신 잠깐 보여 줄 시스템 안내를 띄우고 `/logs`에 남긴다. */
  notice?(line: string, tone?: "info" | "error"): void
  /** diff 블록을 추가/삭제 색상으로 로그에 추가한다. 없으면 writeLine 으로 대체한다. */
  writeDiff?(text: string): void
  setStatus(patch: Partial<Status>): void
  /** 주기적으로 상태를 갱신할 공급자를 등록한다(피어 수 등). */
  setStatusProvider(fn: () => Partial<Status>): void
  /** 전체화면 뷰어를 연다. */
  openViewer(title: string, text: string): void
  /** 도구/권한 승인 대화상자를 연다. 세션의 `approve` 옵션에 연결한다. */
  approve(request: ApprovalRequest): Promise<ApprovalDecision>
  /** 입력 처리를 시작한다(세션 준비 후). */
  start(session: Session): void
  /** 화면을 원복하고 종료한다. */
  close(): void
}

export function createTui(
  stdin: NodeJS.ReadStream,
  stdout: NodeJS.WriteStream,
  initial: Status,
  options: TuiOptions = {},
): Tui {
  const stashFile = options.stashFile ?? join(dataDir(), "prompt-stash.jsonl")
  const readClipboard = options.readClipboard ?? readClipboardImage
  const config = options.config ?? loadTuiConfig()
  const plugins = options.plugins
  // 줄 기반 TUI에는 반응형 슬롯이 없다. JSX 슬롯을 매 프레임 호출해
  // 시그널/이펙트를 새로 만들지 않도록 세션마다 한 번만 평가해 둔다.
  const pluginSlotCache = new Map<string, string[]>()
  const theme = resolveTheme(config.theme, config.colors, config.themes)
  const keybinds = config.keybinds
  const agentCycle = config.agentCycle !== false
  const state = {
    theme,
    width: stdout.columns || 80,
    height: stdout.rows || 24,
    status: { ...initial } as Status,
    /** busy 로 바뀐 시각. 상태줄 경과 시간을 그린다. */
    busyStartedAt: 0,
    /** 첫 입력 전 시작 안내. 세션 시작 로그만 있는 동안 유지되고 제출하면 사라진다. */
    home: options.launchpad !== false && config.launchpad !== false,
    /** Shift+Tab 자동 승인 모드. 켜면 승인 대화상자 없이 once로 응답한다. */
    autoApprove: options.autoApprove === true,
    /** UI 언어(메뉴·힌트·상태). 기본은 한국어, tui.json/환경 변수로 바꾼다. */
    language: detectTuiLanguage(config.language) as TuiLanguage,
    /** 각 화면 행에 표시된 작업 요약 id. 클릭으로 그 블록을 접고 펼친다. */
    rowWork: [] as Array<number | undefined>,
    /** 마지막 로그 레이아웃. Worked for 접기/펼치기 때 스크롤을 복원하는 데 쓴다. */
    logLayout: null as { contentWidth: number; logHeight: number; headerIndex: Map<number, number> } | null,
    /** 런치패드에 보여 줄 최근 세션. start()에서 비동기로 채운다. */
    recent: [] as DialogItem[],
    /** 런치패드에서 고른 최근 세션(-1이면 선택 없음). */
    recentSel: -1,
    /** 입력줄의 `/명령` 인라인 메뉴. */
    slash: null as { query: string; selected: number; items: Array<{ name: string; summary: string }> } | null,
    /** `/login` 뒤 브라우저에 표시된 확인 코드를 받는 입력 모드. */
    loginCode: false,
    log: [] as LogLine[],
    /** 대화 로그와 섞지 않는 운영/시스템 안내. `/logs` 뷰어에 남긴다. */
    notices: [] as Array<{ text: string; tone: "info" | "error" }>,
    /** 입력줄 힌트 자리에 잠깐 보여 줄 최신 시스템 안내. */
    notice: null as { text: string; tone: "info" | "error" } | null,
    /** 대화창 아래에 잠깐 뜨는 TUI 토스트 알림. */
    toast: null as string | null,
    /** 마지막 AI 턴의 총 소요 시간(ms). */
    lastTurnMs: null as number | null,
    logScroll: 0,
    input: "",
    cursor: 0,
    history: [] as string[],
    historyIdx: -1,
    stash: loadStash(stashFile),
    viewer: null as Viewer | null,
    dialog: null as Dialog | null,
    whichKey: null as { scroll: number } | null,
    mention: null as { start: number; query: string; selected: number; items: string[] } | null,
    // `tui.json`의 sidebar(기본 false)로 세션 시작부터 켜 둘 수 있다. Ctrl+B는 언제나 뒤집는다.
    sidebar: config.sidebar === true,
    sidebarScroll: 0,
    selection: null as Selection | null,
    screenLines: [] as string[],
    mouse: config.mouse !== false && !mouseDisabled(),
    session: null as Session | null,
    statusProvider: null as (() => Partial<Status>) | null,
    color: options.color ?? colorEnabled(stdout),
    suspended: false,
    closed: false,
  }

  let nextWorkId = 0
  let currentWorkId: number | undefined

  /** 현재 언어로 한국어/영어 문구를 고른다. */
  const L = (ko: string, en: string) => tuiText(state.language, ko, en)
  const placeholderExamples = () => (state.language === "en" ? PROMPT_PLACEHOLDERS_EN : PROMPT_PLACEHOLDERS)
  /** 입력창 위아래 여백. 너무 낮은 화면에서는 대화 공간을 위해 생략한다. */
  const inputPad = () => (state.height >= 20 ? 1 : 0)

  const write = (s: string) => stdout.write(s)
  const writeClipboard = options.writeClipboard ?? ((text: string) => defaultWriteClipboard(text, write))
  // 하드웨어 커서(=캐럿) 표시 상태. 입력 중에는 깜빡이는 세로 막대를 보여 주고,
  // 대화상자·뷰어·which-key 처럼 입력이 없는 화면에서는 숨긴다. 매 프레임 같은
  // 시퀀스를 반복하지 않도록 실제로 상태가 바뀔 때만 쓴다.
  let cursorShown = false
  // 부분 재그리기에서 실제로 바뀐 줄만 쓰기 위한 마지막 출력 캐시.
  let lastStatusRow = ""
  let lastMetaRow = ""
  let lastInputRow = ""
  const setCursor = (visible: boolean) => {
    if (visible === cursorShown) return
    cursorShown = visible
    write(visible ? `${CURSOR_SHOW}${CURSOR_BAR_BLINK}` : CURSOR_HIDE)
  }

  // 모델 응답의 마크다운 코드 펜스/표 상태. 로그에 들어오는 줄 순서대로 갱신한다.
  const markdown = { code: false, lang: "", table: false }
  /** 메시지 사이에 한 줄씩 띄운다. 작업 요약과 AI 답변은 한 묶음으로 본다. */
  const needsMessageGap = (role?: LogRole): boolean => {
    const previous = state.log.at(-1)
    if (!previous || !role || (previous.text === "" && !previous.diff)) return false
    if (role === "user") return previous.role !== "user"
    if (role === "assistant") {
      return previous.role !== "assistant" && previous.role !== "work" && previous.role !== "workDetail"
    }
    if (role === "work") return previous.role !== "work" && previous.role !== "workDetail"
    return false
  }

  const addLog = (line: string, diff = false) => {
    // 사용자가 위로 스크롤해 읽는 중이면 보던 줄이 밀리지 않게 앵커를 유지한다.
    let entry: LogLine
    let gapBefore = false
    if (diff) {
      entry = { text: line, diff }
    } else {
      let text = line
      let prefix: string | undefined
      let role: LogRole | undefined
      // 역할 접두사는 프로토콜에서만 쓰고 화면에는 표식(▌ │ · !)만 남긴다.
      let continuation = false
      for (const [pattern, nextRole, label] of [
        [/^\(나\)\s?/, "assistant", ""],
        [/^\(사용자\)\s?/, "user", ""],
        [/^\(도구\)\s?/, "tool", ""],
        [/^\(시스템\)\s?/, "system", ""],
        [/^\(오류\)\s?/, "error", ""],
        [/^\(작업 본문\)\s?/, "workDetail", ""],
        [/^\(작업:\s?/, "work", ""],
        [/^\(작업\)\s?/, "work", ""],
      ] as Array<[RegExp, LogRole, string]>) {
        const match = pattern.exec(text)
        if (!match) continue
        text = text.slice(match[0].length)
        prefix = label
        role = nextRole
        break
      }
      if (role === "work") text = text.replace(/\)\s*$/, "")
      if (role === "user" || role === "assistant") {
        state.home = false
        state.recentSel = -1
      }
      // 역할 접두사가 없는 이어지는 줄은 직전 역할을 물려받아 같은 표식을 유지한다.
      const previous = state.log.at(-1)
      if (!role && !diff && previous?.role && previous.role !== "system" && !previous.diff) {
        role = previous.role
        prefix = previous.prefix
        continuation = true
      }
      const fence = /^\s*```+\s*([\w+#.-]*)/.exec(text)
      let tone: LogTone = "text"
      let lang = ""
      if (fence) {
        markdown.code = !markdown.code
        if (markdown.code) markdown.lang = fence[1]?.toLowerCase() ?? ""
        markdown.table = false
        tone = "muted"
      } else if (markdown.code) {
        tone = "code"
        lang = markdown.lang
      } else if (tableSeparator(text)) {
        const previous = state.log.at(-1)
        if (previous?.tone === "table") previous.tone = "tableHeader"
        markdown.table = true
        tone = "tableRule"
      } else if (tableRow(text)) {
        markdown.table = true
        tone = "table"
      } else {
        markdown.table = false
        if (/^\s{0,3}#{1,6}\s+/.test(text)) {
          tone = "heading"
        } else if (/^\s{0,3}>\s?/.test(text)) {
          tone = "quote"
        } else if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(text)) {
          tone = "list"
        } else if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(text)) {
          tone = "muted"
        }
      }
      let workId: number | undefined
      if (!continuation && role === "work") {
        workId = ++nextWorkId
        currentWorkId = workId
      } else if (role === "workDetail") {
        workId = currentWorkId
      } else if (!continuation && role && role !== "work") {
        currentWorkId = undefined
      }
      entry = {
        text,
        diff,
        prefix,
        role,
        tone,
        lang,
        continuation,
        workId,
        expanded: role === "work" ? false : undefined,
      }
      if (!continuation && needsMessageGap(role)) {
        const previousRole = state.log.at(-1)?.role
        // 사용자 입력 블록 위아래 빈 줄은 같은 배경색을 칠해 padding처럼 보이게 한다.
        const gapRole = role === "user" || previousRole === "user" ? "user" : undefined
        state.log.push({ text: "", diff: false, role: gapRole, continuation: gapRole !== undefined })
        gapBefore = true
      }
    }
    state.log.push(entry)
    // 위로 스크롤해 읽는 중이면 새 줄이 들어와도 보던 내용이 밀리지 않게
    // 표시 줄 수만큼 앵커를 내린다. 긴 줄은 여러 표시 줄로 감싸지므로
    // 1이 아니라 실제로 늘어난 줄 수를 더해야 한다.
    const parent = entry.role === "workDetail" ? state.log.find((line) => line.workId === entry.workId && line.role === "work") : undefined
    const hiddenDetail = entry.role === "workDetail" && parent?.expanded !== true
    if (state.logScroll > 0 && !hiddenDetail) {
      const sideWidth = state.sidebar ? sidebarColumns(state.width, isSpacious()) : 0
      if (gapBefore) state.logScroll += 1
      state.logScroll += wrapLogLine(entry, Math.max(1, state.width - sideWidth)).length
    }
    if (state.log.length > MAX_LOG) state.log.splice(0, state.log.length - MAX_LOG)
    schedule()
  }

  const whichKeyLines = (): string[] => {
    const lines: string[] = []
    for (const entry of keybindActions()) {
      const binding = keybinds[entry.action]
      if (!binding || binding.trim().toLowerCase() === "none") continue
      if (entry.action === "agent_cycle" && !agentCycle) continue
      lines.push(`${binding.padEnd(18)} ${keybindDescription(state.language, entry.action, entry.description)}`)
    }
    return lines
  }

  // 기존 croakcode 사이드바 순서를 따른다: 제목 → 최근 메시지 → 플러그인 슬롯 →
  // 대문자 구역(SESSION/CONTEXT/MCP/LSP/TODO/MODIFIED FILES) → 버전 → 닫기 힌트.
  const sidebarLines = (): SidebarLine[] => {
    const s = state.status
    const slotKey = s.sessionId ?? ""
    let pluginLines = pluginSlotCache.get(slotKey)
    if (!pluginLines) {
      pluginLines = tuiSlotLines(plugins?.slots ?? [], "sidebar_content", { session_id: s.sessionId })
      pluginSlotCache.set(slotKey, pluginLines)
    }
    const lines: SidebarLine[] = [{ text: s.title || s.name, bold: true }]
    if (s.title && s.title !== s.name) lines.push({ text: s.name, muted: true })
    if (s.sessionId) lines.push({ text: s.sessionId, muted: true })
    const recent = state.log
      .filter((entry) => entry.role === "user" || entry.role === "assistant")
      .slice(-3)
      .map((entry) => entry.text.trim())
      .filter((text) => text.length > 0)
    if (recent.length > 0) {
      lines.push({ text: "" })
      lines.push({ text: "최근 메시지", bold: true })
      for (const text of recent) lines.push({ text: `  ${text}`, muted: true })
    }
    if (pluginLines.length > 0) {
      lines.push({ text: "" })
      lines.push({ text: "Plugins", bold: true })
      for (const line of pluginLines) lines.push({ text: line, muted: true })
    }
    for (const row of sidebarSections(s, state.language)) lines.push({ text: row.text, bold: row.header, muted: row.muted })
    lines.push({ text: "" })
    lines.push({ text: sidebarFooter(VERSION), muted: true })
    return lines
  }

  const composeSidebar = (side: SidebarLine | undefined, main: string, columns: number): string => {
    const inner = Math.max(0, columns - 1)
    const text = truncate(side ? ` ${side.text}` : "", inner)
    const padded = text + " ".repeat(Math.max(0, inner - displayWidth(text)))
    if (!state.color) return `${padded}│${main}`
    const fg = side?.bold ? state.theme.barName : state.theme.barText
    const style = `${BG(state.theme.barBg)}${side?.bold ? BOLD : ""}${side?.muted ? DIM : ""}${FG(fg)}`
    return `${style}${padded}${RESET}${BG(state.theme.barBg)}${FG(state.theme.barText)}│${RESET}${main}`
  }

  // 넓고 높은 터미널에서만 여유 있는 레이아웃을 쓴다. 작은 터미널과
  // e2e(40x10)는 기존 밀도를 유지해 회귀를 막는다.
  // 홈(런치패드)을 지우지 않는 시스템성 로그인지 확인한다. 사용자·모델·도구 대화는
  // 즉시 홈을 닫지만, 세션 시작·플러그인 안내 같은 운영 로그는 홈 위에 남겨 둔다.
  const isLaunchpadNeutral = (line: { text: string; role?: LogRole }): boolean => {
    if (line.role === "user" || line.role === "assistant" || line.role === "tool" || line.role === "error") return false
    const text = line.text.trim()
    if (text.length === 0) return true
    return text.startsWith("세션 시작:") || text.startsWith("(플러그인") || text.startsWith("플러그인 건너뜀")
  }

  const isSpacious = () => state.width >= 80 && state.height >= 24

  // 입력 줄만 바뀌었는지 판단할 때 쓰는 레이아웃 지문. 입력 텍스트·커서를 뺀
  // 모든 화면 요소(로그·홈·메뉴·뷰어·대화상자·상태·크기·사이드바)가 같아야
  // 입력 전용 재그리기가 안전하다.
  const layoutSignature = (): string =>
    JSON.stringify([
      state.width,
      state.height,
      state.log.length,
      state.home,
      state.slash ? [state.slash.query, state.slash.items.length, state.slash.selected] : null,
      state.mention ? [state.mention.start, state.mention.query, state.mention.items.length, state.mention.selected] : null,
      state.loginCode ? 1 : 0,
      state.language,
      state.autoApprove ? 1 : 0,
      state.notice ? [state.notice.text, state.notice.tone] : null,
      state.toast,
      state.notices.length,
      state.selection
        ? [state.selection.start.row, state.selection.start.col, state.selection.end.row, state.selection.end.col]
        : null,
      state.whichKey ? 1 : 0,
      state.viewer ? 1 : 0,
      state.dialog ? 1 : 0,
      state.status.activity,
      state.status.phase,
      state.status.model,
      state.status.agent,
      state.status.cwd,
      state.status.sessionId,
      state.sidebar,
      state.recent.map((item) => `${item.current ? "*" : ""}${item.label}`).join("|"),
      state.recentSel,
      state.logScroll,
    ])

  const paint = (fg: number | undefined, text: string, extra = "") =>
    state.color && fg !== undefined ? `${extra}${FG(fg)}${text}${RESET}` : text
  /** 런치패드에 보여 줄 최근 세션(현재 세션 제외, 최대 3개). */
  const launchpadRecent = (): DialogItem[] =>
    state.recent
      .filter((item) => !item.current)
      .slice(0, 3)
      .map((item) => ({ ...item, label: truncate(item.label, 28) }))
  const launchpadLines = (width: number): string[] => {
    const s = state.status
    const model = s.model ? `${s.model}${s.reasoning ? `/${s.reasoning}` : ""}` : L("기본 모델", "default model")
    const agent = s.agent ?? L("기본 에이전트", "default agent")
    const session = s.sessionId ?? L("시작 중", "starting")
    const cwd = shortenPath(s.cwd || process.cwd(), homedir())
    const recent = launchpadRecent()
    if (!isSpacious()) {
      const logo: string[] = []
      // 큰 글꼴 탓에 80칸에 못 미치는 터미널에서도 개구리를 보여 준다.
      // 44칸·14줄 미만(40×10 e2e 같은 밀도 화면)은 텍스트만 남긴다.
      if (width >= 44 && state.height >= 14) {
        const t = state.theme
        const frog = frogRows()
        for (let i = 0; i < frog.length; i++) {
          const left = ` ${frog[i]!}`
          const word = i === 0 ? "  croakcode" : ""
          logo.push(`${state.color ? paint(t.idle, left) : left}${word}`)
        }
        logo.push("")
      } else {
        logo.push(" croakcode")
      }
      const lines = [
        ` ${L("모델", "Model")} ${model} · ${L("에이전트", "Agent")} ${agent}`,
        ` ${L("세션", "Session")} ${session}`,
        ` ${L("작업", "Workdir")} ${cwd}`,
        ` ${L("최근", "Recent")} ${recent.length > 0 ? recent.map((item) => item.label).join(" · ") : L("없음 — /sessions", "none — /sessions")}`,
        L(" ? 단축키 · / 명령 · @ 파일 · ! 셸 · Enter 전송", " ? keys · / commands · @ files · ! shell · Enter send"),
      ]
      return [...logo, ...lines.map((line) => truncate(line, width))]
    }
    // 기존 croakcode 홈 화면처럼 초록 개구리 옆에 라벨 카드를 두고,
    // 아래에 지시문 힌트와 디렉터리·브랜치·버전을 상태줄 위에 둔다.
    const t = state.theme
    const card = launchpadCard({ model, agent, cwd, session }, state.language)
    const cardWidth = Math.max(...card.rows.map((row) => displayWidth(row.label) + displayWidth(row.value) + 2))
    const offset = Math.max(0, Math.floor((width - (11 + cardWidth)) / 2))
    const lines: string[] = renderLaunchpadHeader(card, state.color, t, offset)
    const center = (text: string) => " ".repeat(Math.max(0, Math.floor((width - displayWidth(text)) / 2))) + text
    if (recent.length > 0) {
      lines.push("")
      lines.push(paint(t.title, center(L("최근", "Recent")), BOLD))
      for (const [index, item] of recent.entries()) {
        const selected = state.recentSel === index
        const body = center(`${selected ? "❯" : "›"} ${item.label}`)
        lines.push(state.color ? `${selected ? `${BOLD}${FG(t.title)}` : DIM}${body}${RESET}` : body)
      }
    }
    const instructions = countInstructionFiles(s.cwd || process.cwd(), homedir())
    const baseHint =
      instructions > 0
        ? L(`지시문 ${instructions}개 적용 · /help 도움말`, `${instructions} instruction files · /help`)
        : L("/help 도움말 · @ 파일 · ! 셸 · ? 단축키", "/help · @ files · ! shell · ? keys")
    const hint = recent.length > 0 ? L(`↑/↓ 최근 세션 · Enter 이어가기 · ${baseHint}`, `↑/↓ recent sessions · Enter resume · ${baseHint}`) : baseHint
    lines.push("")
    lines.push(state.color ? `${DIM}${center(hint)}${RESET}` : center(hint))
    return lines.map((line) => truncate(line, width))
  }

  // 상태줄에 쓸 문자열 묶음. busy 일 때만 busy 프레임/경과 시간을 센다.
  const legacyFooter = () => {
    const s = state.status
    const elapsed = state.busyStartedAt > 0 ? Math.max(0, Math.floor((Date.now() - state.busyStartedAt) / 1000)) : 0
    const busyFrame = BUSY_FRAMES[Math.floor(Date.now() / 120) % BUSY_FRAMES.length] as string
    // setStatus로 busy가 된 턴은 phase가 비어도 "요청 중"부터 보여 준다(세션은 phase 요청 시각을 따로 보내지 않는다).
    const phase = s.activity === "busy" ? (s.phase ?? "requesting") : undefined
    return {
      name: s.name,
      model: s.model,
      reasoning: s.reasoning,
      phase,
      elapsed,
      busyFrame,
      todos: s.todos,
      peers: s.peers,
      inbound: s.inbound,
    }
  }

  /**
   * 입력 텍스트를 표시 폭에 맞춰 자른다. 캐럿은 소프트웨어 블록이 아니라 터미널의
   * 하드웨어 커서(깜빡이는 세로 막대 `|`)로 그리므로 텍스트에 역상 시퀀스를 넣지
   * 않는다. placeholder 는 dim 으로 흐리게 표시한다.
   * 반환: { styled: ANSI 포함 문자열, disp: 표시 폭 }.
   */
  const renderInputText = (source: string, width: number, dim: boolean): { styled: string; disp: number } => {
    if (width <= 0) return { styled: "", disp: 0 }
    let text = ""
    let used = 0
    for (const cp of Array.from(source)) {
      const w = displayWidth(cp)
      if (used + w > width) break
      text += cp
      used += w
    }
    if (dim && text) return { styled: `${DIM}${text}${RESET}`, disp: used }
    return { styled: text, disp: used }
  }

  /** 입력창 위아래 여백 줄. 배경색을 유지해 안쪽 padding처럼 보이게 한다. */
  const inputPadMain = (): string => {
    const sideWidth = state.sidebar ? sidebarColumns(state.width, isSpacious()) : 0
    const mainWidth = Math.max(1, state.width - sideWidth)
    const t = state.theme
    const border = state.color ? `${FG(t.prompt)}┃${RESET}` : "┃"
    const body = " ".repeat(Math.max(0, mainWidth - 1))
    return state.color ? `${border}${BG(t.inputBg)}${body}${RESET}` : `${border}${body}`
  }

  /** 모든 폭에서 같은 croakcode 입력창 본문: 왼쪽 세로선 + 배경 + placeholder. */
  const inputContentMain = (): string => {
    const { width } = state
    const sideWidth = state.sidebar ? sidebarColumns(width, isSpacious()) : 0
    const mainWidth = Math.max(1, width - sideWidth)
    const t = state.theme
    const bodyWidth = Math.max(0, mainWidth - 2)
    const border = state.color ? `${FG(t.prompt)}┃${RESET}` : "┃"
    if (state.input === "") {
      const example = placeholderExamples()[(state as { placeholderTick?: number }).placeholderTick ?? 0] as string
      const fits = displayWidth(example) <= Math.max(0, bodyWidth - 1)
      const hintText = state.loginCode
        ? L("브라우저에 표시된 확인 코드", "Code shown in the browser")
        : state.status.activity !== "busy" && (state.session?.attachments().length ?? 0) === 0 && fits
          ? example
          : L("메시지를 입력하세요", "Type a message")
      const text = truncate(hintText, bodyWidth)
      const filler = " ".repeat(Math.max(0, bodyWidth - displayWidth(text)))
      return state.color
        ? `${border}${BG(t.inputBg)}${FG(t.barText)}${DIM} ${text}${filler}${RESET}`
        : `${border} ${text}${filler}`
    }
    const inner = renderInputText(state.input, bodyWidth, false)
    const filler = " ".repeat(Math.max(0, bodyWidth - inner.disp))
    return state.color
      ? `${border}${BG(t.inputBg)}${FG(t.barName)} ${inner.styled}${filler}${RESET}`
      : `${border} ${inner.styled}${filler}`
  }

  /**
   * 입력 한 줄(여유 레이아웃은 박스 안쪽 줄)만 만든다. 입력 전용 재그리기에서 쓴다.
   * 한글 IME 조합 중에는 커서가 머무는 이 줄만 다시 그려, 전체 화면을 1;1에서
   * 다시 칠하는 동안 조합 글자가 윗줄(상태줄)에 잠깐 비치던 문제를 없앤다.
   * 반환: [입력 줄 행 번호(1-based, full-frame 커서와 동일), 줄 내용, 커서 열(1-based)].
   */
  const inputLine = (): { row: number; content: string; col: number } => {
    const { width, height } = state
    const sideWidth = state.sidebar ? sidebarColumns(width, isSpacious()) : 0
    // 3줄 입력창(본문·메타·힌트)과 선택적 위아래 여백에서 본문 줄 위치.
    const row = height - 2 - inputPad()
    let content = inputContentMain()
    const col = Math.min(width, sideWidth + 3 + displayWidth(state.input.slice(0, state.cursor)))
    if (state.sidebar) {
      const lines = sidebarLines()
      const side = lines[state.sidebarScroll + row - 1]
      content = composeSidebar(side, content, sideWidth)
    }
    return { row, content, col }
  }

  const durationText = (ms: number | null): string => {
    if (ms === null) return "-"
    const secs = Math.max(0, Math.round(ms / 1000))
    if (secs < 60) return `${secs}s`
    if (secs < 3600) {
      const mins = Math.floor(secs / 60)
      const rest = secs % 60
      return rest > 0 ? `${mins}m ${rest}s` : `${mins}m`
    }
    return `${Math.floor(secs / 3600)}h ${Math.floor((secs % 3600) / 60)}m`
  }

  const activityText = (compact = false) => {
    const s = state.status
    if (s.activity !== "busy") return "○ idle"
    const elapsed = state.busyStartedAt ? Math.max(0, Math.floor((Date.now() - state.busyStartedAt) / 1000)) : 0
    const label = phaseText(s.phase, elapsed, state.language)
    return `● ${compact ? label.split(" ")[0] : label}`
  }

  /** 입력창 아래 메타 줄. 경로·모델·에이전트·시각·상태를 서로 다른 보조색으로 그린다. */
  const inputMetaMain = (): string => {
    const { width } = state
    const sideWidth = state.sidebar ? sidebarColumns(width, isSpacious()) : 0
    const mainWidth = Math.max(1, width - sideWidth)
    const t = state.theme
    const bodyWidth = Math.max(0, mainWidth - 2)
    const border = state.color ? `${FG(t.prompt)}┃${RESET}` : "┃"
    const s = state.status
    const model = s.model
      ? `${s.model}/${s.reasoning ?? L("기본", "default")}`
      : L("기본 모델", "default model")
    const cwdPath = s.cwd || process.cwd()
    const narrow = bodyWidth < 60
    const cwd = narrow ? basename(cwdPath) : shortenPath(cwdPath, homedir())
    const sep = narrow ? "·" : " · "
    const agent = s.agent ?? L("기본 에이전트", "default agent")
    type Part = { text: string; color: number; accent?: boolean }
    const leftParts: Part[] = state.loginCode
      ? [{ text: L("로그인 코드", "Login code"), color: t.diffMeta }]
      : narrow
        ? [
            { text: cwd, color: t.diffAdd, accent: true },
            { text: sep, color: t.diffMeta },
            { text: model, color: t.title, accent: true },
          ]
        : [
            { text: cwd, color: t.diffAdd, accent: true },
            { text: sep, color: t.diffMeta },
            { text: model, color: t.title, accent: true },
            { text: sep, color: t.diffMeta },
            { text: agent, color: t.barText },
          ]
    const statusColor = s.activity === "busy" ? t.busy : t.diffAdd
    const elapsed = s.activity === "busy" && state.busyStartedAt ? Date.now() - state.busyStartedAt : state.lastTurnMs
    const rightParts: Part[] = [
      { text: durationText(elapsed), color: t.diffMeta },
      { text: " · ", color: t.diffMeta },
      { text: activityText(narrow), color: statusColor, accent: true },
    ]
    const renderParts = (parts: Part[], room: number): { styled: string; used: number } => {
      let styled = ""
      let used = 0
      for (const part of parts) {
        if (used >= room) break
        const text = truncate(part.text, room - used)
        if (!text) break
        const style = part.accent ? `${BOLD}${FG(part.color)}` : `${DIM}${FG(part.color)}`
        styled += `${style}${text}`
        used += displayWidth(text)
        if (text !== part.text) break
      }
      return { styled, used }
    }
    if (!state.color) {
      const plainLeft = leftParts.map((part) => part.text).join("")
      const plainRight = rightParts.map((part) => part.text).join("")
      const rightWidth = displayWidth(plainRight)
      if (rightWidth >= bodyWidth) return `${border} ${truncate(plainRight, bodyWidth)}`
      const leftRoom = Math.max(0, bodyWidth - rightWidth - 1)
      const leftText = truncate(plainLeft, leftRoom)
      return `${border} ${leftText}${" ".repeat(Math.max(0, leftRoom - displayWidth(leftText)))} ${plainRight}`
    }
    const rightStyled = renderParts(rightParts, bodyWidth)
    const rightWidth = rightStyled.used
    if (rightWidth >= bodyWidth) {
      return `${border}${BG(t.inputBg)} ${rightStyled.styled}${RESET}`
    }
    const leftRoom = Math.max(0, bodyWidth - rightWidth - 1)
    const leftStyled = renderParts(leftParts, leftRoom)
    const padding = " ".repeat(Math.max(0, leftRoom - leftStyled.used))
    return `${border}${BG(t.inputBg)} ${leftStyled.styled}${padding}${rightStyled.styled}${RESET}`
  }

  const inputMetaLine = (): { row: number; content: string } | null => {
    const row = state.height - 1 - inputPad()
    let content = inputMetaMain()
    if (state.sidebar) {
      const sideWidth = sidebarColumns(state.width, isSpacious())
      const lines = sidebarLines()
      const side = lines[state.sidebarScroll + row - 1]
      content = composeSidebar(side, content, sideWidth)
    }
    return { row, content }
  }

  const hintParts = () => {
    const s = state.status
    const attached = state.session?.attachments().length ?? 0
    const attachRaw = attached > 0 ? L(` · 대기 ${attached}`, ` · ${attached} pending`) : ""
    const scrollHint =
      state.logScroll > 0
        ? L(`↓ 새 메시지 ${state.logScroll} · End 최신 · `, `↓ ${state.logScroll} new · End latest · `)
        : ""
    const baseHint = state.loginCode
      ? L("확인 코드 입력 · Enter 로그인 · Esc 취소", "Enter code · Enter login · Esc cancel")
      : state.slash
        ? L("↑/↓ 선택 · Tab 채우기 · Enter 실행 · Esc 닫기", "↑/↓ select · Tab fill · Enter run · Esc close")
        : state.mention
          ? L("↑/↓ 선택 · Tab 삽입 · Esc 닫기", "↑/↓ select · Tab insert · Esc close")
          : s.activity === "busy"
            ? L(`Esc 중단 · /help · PgUp/PgDn 스크롤${attachRaw}`, `Esc abort · /help · PgUp/PgDn scroll${attachRaw}`)
            : L(`Enter 전송${attachRaw} · / 명령 · @ 파일 · ? 단축키 · PgUp/PgDn`, `Enter send${attachRaw} · / commands · @ files · ? keys · PgUp/PgDn`)
    const noticeText = state.notice ? `${state.notice.tone === "error" ? "!" : "·"} ${state.notice.text}` : ""
    return { scrollHint, baseHint, noticeText }
  }

  const draw = (options: { statusOnly?: boolean; inputOnly?: boolean; logOnly?: boolean } = {}) => {
    if (state.closed || state.suspended) return
    const { width, height } = state
    state.width = width
    state.height = height
    const sideWidth = state.sidebar ? sidebarColumns(width, isSpacious()) : 0
    const mainWidth = Math.max(1, width - sideWidth)
    const rows: string[] = []
    const rowWork: Array<number | undefined> = []
    const mentionRows = state.mention?.items.length ?? 0
    const slashRows = state.slash?.items.length ?? 0
    const chrome = 4 + inputPad() * 2
    const bodyHeight = Math.max(0, height - chrome - mentionRows - slashRows)

    const s = state.status
    // 기존 croakcode 하단 배치: 왼쪽은 디렉터리(+브랜치), 오른쪽은 버전·상태.
    const footer = legacyFooter()
    // 왼쪽은 세션 이름(+모델), 오른쪽 끝에 디렉터리(:브랜치)·버전을 둔다.
    let left = statusLeft(footer, state.language)
    const where = directoryLabel(s.cwd || process.cwd(), homedir(), readGitBranch(s.cwd || process.cwd()))
    // 오른쪽은 `상태 · 디렉터리 · 버전`. 좁은 터미널에서는 디렉터리와 왼쪽 모델 정보를
    // 먼저 버려 세션 이름·상태·버전이 남게 한다.
    const auto = state.autoApprove ? "· auto " : ""
    let right = ` ${statusRight(footer, state.language)}${auto}· ${where} ${VERSION} `
    const fits = () => displayWidth(left) + displayWidth(right) <= width
    if (!fits()) right = ` ${statusRight(footer, state.language)}${auto}${VERSION} `
    if (!fits()) {
      right = ` ${statusRight(footer, state.language)}${auto}`
      if (!fits()) left = footer.model ? ` ${s.name}` : left
      if (!fits()) left = left.slice(0, Math.max(0, width - displayWidth(right) - 1))
    }
    if (!fits()) right = right.slice(0, Math.max(0, width - displayWidth(left)))
    rows.push(renderStatusLine(left, right, width, state.color, state.theme, s.activity === "busy"))
    // 상태만 바뀐 경우(입력·로그 변화 없음)에는 상태줄 한 줄만 다시 그린다. 매 프레임 전체를
    // 지우면 화면이 깜빡이고, 기존 croakcode 도 바뀐 줄만 갱신한다.
    // 상태줄만 갱신할 때는 커서 위치를 되돌려 두어야 다음 입력/커서 이동이 입력 줄에 남는다.
    if (options.statusOnly) {
      // 입력이 없는 화면(대화상자·뷰어·which-key)이면 캐럿을 숨기고 상태줄만 갱신한다.
      if (state.viewer || state.whichKey || state.dialog) {
        setCursor(false)
        write(`${HOME}${CLEAR_LINE}${rows[0]}`)
        return
      }
      const before = state.input.slice(0, state.cursor)
      const base = 2 // `│ `(여유)·`> `(밀도) 모두 입력 텍스트 앞 2칸
      const col = Math.min(width, sideWidth + base + displayWidth(before) + 1)
      const meta = inputMetaLine()
      const line = inputLine()
      const status = rows[0] ?? ""
      let out = SYNC_ON
      if (status !== lastStatusRow) {
        out += `${ESC}1;1H${CLEAR_LINE}${status}`
        lastStatusRow = status
      }
      if (meta && meta.content !== lastMetaRow) {
        out += `${ESC}${meta.row};1H${CLEAR_LINE}${meta.content}`
        lastMetaRow = meta.content
      }
      if (line.content !== lastInputRow) {
        out += `${ESC}${line.row};1H${CLEAR_LINE}${line.content}`
        lastInputRow = line.content
      }
      out += `${ESC}${line.row};${col}H${SYNC_OFF}`
      // setCursor 를 위치 이동보다 먼저 써야 마지막 시퀀스가 커서 위치가 된다.
      setCursor(true)
      write(out)
      return
    }
    if (options.inputOnly) {
      // 커서를 1;1로 옮기지 않고 입력 줄만 다시 그린다. 한글 IME 조합 글자가
      // 상태줄에 잠깐 나타나던 현상을 막는다.
      const line = inputLine()
      const meta = inputMetaLine()
      let out = SYNC_ON
      if (meta && meta.content !== lastMetaRow) {
        out += `${ESC}${meta.row};1H${CLEAR_LINE}${meta.content}`
        lastMetaRow = meta.content
      }
      if (line.content !== lastInputRow) {
        out += `${ESC}${line.row};1H${CLEAR_LINE}${line.content}`
        lastInputRow = line.content
      }
      out += `${ESC}${line.row};${line.col}H${SYNC_OFF}`
      setCursor(true)
      write(out)
      return
    }

    if (state.whichKey) {
      const lines = whichKeyLines()
      const bodyHeight = height - 3
      state.whichKey.scroll = clamp(state.whichKey.scroll, 0, Math.max(0, lines.length - bodyHeight))
      const title = truncate(L(" which-key — 키바인드", " which-key — keybinds"), width)
      rows.push(state.color ? `${BOLD}${FG(state.theme.title)}${title}${RESET}` : `${BOLD}${title}${RESET}`)
      for (let i = 0; i < bodyHeight; i++) {
        rows.push(renderLine(lines[state.whichKey.scroll + i] ?? "", width, state.color, false, state.theme))
      }
      rows.push(
        `${DIM}${truncate(L(` ${keybinds.which_key_toggle} 닫기 · ↑/↓ j/k · PgUp/PgDn 스크롤`, ` ${keybinds.which_key_toggle} close · ↑/↓ j/k · PgUp/PgDn scroll`), width)}${RESET}`,
      )
    } else if (state.dialog) {
      const dialog = state.dialog
      const bodyHeight = height - 3
      dialog.selected = clamp(dialog.selected, 0, Math.max(0, dialog.items.length - 1))
      const maxStart = Math.max(0, dialog.items.length - bodyHeight)
      const start = clamp(dialog.selected - Math.floor(bodyHeight / 2), 0, maxStart)
      const title = truncate(` ${dialog.title}${dialog.note ? ` — ${dialog.note}` : ""}`, width)
      rows.push(state.color ? `${BOLD}${FG(state.theme.title)}${title}${RESET}` : `${BOLD}${title}${RESET}`)
      for (let i = 0; i < bodyHeight; i++) {
        const index = start + i
        const item = dialog.items[index]
        if (!item) {
          rows.push("")
          continue
        }
        const selected = index === dialog.selected
        const mark = item.current ? "*" : " "
        const description = item.description ? ` — ${item.description}` : ""
        const text = truncate(` ${selected ? ">" : " "} ${mark} ${item.label}${description}`, width)
        rows.push(state.color && selected ? `${REVERSE}${text}${RESET}` : text)
      }
      rows.push(`${DIM}${truncate(L(" ↑/↓·j/k 이동 · Enter 선택 · q/esc 닫기", " ↑/↓·j/k move · Enter select · q/esc close"), width)}${RESET}`)
    } else if (state.viewer) {
      const v = state.viewer
      const bodyHeight = height - 3
      v.scroll = clamp(v.scroll, 0, Math.max(0, v.lines.length - bodyHeight))
      const title = truncate(` ${v.title}`, width)
      rows.push(state.color ? `${BOLD}${FG(state.theme.title)}${title}${RESET}` : `${BOLD}${title}${RESET}`)
      for (let i = 0; i < bodyHeight; i++) {
        rows.push(renderLine(v.lines[v.scroll + i] ?? "", width, state.color, v.diff, state.theme))
      }
      rows.push(`${DIM}${truncate(L(" j/k 스크롤 · PgUp/PgDn · q/esc 닫기", " j/k scroll · PgUp/PgDn · q/esc close"), width)}${RESET}`)
    } else {
      // 세션 시작 안내는 대화가 시작되기 전에만 보인다. 세션 시작 로그와 플러그인
      // 안내 같은 시스템성 로그는 있어도 홈을 유지한다(개구리 홈이 10ms 만에
      // 경고 한 줄로 사라지던 문제).
      const homeLines =
        state.home && state.log.every((line) => isLaunchpadNeutral(line))
          ? launchpadLines(mainWidth)
          : []
      if (homeLines.length > 0) {
        // 기존 croakcode 홈처럼 로고 블록을 본문 위쪽에, 남는 공간은 아래에 둔다.
        const pad = Math.floor(Math.max(0, bodyHeight - homeLines.length) / 2)
        for (let i = 0; i < bodyHeight; i++) {
          const offset = i - pad
          const line = offset >= 0 && offset < homeLines.length ? (homeLines[offset] ?? "") : ""
          rows.push(offset < 0 || line ? line : "")
        }
      } else {
        // 로그를 현재 본문 폭에 맞춰 감싼 뒤 화면에 보이는 줄만 그린다. 매 프레임
        // 다시 계산하므로 터미널 폭이 바뀌어도 곧바로 재배치된다.
        const expandedWork = new Set(
          state.log.filter((line) => line.role === "work" && line.expanded).map((line) => line.workId),
        )
        // 진행 중에는 입력창 바로 위에 고정 상태 줄을 한 줄 둔다. 로그를 스크롤해도
        // 응답/도구 실행 상태가 화면에서 사라지지 않는다.
        const activityRows = s.activity === "busy" ? 1 : 0
        const toastRows = state.toast ? 1 : 0
        const logHeight = Math.max(0, bodyHeight - activityRows - toastRows)
        const buildLog = (width: number) => {
          const wrapped = state.log
            .filter(
              (line) =>
                line.role !== "workDetail" || (line.workId !== undefined && expandedWork.has(line.workId)),
            )
            .flatMap((line) => wrapLogLine(line, width))
          return {
            wrapped,
            // 대화 본문 위아래에 한 줄씩 여백을 둔다.
            padded: [{ text: "", diff: false }, ...wrapped, { text: "", diff: false }],
          }
        }
        // 스크롤이 필요할 때만 오른쪽 한 칸을 스크롤바로 비운다.
        let contentWidth = Math.max(1, mainWidth - 1)
        let { wrapped, padded } = buildLog(contentWidth)
        let overflow = padded.length > logHeight
        if (!overflow) {
          contentWidth = mainWidth
          ;({ wrapped, padded } = buildLog(contentWidth))
          overflow = padded.length > logHeight
        }
        const scrollBar = overflow
        const maxScroll = Math.max(0, padded.length - logHeight)
        state.logScroll = clamp(state.logScroll, 0, maxScroll)
        const end = padded.length - state.logScroll
        const start = Math.max(0, end - logHeight)
        const visible = padded.slice(start, end)
        const headerIndex = new Map<number, number>()
        padded.forEach((line, index) => {
          if (line.role === "work" && line.workId !== undefined) headerIndex.set(line.workId, index)
        })
        state.logLayout = { contentWidth, logHeight, headerIndex }
        const thumbSize = overflow ? Math.max(1, Math.floor((logHeight * logHeight) / padded.length)) : 0
        const thumbTop = overflow
          ? Math.round((start / Math.max(1, maxScroll)) * Math.max(0, logHeight - thumbSize))
          : 0
        const padToWidth = (value: string) => {
          const pad = Math.max(0, contentWidth - displayWidth(stripAnsi(value)))
          return `${value}${" ".repeat(pad)}`
        }
        for (let i = 0; i < logHeight; i++) {
          const line = visible[i]
          if (line?.role === "work" && line.workId !== undefined) rowWork[rows.length] = line.workId
          let rendered = renderLine(
            line?.text ?? "",
            contentWidth,
            state.color,
            line?.diff ?? false,
            state.theme,
            line?.prefix,
            line?.tone,
            line?.lang,
            line?.role,
            line?.continuation ?? false,
            line?.role === "work" ? line.expanded === true : false,
          )
          if (scrollBar) {
            const thumb = overflow && i >= thumbTop && i < thumbTop + thumbSize
            const bar = state.color
              ? `${FG(thumb ? state.theme.title : state.theme.diffMeta)}${thumb ? "█" : "│"}${RESET}`
              : thumb
                ? "█"
                : "│"
            rendered = `${padToWidth(rendered)}${bar}`
          }
          rows.push(rendered)
        }
        if (activityRows > 0) {
          const elapsed = state.busyStartedAt ? Math.max(0, Math.floor((Date.now() - state.busyStartedAt) / 1000)) : 0
          const text = truncate(` ${activityText()} · ${elapsed}s`, mainWidth)
          rows.push(state.color ? `${FG(state.theme.busy)}${text}${RESET}` : text)
        }
        if (state.toast) {
          const text = truncate(` ${state.toast}`, mainWidth)
          if (state.color) {
            const fill = " ".repeat(Math.max(0, mainWidth - displayWidth(text)))
            rows.push(`${BG(state.theme.barBg)}${BOLD}${FG(state.theme.diffAdd)}${text}${fill}${RESET}`)
          } else {
            rows.push(text)
          }
        }
      }
      if (state.mention) {
        for (let i = 0; i < state.mention.items.length; i++) {
          const text = truncate(` ${i === state.mention.selected ? ">" : " "} @${state.mention.items[i]}`, mainWidth)
          rows.push(state.color && i === state.mention.selected ? `${REVERSE}${text}${RESET}` : text)
        }
      }
      if (state.slash) {
        const last = Math.max(0, state.slash.items.length - 1)
        state.slash.selected = clamp(state.slash.selected, 0, last)
        for (let i = 0; i < state.slash.items.length; i++) {
          const item = state.slash.items[i] as { name: string; summary: string }
          const text = truncate(
            ` ${i === state.slash.selected ? ">" : " "} /${item.name} — ${item.summary}`,
            mainWidth,
          )
          rows.push(state.color && i === state.slash.selected ? `${REVERSE}${text}${RESET}` : text)
        }
      }
      // 모든 폭에서 3줄 입력창(본문·메타·힌트)을 같은 모양으로 그린다.
      if (inputPad()) rows.push(inputPadMain())
      rows.push(inputContentMain())
      rows.push(inputMetaMain())
      if (inputPad()) rows.push(inputPadMain())
      const { scrollHint, baseHint, noticeText } = hintParts()
      const t = state.theme
      const border = state.color ? `${FG(t.prompt)}╹${RESET}` : "╹"
      const hint = truncate(` ${noticeText || `${scrollHint}${baseHint}`}`, Math.max(1, mainWidth - 1))
      const fill = "▀".repeat(Math.max(0, mainWidth - 1 - displayWidth(hint)))
      const style = state.notice?.tone === "error" && state.color ? `${FG(t.busy)}${BOLD}` : DIM
      rows.push(
        state.color
          ? `${border}${style}${hint}${RESET}${FG(t.inputBg)}${fill}${RESET}`
          : `${border}${hint}${fill}`,
      )
      if (state.sidebar) {
        const lines = sidebarLines()
        const contentRows = Math.max(0, height - 2)
        state.sidebarScroll = clamp(state.sidebarScroll, 0, Math.max(0, lines.length - contentRows))
        for (let i = 1; i < rows.length; i++) {
          const index = i - 1
          const side =
            index >= contentRows
              ? { text: `${keybinds.sidebar_toggle} 닫기`, muted: true }
              : lines[state.sidebarScroll + index]
          rows[i] = composeSidebar(side, rows[i] ?? "", sideWidth)
        }
      }
    }

    while (rows.length < height) rows.push("")
    state.rowWork = rowWork.slice(0, height)
    const visibleRows = rows.slice(0, height)
    state.screenLines = visibleRows.map((row) => stripAnsi(row).replace(/[ \t]+$/, ""))
    if (state.selection) {
      const { start, end } = orderedSelection(state.selection)
      for (let row = Math.max(0, start.row); row <= Math.min(height - 1, end.row); row++) {
        const from = row === start.row ? start.col : 0
        const to = row === end.row ? end.col + 1 : width
        visibleRows[row] = highlightColumns(visibleRows[row] ?? "", from, to)
      }
    }
    // 스크롤만 바뀌면 대화 본문 행만 다시 그린다. 상태줄·입력창·힌트는 건드리지 않아
    // 스크롤 중에도 입력 영역이 떨리지 않는다.
    if (options.logOnly && !state.viewer && !state.whichKey && !state.dialog && !state.home) {
      const line = inputLine()
      state.rowWork = rowWork.slice(0, height)
      state.screenLines = rows.slice(0, height).map((row) => stripAnsi(row).replace(/[ \t]+$/, ""))
      const sel = state.selection ? orderedSelection(state.selection) : null
      let body = ""
      for (let i = 1; i <= bodyHeight && i < rows.length; i++) {
        let row = rows[i] ?? ""
        if (sel && i >= sel.start.row && i <= sel.end.row) {
          const from = i === sel.start.row ? sel.start.col : 0
          const to = i === sel.end.row ? sel.end.col + 1 : width
          row = highlightColumns(row, from, to)
        }
        body += `${ESC}${i + 1};1H${CLEAR_LINE}${row}`
      }
      write(`${SYNC_ON}${body}${ESC}${line.row};${line.col}H${SYNC_OFF}`)
      return
    }
    const frame = visibleRows.map((row) => `${CLEAR_LINE}${row}`).join("\r\n")
    lastStatusRow = rows[0] ?? ""
    lastMetaRow = inputMetaLine()?.content ?? ""
    lastInputRow = inputLine().content
    write(`${SYNC_ON}${HOME}${CLEAR}${frame}${SYNC_OFF}`)
    if (!state.viewer && !state.whichKey && !state.dialog) {
      // 여유 레이아웃은 입력 내용·메타·힌트 세 줄이라 커서를 내용 줄(height-2)로 올린다.
      const inputRow = height - 2 - inputPad()
      const before = state.input.slice(0, state.cursor)
      const base = 2 // `│ `(여유)·`> `(밀도) 모두 입력 텍스트 앞 2칸
      const col = Math.min(width, sideWidth + base + displayWidth(before) + 1)
      // 캐럿(깜빡이는 세로 막대)을 보이게 한 뒤 위치를 옮긴다. 위치 이동이
      // 마지막 시퀀스여야 IME 조합 글자가 올바른 칸에 그려진다.
      setCursor(true)
      write(`${ESC}${inputRow};${col}H`)
    } else {
      // 입력이 없는 화면에서는 하드웨어 커서를 숨겨 화면 하단에 막대가 남지 않게 한다.
      setCursor(false)
      write(`${ESC}${height};1H`)
    }
  }

  let frame: ReturnType<typeof setTimeout> | null = null
  // 다음 프레임 예약. 상태줄만 바뀌면(statusOnly) 그 줄만, 입력만 바뀌면(inputOnly)
  // 입력 줄만 다시 그린다. 부분 재그리기와 전체 재그리기가 함께 예약되면
  // **전체 재그리기가 이긴다**(대화상자가 열리는 등 레이아웃이 바뀐 경우를 놓치지 않는다).
  let pendingStatusOnly = false
  let pendingInputOnly = false
  let pendingLogOnly = false
  let pendingFull = false
  const schedule = (options: { statusOnly?: boolean; inputOnly?: boolean; logOnly?: boolean } = {}) => {
    if (state.suspended) return
    if (options.logOnly === true) pendingLogOnly = true
    else if (options.statusOnly === true) pendingStatusOnly = true
    else if (options.inputOnly === true) pendingInputOnly = true
    else pendingFull = true
    if (frame) return
    frame = setTimeout(() => {
      frame = null
      const statusOnly = pendingStatusOnly
      const inputOnly = pendingInputOnly
      const logOnly = pendingLogOnly
      const full = pendingFull
      pendingStatusOnly = false
      pendingInputOnly = false
      pendingLogOnly = false
      pendingFull = false
      if (full) draw()
      else if (logOnly) draw({ logOnly: true })
      else if (statusOnly) draw({ statusOnly: true })
      else if (inputOnly) draw({ inputOnly: true })
      else draw()
    }, 16)
  }

  let noticeTimer: ReturnType<typeof setTimeout> | null = null
  /** 시스템 안내를 `/logs`에 쌓고, 최신 항목은 입력줄 힌트 자리에 잠깐 보여 준다. */
  const notice = (
    line: string,
    tone: "info" | "error" = "info",
    options: { toast?: boolean; sticky?: boolean } = {},
  ) => {
    const text = line.trim()
    if (!text) return
    state.notices.push({ text, tone })
    if (state.notices.length > 100) state.notices.splice(0, state.notices.length - 100)
    if (options.toast === false) {
      schedule()
      return
    }
    state.notice = { text, tone }
    if (noticeTimer) clearTimeout(noticeTimer)
    noticeTimer = null
    if (!options.sticky) {
      noticeTimer = setTimeout(
        () => {
          noticeTimer = null
          state.notice = null
          schedule()
        },
        tone === "error" ? 12_000 : 6_000,
      )
      noticeTimer.unref?.()
    }
    schedule()
  }

  let toastTimer: ReturnType<typeof setTimeout> | null = null
  /** 복사 완료 같은 짧은 알림을 대화창 아래 토스트 줄로 띄운다. 입력창/상태줄은 건드리지 않는다. */
  const showToast = (text: string) => {
    state.toast = text
    if (toastTimer) clearTimeout(toastTimer)
    toastTimer = setTimeout(() => {
      toastTimer = null
      state.toast = null
      if (!state.closed && !state.viewer && !state.whichKey && !state.dialog) schedule({ logOnly: true })
    }, 2_500)
    toastTimer.unref?.()
    schedule({ logOnly: true })
  }

  /** 외부 편집기를 위해 화면과 raw 입력을 잠시 되돌린다. */
  const suspend = () => {
    if (state.suspended || state.closed) return
    state.suspended = true
    if (frame) {
      clearTimeout(frame)
      frame = null
    }
    cursorShown = true
    write(`${state.mouse ? MOUSE_OFF : ""}${CURSOR_DEFAULT}${CURSOR_SHOW}${ALT_OFF}`)
    if (stdin.isTTY) stdin.setRawMode(false)
    stdin.off("data", onData)
    stdin.pause()
  }

  const resume = () => {
    if (!state.suspended || state.closed) return
    state.suspended = false
    cursorShown = false
    write(`${ALT_ON}${CURSOR_HIDE}${state.mouse ? MOUSE_ON : ""}`)
    if (stdin.isTTY) stdin.setRawMode(true)
    stdin.on("data", onData)
    stdin.resume()
    draw()
  }

  /** `$VISUAL`/`$EDITOR`로 현재 입력을 편집하고 결과를 입력줄에 되돌린다. */
  const openExternalEditor = async () => {
    const editor = (process.env.VISUAL || process.env.EDITOR || "").trim()
    if (!editor) {
      addLog("$VISUAL 또는 $EDITOR가 설정되지 않았다.")
      return
    }
    const file = join(tmpdir(), `croakcode-editor-${randomUUID()}.md`)
    try {
      writeFileSync(file, state.input, { encoding: "utf8", mode: 0o600 })
    } catch {
      addLog("편집기 임시 파일을 만들 수 없다.")
      return
    }
    suspend()
    const parts = editor.split(/\s+/)
    let code = -1
    try {
      code = await new Promise<number>((resolve) => {
        let settled = false
        const finish = (value: number) => {
          if (settled) return
          settled = true
          resolve(value)
        }
        try {
          const proc = spawn(parts[0] as string, [...parts.slice(1), file], {
            cwd: process.cwd(),
            stdio: "inherit",
            shell: process.platform === "win32",
          })
          proc.on("error", () => finish(-1))
          proc.on("close", (value) => finish(value ?? -1))
        } catch {
          finish(-1)
        }
      })
    } finally {
      if (code === 0) {
        try {
          const content = readFileSync(file, "utf8").replace(/\r\n/g, "\n").replace(/\n+$/, "")
          setInput(content, content.length)
        } catch {
          addLog("편집기 결과를 읽을 수 없다.")
        }
      } else {
        addLog(`편집기를 정상 종료하지 않았다(exit=${code}).`)
      }
      rmSync(file, { force: true })
      resume()
    }
  }

  const openDialog = (
    title: string,
    items: DialogItem[],
    onSelect: Dialog["onSelect"],
    note?: string,
    onCancel?: () => void,
    selected = 0,
    quick?: Record<string, number>,
  ) => {
    state.dialog = { title, items, selected, note, onSelect, onCancel, quick }
    state.mention = null
    state.slash = null
    schedule()
  }

  // 승인 요청은 동시에 여러 개가 올 수 있다. 한 번에 하나만 보여 주고 나머지는 큐에 둔다.
  const approvalQueue: Array<{ request: ApprovalRequest; resolve: (decision: ApprovalDecision) => void }> = []
  let approvalActive = false

  const finishApproval = (decision: ApprovalDecision) => {
    const current = approvalQueue.shift()
    approvalActive = false
    if (current) current.resolve(decision)
    presentApproval()
  }

  const presentApproval = () => {
    if (approvalActive) return
    if (state.closed) {
      for (const item of approvalQueue.splice(0)) item.resolve("deny")
      return
    }
    const current = approvalQueue[0]
    if (!current) return
    approvalActive = true
    const { request } = current
    const items: DialogItem[] = [
      { label: L("한 번 허용 (y)", "Allow once (y)"), value: "once", description: L("이번 호출만 실행", "Run this call only") },
    ]
    const quick: Record<string, number> = { y: 0 }
    if (request.allowAlways !== false) {
      quick.a = items.length
      items.push({ label: L("이 세션에서 항상 허용 (a)", "Always allow in this session (a)"), value: "always", description: L("같은 요청은 다시 묻지 않음", "Do not ask again for this request") })
      if (request.rule) {
        quick.p = items.length
        items.push({
          label: L("이 프로젝트에서 항상 허용 (p)", "Always allow in this project (p)"),
          value: "always-project",
          description: L("이 프로젝트의 다음 세션에도 적용되는 규칙으로 저장", "Save a rule for future sessions in this project"),
        })
        if (request.workspace) {
          quick.w = items.length
          items.push({
            label: L("이 워크스페이스에서만 항상 허용 (w)", "Always allow in this workspace (w)"),
            value: "always-workspace",
            description: L(`${request.workspace.name} 워크스페이스에만 적용되는 규칙으로 저장`, `Save a rule only for the ${request.workspace.name} workspace`),
          })
        }
        quick.g = items.length
        items.push({
          label: L("모든 프로젝트에서 항상 허용 (g)", "Always allow in all projects (g)"),
          value: "always-global",
          description: L("모든 프로젝트에 적용되는 전역 승인 규칙으로 저장", "Save a global approval rule"),
        })
        items.push({
          label: L("이 프로젝트에서 항상 거부", "Always deny in this project"),
          value: "always-deny-project",
          description: L("이 프로젝트의 다음 세션에도 적용되는 거부 규칙으로 저장", "Save a deny rule for future sessions in this project"),
        })
        if (request.workspace) {
          items.push({
            label: L("이 워크스페이스에서 항상 거부", "Always deny in this workspace"),
            value: "always-deny-workspace",
            description: L(`${request.workspace.name} 워크스페이스에만 적용되는 거부 규칙으로 저장`, `Save a deny rule only for the ${request.workspace.name} workspace`),
          })
        }
        items.push({
          label: L("모든 프로젝트에서 항상 거부", "Always deny in all projects"),
          value: "always-deny-global",
          description: L("모든 프로젝트에 적용되는 전역 거부 규칙으로 저장", "Save a global deny rule"),
        })
      }
    }
    quick.n = items.length
    items.push({ label: L("거부 (n)", "Deny (n)"), value: "deny", description: L("실행하지 않음", "Do not run") })
    openDialog(
      request.title,
      items,
      (item) => {
        const value = item.value
        finishApproval(
          value === "once" ||
          value === "always" ||
          value === "always-project" ||
          value === "always-workspace" ||
          value === "always-global" ||
          value === "always-deny-project" ||
          value === "always-deny-workspace" ||
          value === "always-deny-global"
            ? value
            : "deny",
        )
      },
      request.detail ?? request.patterns?.join(", "),
      () => finishApproval("deny"),
      items.length - 1,
      quick,
    )
  }

  const approve = (request: ApprovalRequest): Promise<ApprovalDecision> =>
    new Promise((resolve) => {
      if (state.closed) {
        resolve("deny")
        return
      }
      // 원격 세션처럼 세션 쪽 자동 승인 스위치가 없는 경우에도 TUI에서 바로 승인한다.
      if (state.autoApprove) {
        resolve("once")
        return
      }
      approvalQueue.push({ request, resolve })
      presentApproval()
    })

  const cancelApprovals = () => {
    approvalActive = false
    state.dialog = null
    for (const item of approvalQueue.splice(0)) item.resolve("deny")
  }

  /** 자동 승인 모드를 바꾸고, 켜면 이미 대기 중인 승인도 즉시 once로 처리한다. */
  const setAutoApprove = (value: boolean) => {
    state.autoApprove = value
    state.session?.setAutoApprove?.(value)
    if (value) {
      if (approvalActive) {
        approvalActive = false
        state.dialog = null
      }
      for (const item of approvalQueue.splice(0)) item.resolve("once")
    }
    notice(value ? L("자동 승인 켜짐 · 도구를 확인 없이 실행한다", "Auto-approve enabled · tools run without prompts") : L("자동 승인 꺼짐 · 도구 실행 전에 확인한다", "Auto-approve disabled · tools ask before running"))
    schedule()
  }
  const toggleAutoApprove = () => setAutoApprove(!state.autoApprove)
  const workScrollBefore = new Map<number, number>()
  /** 현재 로그와 펼침 상태로 화면에 그릴 줄을 다시 만든다(스크롤 복원 계산용). */
  const buildPaddedLog = (width: number): LogLine[] => {
    const expanded = new Set(
      state.log.filter((line) => line.role === "work" && line.expanded).map((line) => line.workId),
    )
    const wrapped = state.log
      .filter((line) => line.role !== "workDetail" || (line.workId !== undefined && expanded.has(line.workId)))
      .flatMap((line) => wrapLogLine(line, width))
    return [{ text: "", diff: false }, ...wrapped, { text: "", diff: false }]
  }

  const toggleWork = () => {
    const works = state.log.filter((line) => line.role === "work")
    if (works.length === 0) {
      notice(L("접을 작업 내역이 없다.", "No work log to toggle."))
      return
    }
    const expand = works.some((line) => !line.expanded)
    workScrollBefore.clear()
    for (const line of works) line.expanded = expand
    schedule({ logOnly: true })
  }

  const toggleWorkById = (workId: number) => {
    const line = state.log.find((entry) => entry.role === "work" && entry.workId === workId)
    if (!line) return
    const wasExpanded = line.expanded === true
    const before = wasExpanded ? workScrollBefore.get(workId) : undefined
    if (!wasExpanded) workScrollBefore.set(workId, state.logScroll)
    line.expanded = !wasExpanded
    if (wasExpanded && before !== undefined && state.logLayout) {
      // 펼치기 전 스크롤 위치로 되돌린다. 접힌 뒤 줄 수가 줄어들 수 있으므로 범위를 보정한다.
      const padded = buildPaddedLog(state.logLayout.contentWidth)
      const maxScroll = Math.max(0, padded.length - state.logLayout.logHeight)
      state.logScroll = clamp(before, 0, maxScroll)
      workScrollBefore.delete(workId)
    }
    schedule({ logOnly: true })
  }

  const showChoices = async (
    kind: SessionChoiceKind,
    title: string,
    apply: (value: string) => void,
  ) => {
    if (!state.session) return
    let result
    try {
      result = await state.session.choices(kind)
    } catch (error) {
      addLog(`${title} 목록을 읽지 못했다: ${(error as Error).message}`)
      return
    }
    if (state.closed) return
    openDialog(
      title,
      result.items.map((item) => ({
        label: item.label,
        value: item.value,
        description: item.description,
        current: item.current,
      })),
      (item) => apply(item.value),
      result.note,
    )
  }

  const openThemeDialog = () => {
    openDialog(
      L("테마", "Theme"),
      themeNames(config.themes).map((name) => ({
        label: name,
        value: name,
        current: name === state.theme.name,
      })),
      (item) => {
        config.theme = item.value
        state.theme = resolveTheme(item.value, config.colors, config.themes)
        addLog(`테마: ${item.value} (이 세션에만 적용)`)
      },
      "선택하면 이 세션의 색상이 바뀐다.",
    )
  }

  const openStatusDialog = () => {
    const s = state.status
    const tokens = s.usage
      ? s.usage.input + s.usage.output + s.usage.reasoning + s.usage.cache.read + s.usage.cache.write
      : 0
    const items: DialogItem[] = [
      { label: "세션", value: s.sessionId ?? "-" },
      { label: "이름", value: s.name },
      ...(s.title && s.title !== s.name ? [{ label: "제목", value: s.title }] : []),
      ...(s.model ? [{ label: "모델", value: `${s.model}${s.reasoning ? `/${s.reasoning}` : ""}` }] : []),
      ...(s.agent ? [{ label: "에이전트", value: s.agent }] : []),
      { label: "수신", value: s.inbound },
      { label: "동료", value: String(s.peers) },
      ...(s.thinking ? [{ label: "사고 표시", value: s.thinking === "show" ? "펼침" : "접힘" }] : []),
      ...(s.cwd ? [{ label: "작업 디렉터리", value: s.cwd }] : []),
      { label: "토큰", value: tokens.toLocaleString() },
      { label: "컨텍스트", value: `${s.contextLimit ? Math.round((tokens / s.contextLimit) * 100) : 0}%` },
      { label: "비용", value: MONEY.format(s.cost ?? 0) },
      ...(s.todos ? [{ label: "할 일", value: `${s.todos.done}/${s.todos.total} 완료` }] : []),
      ...(s.mcp ?? []).map((server) => ({
        label: `MCP ${server.name}`,
        value:
          server.state === "connected"
            ? `연결됨 (도구 ${server.tools})`
            : server.state === "needs_auth"
              ? "인증 필요"
              : "실패",
      })),
      ...(s.lsp ?? []).map((server) => ({
        label: `LSP ${server.id}`,
        value: `${server.status} · ${server.root}`,
      })),
      ...(s.files ?? []).map((entry) => ({
        label: `파일 ${entry.file}`,
        value: `+${entry.additions} -${entry.deletions}`,
      })),
    ]
    openDialog(
      L("상태", "Status"),
      items.map((item) => ({
        label: `${item.label}: ${item.value}`,
        value: item.value,
      })),
      () => {},
      "읽기 전용",
    )
  }

  // 언어를 바꾼 뒤에도 메뉴가 즉시 새 언어로 나오도록 매번 만든다.
  const paletteItems = (): Array<{ name: string; summary: string }> => [
    { name: "model", summary: L("모델을 고른다", "Choose a model") },
    { name: "variant", summary: L("현재 모델의 추론 수준을 고른다", "Choose the reasoning level for the current model") },
    { name: "agents", summary: L("에이전트 역할을 고른다", "Choose an agent role") },
    { name: "skills", summary: L("스킬 목록을 보고 실행한다", "Browse and run skills") },
    { name: "mcp", summary: L("MCP 서버를 다시 연결한다", "Reconnect MCP servers") },
    { name: "providers", summary: L("공급자와 로그인 상태를 본다", "Show providers and login state") },
    { name: "sessions", summary: L("저장된 세션을 연다", "Open a saved session") },
    { name: "tasks", summary: L("위임 태스크와 백그라운드 결과를 본다", "View delegated tasks and background results") },
    { name: "croak", summary: L("다른 세션에 질문을 보내고 답변을 모은다", "Ask other sessions and collect answers") },
    { name: "status", summary: L("세션 상태를 본다", "Show session status") },
    { name: "theme", summary: L("이 세션의 색상 테마를 고른다", "Choose the color theme") },
    { name: "help", summary: L("전체 명령을 본다", "Show all commands") },
    { name: "commands", summary: L("사용자 명령·스킬·MCP 프롬프트를 본다", "Browse user commands, skills and MCP prompts") },
    { name: "todos", summary: L("세션 할 일 목록을 본다", "Show the todo list") },
    { name: "timeline", summary: L("메시지 타임라인을 본다", "Show the message timeline") },
    { name: "revert", summary: L("메시지 단위로 대화를 되돌린다", "Revert the conversation by message") },
    { name: "copy", summary: L("마지막 assistant 메시지나 전체 트랜스크립트를 복사한다", "Copy the last assistant message or transcript") },
    { name: "compact", summary: L("이전 대화를 요약해 줄인다", "Summarize earlier conversation") },
    { name: "context", summary: L("컨텍스트 한도와 사용률을 본다", "Show context limit and usage") },
    { name: "undo", summary: L("마지막 턴을 되돌린다", "Undo the last turn") },
    { name: "redo", summary: L("되돌린 턴을 복구한다", "Restore an undone turn") },
    { name: "fork", summary: L("현재 세션을 복제해 새 세션으로 이어간다", "Fork this session and continue") },
    { name: "thinking", summary: L("AI 작업 내역(사고)을 펼치거나 접는다", "Expand or collapse the AI work log") },
    { name: "logs", summary: L("시스템 안내와 플러그인 오류를 본다", "Show system notices and plugin errors") },
    { name: "plugins", summary: L("로드한 플러그인과 도구를 본다", "Show loaded plugins and tools") },
    { name: "whoami", summary: L("로그인 사용자를 본다", "Show the logged-in user") },
    { name: "login", summary: L("croak-gate에 로그인한다", "Log in to croak-gate") },
    { name: "logout", summary: L("로그인 세션을 지운다", "Clear the login session") },
    { name: "agent-perm", summary: L("에이전트 실행 권한을 확인한다", "Show agent tool permissions") },
    { name: "auto", summary: L("도구 자동 승인을 켜고 끈다", "Toggle automatic tool approval") },
    { name: "language", summary: L("UI 언어를 한국어/영어로 바꾼다", "Switch UI language between Korean and English") },
    { name: "permissions", summary: L("저장된 승인 규칙을 지우거나 deny 규칙을 추가한다", "Manage saved approval rules") },
    { name: "projects", summary: L("프로젝트를 고르고 그 작업 디렉터리에서 새 세션을 연다", "Choose a project and start a new session there") },
    { name: "workspaces", summary: L("현재 프로젝트의 워크스페이스를 관리한다", "Manage workspaces for this project") },
    { name: "share", summary: L("세션 공유를 요청한다", "Request session sharing") },
    { name: "unshare", summary: L("세션 공유를 해제한다", "Stop sharing the session") },
  ]

  const openPalette = () => {
    openDialog(
      L("명령 팔레트", "Command palette"),
      paletteItems().map((item) => ({
        label: `/${item.name}`,
        value: item.name,
        description: item.summary,
      })),
      (item) => setInput(`/${item.value}`, item.value.length + 1),
      L("선택하면 입력창에 명령을 채운다. 인자는 이어서 입력하라.", "Fill the command into the prompt, then add arguments."),
    )
  }

  const chooseDialog = () => {
    const dialog = state.dialog
    if (!dialog) return
    const item = dialog.items[clamp(dialog.selected, 0, Math.max(0, dialog.items.length - 1))]
    state.dialog = null
    if (item) dialog.onSelect(item)
    schedule()
  }

  const copyToClipboard = (text: string | null, label: string, empty: string) => {
    if (!text) {
      addLog(empty)
      return
    }
    try {
      writeClipboard(text)
      addLog(`${label}를 클립보드에 복사했다.`)
    } catch {
      addLog("클립보드에 복사하지 못했다.")
    }
  }

  const copyLastAssistant = () => {
    copyToClipboard(state.session?.lastAssistantText() ?? null, "마지막 assistant 메시지", "복사할 assistant 메시지가 없다.")
  }

  const copySessionTranscript = () => {
    copyToClipboard(state.session?.transcriptText() ?? null, "세션 트랜스크립트", "복사할 대화가 없다.")
  }

  const MENTION_FILE_MAX = 256 * 1024
  const MENTION_TOTAL_MAX = 1024 * 1024

  /**
   * 프롬프트의 `@경로`를 실제 파일 내용 블록으로 바꾼다. 읽을 수 없거나 너무 큰
   * 파일, 바이너리 파일은 원래 토큰만 남기고 모델이 직접 읽도록 둔다.
   */
  const expandMentions = (text: string): string => {
    if (text.trimStart().startsWith("/") || text.trimStart().startsWith("!")) return text
    const root = resolve(state.status.cwd || process.cwd())
    let realRoot: string
    try {
      realRoot = realpathSync(root)
    } catch {
      realRoot = root
    }
    const withinRoot = (path: string) =>
      path === realRoot || path.startsWith(realRoot.endsWith(sep) ? realRoot : realRoot + sep)
    const seen = new Set<string>()
    const blocks: string[] = []
    let total = 0
    for (const match of text.matchAll(/(^|\s)@([^\s@]+)/g)) {
      const token = match[2] as string
      if (seen.has(token)) continue
      seen.add(token)
      try {
        // 심볼릭 링크로 작업 디렉터리 밖을 읽지 않도록 실제 경로로 확인한다.
        const absolute = realpathSync(resolve(root, token))
        if (!withinRoot(absolute)) continue
        const stat = statSync(absolute)
        if (!stat.isFile() || stat.size > MENTION_FILE_MAX || total + stat.size > MENTION_TOTAL_MAX) continue
        const content = readFileSync(absolute, "utf8")
        if (content.includes("\0")) continue
        if (total + Buffer.byteLength(content, "utf8") > MENTION_TOTAL_MAX) continue
        total += Buffer.byteLength(content, "utf8")
        blocks.push(`<file path="${token}">\n${content.replace(/\r\n/g, "\n").replace(/\n+$/, "")}\n</file>`)
      } catch {
        // 없는 파일이나 읽기 실패는 일반 텍스트로 둔다.
      }
    }
    if (blocks.length === 0) return text
    return `${text}\n\n${blocks.join("\n\n")}`
  }

  // 한글 IME 조합 중 Enter 가 오면 조합 글자가 아직 state.input 에 반영되지
  // 않았을 수 있다. 두 번의 setTimeout 으로 입력 이벤트가 먼저 처리되게 한 뒤
  // 제출한다(opencode 와 같은 방식). 그 사이 더 입력되면 그것까지 포함된다.
  const deferSubmit = () => {
    setTimeout(() => {
      setTimeout(() => {
        if (!state.closed) submit()
      }, 0)
    }, 0)
  }

  /** 게이트 로그인을 시작하고 확인 코드 입력 모드로 바꾼다. */
  const startLogin = () => {
    state.loginCode = true
    state.input = ""
    state.cursor = 0
    state.slash = null
    state.mention = null
    state.home = false
    state.recentSel = -1
    schedule()
    void state.session?.handleLine("/login")
  }

  /** 입력 전체가 이미지 파일 경로면 프롬프트 대신 첨부로 보낸다. */
  const imagePathFromInput = (line: string): string | null => {
    const value = line.trim()
    if (!value || value.includes("\n")) return null
    const unquoted = /^(['"])(.*)\1$/.exec(value)?.[2]?.trim() ?? value
    // `/image clip.png` 같은 슬래시 명령은 경로가 아니므로 세션 명령으로 보낸다.
    if (/^\/[a-z][\w-]*\s/i.test(unquoted)) return null
    if (!/\.(?:png|jpe?g|gif|webp|bmp|tiff?)$/i.test(unquoted)) return null
    if (!/^(?:[A-Za-z]:[\\/]|\\\\|file:\/\/|\/|\.\.?\/)/i.test(unquoted)) return null
    return toLocalPath(unquoted)
  }

  const submit = () => {
    // 런치패드에서 고른 최근 세션은 Enter로 이어서 연다.
    if (state.home && state.input === "" && state.recentSel >= 0) {
      const item = launchpadRecent()[state.recentSel]
      state.recentSel = -1
      if (!item) return
      if (!state.session?.openSession) {
        addLog("이 실행 모드에서는 저장된 세션을 바로 열 수 없다.")
        return
      }
      void state.session.openSession(item.value)
      return
    }
    const line = state.input
    const imagePath = imagePathFromInput(line)
    if (imagePath && state.session) {
      state.selection = null
      state.input = ""
      state.cursor = 0
      state.historyIdx = -1
      schedule()
      void state.session.handleLine(`/image ${JSON.stringify(imagePath)}`)
      return
    }
    state.selection = null
    state.input = ""
    state.cursor = 0
    state.mention = null
    state.historyIdx = -1
    state.logScroll = 0
    // `/login` 뒤에는 코드를 일반 대화로 보내지 않고 로그인 교환에 쓴다.
    // 코드는 민감할 수 있으므로 입력 히스토리에는 남기지 않는다.
    if (state.loginCode) {
      let code = line.trim()
      state.loginCode = false
      state.home = false
      schedule()
      // 코드 모드에서도 `/login <코드>` 습관대로 입력할 수 있게 접두사를 벗긴다.
      const prefixed = /^\/login(?:\s+(.*))?$/.exec(code)
      if (prefixed) code = (prefixed[1] ?? "").trim()
      if (!code) {
        // `/login`만 다시 입력하면 새 challenge로 처음부터 시작한다.
        if (prefixed) {
          startLogin()
          return
        }
        addLog("로그인 코드 입력을 취소했다.")
        return
      }
      if (!state.session) {
        addLog("오류: 세션이 없어 로그인 코드를 보낼 수 없다.")
        return
      }
      notice("확인 코드를 제출했다.")
      void state.session.handleLine(`/login ${code}`)
      return
    }
    if (line.trim()) {
      // 직전 항목과 같으면 중복 저장하지 않는다(히스토리 재호출 대응).
      if (state.history[state.history.length - 1] !== line) {
        state.history.push(line)
        if (state.history.length > 200) state.history.shift()
      }
    }
    schedule()
    const hasImages = (state.session?.attachments().length ?? 0) > 0
    if ((!line.trim() && !hasImages) || !state.session) return
    state.home = false
    state.recentSel = -1
    state.slash = null
    // 목록만 보여 주는 슬래시 명령은 TUI 대화상자로 연다.
    const command = line.trim()
    if (command === "/login") {
      startLogin()
      return
    }
    if (command === "/logs") {
      if (state.notices.length === 0) {
        notice(L("시스템 로그가 없다.", "No system log entries."))
        return
      }
      state.viewer = {
        title: L(`시스템 로그 (${state.notices.length})`, `System log (${state.notices.length})`),
        lines: state.notices.map(
          (entry, index) => `${String(index + 1).padStart(3)} ${entry.tone === "error" ? "!" : "·"} ${entry.text}`,
        ),
        scroll: 0,
        diff: false,
      }
      schedule()
      return
    }
    if (command === "/agents") {
      void showChoices("agents", L("에이전트", "Agent"), (value) => void state.session?.handleLine(`/agents ${value}`))
      return
    }
    if (command === "/model") {
      void showChoices("models", L("모델", "Model"), (value) => void state.session?.handleLine(`/model ${value}`))
      return
    }
    if (command === "/variant") {
      void showChoices("variants", L("추론 수준", "Reasoning level"), (value) =>
        void state.session?.handleLine(`/variant ${value}`),
      )
      return
    }
    if (command === "/skills") {
      void showChoices("skills", L("스킬", "Skills"), (value) => setInput(`/${value} `, value.length + 2))
      return
    }
    if (command === "/mcp") {
      void showChoices("mcp", L("MCP 서버", "MCP servers"), (value) => void state.session?.handleLine(`/mcp reconnect ${value}`))
      return
    }
    if (command === "/providers") {
      void showChoices("providers", L("공급자", "Providers"), (value) => {
        if (value === "litellm-head") {
          startLogin()
          return
        }
        addLog(`공급자 ${value}: 이 세션은 croak-gate 공급자로만 모델을 호출한다.`)
      })
      return
    }
    if (command === "/projects") {
      void showChoices("projects", L("프로젝트", "Projects"), (value) => {
        if (!state.session?.switchProject) {
          addLog("이 실행 모드에서는 프로젝트를 바로 전환할 수 없다.")
          return
        }
        void state.session.switchProject(value)
      })
      return
    }
    if (command === "/language" || command.startsWith("/language ")) {
      const value = command.slice("/language".length).trim().toLowerCase()
      if (value === "en" || value === "english") state.language = "en"
      else if (value === "ko" || value === "korean" || value === "kr") state.language = "ko"
      else state.language = state.language === "en" ? "ko" : "en"
      notice(state.language === "en" ? "Language: English" : "언어: 한국어")
      schedule()
      return
    }
    if (command === "/thinking") {
      toggleWork()
      return
    }
    if (command === "/auto" || command.startsWith("/auto ")) {
      const value = command.slice("/auto".length).trim().toLowerCase()
      if (value === "on" || value === "켜기") setAutoApprove(true)
      else if (value === "off" || value === "끄기") setAutoApprove(false)
      else toggleAutoApprove()
      return
    }
    if (command === "/permissions") {
      void showChoices("permissions", L("승인 규칙", "Approval rules"), (value) => {
        if (value === "add-deny") {
          const text = "/permissions deny "
          setInput(text, text.length)
          return
        }
        if (value.startsWith("remove:")) {
          void state.session?.handleLine(`/permissions remove ${value.slice("remove:".length)}`)
        }
      })
      return
    }
    if (command === "/revert") {
      const turns = state.session?.turns?.() ?? []
      if (turns.length === 0) {
        addLog("되돌릴 사용자 메시지가 없다.")
        return
      }
      openDialog(
        L("메시지 되돌리기", "Revert messages"),
        turns
          .slice()
          .reverse()
          .map((turn) => {
            const first = turn.text.split("\n")[0] ?? ""
            const preview = first.length > 80 ? first.slice(0, 79) + "…" : first
            return {
              label: `턴 ${turn.turn}: ${preview || "(빈 메시지)"}`,
              value: String(turn.turn),
              description: `턴 ${turn.turn} 이후의 대화와 파일 변경을 되돌린다`,
            }
          }),
        (item) => {
          const turn = Number(item.value)
          if (state.session?.revertTo?.(turn)) addLog(`턴 ${turn} 이후를 되돌렸다. /redo 로 복구할 수 있다.`)
          else addLog("선택한 턴 이후에 되돌릴 내용이 없다.")
        },
        "선택한 턴까지만 남기고 이후 대화·파일 변경을 되돌린다.",
      )
      return
    }
    if (command === "/sessions") {
      void showChoices("sessions", L("세션", "Sessions"), (value) => {
        const text = state.session?.historyView(value)
        if (!text) {
          addLog(`세션을 찾을 수 없다: ${value}`)
          return
        }
        state.viewer = { title: `세션 ${value}`, lines: text.split("\n"), scroll: 0, diff: false }
        schedule()
      })
      return
    }
    if (command === "/tasks") {
      void showChoices("tasks", L("태스크", "Tasks"), (value) => {
        const text = state.session?.taskView(value)
        if (!text) {
          addLog(`태스크를 찾을 수 없다: ${value}`)
          return
        }
        state.viewer = { title: `태스크 ${value}`, lines: text.split("\n"), scroll: 0, diff: false }
        schedule()
      })
      return
    }
    if (command === "/croak view") {
      const text = state.session.croakView?.()
      if (!text) {
        addLog("croak 기록이 없다.")
        return
      }
      state.viewer = { title: "croak", lines: text.split("\n"), scroll: 0, diff: false }
      schedule()
      return
    }
    if (command === "/status") {
      openStatusDialog()
      return
    }
    if (command === "/theme") {
      openThemeDialog()
      return
    }
    if (command === "/palette") {
      openPalette()
      return
    }
    const copy = /^\/copy(?:\s+(.*))?$/.exec(command)
    if (copy) {
      const target = copy[1]?.trim() ?? ""
      if (target && target !== "last" && target !== "all") {
        addLog("사용법: /copy [last|all] (기본 all)")
        return
      }
      if (target === "last") copyLastAssistant()
      else copySessionTranscript()
      return
    }
    // TUI 플러그인 슬래시 명령은 세션 명령보다 먼저 처리한다. 다만 세션이 직접
    // 처리하는 이름(/login, /whoami 등)은 플러그인이 가로채지 않는다. 플러그인의
    // JSX 다이얼로그를 줄 기반 TUI에서 그릴 수 없어 세션 구현이 더 완전하다.
    const plugin = tuiCommandMatch(plugins?.commands ?? [], command)
    if (plugin && !SESSION_SLASH_COMMANDS.has(plugin.command.slashName ?? "")) {
      Promise.resolve()
        .then(() => plugin.command.run(plugin.args))
        .catch((error: unknown) => {
          const name = plugin.command.slashName ?? plugin.command.name ?? "command"
          addLog(`(플러그인 오류) /${name}: ${error instanceof Error ? error.message : String(error)}`)
        })
      return
    }
    const prompt = expandMentions(line)
    // 제출한 프롬프트를 로그에 남겨 입력줄이 비워진 뒤에도 확인할 수 있게 한다.
    // 첨부로 확장한 파일 본문은 로그에 남기지 않고 사용자가 입력한 원문만 남긴다.
    if (!command.startsWith("/")) {
      if (line.trim()) {
        for (const entry of line.split("\n")) addLog(`(사용자) ${entry}`)
      } else {
        addLog("(사용자) [이미지]")
      }
    }
    void state.session.handleLine(prompt)
  }

  let mentionCache: { root: string; at: number; files: string[] } | null = null
  const mentionFiles = (): string[] => {
    const root = state.status.cwd || process.cwd()
    if (mentionCache?.root === root && Date.now() - mentionCache.at < 1_500) return mentionCache.files
    const files = options.listFiles ? options.listFiles() : findFiles(root, "**/*").files
    mentionCache = { root, at: Date.now(), files }
    return files
  }

  /** 커서 앞의 `@질의`를 찾아 파일 후보를 갱신한다. 공백이 끼면 닫는다. */
  const refreshMention = () => {
    const before = state.input.slice(0, state.cursor)
    const at = before.lastIndexOf("@")
    if (at < 0) {
      state.mention = null
      return
    }
    if (at > 0 && !/\s/.test(before[at - 1] as string)) {
      state.mention = null
      return
    }
    const query = before.slice(at + 1)
    if (/\s/.test(query)) {
      state.mention = null
      return
    }
    const lower = query.toLowerCase()
    const items = mentionFiles()
      .map((file) => {
        const base = file.split("/").at(-1)?.toLowerCase() ?? file.toLowerCase()
        const score = !lower ? 0 : base.startsWith(lower) ? 0 : base.includes(lower) ? 1 : file.toLowerCase().includes(lower) ? 2 : -1
        return { file, score }
      })
      .filter((entry) => entry.score >= 0)
      .sort((a, b) => a.score - b.score || a.file.length - b.file.length || a.file.localeCompare(b.file))
      .slice(0, 6)
      .map((entry) => entry.file)
    state.mention = items.length > 0 ? { start: at, query, selected: 0, items } : null
  }

  /** 입력줄이 `/명령` 한 토큰일 때 인라인 메뉴 후보를 갱신한다. */
  const refreshSlash = () => {
    const before = state.input.slice(0, state.cursor)
    if (!before.startsWith("/") || /\s/.test(before)) {
      state.slash = null
      return
    }
    const query = before.slice(1).toLowerCase()
    // 접두사만 맞춘다. 부분 문자열까지 맞추면 `/ls` 같은 실제 명령이
    // `/skills` 로 바뀌어 Enter 가 가로채는 사고가 난다.
    const items = paletteItems().filter((item) => item.name.startsWith(query)).slice(0, 6)
    state.slash = items.length > 0 ? { query, selected: 0, items } : null
  }

  const acceptSlash = (run: boolean): boolean => {
    const slash = state.slash
    if (!slash || slash.items.length === 0) return false
    const item = slash.items[clamp(slash.selected, 0, slash.items.length - 1)] as { name: string }
    setInput(run ? `/${item.name}` : `/${item.name} `, item.name.length + (run ? 1 : 2))
    state.slash = null
    if (run) submit()
    return true
  }

  const handleSlashKey = (key: string): boolean => {
    const slash = state.slash
    if (!slash) return false
    if (key === "\x1b[A" || key === "\x10") {
      slash.selected = (slash.selected - 1 + slash.items.length) % slash.items.length
      schedule()
      return true
    }
    if (key === "\x1b[B" || key === "\x0e") {
      slash.selected = (slash.selected + 1) % slash.items.length
      schedule()
      return true
    }
    if (key === "\r" || key === "\n") return acceptSlash(true)
    if (key === "\x1b") {
      state.slash = null
      schedule()
      return true
    }
    return false
  }

  const setInput = (value: string, cursor: number) => {
    state.input = value
    // 첫 글자를 칠 때 홈(개구리 런치패드)을 지우지 않는다. 제출해야 대화가 시작된다.
    // 입력이 생기면 런치패드의 최근 세션 선택과 잠깐 떠 있던 시스템 안내를 해제한다.
    if (value.length > 0) {
      state.recentSel = -1
      state.selection = null
      if (state.notice) {
        state.notice = null
        if (noticeTimer) {
          clearTimeout(noticeTimer)
          noticeTimer = null
        }
      }
    }
    state.cursor = clamp(cursor, 0, value.length)
    refreshMention()
    refreshSlash()
  }

  const acceptMention = (): boolean => {
    const mention = state.mention
    if (!mention || mention.items.length === 0) return false
    const path = mention.items[clamp(mention.selected, 0, mention.items.length - 1)] as string
    let end = state.cursor
    while (end < state.input.length && !/\s/.test(state.input[end] as string)) end++
    const replacement = `@${path} `
    const value = state.input.slice(0, mention.start) + replacement + state.input.slice(end)
    setInput(value, mention.start + replacement.length)
    return true
  }

  const handleMentionKey = (key: string): boolean => {
    const mention = state.mention
    if (!mention) return false
    if (key === "\x1b[A" || key === "\x10") {
      mention.selected = (mention.selected - 1 + mention.items.length) % mention.items.length
      schedule()
      return true
    }
    if (key === "\x1b[B" || key === "\x0e") {
      mention.selected = (mention.selected + 1) % mention.items.length
      schedule()
      return true
    }
    if (key === "\r" || key === "\n") return acceptMention()
    if (key === "\x1b") {
      state.mention = null
      schedule()
      return true
    }
    return false
  }

  /**
   * 입력줄에 열린 자동완성 제안을 수락한다. 슬래시 명령은 실행하지 않고
   * 입력만 채워, Enter 로 실행하는 흐름을 유지한다. 제안이 없으면 false.
   */
  const acceptCompletion = (): boolean => {
    if (acceptSlash(false)) return true
    if (acceptMention()) return true
    return false
  }

  const insert = (text: string) => {
    const before = state.input.slice(0, state.cursor)
    const after = state.input.slice(state.cursor)
    setInput(before + text + after, state.cursor + text.length)
  }

  const backspace = () => {
    if (state.cursor === 0) return
    setInput(state.input.slice(0, state.cursor - 1) + state.input.slice(state.cursor), state.cursor - 1)
  }

  const deleteForward = () => {
    if (state.cursor >= state.input.length) return
    setInput(state.input.slice(0, state.cursor) + state.input.slice(state.cursor + 1), state.cursor)
  }

  const moveLaunchpadRecent = (delta: 1 | -1): boolean => {
    const count = launchpadRecent().length
    if (!(state.home && state.input === "" && isSpacious() && count > 0)) return false
    // 선택이 없으면 ↓는 첫 항목, ↑는 마지막 항목에서 시작한다.
    if (state.recentSel < 0) state.recentSel = delta > 0 ? 0 : count - 1
    else state.recentSel = clamp(state.recentSel + delta, 0, count - 1)
    schedule()
    return true
  }

  const historyPrev = () => {
    if (moveLaunchpadRecent(-1)) return
    if (state.history.length === 0) return
    if (state.historyIdx === -1) state.historyIdx = state.history.length
    state.historyIdx = Math.max(0, state.historyIdx - 1)
    const value = state.history[state.historyIdx] ?? ""
    setInput(value, value.length)
  }

  const historyNext = () => {
    if (moveLaunchpadRecent(1)) return
    if (state.historyIdx === -1) return
    state.historyIdx = Math.min(state.history.length, state.historyIdx + 1)
    const value = state.historyIdx >= state.history.length ? "" : (state.history[state.historyIdx] ?? "")
    setInput(value, value.length)
  }

  const persistStash = () => saveStash(stashFile, state.stash)

  const attachClipboard = () => {
    if (!state.session) return
    try {
      const image = readClipboard()
      if (!image) {
        addLog(L("클립보드에 이미지가 없다.", "No image in the clipboard."))
        return
      }
      state.session.attach([image])
      const total = state.session.attachments().length
      addLog(L(`[이미지 첨부] ${describeImage(image)}${total > 0 ? ` · 대기 ${total}` : ""}`, `[image attached] ${describeImage(image)}${total > 0 ? ` · ${total} pending` : ""}`))
    } catch (error) {
      addLog(L(`이미지 첨부 실패: ${(error as Error).message}`, `Image attach failed: ${(error as Error).message}`))
    }
  }

  const stashPrompt = () => {
    if (!state.input.trim()) return
    state.stash.push(state.input)
    if (state.stash.length > MAX_STASH) state.stash.splice(0, state.stash.length - MAX_STASH)
    persistStash()
    setInput("", 0)
    state.historyIdx = -1
  }

  const popStash = () => {
    const value = state.stash.pop()
    if (value === undefined) return
    persistStash()
    setInput(value, value.length)
    state.historyIdx = -1
  }

  const listStash = () => {
    if (state.stash.length === 0) return
    const lines: string[] = []
    state.stash.forEach((entry, index) => {
      const parts = entry.split("\n")
      lines.push(`[${index + 1}] ${parts[0]}`)
      for (const part of parts.slice(1)) lines.push(`    ${part}`)
    })
    state.viewer = { title: `Stash (${state.stash.length})`, lines, scroll: 0, diff: false }
  }

  /** 진행 중 요청을 중단한다. 원격 어댑터처럼 abort 가 없는 세션은 건드리지 않는다. */
  const abortRequest = (): boolean => {
    const session = state.session
    if (!session || typeof session.abort !== "function") return false
    return session.abort()
  }

  const runEditAction = (action: KeybindAction): void => {
    switch (action) {
      case "app_exit":
        void state.session?.interrupt()
        close()
        return
      case "input_submit":
        // IME 조합 글자가 반영된 뒤 제출되도록 한 틱 미룬다.
        deferSubmit()
        return
      case "session_abort":
        if (abortRequest()) addLog("(중단) 진행 중인 요청을 취소했다.")
        return
      case "input_backspace":
        backspace()
        return
      case "input_delete":
        deleteForward()
        return
      case "input_delete_or_exit":
        if (state.input.length === 0) {
          void state.session?.interrupt()
          close()
        } else {
          deleteForward()
        }
        return
      case "input_move_left":
        setInput(state.input, state.cursor - 1)
        return
      case "input_move_right":
        setInput(state.input, state.cursor + 1)
        return
      case "input_home":
        setInput(state.input, 0)
        return
      case "input_end":
        if (state.input.length === 0 && state.logScroll > 0) {
          state.logScroll = 0
          state.selection = null
          schedule({ logOnly: true })
          return
        }
        setInput(state.input, state.input.length)
        return
      case "input_clear_after":
        setInput(state.input.slice(0, state.cursor), state.cursor)
        return
      case "input_clear_before":
        setInput(state.input.slice(state.cursor), 0)
        return
      case "history_prev":
        historyPrev()
        return
      case "history_next":
        historyNext()
        return
      case "messages_page_up":
        state.logScroll += Math.max(1, state.height - 3)
        state.selection = null
        schedule({ logOnly: true })
        return
      case "messages_page_down":
        state.logScroll = Math.max(0, state.logScroll - Math.max(1, state.height - 3))
        state.selection = null
        schedule({ logOnly: true })
        return
      case "completion_accept":
        acceptCompletion()
        return
      case "permission_mode_toggle":
        toggleAutoApprove()
        return
      case "agent_cycle":
        state.session?.cycleAgent()
        return
      case "session_share":
        void state.session?.handleLine("/share")
        return
      case "session_unshare":
        void state.session?.handleLine("/unshare")
        return
      case "messages_copy":
        copyLastAssistant()
        return
      case "session_copy":
        copySessionTranscript()
        return
      case "display_thinking":
        toggleWork()
        return
      case "sidebar_toggle":
        state.sidebar = !state.sidebar
        state.sidebarScroll = 0
        schedule()
        return
      case "which_key_toggle":
        state.whichKey = state.whichKey ? null : { scroll: 0 }
        schedule()
        return
      case "image_paste":
        attachClipboard()
        return
      case "palette_open":
        openPalette()
        return
      case "stash_save":
        stashPrompt()
        return
      case "stash_pop":
        popStash()
        return
      case "stash_list":
        listStash()
        return
      case "input_editor":
        void openExternalEditor()
        return
      default:
        return
    }
  }

  // 입력 편집용 키 처리. 설정에 없는 키는 일반 문자로 취급한다.
  const handleEditKey = (sequence: string): boolean => {
    const action = matchAction(keyFromSequence(sequence), keybinds, EDITOR_ACTIONS)
    if (!action) return false
    if (action === "agent_cycle" && !agentCycle) return false
    runEditAction(action)
    return true
  }

  // 부분 이스케이프 시퀀스 버퍼. ESC 한 번은 잠깐 기다렸다가 확정한다.
  let pending = ""
  let pendingFlush: ReturnType<typeof setTimeout> | null = null
  const queuePendingFlush = () => {
    if (pendingFlush) clearTimeout(pendingFlush)
    pendingFlush = setTimeout(() => {
      pendingFlush = null
      if (!pending) return
      onData(Buffer.alloc(0), true)
    }, 25)
    if (pendingFlush.unref) pendingFlush.unref()
  }
  const ESC_RE = /\x1b(?:\[[0-9;]*[A-Za-z~]|O[A-Za-z])/

  // 클릭과 드래그를 구분한다. 누르는 순간에는 아무것도 바꾸지 않고, 움직이면
  // 선택을 시작하며, 움직이지 않은 클릭은 작업 요약 토글/선택 해제만 한다.
  let mouseDown: { point: Point; dragged: boolean; workId?: number } | null = null

  const handleMouse = (sequence: string): boolean => {
    const match = MOUSE_RE.exec(sequence)
    if (!match) return false
    if (!state.mouse) return true
    const code = Number(match[1])
    const x = Number(match[2]) - 1
    const y = Number(match[3]) - 1
    const released = match[4] === "m"
    const point = (): Point => ({
      row: clamp(y, 0, state.height - 1),
      col: clamp(x, 0, state.width - 1),
    })

    if ((code & 64) !== 0) {
      const button = code & 3
      if (button !== 0 && button !== 1) return true
      state.selection = null
      const amount = 3
      if (state.whichKey) {
        state.whichKey.scroll += button === 0 ? -amount : amount
      } else if (state.dialog) {
        state.dialog.selected = clamp(
          state.dialog.selected + (button === 0 ? -amount : amount),
          0,
          Math.max(0, state.dialog.items.length - 1),
        )
      } else if (state.viewer) {
        state.viewer.scroll += button === 0 ? -amount : amount
      } else if (state.sidebar && x + 1 <= sidebarColumns(state.width, isSpacious())) {
        state.sidebarScroll = Math.max(0, state.sidebarScroll + (button === 0 ? -amount : amount))
      } else {
        state.logScroll = Math.max(0, state.logScroll + (button === 0 ? amount : -amount))
        schedule({ logOnly: true })
        return true
      }
      schedule()
      return true
    }

    if (released) {
      const down = mouseDown
      mouseDown = null
      if (!down) return true
      if (!down.dragged) {
        const hadSelection = state.selection !== null
        state.selection = null
        if (down.workId !== undefined) toggleWorkById(down.workId)
        else if (hadSelection) schedule()
        return true
      }
      const selection = state.selection
      if (!selection) return true
      selection.end = point()
      const text = selectionText(selection, state.screenLines)
      if (!text) {
        state.selection = null
        return true
      }
      try {
        if (writeClipboard(text) === false) throw new Error("clipboard_failed")
        // 선택 영역은 남겨 복사 범위를 보여 주고, 힌트 줄에 짧게 완료를 알린다.
        showToast(L(`복사 완료: ${text.length}자`, `Copied ${text.length} chars`))
        return true
      } catch {
        state.selection = null
        notice(L("클립보드에 복사하지 못했다.", "Could not copy to the clipboard."), "error")
        schedule()
        return true
      }
    }

    // 왼쪽 버튼만 텍스트 선택에 쓴다. 가운데/오른쪽 버튼은 무시한다.
    if ((code & 3) !== 0) return true
    if ((code & 32) !== 0) {
      if (!mouseDown) return true
      mouseDown.dragged = true
      if (!state.selection) state.selection = { start: mouseDown.point, end: mouseDown.point }
      state.selection.end = point()
      schedule({ logOnly: true })
      return true
    }
    // 누르기만 하고 움직이지 않으면 release 에서 작업 요약 토글로 처리한다.
    mouseDown = { point: point(), dragged: false, workId: state.rowWork[y] }
    return true
  }

  const handleViewerKey = (sequence: string) => {
    const v = state.viewer
    if (!v) return
    const action = matchAction(keyFromSequence(sequence), keybinds, VIEWER_ACTIONS)
    switch (action) {
      case "viewer_close":
        state.viewer = null
        return
      case "viewer_scroll_down":
        v.scroll += 1
        return
      case "viewer_scroll_up":
        v.scroll -= 1
        return
      case "viewer_page_down":
        v.scroll += state.height - 3
        return
      case "viewer_page_up":
        v.scroll -= state.height - 3
        return
      default:
        return
    }
  }

  const handleDialogKey = (sequence: string) => {
    const dialog = state.dialog
    if (!dialog) return
    // 승인 대화상자가 떠 있어도 Shift+Tab으로 자동 승인을 켜 대기 요청을 모두 허용할 수 있다.
    if (matchAction(keyFromSequence(sequence), keybinds, AUTO_APPROVE_ACTIONS) === "permission_mode_toggle") {
      toggleAutoApprove()
      return
    }
    const quick = dialog.quick?.[sequence]
    if (quick !== undefined) {
      dialog.selected = quick
      chooseDialog()
      return
    }
    const action = matchAction(keyFromSequence(sequence), keybinds, DIALOG_ACTIONS)
    const last = Math.max(0, dialog.items.length - 1)
    switch (action) {
      case "dialog_close":
        state.dialog = null
        dialog.onCancel?.()
        return
      case "dialog_select":
        chooseDialog()
        return
      case "dialog_down":
        dialog.selected = Math.min(last, dialog.selected + 1)
        return
      case "dialog_up":
        dialog.selected = Math.max(0, dialog.selected - 1)
        return
      case "dialog_page_down":
        dialog.selected = Math.min(last, dialog.selected + state.height - 3)
        return
      case "dialog_page_up":
        dialog.selected = Math.max(0, dialog.selected - (state.height - 3))
        return
      default:
        return
    }
  }

  const handleDialogText = (text: string) => {
    while (text.length > 0) {
      const mouse = MOUSE_RE.exec(text)
      if (mouse && mouse.index === 0) {
        handleMouse(mouse[0])
        text = text.slice(mouse[0].length)
        continue
      }
      if (text === "\x1b") {
        handleDialogKey(text)
        text = ""
        continue
      }
      if (text[0] === "\x1b" && incompleteEscape(text)) {
        pending = text
        break
      }
      const m = ESC_RE.exec(text)
      if (m && m.index === 0) {
        handleDialogKey(m[0])
        text = text.slice(m[0].length)
        continue
      }
      if (text[0] === "\x1b") {
        if (text[1] !== "[" && text[1] !== "O") {
          handleDialogKey(text.slice(0, 2))
          text = text.slice(2)
          continue
        }
        handleDialogKey("\x1b")
        text = text.slice(1)
        continue
      }
      const ch = text[0] as string
      text = text.slice(1)
      handleDialogKey(ch)
    }
    schedule()
  }

  const handleViewerText = (text: string, final = false) => {
    while (text.length > 0) {
      const mouse = MOUSE_RE.exec(text)
      if (mouse && mouse.index === 0) {
        handleMouse(mouse[0])
        text = text.slice(mouse[0].length)
        continue
      }
      // 뷰어에서 Esc 하나만 누르면 타임아웃 뒤 final 로 들어온다. 이때
      // 다시 pending 에 넣으면 영원히 닫히지 않으므로 바로 닫는다.
      if (text === "\x1b" && final) {
        handleViewerKey("\x1b")
        text = ""
        break
      }
      if (text[0] === "\x1b" && incompleteEscape(text)) {
        pending = text
        queuePendingFlush()
        break
      }
      const m = ESC_RE.exec(text)
      if (m && m.index === 0) {
        handleViewerKey(m[0])
        text = text.slice(m[0].length)
        continue
      }
      if (text[0] === "\x1b") {
        if (text.length === 1) {
          pending = text
          queuePendingFlush()
          break
        }
        if (text[1] !== "[" && text[1] !== "O") {
          handleViewerKey(text.slice(0, 2))
          text = text.slice(2)
          continue
        }
        handleViewerKey("\x1b")
        text = text.slice(1)
        continue
      }
      const ch = text[0] as string
      text = text.slice(1)
      handleViewerKey(ch)
    }
    schedule()
  }

  const handleWhichKeyKey = (sequence: string) => {
    if (!state.whichKey) return
    if (sequence === "?") {
      state.whichKey = null
      return
    }
    const action = matchAction(keyFromSequence(sequence), keybinds, WHICH_KEY_ACTIONS)
    switch (action) {
      case "which_key_toggle":
      case "which_key_close":
        state.whichKey = null
        return
      case "which_key_scroll_down":
        state.whichKey.scroll += 1
        return
      case "which_key_scroll_up":
        state.whichKey.scroll -= 1
        return
      case "which_key_page_down":
        state.whichKey.scroll += state.height - 3
        return
      case "which_key_page_up":
        state.whichKey.scroll -= state.height - 3
        return
      default:
        return
    }
  }

  const handleWhichKeyText = (text: string) => {
    while (text.length > 0) {
      const mouse = MOUSE_RE.exec(text)
      if (mouse && mouse.index === 0) {
        handleMouse(mouse[0])
        text = text.slice(mouse[0].length)
        continue
      }
      // 패널에서는 ESC 한 번으로 닫는다.
      if (text === "\x1b") {
        handleWhichKeyKey(text)
        text = ""
        continue
      }
      if (text[0] === "\x1b" && incompleteEscape(text)) {
        pending = text
        break
      }
      const m = ESC_RE.exec(text)
      if (m && m.index === 0) {
        handleWhichKeyKey(m[0])
        text = text.slice(m[0].length)
        continue
      }
      if (text[0] === "\x1b") {
        if (text[1] !== "[" && text[1] !== "O") {
          handleWhichKeyKey(text.slice(0, 2))
          text = text.slice(2)
          continue
        }
        handleWhichKeyKey("\x1b")
        text = text.slice(1)
        continue
      }
      const ch = text[0] as string
      text = text.slice(1)
      handleWhichKeyKey(ch)
    }
    schedule()
  }

  const onData = (chunk: Buffer, final = false) => {
    if (state.closed) return
    if (pendingFlush) {
      clearTimeout(pendingFlush)
      pendingFlush = null
    }
    // 이 입력으로 입력 줄/스크롤만 바뀌었는지 판단할 기준값을 잡아 둔다.
    const signatureBefore = layoutSignature()
    const scrollBefore = state.logScroll
    let text = pending + chunk.toString("utf8")
    pending = ""
    if (state.dialog) {
      handleDialogText(text)
      return
    }
    if (state.whichKey) {
      handleWhichKeyText(text)
      return
    }
    if (state.viewer) {
      handleViewerText(text, final)
      return
    }

    while (text.length > 0) {
      const mouse = MOUSE_RE.exec(text)
      if (mouse && mouse.index === 0) {
        handleMouse(mouse[0])
        text = text.slice(mouse[0].length)
        continue
      }
      if (text === "\x1b" && state.mention) {
        state.mention = null
        schedule()
        break
      }
      if (text === "\x1b" && final) {
        if (state.home && state.recentSel >= 0) {
          state.recentSel = -1
          schedule()
          text = ""
          break
        }
        if (state.loginCode) {
          state.loginCode = false
          addLog("로그인 코드 입력을 취소했다.")
          schedule()
          text = ""
          break
        }
        if (state.slash) {
          state.slash = null
          schedule()
          break
        }
        const action = matchAction(keyFromSequence("\x1b"), keybinds, EDITOR_ACTIONS)
        if (action === "session_abort" && abortRequest()) {
          addLog("(중단) 진행 중인 요청을 취소했다.")
        }
        text = ""
        break
      }
      if (text[0] === "\x1b" && incompleteEscape(text)) {
        // 타임아웃으로 확정된 불완전 시퀀스는 버린다. 다시 예약하면 25ms마다
        // 같은 시퀀스를 재처리하는 루프가 된다.
        if (final) {
          text = ""
          break
        }
        pending = text
        queuePendingFlush()
        break
      }
      const m = ESC_RE.exec(text)
      if (m && m.index === 0) {
        if (!handleSlashKey(m[0]) && !handleMentionKey(m[0])) handleEditKey(m[0])
        text = text.slice(m[0].length)
        continue
      }
      // 시작이 ESC인데 아직 완성되지 않은 시퀀스일 수 있다.
      if (text[0] === "\x1b") {
        if (text.length === 1) {
          pending = text // 다음 청크를 기다린다
          queuePendingFlush()
          break
        }
        // ESC + 일반 문자는 Alt 조합으로 처리한다.
        if (text[1] !== "[" && text[1] !== "O") {
          handleEditKey(text.slice(0, 2))
          text = text.slice(2)
          continue
        }
        // 알 수 없는 이스케이프는 ESC 키로 간주하고 버린다.
        handleEditKey("\x1b")
        text = text.slice(1)
        continue
      }
      const ch = text[0] as string
      text = text.slice(1)
      if (handleSlashKey(ch)) continue
      if (handleMentionKey(ch)) continue
      if (handleEditKey(ch)) continue
      if (ch === "?" && state.input.length === 0 && !state.mention && !state.slash) {
        state.whichKey = { scroll: 0 }
        schedule()
        continue
      }
      if (ch >= " " || ch === "\t") insert(ch)
    }
    // 입력 텍스트·커서만 바뀌고 레이아웃 지문이 그대로면 입력 줄만 다시 그린다.
    // 한글 IME 조합 글자가 전체 화면 재그리기 사이에 윗줄(상태줄)에 잠깐 비치는
    // 현상을 막는다. 메뉴가 닫히거나 로그·홈이 바뀌면 full-frame 으로 그린다.
    // 홈이 떠 있는 동안 첫 글자를 쳐도 입력 줄만 다시 그린다.
    // 스크롤만 바뀌었으면 대화 본문만 다시 그린다.
    if (state.logScroll !== scrollBefore) {
      const current = state.logScroll
      state.logScroll = scrollBefore
      const scrollOnly = layoutSignature() === signatureBefore
      state.logScroll = current
      if (scrollOnly) {
        schedule({ logOnly: true })
        return
      }
    }
    const inputOnly = layoutSignature() === signatureBefore
    schedule(inputOnly ? { inputOnly: true } : {})
  }

  const onResize = () => {
    state.width = stdout.columns || 80
    state.height = stdout.rows || 24
    schedule()
  }

  let refresh: ReturnType<typeof setInterval> | null = null
  let spinner: ReturnType<typeof setInterval> | null = null
  const close = () => {
    if (state.closed) return
    state.closed = true
    void plugins?.dispose?.()
    cancelApprovals()
    if (frame) clearTimeout(frame)
    if (pendingFlush) clearTimeout(pendingFlush)
    if (refresh) clearInterval(refresh)
    if (spinner) clearInterval(spinner)
    if (noticeTimer) clearTimeout(noticeTimer)
    if (toastTimer) clearTimeout(toastTimer)
    stdin.off("data", onData)
    stdout.off("resize", onResize)
    if (stdin.isTTY) stdin.setRawMode(false)
    stdin.pause()
    write(`${state.mouse ? MOUSE_OFF : ""}${CURSOR_DEFAULT}${CURSOR_SHOW}${ALT_OFF}`)
  }

  /** 대화가 아닌 운영/시스템 안내인지 판별해 로그 대신 안내 영역으로 보낸다. */
  const routeSystemNotice = (text: string): boolean => {
    if (text.startsWith("(플러그인 오류)")) {
      notice(text, "error")
      return true
    }
    if (text.startsWith("(플러그인") || text.startsWith("플러그인 건너뜀")) {
      notice(text)
      return true
    }
    // 세션 시작·이어가기 안내는 `/logs`에만 남기고 대화 로그는 건드리지 않는다.
    if (text.startsWith("세션 시작:") || text.startsWith("이전 대화 ")) {
      notice(text, "info", { toast: false })
      return true
    }
    if (
      text.startsWith("브라우저에서 로그인") ||
      text.startsWith("로그인 주소:") ||
      text.startsWith("화면에 나온 확인 코드") ||
      text.startsWith("로그인한 뒤 화면에 나온")
    ) {
      notice(text)
      return true
    }
    if (text.startsWith("확인 코드를 제출했다.") || /님, 로그인했다\.$/.test(text)) {
      notice(text)
      return true
    }
    return false
  }

  return {
    writeLine(line: string) {
      for (const entry of line.split("\n")) {
        // 로그인 주소를 받지 못한 오류 등으로 코드 입력 모드가 남지 않게 한다.
        if (state.loginCode && /^오류:/.test(entry)) state.loginCode = false
        if (routeSystemNotice(entry)) continue
        addLog(entry)
      }
    },
    notice(line: string, tone: "info" | "error" = "info") {
      notice(line, tone)
    },
    writeDiff(text: string) {
      for (const line of text.split("\n")) addLog(line, true)
    },
    setStatus(patch: Partial<Status>) {
      const wasBusy = state.status.activity === "busy"
      if (wasBusy && patch.activity === "idle" && state.busyStartedAt) {
        state.lastTurnMs = Date.now() - state.busyStartedAt
      }
      Object.assign(state.status, patch)
      if (patch.activity === "busy" && !wasBusy) {
        state.busyStartedAt = Date.now()
        state.home = false
        state.recentSel = -1
      } else if (patch.activity === "idle") {
        state.busyStartedAt = 0
        state.status.phase = undefined
      }
      // 상태줄에 나타나는 필드가 바뀌면 상태줄만, 사이드바 내용이 바뀌면 전체를 다시 그린다.
      const footerKeys = new Set(["name", "activity", "phase", "peers", "inbound", "todos", "cwd", "model"])
      const keys = Object.keys(patch)
      schedule({ statusOnly: keys.length > 0 && keys.every((key) => footerKeys.has(key)) })
    },
    setStatusProvider(fn: () => Partial<Status>) {
      state.statusProvider = fn
    },
    openViewer(title: string, text: string) {
      state.viewer = { title, lines: text.split("\n"), scroll: 0, diff: title.startsWith("diff") }
      schedule()
    },
    approve,
    start(session: Session) {
      state.session = session
      // 이어가는 세션과 원격 어댑터(choices 없음)에는 시작 안내를 띄우지 않는다.
      if ((session.tuiState?.().messages.length ?? 0) > 0) state.home = false
      if (typeof session.choices !== "function") state.home = false
      if (!state.home) state.recentSel = -1
      // TUI 플러그인 api.state/api.client 가 현재 세션을 읽도록 연결한다.
      options.plugins?.bindState({
        sessionID: session.id,
        title: () => state.status.title ?? session.name,
        cwd: () => state.status.cwd,
        status: () => state.status.activity,
        messages: () => session.tuiState?.().messages ?? [],
        part: (messageID) => session.tuiState?.().parts?.[messageID] ?? [],
        todo: () => session.tuiState?.().todo ?? [],
        diff: () => session.tuiState?.().diff ?? [],
        permission: () =>
          approvalQueue.map((item, index) => ({
            id: `approval-${index}`,
            sessionID: session.id,
            permission: item.request.rule?.permission ?? item.request.tool,
            patterns: item.request.patterns ?? [],
            metadata: { title: item.request.title },
          })),
        question: () => session.tuiState?.().question ?? [],
        lsp: () => state.status.lsp ?? [],
        mcp: () => state.status.mcp ?? [],
        prompt: (text) => session.handleLine(text),
        abort: () => session.abort(),
      })
      cursorShown = false
      write(`${ALT_ON}${CURSOR_HIDE}${state.mouse ? MOUSE_ON : ""}`)
      if (stdin.isTTY) stdin.setRawMode(true)
      stdin.on("data", onData)
      stdout.on("resize", onResize)
      stdin.resume()
      // 피어 수 등 외부 상태를 주기적으로 새로고침한다(로그는 건드리지 않음).
      refresh = setInterval(() => {
        if (state.closed || !state.statusProvider) return
        const patch = state.statusProvider()
        // 실제로 바뀐 값이 없으면 다시 그리지 않는다. 한글 IME 조합 중에 주기적
        // 전체 재그리기가 끼어들어 조합 글자가 윗줄에 비치던 현상을 막는다.
        const keys = Object.keys(patch) as Array<keyof typeof patch>
        const changed = keys.some((key) => state.status[key] !== patch[key])
        if (!changed) return
        Object.assign(state.status, patch)
        // 외부 상태 갱신은 상태줄·입력 메타만 다시 그린다. 전체 재그리기는
        // 스크롤 중 화면이 흔들리는 원인이 되므로 여기서는 쓰지 않는다.
        schedule({ statusOnly: true })
      }, 2000)
      if (refresh.unref) refresh.unref()
      if (state.home && typeof session.choices === "function") {
        void session
          .choices("sessions")
          .then((choices) => {
            state.recent = choices.items.slice(0, 3)
            state.recentSel = -1
            schedule()
          })
          .catch(() => {
            // 최근 세션을 읽지 못해도 런치패드는 나머지 정보로 그린다.
          })
      }
      // busy 동안에만 상태줄 스피너를 다시 그린다. 유휴 시에는 타이머가 깨어나지 않는다.
      spinner = setInterval(() => {
        if (state.status.activity === "busy") schedule({ statusOnly: true })
      }, 120)
      if (spinner.unref) spinner.unref()
      draw()
    },
    close,
  }
}

function diffColor(line: string, color: boolean, theme: Theme): string | null {
  if (!color) return null
  if (line.startsWith("diff --git ")) return `${BOLD}${FG(theme.diffFile)}`
  if (line.startsWith("+++ ") || line.startsWith("--- ")) return FG(theme.diffMeta)
  if (line.startsWith("@@")) return FG(theme.diffHunk)
  if (line.startsWith("+")) return FG(theme.diffAdd)
  if (line.startsWith("-")) return FG(theme.diffDel)
  if (/^(index |new file mode |deleted file mode |similarity index |rename (from|to) )/.test(line)) {
    return FG(theme.diffMeta)
  }
  return null
}

function stripInlineMarkdown(text: string): string {
  return text
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1 ($2)")
}

/** 인라인 코드·굵게·링크를 색상으로 표시하고 마크다운 기호는 숨긴다. */
function inlineMarkdown(text: string, color: boolean, theme: Theme): string {
  if (!color) return stripInlineMarkdown(text)
  let out = text.replace(/`([^`]+)`/g, (_match, value: string) => `${FG(theme.diffHunk)}${value}${RESET}`)
  out = out.replace(/\*\*([^*]+)\*\*/g, (_match, value: string) => `${BOLD}${value}${RESET}`)
  out = out.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_match, label: string, url: string) => `${label} ${DIM}${url}${RESET}`)
  return out
}

const SYNTAX_KEYWORDS =
  "const|let|var|function|return|if|else|for|while|class|import|from|export|default|async|await|new|try|catch|finally|throw|switch|case|break|continue|typeof|instanceof|interface|type|enum|extends|implements|public|private|protected|static|readonly|def|lambda|yield|pass|raise|with|as|in|is|not|and|or|None|True|False|nil|func|package|struct|map|go|defer|chan|select|range|fn|mut|pub|use|mod|impl|trait|match|where|self|Self|void|int|string|bool|float|double|char|long|short|unsigned|true|false|null|undefined"

/** 코드 펜스 안의 주석·문자열·숫자·키워드에만 색을 입힌다. 평문 폭은 바꾸지 않는다. */
function highlightCode(text: string, lang: string, color: boolean, theme: Theme): string {
  if (!color) return text
  const hashComment = /^(?:py|python|sh|bash|zsh|shell|rb|ruby|ya?ml|toml|r|make|docker|conf)/.test(lang)
  const comment = hashComment ? "#[^\\n]*" : "//[^\\n]*|#[^\\n]*|--[^\\n]*|/\\*[\\s\\S]*?\\*/"
  const pattern = new RegExp(
    `(${comment})|("(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|\`(?:\\\\.|[^\`\\\\])*\`)|(\\b\\d+(?:\\.\\d+)?\\b)|(\\b(?:${SYNTAX_KEYWORDS})\\b)`,
    "g",
  )
  return text.replace(
    pattern,
    (match: string, commentText?: string, stringText?: string, numberText?: string) => {
      if (commentText) return `${DIM}${FG(theme.diffMeta)}${commentText}${RESET}`
      if (stringText) return `${FG(theme.diffAdd)}${stringText}${RESET}`
      if (numberText) return `${FG(theme.busy)}${numberText}${RESET}`
      return `${FG(theme.title)}${match}${RESET}`
    },
  )
}

function tableCells(line: string): string[] | null {
  const text = line.trim()
  if (!text.startsWith("|") || !text.endsWith("|") || text.length < 2) return null
  return text.slice(1, -1).split("|").map((cell) => cell.trim())
}

function tableRow(line: string): boolean {
  return tableCells(line) !== null
}

/** `| --- | :---: |` 처럼 각 열이 구분선인 행. */
function tableSeparator(line: string): boolean {
  const cells = tableCells(line)
  return cells !== null && cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell))
}

function renderTable(line: string, color: boolean, theme: Theme, header: boolean): string {
  const cells = tableCells(line) ?? [line]
  const body = cells.map((cell) => (header ? stripInlineMarkdown(cell) : inlineMarkdown(cell, color, theme))).join(" │ ")
  if (!color) return body
  const style = header ? `${BOLD}${FG(theme.title)}` : FG(theme.barName)
  return `${style}${body}${RESET}`
}

function renderLine(
  line: string,
  width: number,
  color: boolean,
  diff: boolean,
  theme: Theme,
  prefix = "",
  tone: LogTone = "text",
  lang = "",
  role?: LogRole,
  continuation = false,
  workExpanded = false,
): string {
  const prefixWidth = displayWidth(prefix)
  const prefixColor =
    role === "user"
      ? theme.diffAdd
      : role === "assistant"
        ? theme.title
        : role === "tool"
          ? theme.diffHunk
          : role === "error"
            ? theme.diffDel
            : role === "work"
              ? theme.busy
              : theme.diffMeta
  // Codex/Claude Code처럼 사용자는 `>`, AI 답변은 `●`, 작업 내역은 접힘 표식.
  const roleMark =
    role === "user"
      ? "> "
      : role === "assistant"
        ? "● "
        : role === "tool"
          ? "· "
          : role === "error"
            ? "! "
            : role === "system"
              ? "· "
              : role === "work"
                ? workExpanded
                  ? "▾ "
                  : "▸ "
                : role === "workDetail"
                  ? "  "
                  : ""
  // 이어지는 줄은 표식을 반복하지 않고 같은 폭으로 들여쓴다.
  const markChar =
    continuation && (role === "user" || role === "assistant") ? " ".repeat(displayWidth(roleMark)) : roleMark
  const markWidth = displayWidth(markChar)
  const text = truncate(line, Math.max(0, width - prefixWidth - markWidth))
  const styledMark = color && markChar ? `${FG(prefixColor)}${markChar}${RESET}` : markChar
  const styledPrefix = color && prefix ? `${FG(prefixColor)}${prefix}${RESET}` : prefix
  if (diff) {
    const code = diffColor(line, color, theme)
    return `${styledMark}${styledPrefix}${code ? `${code}${text}${RESET}` : text}`
  }
  let rendered = text
  switch (tone) {
    case "heading":
      rendered = color
        ? `${BOLD}${FG(theme.title)}${inlineMarkdown(text.replace(/^\s{0,3}#{1,6}\s+/, ""), color, theme)}${RESET}`
        : stripInlineMarkdown(text.replace(/^\s{0,3}#{1,6}\s+/, ""))
      break
    case "code":
      rendered = highlightCode(text, lang, color, theme)
      break
    case "quote":
      rendered = color
        ? `${DIM}${FG(theme.diffMeta)}${inlineMarkdown(text.replace(/^\s{0,3}>\s?/, ""), color, theme)}${RESET}`
        : stripInlineMarkdown(text.replace(/^\s{0,3}>\s?/, ""))
      break
    case "list":
      rendered = inlineMarkdown(text, color, theme)
      break
    case "table":
      rendered = renderTable(text, color, theme, false)
      break
    case "tableHeader":
      rendered = renderTable(text, color, theme, true)
      break
    case "tableRule":
      rendered = color
        ? `${DIM}${"─".repeat(Math.max(0, width - prefixWidth))}${RESET}`
        : "─".repeat(Math.max(0, width - prefixWidth))
      break
    case "muted":
      rendered = color ? `${DIM}${text}${RESET}` : text
      break
    default:
      rendered = inlineMarkdown(text, color, theme)
  }
  if (role === "user") {
    // 사용자 입력은 마크다운을 해석하지 않고, 줄 전체에 다른 배경색을 준다.
    if (!color) return `${markChar}${prefix}${text}`
    const fill = " ".repeat(Math.max(0, width - prefixWidth - markWidth - displayWidth(text)))
    return `${BG(theme.userBg)}${FG(theme.barName)}${markChar}${prefix}${text}${fill}${RESET}`
  }
  if (role === "work") {
    return color ? `${BOLD}${FG(theme.title)}${markChar}${prefix}${text}${RESET}` : `${markChar}${prefix}${text}`
  }
  if (role === "workDetail") {
    return color ? `${DIM}${FG(theme.diffMeta)}${markChar}${prefix}${text}${RESET}` : `${markChar}${prefix}${text}`
  }
  return `${styledMark}${styledPrefix}${rendered}`
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

function charWidth(ch: string): number {
  const code = ch.codePointAt(0) ?? 0
  if (code === 0) return 0
  if (code >= 0x0300 && code <= 0x036f) return 0
  if (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe4f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x1f300 && code <= 0x1faff)
  ) {
    return 2
  }
  return 1
}

function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;]*m/g, "")
}

function orderedSelection(selection: Selection): { start: Point; end: Point } {
  const { start, end } = selection
  if (start.row < end.row || (start.row === end.row && start.col <= end.col)) return { start, end }
  return { start: end, end: start }
}

/** 화면 열 범위를 문자 단위로 잘라낸다. 넓은 문자는 걸친 셀을 포함한다. */
function sliceColumns(text: string, from: number, to: number): string {
  let out = ""
  let col = 0
  for (const ch of text) {
    const w = charWidth(ch)
    if (col + w > from && col < to) out += ch
    col += w
    if (col >= to) break
  }
  return out
}

function selectionText(selection: Selection, lines: string[]): string {
  const { start, end } = orderedSelection(selection)
  if (start.row === end.row && start.col === end.col) return ""
  const picked: string[] = []
  for (let row = Math.max(0, start.row); row <= Math.min(lines.length - 1, end.row); row++) {
    const line = lines[row] ?? ""
    const from = row === start.row ? start.col : 0
    const to = row === end.row ? end.col + 1 : Number.MAX_SAFE_INTEGER
    picked.push(sliceColumns(line, from, to).replace(/[ \t]+$/, ""))
  }
  return picked.join("\n").replace(/\n+$/, "")
}

/** 선택 영역을 배경/전경색을 유지한 채 반전 표시한다. */
function highlightColumns(text: string, from: number, to: number): string {
  if (to <= from) return text
  let out = ""
  let col = 0
  let active = false
  for (let i = 0; i < text.length; ) {
    const escape = /^\x1b\[[0-9;]*m/.exec(text.slice(i))
    if (escape) {
      const sequence = escape[0]
      out += sequence
      if (active && (sequence === RESET || sequence === "\x1b[m")) out += REVERSE
      i += sequence.length
      continue
    }
    const code = text.codePointAt(i) ?? 0
    const ch = String.fromCodePoint(code)
    const w = charWidth(ch)
    if (!active && col >= from && col < to) {
      out += REVERSE
      active = true
    }
    out += ch
    col += w
    if (active && col >= to) {
      out += REVERSE_OFF
      active = false
    }
    i += ch.length
  }
  if (active) out += REVERSE_OFF
  return out
}

function displayWidth(text: string): number {
  let w = 0
  for (const ch of text) w += charWidth(ch)
  return w
}

function roleMarkWidth(role?: LogRole): number {
  // renderLine 의 역할 표식(▌ │ · !)은 모두 두 칸이다.
  return role ? 2 : 0
}

/**
 * 로그 한 줄을 본문 폭에 맞춰 표시 줄 여러 개로 나눈다. 표는 셀 구분(`|`)이
 * 줄바꿈과 섞이면 깨지므로 그대로 두고, 나머지는 단어 경계를 우선하되
 * URL·코드처럼 긴 토큰은 폭에 맞춰 강제로 자른다.
 */
function wrapLogLine(line: LogLine, width: number): LogLine[] {
  if (line.tone === "table" || line.tone === "tableHeader" || line.tone === "tableRule") return [line]
  const budget = Math.max(1, width - displayWidth(line.prefix ?? "") - roleMarkWidth(line.role))
  const parts = wrapText(line.text, budget)
  if (parts.length <= 1) return [line]
  return parts.map((text, index) => ({
    ...line,
    text,
    // 역할 머리 줄에만 접두사를 붙이고, 이어지는 줄은 표식 대신 들여쓴다.
    prefix: index === 0 ? line.prefix : undefined,
    continuation: line.continuation === true || index > 0,
  }))
}

/**
 * 표시 폭 기준 줄바꿈. 한글·전각 문자는 두 칸으로 세고, 가능하면 공백에서
 * 끊는다. 공백이 없는 긴 토큰은 폭을 넘지 않도록 강제로 자른다.
 */
function wrapText(text: string, width: number): string[] {
  const limit = Math.max(1, width)
  if (displayWidth(text) <= limit) return [text]
  const lines: string[] = []
  let line = ""
  let used = 0
  for (const ch of text) {
    const w = charWidth(ch)
    if (used + w <= limit) {
      line += ch
      used += w
      continue
    }
    if (line.length === 0) {
      // 한 글자가 폭보다 큰 예외적인 경우에도 무한 루프 없이 넘긴다.
      lines.push(ch)
      continue
    }
    const space = line.lastIndexOf(" ")
    if (space > 0) {
      lines.push(line.slice(0, space).replace(/\s+$/, ""))
      line = line.slice(space + 1)
      used = displayWidth(line)
      // 공백 뒤에 남은 토큰도 새 글자와 함께 폭을 넘으면 강제로 자른다.
      while (used + w > limit && line.length > 0) {
        let cut = line.length
        while (cut > 0 && displayWidth(line.slice(0, cut)) + w > limit) cut -= 1
        if (cut === 0) break
        lines.push(line.slice(0, cut))
        line = line.slice(cut)
        used = displayWidth(line)
      }
    } else {
      lines.push(line)
      line = ""
      used = 0
    }
    line += ch
    used += w
  }
  if (line.length > 0 || lines.length === 0) lines.push(line.replace(/\s+$/, ""))
  return lines
}

function truncate(text: string, width: number): string {
  let out = ""
  let w = 0
  for (const ch of text) {
    const cw = charWidth(ch)
    if (w + cw > width) break
    out += ch
    w += cw
  }
  return out
}
