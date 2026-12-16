import { formatElapsed, type TurnOutcome, type TurnPhase } from "./turn-timing"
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
import { contextTokens, type TokenUsage } from "./chat"
import { load as loadAuth } from "./auth"
import type { QuestionRequest } from "./question"
import type { FollowUpKind } from "./follow-up"
import {
  SESSION_SLASH_COMMANDS,
  isBusyBlockedCommand,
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
  parseKeybind,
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
  frogRows,
  launchpadCard,
  renderLaunchpadHeader,
  phaseText,
  readGitBranch,
  sidebarFooter,
  sidebarSections,
  shortenPath,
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
const PUSH_TITLE = `${ESC}22;0t`
const POP_TITLE = `${ESC}23;0t`
const PASTE_ON = `${ESC}?2004h`
const PASTE_OFF = `${ESC}?2004l`
const PASTE_START = `${ESC}200~`
const PASTE_END = `${ESC}201~`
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
  phase?: TurnPhase
  phaseDetail?: string
  turnStartedAt?: number
  turnElapsedMs?: number
  turnOutcome?: TurnOutcome
  peers: number
  todos?: { done: number; total: number }
  todoItems?: Array<{ status: string; content: string }>
  model?: string
  reasoning?: string
  defaultReasoning?: string
  configSources?: string[]
  remoteConnected?: boolean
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
type DialogInput = {
  value: string
  cursor: number
  placeholder: string
  /** Enter 로 제출할 때 값과 함께 대화상자를 닫는다. */
  onSubmit: (value: string) => void
}
type Dialog = {
  title: string
  items: DialogItem[]
  selected: number
  note?: string
  onSelect: (item: DialogItem) => void | "keep"
  /** esc/q 로 닫을 때. 승인 대기 promise 를 반드시 정리한다. */
  onCancel?: () => void
  /** 단축키 → 항목 인덱스. 승인 대화상자의 y/a/n 처리에 쓴다. */
  quick?: Record<string, number>
  /** 질문 대화상자의 직접 입력 줄. 활성화되면 글자를 입력받는다. */
  input?: DialogInput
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
// 드래그 중에는 화면 좌표, 대화 선택 확정 후에는 줄바꿈된 로그의 절대 좌표를 쓴다.
type Selection = { start: Point; end: Point; logWidth?: number }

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
  write(`\x1b]52;c;${Buffer.from(text, "utf8").toString("base64")}\x07`)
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
  setTurnPreview?(preview: { text: string; reasoning: string } | null): void
  writeTurnTiming?(elapsed: number, durations: ReadonlyMap<TurnPhase, number>): void
  /** 주기적으로 상태를 갱신할 공급자를 등록한다(피어 수 등). */
  setStatusProvider(fn: () => Partial<Status>): void
  /** 전체화면 뷰어를 연다. */
  openViewer(title: string, text: string): void
  /** 도구/권한 승인 대화상자를 연다. 세션의 `approve` 옵션에 연결한다. */
  approve(request: ApprovalRequest): Promise<ApprovalDecision>
  /** 질문 도구의 선택지·직접 입력을 대화상자 안에서 받는다. */
  askQuestion?(request: QuestionRequest): Promise<string>
  /** 응답 뒤 입력창에 Tab으로 수락할 다음 행동 제안을 띄운다. */
  setSuggestion?(kind: FollowUpKind | null): void
  /** 답변 중 대기 중인 프롬프트 수를 표시한다. */
  setQueued?(count: number): void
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
    /** 대화 진행 줄과 입력 메타가 쓰는 턴 시작 시각. */
    busyStartedAt: 0,
    lastProgressAt: 0,
    expandLive: undefined as boolean | undefined,
    /** 첫 입력 전 시작 안내. 세션 시작 로그만 있는 동안 유지되고 제출하면 사라진다. */
    home: options.launchpad !== false && config.launchpad !== false,
    /** Shift+Tab 자동 승인 모드. 켜면 승인 대화상자 없이 once로 응답한다. */
    autoApprove: options.autoApprove === true,
    /** 자동완성 후보/다음 행동 제안 표시 여부(기본 false). */
    autocomplete: config.autocomplete === true,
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
    preview: null as { text: string; reasoning: string } | null,
    /** 마지막으로 그린 스트리밍 미리보기의 표시 줄 수. 스크롤 앵커 보정에 쓴다. */
    previewRows: 0,
    /** assistant 응답 뒤 입력창에 흐리게 보여 줄 다음 행동 제안. */
    suggestion: null as FollowUpKind | null,
    /** 현재 턴이 끝나면 보낼 대기 프롬프트 수. */
    queued: 0,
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
    // `tui.json`의 sidebar(기본 false)로 세션 시작부터 켜 둘 수 있다. Tab(자동완성 메뉴가 닫혀 있을 때)은 언제나 뒤집는다.
    sidebar: config.sidebar === true,
    sidebarScroll: 0,
    selection: null as Selection | null,
    screenLines: [] as string[],
    /** 마지막으로 그린 화면의 ANSI 행. 드래그 선택 중 화면 고정에 쓴다. */
    lastRows: [] as string[],
    /** 로그/미리보기 변경 횟수. 드래그 중 내용이 바뀌었는지 판단한다. */
    revision: 0,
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
  const suggestionText = (kind: FollowUpKind): string => {
    switch (kind) {
      case "create-mr":
        return L("MR을 올려줘", "Open an MR")
      case "run-tests":
        return L("테스트를 실행해줘", "Run the tests")
      case "commit":
        return L("변경 사항을 커밋해줘", "Commit the changes")
      case "build":
        return L("빌드를 실행해줘", "Build the project")
      case "deploy":
        return L("배포해줘", "Deploy it")
      case "review":
        return L("변경 사항을 리뷰해줘", "Review the changes")
      case "docs":
        return L("문서를 업데이트해줘", "Update the docs")
      case "confirm":
        return L("네, 진행해 주세요", "Yes, go ahead")
      case "continue":
        return L("다음 단계를 진행해줘", "Continue with the next step")
    }
  }
  const homeVisible = () => state.home && state.log.every(isLaunchpadNeutral)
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
  let lastMetaRow = ""
  let lastInputRow = ""
  let lastTabTitle = ""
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

  const classifyMarkdown = (text: string, markdown: { code: boolean; lang: string; table: boolean }, previousLine?: LogLine) => {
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
      const previous = previousLine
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
    return { tone, lang }
  }

  const previewLines = (): LogLine[] => {
    const preview = state.preview
    const expanded = state.expandLive ?? state.status.thinking === "show"
    if (state.status.activity === "busy" && !preview?.text && !expanded && state.status.phase === "reasoning") {
      const count = preview?.reasoning.length ?? 0
      return [{ role: "system", diff: false, text: L(
        `모델이 응답을 준비하고 있습니다. 추론 데이터 ${count}자 수신 · ${keybinds.display_thinking} 펼치기`,
        `Preparing a response. Received ${count} reasoning characters · ${keybinds.display_thinking} to expand`,
      ) }]
    }
    if (!preview?.text && state.status.activity === "busy" && state.status.phase === "requesting") {
      return [{ role: "system", diff: false, text: L("모델 응답을 기다리고 있습니다.", "Waiting for the model to respond.") }]
    }
    if (!preview) return []
    const clean = (text: string) => text.replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, "").replaceAll("[REDACTED]", "")
    const lines: LogLine[] = []
    if (expanded && preview.reasoning.trim()) {
      for (const line of clean(preview.reasoning).split("\n")) lines.push({ text: line, role: "workDetail", diff: false })
    }
    if (preview.text) {
      const markup = { code: false, lang: "", table: false }
      clean(preview.text).split("\n").forEach((text, index) => {
        const style = classifyMarkdown(text, markup, lines.at(-1))
        lines.push({ text, role: "assistant", continuation: index > 0, diff: false, ...style })
      })
    }
    return lines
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
        [/^\(시간\)\s?/, "system", ""],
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
      if (role === "work") text = text.replace(/\)\s*$/, "").replace(/^Worked for /, L("작업 시간 ", "Worked for "))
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
      const { tone, lang } = classifyMarkdown(text, markdown, state.log.at(-1))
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
    if (state.log.length > MAX_LOG) {
      state.log.splice(0, state.log.length - MAX_LOG)
      if (state.selection?.logWidth !== undefined) state.selection = null
    }
    state.revision += 1
    schedule()
  }

  const promptShortcuts = config.promptShortcuts ?? {}

  const whichKeyLines = (): string[] => {
    const lines: string[] = []
    for (const entry of keybindActions()) {
      const binding = keybinds[entry.action]
      if (!binding || binding.trim().toLowerCase() === "none") continue
      if (entry.action === "agent_cycle" && !agentCycle) continue
      lines.push(`${binding.padEnd(18)} ${keybindDescription(state.language, entry.action, entry.description)}`)
    }
    for (const [key, text] of Object.entries(promptShortcuts)) {
      if (matchAction(key, keybinds, EDITOR_ACTIONS)) continue
      const first = text.split("\n")[0] ?? ""
      lines.push(`${key.padEnd(18)} ${first}`)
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
    // muted 줄은 DIM 대신 밝은 회색(barText)을 그대로 써서 어두운 배경에서도 읽히게 한다.
    // DIM 은 터미널에 따라 전경색을 절반쯤 어둡게 만들어 회색 글자가 사라져 보였다.
    const style = `${BG(state.theme.barBg)}${side?.bold ? BOLD : ""}${FG(fg)}`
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
      promptArea().lines.length,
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
    // 홈 카드 아래에 지시문 힌트를 둔다.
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

  /** 입력 줄은 화면 폭에 맞춰 나누고, 높이 제한을 넘으면 캐럿이 있는 구간을 보여 준다. */
  const promptLayout = (width: number) => {
    const capacity = Math.max(1, width - 3)
    const lines = [""]
    const starts = [0]
    let index = 0
    let cells = 0
    let caret = { row: 0, width: 0 }
    for (const ch of state.input) {
      const size = charWidth(ch)
      if (ch !== "\n" && cells > 0 && cells + size > capacity) {
        lines.push("")
        starts.push(index)
        cells = 0
      }
      if (index === state.cursor) caret = { row: lines.length - 1, width: cells }
      if (ch === "\n") {
        lines.push("")
        starts.push(index + ch.length)
        cells = 0
      } else {
        lines[lines.length - 1] += ch
        cells += size
      }
      index += ch.length
    }
    if (index === state.cursor) caret = { row: lines.length - 1, width: cells }
    const limit = Math.max(1, Math.floor(state.height / 3))
    const first = Math.max(0, Math.min(caret.row, lines.length - limit))
    return { lines: lines.slice(first, first + limit), allLines: lines, starts, activeLine: caret.row, cursorRow: caret.row - first, cursorWidth: caret.width }
  }

  const promptArea = () => {
    const width = Math.max(1, state.width - (state.sidebar ? sidebarColumns(state.width, isSpacious()) : 0))
    const layout = promptLayout(width)
    return { ...layout, width }
  }

  const inputContentMain = (line: string, width: number, placeholder = false): string => {
    const t = state.theme
    const border = state.color ? `${FG(t.prompt)}┃${RESET}` : "┃"
    const bodyWidth = Math.max(0, width - 2)
    if (placeholder) {
      const example = placeholderExamples()[0]!
      const fits = displayWidth(example) <= bodyWidth
      line = state.loginCode
        ? L("브라우저에 표시된 확인 코드", "Code shown in the browser")
        : state.suggestion
          ? `⇥ ${suggestionText(state.suggestion)}`
          : state.status.activity !== "busy" && (state.session?.attachments().length ?? 0) === 0 && fits
            ? example
            : L("메시지를 입력하세요", "Type a message")
    }
    const text = truncate(line, bodyWidth)
    const filler = " ".repeat(Math.max(0, bodyWidth - displayWidth(text)))
    return state.color
      ? `${border}${BG(t.inputBg)}${FG(placeholder ? t.barText : t.barName)}${placeholder ? DIM : ""} ${text}${filler}${RESET}`
      : `${border} ${text}${filler}`
  }

  const inputLine = (layout = promptArea()) => {
    const first = state.height - 1 - inputPad() - layout.lines.length
    const col = Math.min(state.width, state.width - layout.width + 3 + layout.cursorWidth)
    const contents = layout.lines.map((line, index) =>
      withSidebar(inputContentMain(line, layout.width, !state.input), first + index),
    )
    return { first, row: first + layout.cursorRow, col, contents, stamp: contents.join("\n") }
  }

  const updateTabTitle = () => {
    if (process.env.TERM === "dumb") return
    const status = state.status
    const directory = basename(status.cwd || process.cwd()) || "/"
    const identifier = status.title || status.name
    const label = status.activity === "busy" ? activityText().slice(2) : ""
    const title = ["🐸 croakcode", identifier, directory, label].filter(Boolean).join(" · ")
      .replace(/[\x00-\x1f\x7f-\x9f]/g, "")
    const bounded = truncate(title, 120)
    if (bounded === lastTabTitle) return
    lastTabTitle = bounded
    write(`\x1b]0;${bounded}\x1b\\`)
  }

  const activityText = (compact = false) => {
    const s = state.status
    if (s.activity !== "busy") {
      switch (s.turnOutcome) {
        case "tool_round_limit": return L("○ 도구 한도", "○ tool limit")
        case "cancelled": return L("○ 취소됨", "○ cancelled")
        case "timeout": return L("○ 시간 초과", "○ timed out")
        case "error": return L("○ 오류", "○ error")
        case "completed": return L("○ 완료", "○ done")
      }
      return state.lastTurnMs === null ? L("○ 대기", "○ idle") : L("○ 완료", "○ done")
    }
    const phase = s.phase ?? "requesting"
    const detail = s.phaseDetail?.replace(/[\x00-\x1f\x7f-\x9f]/g, "").slice(0, 64)
    if (compact && phase === "tool") return L("● 도구", "● tool")
    return `● ${phaseText(phase, state.language, compact ? undefined : detail)}`
  }

  /** 입력창 아래 메타 줄. 경로·모델·에이전트·시각·상태를 서로 다른 보조색으로 그린다. */
  const inputMetaMain = (now: number): string => {
    const { width } = state
    const sideWidth = state.sidebar ? sidebarColumns(width, isSpacious()) : 0
    const mainWidth = Math.max(1, width - sideWidth)
    const t = state.theme
    const margin = mainWidth >= 3 ? "  " : ""
    const bodyWidth = mainWidth - margin.length
    const s = state.status
    const level = s.reasoning ?? (s.defaultReasoning ? L(`${s.defaultReasoning}(기본)`, `${s.defaultReasoning}(default)`) : L("기본", "default"))
    const model = s.model
      ? `${s.model}/${level}`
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
    const elapsed = s.activity === "busy" && state.busyStartedAt ? now - state.busyStartedAt : state.lastTurnMs
    const rightParts: Part[] = [
      ...(state.autoApprove ? [{ text: L("자동 승인 · ", "auto · "), color: t.busy }] : []),
      { text: elapsed === null ? "-" : formatElapsed(elapsed), color: t.diffMeta },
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
        const style = !state.color ? "" : part.accent ? `${RESET}${BOLD}${FG(part.color)}` : `${RESET}${FG(part.color)}`
        styled += `${style}${text}`
        used += displayWidth(text)
        if (text !== part.text) break
      }
      return { styled, used }
    }
    const rightStyled = renderParts(rightParts, bodyWidth)
    const leftRoom = Math.max(0, bodyWidth - rightStyled.used - 1)
    // 줄이 좁아지면 먼저 경로를 줄여 모델·추론 수준을 남긴다.
    const modelWidth = displayWidth(model) + displayWidth(sep)
    if (!state.loginCode && leftRoom < displayWidth(cwd) + modelWidth) {
      if (leftRoom > modelWidth + 1) {
        leftParts[0] = { ...leftParts[0]!, text: truncate(basename(cwdPath), leftRoom - modelWidth) }
      } else {
        leftParts.splice(0, 2)
        if (s.model && displayWidth(model) > leftRoom) {
          const compactLevel = s.reasoning ?? s.defaultReasoning ?? L("기본", "default")
          const nameRoom = leftRoom - displayWidth(compactLevel) - 1
          if (nameRoom > 0) {
            leftParts[0] = { ...leftParts[0]!, text: `${truncate(s.model, nameRoom)}/${compactLevel}` }
          }
        }
      }
    }
    const leftStyled = renderParts(leftParts, leftRoom)
    const padding = " ".repeat(Math.max(0, bodyWidth - leftStyled.used - rightStyled.used))
    return `${margin}${leftStyled.styled}${padding}${rightStyled.styled}${state.color ? RESET : ""}`
  }

  const inputMetaLine = (now: number): { row: number; content: string } => {
    const row = state.height - 1
    return { row, content: withSidebar(inputMetaMain(now), row) }
  }

  const withSidebar = (content: string, row: number, lines = sidebarLines()): string => {
    if (!state.sidebar) return content
    const sideWidth = sidebarColumns(state.width, isSpacious())
    const side = row === state.height ? { text: `${keybinds.sidebar_toggle} 닫기`, muted: true } : lines[state.sidebarScroll + row - 1]
    return composeSidebar(side, content, sideWidth)
  }

  const hintParts = () => {
    const s = state.status
    const attached = state.session?.attachments().length ?? 0
    const attachRaw = attached > 0 ? L(` · 대기 ${attached}`, ` · ${attached} pending`) : ""
    const scrollHint =
      state.logScroll > 0
        ? L(`↓ 최신에서 ${state.logScroll}줄 · End 최신 · `, `↓ ${state.logScroll} lines from latest · End latest · `)
        : ""
    const baseHint = state.loginCode
      ? L("확인 코드 입력 · Enter 로그인 · Esc 취소", "Enter code · Enter login · Esc cancel")
      : state.slash
        ? L(
            `↑/↓ 선택 · 전체 ${state.slash.items.length}개 · Tab 채우기 · Enter 실행 · Esc 닫기`,
            `↑/↓ select · ${state.slash.items.length} commands · Tab fill · Enter run · Esc close`,
          )
        : state.mention
          ? L("↑/↓ 선택 · Tab 삽입 · Esc 닫기", "↑/↓ select · Tab insert · Esc close")
          : s.activity === "busy"
            ? L(`Esc 중단 · /help · PgUp/PgDn 스크롤${attachRaw}`, `Esc abort · /help · PgUp/PgDn scroll${attachRaw}`)
            : `${state.queued > 0 ? L(`대기 ${state.queued}개 · `, `${state.queued} queued · `) : ""}${state.suggestion && state.input.length === 0 ? L("Tab 제안 수락 · ", "Tab accept · ") : ""}${L(
                `Enter 전송${attachRaw} · / 명령 · @ 파일 · ? 단축키 · PgUp/PgDn`,
                `Enter send${attachRaw} · / commands · @ files · ? keys · PgUp/PgDn`,
              )}`
    const noticeText = state.notice ? `${state.notice.tone === "error" ? "!" : "·"} ${state.notice.text}` : ""
    return { scrollHint, baseHint, noticeText }
  }

  const hintLine = (width: number) => {
    const { scrollHint, baseHint, noticeText } = hintParts()
    const hint = truncate(`  ${noticeText || state.toast || `${scrollHint}${baseHint}`}`, width)
    const style = state.notice?.tone === "error" && state.color ? `${FG(state.theme.busy)}${BOLD}` : DIM
    return state.color ? `${style}${hint}${RESET}` : hint
  }

  /** 인라인 `/` 메뉴는 화면 높이에 맞춰 스크롤 창만 그리고, 선택은 전체 목록을 순회한다. */
  const slashWindow = () => {
    const slash = state.slash
    if (!slash) return { start: 0, items: [] as Array<{ name: string; summary: string }>, total: 0 }
    const max = Math.max(1, Math.min(slash.items.length, Math.max(3, Math.min(8, state.height - 8))))
    const selected = clamp(slash.selected, 0, Math.max(0, slash.items.length - 1))
    const start = clamp(selected - Math.floor(max / 2), 0, Math.max(0, slash.items.length - max))
    return { start, items: slash.items.slice(start, start + max), total: slash.items.length }
  }

  const activityLine = (width: number, elapsed: number): string => {
    const silent = Date.now() - state.lastProgressAt
    const waiting = state.lastProgressAt && silent >= 15000 &&
      ["reasoning","requesting","responding","tool-call"].includes(state.status.phase ?? "")
    const seconds = Math.floor(silent / 1000)
    const gap = waiting ? L(`수신 대기 ${seconds}초`, `No data for ${seconds}s`) : ""
    const text = truncate(` ${activityText(width < 60)} · ${gap ? gap + " · " : ""}${formatElapsed(elapsed)}`, width)
    return state.color ? `${FG(state.theme.busy)}${text}${RESET}` : text
  }

  // 드래그는 화면 좌표와 별개로, 마지막 프레임의 줄바꿈된 로그에서 시작점을 유지한다.
  type LogWindow = {
    top: number; max: number; height: number; left: number; width: number
    content: (index: number) => string
    row: (top: number, y: number) => string
  }
  let logWindow: LogWindow | undefined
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
    const slashRows = slashWindow().items.length
    const layout = promptArea()
    const chrome = 2 + layout.lines.length + inputPad() * 2
    const bodyHeight = Math.max(0, height - chrome - mentionRows - slashRows)
    const s = state.status
    const now = Date.now()
    const elapsed = state.busyStartedAt ? Math.max(0, now - state.busyStartedAt) : 0
    updateTabTitle()
    if (options.statusOnly || options.inputOnly) {
      if (state.viewer || state.whichKey || state.dialog) return
      const line = inputLine(layout)
      const meta = inputMetaLine(now)
      // 부분 갱신에서 빈 rows로 기존 대화 화면 스냅샷을 지우지 않는다.
      const updateRow = (row: number, text: string) => {
        state.lastRows[row - 1] = text
        state.screenLines[row - 1] = stripAnsi(text).trimEnd()
      }
      updateRow(meta.row, meta.content)
      line.contents.forEach((text, index) => updateRow(line.first + index, text))
      let out = SYNC_ON
      if (meta.content !== lastMetaRow) {
        out += `${ESC}${meta.row};1H${CLEAR_LINE}${meta.content}`
        lastMetaRow = meta.content
      }
      if (line.stamp !== lastInputRow) {
        out += line.contents.map((content, index) => `${ESC}${line.first + index};1H${CLEAR_LINE}${content}`).join("")
        lastInputRow = line.stamp
      }
      if (options.statusOnly && s.activity === "busy" && bodyHeight > 0) {
        const row = bodyHeight
        const activity = withSidebar(activityLine(mainWidth, elapsed), row)
        updateRow(row, activity)
        out += `${ESC}${row};1H${CLEAR_LINE}${activity}`
      }
      setCursor(true)
      write(`${out}${ESC}${line.row};${line.col}H${SYNC_OFF}`)
      return
    }

    logWindow = undefined
    if (state.whichKey) {
      const lines = whichKeyLines()
      const bodyHeight = height - 2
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
      const inputRow = dialog.input ? 1 : 0
      const bodyHeight = Math.max(0, height - 2 - inputRow)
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
      if (dialog.input) {
        const before = dialog.input.value.slice(0, dialog.input.cursor)
        const after = dialog.input.value.slice(dialog.input.cursor)
        const cursor = dialog.input.value ? "▏" : `${dialog.input.placeholder}▏`
        const prefix = L("답변: ", "Answer: ")
        const text = truncate(` ${prefix}${before}${cursor}${after}`, width)
        rows.push(state.color ? `${DIM}${text}${RESET}` : text)
      }
      const hint = dialog.input
        ? L(" Enter 제출 · Esc 입력 취소 · ↑/↓ 이동", " Enter submit · Esc cancel input · ↑/↓ move")
        : L(" ↑/↓·j/k 이동 · Enter 선택 · q/esc 닫기", " ↑/↓·j/k move · Enter select · q/esc close")
      rows.push(`${DIM}${truncate(hint, width)}${RESET}`)
    } else if (state.viewer) {
      const v = state.viewer
      const bodyHeight = height - 2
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
        homeVisible()
          ? launchpadLines(mainWidth)
          : []
      if (homeLines.length > 0) {
        state.logScroll = 0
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
        const activityRows = s.activity === "busy" && bodyHeight > 0 ? 1 : 0
        const logHeight = Math.max(0, bodyHeight - activityRows)
        const preview = previewLines()
        const buildLog = (width: number) => {
          const base = state.log
            .filter(
              (line) =>
                line.role !== "workDetail" || (line.workId !== undefined && expandedWork.has(line.workId)),
            )
            .flatMap((line) => wrapLogLine(line, width))
          const previewWrapped = preview.flatMap((line) => wrapLogLine(line, width))
          const wrapped = [...base, ...previewWrapped]
          return {
            wrapped,
            previewRows: previewWrapped.length,
            // 대화 본문 위아래에 한 줄씩 여백을 둔다.
            padded: [{ text: "", diff: false }, ...wrapped, { text: "", diff: false }],
          }
        }
        // 스크롤이 필요할 때만 오른쪽 한 칸을 스크롤바로 비운다.
        let contentWidth = Math.max(1, mainWidth - 1)
        let { wrapped, padded, previewRows } = buildLog(contentWidth)
        let overflow = padded.length > logHeight
        if (!overflow) {
          contentWidth = mainWidth
          ;({ wrapped, padded, previewRows } = buildLog(contentWidth))
          overflow = padded.length > logHeight
        }
        const scrollBar = overflow
        const maxScroll = Math.max(0, padded.length - logHeight)
        // 스트리밍 미리보기가 자라도 사용자가 보던 위치가 밀리지 않게 스크롤을 같은 만큼 보정한다.
        if (state.preview && state.logScroll > 0) {
          state.logScroll = clamp(state.logScroll + previewRows - state.previewRows, 0, maxScroll)
        } else {
          state.logScroll = clamp(state.logScroll, 0, maxScroll)
        }
        state.previewRows = previewRows
        const end = padded.length - state.logScroll
        const start = Math.max(0, end - logHeight)
        const visible = padded.slice(start, end)
        const headerIndex = new Map<number, number>()
        padded.forEach((line, index) => {
          if (line.role === "work" && line.workId !== undefined) headerIndex.set(line.workId, index)
        })
        state.logLayout = { contentWidth, logHeight, headerIndex }
        const thumbSize = overflow ? Math.max(1, Math.floor((logHeight * logHeight) / padded.length)) : 0
        const content = (index: number) => {
          const line = padded[index]
          return renderLine(
            line?.text ?? "", contentWidth, state.color, line?.diff ?? false, state.theme,
            line?.prefix, line?.tone, line?.lang, line?.role, line?.continuation ?? false,
            line?.role === "work" && line.expanded === true,
          )
        }
        const logRow = (top: number, y: number) => {
          const rendered = content(top + y)
          if (!scrollBar) return rendered
          const thumbTop = Math.round((top / maxScroll) * (logHeight - thumbSize))
          const thumb = y >= thumbTop && y < thumbTop + thumbSize
          const mark = thumb ? "█" : "│"
          const bar = state.color ? `${FG(thumb ? state.theme.title : state.theme.diffMeta)}${mark}${RESET}` : mark
          const pad = Math.max(0, contentWidth - displayWidth(stripAnsi(rendered)))
          return rendered + " ".repeat(pad) + bar
        }
        if (logHeight > 0) {
          const sides = state.sidebar ? sidebarLines() : []
          const offset = state.sidebarScroll
          logWindow = {
            top: start, max: maxScroll, height: logHeight, left: sideWidth, width: contentWidth, content,
            row: (top, y) => sideWidth ? composeSidebar(sides[offset + y], logRow(top, y), sideWidth) : logRow(top, y),
          }
        }
        for (let i = 0; i < logHeight; i++) {
          const line = visible[i]
          if (line?.role === "work" && line.workId !== undefined) rowWork[rows.length] = line.workId
          rows.push(logRow(start, i))
        }
        if (activityRows > 0) rows.push(activityLine(mainWidth, elapsed))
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
        const view = slashWindow()
        for (let i = 0; i < view.items.length; i++) {
          const index = view.start + i
          const item = view.items[i] as { name: string; summary: string }
          const marker = index === state.slash.selected ? ">" : " "
          const text = truncate(` ${marker} /${item.name} — ${item.summary}`, mainWidth)
          rows.push(state.color && index === state.slash.selected ? `${REVERSE}${text}${RESET}` : text)
        }
      }
      if (inputPad()) rows.push(inputContentMain("", mainWidth))
      for (const line of layout.lines) rows.push(inputContentMain(line, mainWidth, !state.input))
      if (inputPad()) rows.push(inputContentMain("", mainWidth))
      rows.push(inputMetaMain(now), hintLine(mainWidth))
      if (state.sidebar) {
        const lines = sidebarLines()
        state.sidebarScroll = clamp(state.sidebarScroll, 0, Math.max(0, lines.length - (height - 1)))
        for (let i = 0; i < rows.length; i++) rows[i] = withSidebar(rows[i] ?? "", i + 1, lines)
      }
    }

    while (rows.length < height) rows.push("")
    state.rowWork = rowWork.slice(0, height)
    const visibleRows = rows.slice(0, height)
    state.lastRows = visibleRows.slice()
    state.screenLines = visibleRows.map((row, index) => {
      const text = stripAnsi(row)
      return (logWindow?.max && index < logWindow.height ? text.slice(0, -1) : text).trimEnd()
    })
    const selection = state.selection
    if (selection) {
      const log = selection.logWidth === undefined ? undefined : logWindow
      if (selection.logWidth !== undefined && (!log || log.width !== selection.logWidth)) {
        // 폭이 바뀌어 줄바꿈이 달라진 경우 다른 텍스트를 강조하지 않는다.
        state.selection = null
      } else {
        const { start, end } = orderedSelection(selection)
        const top = log?.top ?? 0
        const left = log?.left ?? 0
        const first = Math.max(0, start.row - top)
        const last = Math.min((log?.height ?? height) - 1, end.row - top)
        for (let row = first; row <= last; row++) {
          const from = left + (top + row === start.row ? start.col : 0)
          const to = left + (top + row === end.row ? end.col + 1 : log?.width ?? width)
          visibleRows[row] = highlightColumns(visibleRows[row] ?? "", from, to)
        }
      }
    }
    // 전체·부분 갱신 모두 같은 화면 좌표로 변환된 선택 영역을 그린다.
    if (options.logOnly && !state.viewer && !state.whichKey && !state.dialog && !homeVisible()) {
      const line = inputLine()
      let body = ""
      for (let i = 0; i < bodyHeight && i < visibleRows.length; i++) {
        body += `${ESC}${i + 1};1H${CLEAR_LINE}${visibleRows[i] ?? ""}`
      }
      const meta = inputMetaLine(now)
      if (meta.content !== lastMetaRow) {
        body += `${ESC}${meta.row};1H${CLEAR_LINE}${meta.content}`
        lastMetaRow = meta.content
      }
      // 로그와 입력이 같은 프레임에 갱신될 때 전체 화면을 다시 그리지 않도록
      // 입력 행도 이 부분 갱신 안에서 함께 쓴다.
      if (line.stamp !== lastInputRow) {
        body += line.contents.map((content, index) => `${ESC}${line.first + index};1H${CLEAR_LINE}${content}`).join("")
        lastInputRow = line.stamp
      }
      const hint = visibleRows[height - 1] ?? ""
      setCursor(true)
      write(`${SYNC_ON}${body}${ESC}${height};1H${CLEAR_LINE}${hint}${ESC}${line.row};${line.col}H${SYNC_OFF}`)
      return
    }
    const frame = visibleRows.map((row) => `${CLEAR_LINE}${row}`).join("\r\n")
    lastMetaRow = inputMetaLine(now).content
    const input = inputLine(layout)
    lastInputRow = input.stamp
    write(`${SYNC_ON}${HOME}${CLEAR}${frame}${SYNC_OFF}`)
    if (!state.viewer && !state.whichKey && !state.dialog) {
      setCursor(true)
      write(`${ESC}${input.row};${input.col}H`)
    } else {
      // 입력이 없는 화면에서는 하드웨어 커서를 숨겨 화면 하단에 막대가 남지 않게 한다.
      setCursor(false)
      write(`${ESC}${height};1H`)
    }
  }

  type MouseDown = {
    log?: LogWindow
    pointer: Point
    point: Point // 로그 안에서는 절대 행, 그 밖에서는 화면 행
    dragged: boolean
    workId?: number
    rows: string[]
    lines: string[]
    revision: number
  }
  let mouseDown: MouseDown | null = null
  let selectionFrame: ReturnType<typeof setTimeout> | null = null
  let frame: ReturnType<typeof setTimeout> | null = null
  // 레이아웃 전환에는 전체 프레임, 나머지 변경에는 해당 행만 다시 그린다.
  let pendingStatusOnly = false
  let pendingInputOnly = false
  let pendingLogOnly = false
  let pendingFull = false
  const schedule = (options: { statusOnly?: boolean; inputOnly?: boolean; logOnly?: boolean } = {}) => {
    if (state.suspended) return
    // 드래그 선택 중에는 화면 내용을 고정해 선택한 줄이 움직이지 않게 한다.
    if (mouseDown) return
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
      if (mouseDown) return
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
  /** 복사 안내는 기존 힌트 줄에 표시해 선택한 대화 행이 밀리지 않게 한다. */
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
    cancelDrag()
    state.suspended = true
    if (frame) {
      clearTimeout(frame)
      frame = null
    }
    cursorShown = true
    write(`${state.mouse ? MOUSE_OFF : ""}${PASTE_OFF}${CURSOR_DEFAULT}${CURSOR_SHOW}${ALT_OFF}${POP_TITLE}`)
    if (stdin.isTTY) stdin.setRawMode(false)
    stdin.off("data", onData)
    stdin.pause()
  }

  const resume = () => {
    if (!state.suspended || state.closed) return
    state.suspended = false
    cursorShown = false
    write(`${PUSH_TITLE}${ALT_ON}${PASTE_ON}${CURSOR_HIDE}${state.mouse ? MOUSE_ON : ""}`)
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

  const askQuestion = (request: QuestionRequest): Promise<string> =>
    new Promise((resolve) => {
      const question = request.question
      const clean = (text: string) => text.replace(/[\x00-\x1f\x7f-\x9f]+/g, " ").trim()
      const customValue = "__custom__"
      const doneValue = "__done__"
      const items: DialogItem[] = question.options.map((option, index) => ({
        label: `${index + 1}. ${clean(option.label)}`,
        value: option.label,
        description: option.description ? clean(option.description) : undefined,
      }))
      if (question.custom) items.push({ label: L("직접 입력", "Type an answer"), value: customValue })
      if (question.multiple) items.push({ label: L("선택 완료", "Done"), value: doneValue })
      const picked = new Set<string>()
      let settled = false
      const finish = (answer: string) => {
        if (settled) return
        settled = true
        state.dialog = null
        resolve(answer.trim() || L("응답 없음", "No response"))
        schedule()
      }
      const openInput = () => {
        const dialog = state.dialog
        if (!dialog) return
        dialog.input = {
          value: "",
          cursor: 0,
          placeholder: question.multiple
            ? L("쉼표로 구분해 입력", "Separate answers with commas")
            : L("답변 입력", "Type an answer"),
          onSubmit: finish,
        }
        schedule()
      }
      const title = `[${L("질문", "Question")} ${request.index + 1}/${request.total}]${
        question.header ? ` ${clean(question.header)}` : ""
      } · ${clean(question.question)}`
      openDialog(
        title,
        items,
        (item) => {
          if (item.value === customValue) {
            openInput()
            return "keep"
          }
          if (question.multiple) {
            if (item.value === doneValue) {
              if (picked.size === 0) {
                if (question.custom) {
                  openInput()
                  return "keep"
                }
                finish("")
                return
              }
              finish([...picked].join(", "))
              return
            }
            if (picked.has(item.value)) picked.delete(item.value)
            else picked.add(item.value)
            const dialog = state.dialog
            if (dialog) {
              dialog.items = dialog.items.map((entry) =>
                entry.value === doneValue || entry.value === customValue
                  ? entry
                  : { ...entry, current: picked.has(entry.value) },
              )
            }
            return "keep"
          }
          finish(item.value)
        },
        undefined,
        () => finish(""),
      )
    })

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
    if (state.status.activity === "busy" && state.preview?.reasoning.trim()) {
      state.expandLive = !(state.expandLive ?? state.status.thinking === "show")
      schedule({ logOnly: true })
      return
    }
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
    const remote = s.inbound === "remote"
    const credentials = remote ? null : loadAuth()
    const branch = remote ? undefined : readGitBranch(s.cwd || process.cwd())
    const account = credentials?.user?.email ?? credentials?.user?.name
    const number = new Intl.NumberFormat(state.language)
    const usage = s.usage
    const used = usage ? contextTokens(usage) : undefined
    const limit = s.contextLimit
    const unknown = L("확인되지 않음", "Unknown")
    const line = (label: string, value: unknown) =>
      `${label}  ${String(value).replace(/[\x00-\x1f\x7f-\x9f]/g, "")}`
    const sections = [
      [
        line(L("버전", "Version"), VERSION),
        line(L("세션", "Session"), s.title || s.name),
        ...(s.sessionId ? [line(L("세션 ID", "Session ID"), s.sessionId)] : []),
        line(L("작업 디렉터리", "Working directory"), s.cwd || (remote ? unknown : process.cwd())),
        ...(branch ? [line(L("Git 브랜치", "Git branch"), branch)] : []),
        line(L("실행", "Mode"), remote ? L("원격 세션", "Remote session") : L("로컬 세션", "Local session")),
        line(L("상태", "Activity"), activityText()),
        ...(remote ? [] : [
          line(L("연결된 세션", "Session peers"), s.peers),
          line(L("메시지 수신", "Inbound delivery"), s.inbound),
          line(L("파일 쓰기 범위", "File write scope"), s.cwd || process.cwd()),
        ]),
      ],
      [
        line(L("모델", "Model"), s.model ?? unknown),
        line(L("추론 수준", "Reasoning effort"), s.reasoning ?? (s.defaultReasoning
          ? `${s.defaultReasoning} (${L("기본", "default")})`
          : L("모델 기본값", "Model default"))),
        ...(s.agent ? [line(L("에이전트", "Agent"), s.agent)] : []),
        line(L("공급자", "Provider"), "croak-gate"),
        line(L("계정", "Account"), remote ? unknown : credentials
          ? typeof account === "string" ? account : L("로그인 세션 있음", "Saved login session")
          : L("저장된 로그인 세션 없음", "No saved login session")),
        line(L("연결", "Connection"), remote
          ? s.remoteConnected === undefined ? unknown : s.remoteConnected ? L("원격 이벤트 연결됨", "Remote events connected") : L("원격 이벤트 연결 대기", "Waiting for remote events")
          : L("croak-gate 직접 상태 확인 안 함", "Gate reachability not checked")),
        line(L("승인", "Approval"), state.autoApprove ? L("자동 승인", "Automatic approval") : L("정책에 따라 요청", "Ask according to policy")),
      ],
      [
        line(L("컨텍스트 사용량", "Context used"), used !== undefined && limit
          ? `${number.format(used)} / ${number.format(limit)} (${Math.round(used / limit * 100)}%)`
          : limit ? L(`한도 ${number.format(limit)} · 사용량 확인 전`, `Limit ${number.format(limit)} · usage pending`) : unknown),
        ...(used !== undefined && limit
          ? [line(L("남은 컨텍스트", "Context remaining"), number.format(Math.max(0, limit - used)))]
          : []),
        ...(usage ? [line(L("최근 요청 토큰", "Last request tokens"),
          L(`입력 ${number.format(usage.input)} · 출력 ${number.format(usage.output)} · 추론 ${number.format(usage.reasoning)} · 캐시 읽기 ${number.format(usage.cache.read)} · 쓰기 ${number.format(usage.cache.write)}`,
            `input ${number.format(usage.input)} · output ${number.format(usage.output)} · reasoning ${number.format(usage.reasoning)} · cache read ${number.format(usage.cache.read)} · write ${number.format(usage.cache.write)}`))] : []),
        ...(s.cost !== undefined && usage ? [line(L("세션 추정 비용", "Estimated session cost"), MONEY.format(s.cost))] : []),
        ...(state.lastTurnMs !== null ? [line(L("최근 작업 시간", "Last turn duration"), formatElapsed(state.lastTurnMs))] : []),
      ],
      [
        ...(s.configSources ?? []).map((source) => line(L("설정 출처", "Settings source"), shortenPath(source, homedir()))),
        ...(s.mcp ?? []).map((server) => line(`MCP ${server.name}`, server.state === "connected"
          ? L(`연결됨 (도구 ${server.tools})`, `Connected (${server.tools} tools)`)
          : server.state === "needs_auth" ? L("인증 필요", "Authentication required") : L("실패", "Failed"))),
        ...(s.lsp ?? []).map((server) => line(`LSP ${server.id}`, `${server.status} · ${server.root}`)),
        ...(s.todos ? [line(L("할 일", "Todos"), `${s.todos.done}/${s.todos.total}`)] : []),
        ...(s.files ?? []).map((entry) => line(entry.file, `+${entry.additions} -${entry.deletions}`)),
      ],
    ]
    const width = Math.max(1, state.width - 1)
    state.viewer = {
      title: L("세션 상태", "Session status"),
      lines: sections.filter((section) => section.length).flatMap((section, index) =>
        [...(index ? [""] : []), ...section.flatMap((text) => wrapText(text, width))],
      ),
      diff: false,
      scroll: 0,
    }
    schedule()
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
    { name: "check", summary: L("로컬 상태를 읽기 전용으로 확인한다", "Check local status with read-only tools") },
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
    const keep = item ? dialog.onSelect(item) === "keep" : false
    // 다중 선택·직접 입력은 대화상자를 유지하고, 다른 선택은 새 대화상자가 열리지 않았을 때만 닫는다.
    if (!keep && state.dialog === dialog) state.dialog = null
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
    state.suggestion = null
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
    const blocked = !state.loginCode ? /^\/([^\s]+)/.exec(line.trim()) : null
    if (blocked && state.status.activity === "busy" && isBusyBlockedCommand(blocked[1]!)) {
      notice(L(`답변이 끝난 뒤 실행할 수 있다: /${blocked[1]}`, `Wait for the answer before running /${blocked[1]}`))
      return
    }
    const imagePath = imagePathFromInput(line)
    if (imagePath && state.session) {
      state.selection = null
      state.input = ""
      state.cursor = 0
      state.historyIdx = -1
      state.suggestion = null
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
    state.suggestion = null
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
  /** 현재 답변을 중단하고 입력을 바로 보낸다. 도구/질문 대기 중에는 큐로 넘긴다. */
  const submitNow = async () => {
    if (!state.session || state.loginCode) {
      submit()
      return
    }
    if (state.status.activity !== "busy") {
      submit()
      return
    }
    const phase = state.status.phase
    if (phase === "question") {
      // 질문 대기 중 입력은 답이므로 중단하지 않는다.
      submit()
      return
    }
    if (phase === "tool" || phase === "permission") {
      notice(L("도구가 끝나면 바로 보낸다.", "Will send when the tool finishes."))
      submit()
      return
    }
    if (!state.input.trim() && (state.session.attachments?.().length ?? 0) === 0) return
    notice(L("현재 답변을 중단하고 바로 보낸다.", "Interrupting the answer and sending now."))
    await state.session.interrupt().catch(() => {})
    for (let waited = 0; waited < 3000 && state.status.activity === "busy"; waited += 50) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    submit()
  }

  const mentionFiles = (): string[] => {
    const root = state.status.cwd || process.cwd()
    if (mentionCache?.root === root && Date.now() - mentionCache.at < 1_500) return mentionCache.files
    const files = options.listFiles ? options.listFiles() : findFiles(root, "**/*").files
    mentionCache = { root, at: Date.now(), files }
    return files
  }

  /** 커서 앞의 `@질의`를 찾아 파일 후보를 갱신한다. 공백이 끼면 닫는다. */
  const refreshMention = () => {
    if (!state.autocomplete) {
      state.mention = null
      return
    }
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
    // `/` 명령 메뉴는 명령을 찾는 기본 UI다. 자동완성 설정은 @파일과
    // Tab 다음 행동 제안에만 적용하고, 슬래시 메뉴는 항상 연다.
    const before = state.input.slice(0, state.cursor)
    if (!before.startsWith("/") || /\s/.test(before)) {
      state.slash = null
      return
    }
    const query = before.slice(1).toLowerCase()
    // 접두사만 맞춘다. 부분 문자열까지 맞추면 `/ls` 같은 실제 명령이
    // `/skills` 로 바뀌어 Enter 가 가로채는 사고가 난다.
    // `/`만 눌렀을 때도 전체 명령을 보여 주고, 화면 밖 항목은 ↑/↓로 스크롤해 고른다.
    const items = paletteItems().filter((item) => item.name.startsWith(query))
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
    // 슬래시 메뉴는 autocomplete 설정과 무관하게 항상 열리므로 Tab 수락도 허용한다.
    if (acceptSlash(false)) return true
    if (!state.autocomplete) return false
    if (acceptMention()) return true
    if (state.input.length === 0 && state.suggestion) {
      const text = suggestionText(state.suggestion)
      state.suggestion = null
      setInput(text, text.length)
      return true
    }
    return false
  }

  const insert = (text: string) => {
    const before = state.input.slice(0, state.cursor)
    const after = state.input.slice(state.cursor)
    setInput(before + text + after, state.cursor + text.length)
  }

  const moveInputRow = (delta: -1 | 1): boolean => {
    const layout = promptArea()
    if (layout.allLines.length <= 1) return false
    const row = layout.activeLine + delta
    const text = layout.allLines[row]
    if (text != null) {
      const prefix = truncate(text, layout.cursorWidth)
      setInput(state.input, layout.starts[row]! + prefix.length)
    }
    return true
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

  const toggleSidebar = () => {
    state.sidebar = !state.sidebar
    state.sidebarScroll = 0
    schedule()
  }

  const runEditAction = (action: KeybindAction, key: string): void => {
    switch (action) {
      case "app_exit":
        void state.session?.interrupt()
        close()
        return
      case "input_submit":
        // IME 조합 글자가 반영된 뒤 제출되도록 한 틱 미룬다.
        deferSubmit()
        return
      case "prompt_submit_now":
        void submitNow()
        return
      case "session_abort":
        if (abortRequest()) addLog("(중단) 진행 중인 요청을 취소했다.")
        return
      case "input_newline":
        if (!state.loginCode) insert("\n")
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
        if (!moveInputRow(-1)) historyPrev()
        return
      case "history_next":
        if (!moveInputRow(1)) historyNext()
        return
      case "messages_page_up":
        if (homeVisible()) return
        state.logScroll += Math.max(1, state.height - 3)
        if (state.selection?.logWidth === undefined) state.selection = null
        schedule({ logOnly: true })
        return
      case "messages_page_down":
        if (homeVisible()) return
        state.logScroll = Math.max(0, state.logScroll - Math.max(1, state.height - 3))
        if (state.selection?.logWidth === undefined) state.selection = null
        schedule({ logOnly: true })
        return
      case "completion_accept":
        // Tab은 자동완성 메뉴가 열려 있으면 제안을 수락하고, 없으면 사이드바를
        // 토글한다. 같은 키가 두 동작에 묶여 있을 때만 이 대체 동작을 쓴다.
        if (!acceptCompletion() && parseKeybind(keybinds.sidebar_toggle).includes(key)) toggleSidebar()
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
        toggleSidebar()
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
    const key = keyFromSequence(sequence)
    const action = matchAction(key, keybinds, EDITOR_ACTIONS)
    if (action) {
      if (action === "agent_cycle" && !agentCycle) return false
      runEditAction(action, key)
      return true
    }
    // 프롬프트 단축키는 편집 동작이 우선하고, 로그인 코드·질문 흐름에서는 동작하지 않는다.
    if (state.loginCode || state.status.phase === "question") return false
    const shortcut = promptShortcuts[key]
    if (shortcut === undefined) return false
    insert(shortcut)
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
  let edgeTimer: ReturnType<typeof setInterval> | undefined
  const stopEdge = () => {
    if (edgeTimer) clearInterval(edgeTimer)
    edgeTimer = undefined
  }
  const cancelDrag = () => {
    stopEdge()
    if (selectionFrame) clearTimeout(selectionFrame)
    selectionFrame = null
    if (mouseDown?.dragged) state.selection = null
    mouseDown = null
  }

  const paintFrozenSelection = () => {
    const down = mouseDown
    if (!down || state.closed || state.suspended) return
    const log = down.log
    const sel = state.selection ? orderedSelection(state.selection) : null
    const rows: string[] = []
    for (let y = 0; y < (log?.height ?? state.height); y++) {
      let row = log ? log.row(log.top, y) : down.rows[y] ?? down.lines[y] ?? ""
      if (sel && y >= sel.start.row && y <= sel.end.row) {
        const from = y === sel.start.row ? sel.start.col : log?.left ?? 0
        const to = y === sel.end.row ? sel.end.col + 1 : log ? log.left + log.width : state.width
        row = highlightColumns(row, from, to)
      }
      rows.push(`${ESC}${y + 1};1H${CLEAR_LINE}${row}`)
    }
    write(`${SYNC_ON}${rows.join("")}${SYNC_OFF}`)
  }

  const scheduleSelectionPaint = () => {
    if (selectionFrame) return
    selectionFrame = setTimeout(() => {
      selectionFrame = null
      paintFrozenSelection()
    }, 16)
    selectionFrame.unref?.()
  }

  const moveDrag = (down: MouseDown, point: Point, delta = 0) => {
    const log = down.log
    down.dragged = true
    down.pointer = point
    if (log) {
      log.top = clamp(log.top + delta, 0, log.max)
      state.logScroll = log.max - log.top
      state.selection = {
        start: { ...down.point, row: down.point.row - log.top },
        end: { row: clamp(point.row, 0, log.height - 1), col: clamp(point.col, log.left, log.left + log.width - 1) },
      }
    } else state.selection = { start: down.point, end: point }
    scheduleSelectionPaint()
  }

  const trackEdge = (down: MouseDown) => {
    const log = down.log
    if (!log) return
    const direction = () => down.pointer.row === 0 ? -1 : down.pointer.row >= log.height - 1 ? 1 : 0
    if (!direction()) return stopEdge()
    if (edgeTimer) return
    edgeTimer = setInterval(() => {
      const delta = direction()
      if (down !== mouseDown || !delta || log.top + delta < 0 || log.top + delta > log.max) return stopEdge()
      moveDrag(down, down.pointer, delta)
    }, 80)
    edgeTimer.unref?.()
  }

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
      // 대화 로그 위 휠은 선택을 지우지 않고 그대로 두어, 선택한 범위를 보면서
      // 스크롤한 뒤에도 이어서 복사할 수 있게 한다. 선택을 지우는 건 화면이
      // 전환되거나 다른 영역을 조작할 때만 한다.
      const amount = 3
      if (mouseDown?.log?.max) {
        stopEdge()
        moveDrag(mouseDown, point(), button === 0 ? -amount : amount)
        return true
      }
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
        // 시작 화면 안내 문구만 있을 때는 스크롤할 로그가 없다.
        if (homeVisible()) return true
        state.logScroll = Math.max(0, state.logScroll + (button === 0 ? amount : -amount))
        schedule({ logOnly: true })
        return true
      }
      schedule()
      return true
    }

    if (released) {
      const down = mouseDown
      stopEdge()
      if (down?.dragged) moveDrag(down, point())
      mouseDown = null
      if (selectionFrame) {
        clearTimeout(selectionFrame)
        selectionFrame = null
      }
      if (!down) return true
      if (!down.dragged) {
        state.selection = null
        if (down.workId !== undefined) toggleWorkById(down.workId)
        schedule()
        return true
      }
      const selection = state.selection
      if (!selection) return true
      const log = down.log
      // 복사와 이후 강조에 같은 절대 범위를 사용한다. 화면 밖의 끝점도 보존한다.
      let text: string
      if (log) {
        const absolute = (p: Point) => ({ row: p.row + log.top, col: p.col - log.left })
        const range = { start: absolute(selection.start), end: absolute(selection.end), logWidth: log.width }
        text = selectionText(range, log.max + log.height, index => stripAnsi(log.content(index)))
        state.selection = range
      } else {
        text = selectionText(selection, down.lines.length, index => down.lines[index] ?? "")
      }
      if (!text) {
        state.selection = null
        schedule()
        return true
      }
      try {
        if (writeClipboard(text) === false) throw new Error("clipboard_failed")
        // 드래그 중 내용이 바뀌었으면 스냅샷 기준으로 복사하고, 화면 갱신 뒤
        // 선택 강조가 다른 줄에 남지 않도록 선택을 해제한다.
        if (state.revision !== down.revision) state.selection = null
        // 선택 영역은 남겨 복사 범위를 보여 주고, 힌트 줄에 짧게 완료를 알린다.
        showToast(L(`복사 완료: ${text.length}자`, `Copied ${text.length} chars`))
        schedule()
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
      moveDrag(mouseDown, point())
      trackEdge(mouseDown)
      return true
    }
    cancelDrag()
    const log = logWindow && y >= 0 && y < logWindow.height && x >= logWindow.left ? { ...logWindow } : undefined
    mouseDown = {
      log,
      pointer: point(),
      point: log ? { row: y + log.top, col: clamp(x, log.left, log.left + log.width - 1) } : point(),
      dragged: false,
      workId: state.rowWork[y],
      rows: state.lastRows.slice(),
      lines: state.screenLines.slice(),
      revision: state.revision,
    }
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
        v.scroll += state.height - 2
        return
      case "viewer_page_up":
        v.scroll -= state.height - 2
        return
      default:
        return
    }
  }

  const handleDialogInputKey = (sequence: string): boolean => {
    const dialog = state.dialog
    const input = dialog?.input
    if (!dialog || !input) return false
    const set = (value: string, cursor: number) => {
      input.value = value
      input.cursor = Math.max(0, Math.min(cursor, value.length))
      schedule()
    }
    const insert = (text: string) => {
      set(input.value.slice(0, input.cursor) + text + input.value.slice(input.cursor), input.cursor + text.length)
    }
    if (sequence === "\r" || sequence === "\n") {
      input.onSubmit(input.value)
      return true
    }
    if (sequence === "\x1b") {
      dialog.input = undefined
      schedule()
      return true
    }
    if (sequence === "\x7f" || sequence === "\x08") {
      if (input.cursor > 0) set(input.value.slice(0, input.cursor - 1) + input.value.slice(input.cursor), input.cursor - 1)
      return true
    }
    if (sequence === "\x1b[3~") {
      if (input.cursor < input.value.length) set(input.value.slice(0, input.cursor) + input.value.slice(input.cursor + 1), input.cursor)
      return true
    }
    if (sequence === "\x1b[D") {
      set(input.value, input.cursor - 1)
      return true
    }
    if (sequence === "\x1b[C") {
      set(input.value, input.cursor + 1)
      return true
    }
    if (sequence === "\x1b[H" || sequence === "\x1bOH" || sequence === "\x1b[1~") {
      set(input.value, 0)
      return true
    }
    if (sequence === "\x1b[F" || sequence === "\x1bOF" || sequence === "\x1b[4~") {
      set(input.value, input.value.length)
      return true
    }
    // 입력 중에는 선택지 단축키/이동을 글자로 취급하지 않도록 나머지 제어 시퀀스는 무시한다.
    if (sequence === "\x1b[A" || sequence === "\x1b[B" || sequence === "\x1b[5~" || sequence === "\x1b[6~") return true
    if (sequence.length === 1 && sequence >= " " && sequence !== "\x7f") {
      insert(sequence)
      return true
    }
    return true
  }

  const handleDialogKey = (sequence: string) => {
    const dialog = state.dialog
    if (!dialog) return
    if (dialog.input && handleDialogInputKey(sequence)) return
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
        state.whichKey.scroll += state.height - 2
        return
      case "which_key_page_up":
        state.whichKey.scroll -= state.height - 2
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

  let pasteBuffer: string | null = null
  let discardPaste = false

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
    const overlay = state.dialog || state.whichKey || state.viewer
    if (overlay && pasteBuffer === null && !text.startsWith(PASTE_START)) {
      if (state.dialog) handleDialogText(text)
      else if (state.whichKey) handleWhichKeyText(text)
      else handleViewerText(text, final)
      return
    }

    while (text.length > 0) {
      if (pasteBuffer !== null) {
        pasteBuffer += text
        // 끝 표식이 오지 않아도 입력이 영원히 붙잡히지 않게 크기를 제한한다.
        if (pasteBuffer.length > 1_000_000) {
          discardPaste = true
          pasteBuffer = pasteBuffer.slice(-(PASTE_END.length * 2))
        }
        const end = pasteBuffer.indexOf(PASTE_END)
        if (end < 0) break
        const pasted = pasteBuffer.slice(0, end)
          .replace(/\r\n?/g, "\n")
          .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "")
          .replace(/\t/g, "    ")
        text = pasteBuffer.slice(end + PASTE_END.length)
        pasteBuffer = null
        if (pasted && !discardPaste) insert(state.loginCode ? pasted.replace(/\n/g, "") : pasted)
        discardPaste = false
        continue
      }
      if (text.startsWith(PASTE_START)) {
        discardPaste = Boolean(overlay)
        pasteBuffer = ""
        text = text.slice(PASTE_START.length)
        continue
      }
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
    cancelDrag()
    state.width = stdout.columns || 80
    state.height = stdout.rows || 24
    schedule()
  }

  let refresh: ReturnType<typeof setInterval> | null = null
  let spinner: ReturnType<typeof setInterval> | null = null
  const close = () => {
    if (state.closed) return
    cancelDrag()
    state.closed = true
    pasteBuffer = null
    discardPaste = false
    void plugins?.dispose?.()
    // 질문·승인 대기 promise 가 종료를 막지 않게 대화상자 콜백을 먼저 정리한다.
    const pendingDialog = state.dialog
    state.dialog = null
    pendingDialog?.onCancel?.()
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
    write(`${state.mouse ? MOUSE_OFF : ""}${PASTE_OFF}${CURSOR_DEFAULT}${CURSOR_SHOW}${ALT_OFF}${POP_TITLE}`)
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
    writeTurnTiming(elapsed, durations) {
      const fields: Array<[TurnPhase, string]> = [
        ["requesting", L("프리필", "Prefill")],
        ["reasoning", L("추론", "Reasoning")],
        ["responding", L("답변", "Answer")],
        ["tool-call", L("호출 작성", "Tool call")],
        ["tool", L("도구", "Tools")],
        ["permission", L("승인 대기", "Approval")],
        ["question", L("응답 대기", "Reply wait")],
      ]
      const timing = [`${L("전체", "Total")} ${formatElapsed(elapsed)}`]
      for (const [phase, label] of fields) {
        const duration = durations.get(phase) ?? 0
        if (duration > 0) timing.push(`${label} ${formatElapsed(duration)}`)
      }
      addLog(`(시간) ${timing.join(" · ")}`)
    },
    setStatus(patch: Partial<Status>) {
      const sessionChanged = patch.sessionId !== undefined && patch.sessionId !== state.status.sessionId
      if (sessionChanged) {
        state.expandLive = undefined
        state.lastTurnMs = null
        state.busyStartedAt = 0
        state.preview = null
        state.status.turnOutcome = undefined
      }
      const keys = (Object.keys(patch) as Array<keyof Status>).filter((key) => state.status[key] !== patch[key])
      if (keys.length === 0) return
      const wasBusy = !sessionChanged && state.status.activity === "busy"
      if (wasBusy && patch.activity === "idle" && state.busyStartedAt) {
        state.lastTurnMs = patch.turnElapsedMs ?? Date.now() - state.busyStartedAt
      }
      const phaseChanged = keys.includes("phase")
      if (phaseChanged || (!wasBusy && patch.activity === "busy")) state.lastProgressAt = Date.now()
      Object.assign(state.status, patch)
      if (patch.turnElapsedMs !== undefined) state.lastTurnMs = patch.turnElapsedMs
      if (patch.activity === "busy" && patch.turnStartedAt !== undefined) {
        state.busyStartedAt = patch.turnStartedAt
        if (patch.phase === "requesting") state.status.turnOutcome = undefined
      }
      if (patch.activity === "busy" && !wasBusy) {
        state.busyStartedAt = patch.turnStartedAt ?? Date.now()
        state.home = false
        state.recentSel = -1
      } else if (patch.activity === "idle") {
        state.busyStartedAt = 0
        state.expandLive = undefined
        state.status.phase = undefined
        state.status.phaseDetail = undefined
        state.preview = null
      }
      // 단계나 시간만 바뀌면 메타와 진행 줄을 갱신한다. 활동 전환이나 사이드바 변경은 레이아웃을 갱신한다.
      const footerKeys = new Set(["name", "activity", "phase", "phaseDetail", "turnStartedAt", "turnElapsedMs", "turnOutcome", "peers", "inbound", "todos", "cwd", "model", "reasoning", "defaultReasoning"])
      schedule({ statusOnly: !phaseChanged && !sessionChanged && wasBusy === (state.status.activity === "busy") && keys.length > 0 && keys.every((key) => footerKeys.has(key)) })
    },
    setTurnPreview(preview) {
      if (preview) state.lastProgressAt = Date.now()
      state.preview = preview
      state.revision += 1
      // 스크롤 중에도 현재 답변이 보이도록 항상 다시 그린다. draw가 앵커를 보정한다.
      schedule({ logOnly: true })
    },
    setStatusProvider(fn: () => Partial<Status>) {
      state.statusProvider = fn
    },
    openViewer(title: string, text: string) {
      state.viewer = { title, lines: text.split("\n"), scroll: 0, diff: title.startsWith("diff") }
      schedule()
    },
    approve,
    askQuestion,
    setSuggestion(kind: FollowUpKind | null) {
      state.suggestion = state.autocomplete ? kind : null
      schedule()
    },
    setQueued(count: number) {
      state.queued = Math.max(0, count)
      schedule({ logOnly: true })
    },
    start(session: Session) {
      state.session = session
      // 이어가는 세션은 이전 대화를 먼저 채워 빈 화면에서 시작하지 않게 한다.
      for (const line of session.historyLines?.() ?? []) {
        for (const part of line.split("\n")) addLog(part)
      }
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
      write(`${PUSH_TITLE}${ALT_ON}${PASTE_ON}${CURSOR_HIDE}${state.mouse ? MOUSE_ON : ""}`)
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
        // 주기적인 외부 상태 갱신에서 작성 중인 입력 영역을 건드리지 않는다.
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
      // 실행 중에는 대화 진행 줄과 입력 메타의 경과 시간을 함께 갱신한다.
      spinner = setInterval(() => {
        if (state.status.activity === "busy") schedule({ statusOnly: true })
      }, 50)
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
  const textWidth = Math.max(0, width - prefixWidth - markWidth)
  const text = truncate(line, textWidth)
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
    case "tableRule": {
      // 이어지는 답변 줄의 들여쓰기까지 포함해 한 터미널 행을 넘지 않게 한다.
      const rule = "─".repeat(textWidth)
      rendered = color ? `${DIM}${rule}${RESET}` : rule
      break
    }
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

function selectionText(selection: Selection, count: number, lineAt: (index: number) => string): string {
  const { start, end } = orderedSelection(selection)
  if (start.row === end.row && start.col === end.col) return ""
  const picked: string[] = []
  for (let row = Math.max(0, start.row); row <= Math.min(count - 1, end.row); row++) {
    const line = lineAt(row)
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
    if (!active && col + w > from && col < to) {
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
  if (line.tone === "tableRule") return [line]
  const budget = Math.max(1, width - displayWidth(line.prefix ?? "") - roleMarkWidth(line.role))
  // 표는 셀 구분자를 유지한 채 한 줄로 그리면 좁은 화면에서 터미널 폭을 넘어
  // 다음 줄이 화면 밖으로 밀린다. 표 행도 일반 텍스트처럼 접어서 모든 셀 내용을 보이게 한다.
  let text = line.text
  if (line.tone === "table" || line.tone === "tableHeader") {
    const cells = tableCells(line.text)
    if (cells) {
      const rendered = cells.map((cell) => (line.tone === "tableHeader" ? stripInlineMarkdown(cell) : cell))
      text = rendered.join(" │ ")
    }
  }
  const parts = wrapText(text, budget)
  if (parts.length <= 1) return [{ ...line, text }]
  return parts.map((part, index) => ({
    ...line,
    text: part,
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
