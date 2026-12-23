import { existsSync, readFileSync, readdirSync } from "node:fs"
import { dirname, join, resolve as resolvePath } from "node:path"
import { tuiFile } from "./paths"

/** TUI 색상 토큰. 값은 256색 팔레트 번호(0-255)다. */
export type ThemeColors = {
  barBg: number
  barName: number
  idle: number
  busy: number
  barText: number
  title: number
  prompt: number
  diffFile: number
  diffMeta: number
  diffHunk: number
  diffAdd: number
  diffDel: number
  /** 사용자 입력 로그 줄 배경. */
  userBg: number
  /** 입력창 본문/메타 줄 배경. */
  inputBg: number
}

export type Theme = ThemeColors & { name: string }

export const THEME_COLOR_KEYS = [
  "barBg",
  "barName",
  "idle",
  "busy",
  "barText",
  "title",
  "prompt",
  "diffFile",
  "diffMeta",
  "diffHunk",
  "diffAdd",
  "diffDel",
  "userBg",
  "inputBg",
] as const satisfies readonly (keyof ThemeColors)[]

const DEFAULT_THEME: ThemeColors = {
  barBg: 236,
  barName: 231,
  idle: 114,
  busy: 221,
  barText: 252,
  title: 81,
  prompt: 114,
  diffFile: 231,
  diffMeta: 244,
  diffHunk: 81,
  diffAdd: 114,
  diffDel: 203,
  userBg: 236,
  inputBg: 235,
}

/** 내장 테마. 이름은 기존 croakcode 테마와 맞추되 256색 팔레트로 근사한다. */
export const THEMES: Record<string, ThemeColors> = {
  opencode: DEFAULT_THEME,
  tokyonight: {
    barBg: 17,
    barName: 189,
    idle: 114,
    busy: 221,
    barText: 111,
    title: 75,
    prompt: 114,
    diffFile: 189,
    diffMeta: 244,
    diffHunk: 75,
    diffAdd: 114,
    diffDel: 203,
  },
  gruvbox: {
    barBg: 235,
    barName: 223,
    idle: 142,
    busy: 214,
    barText: 246,
    title: 109,
    prompt: 142,
    diffFile: 223,
    diffMeta: 245,
    diffHunk: 109,
    diffAdd: 142,
    diffDel: 167,
  },
  nord: {
    barBg: 236,
    barName: 231,
    idle: 150,
    busy: 221,
    barText: 110,
    title: 111,
    prompt: 150,
    diffFile: 231,
    diffMeta: 243,
    diffHunk: 111,
    diffAdd: 150,
    diffDel: 174,
  },
  dracula: {
    barBg: 236,
    barName: 255,
    idle: 84,
    busy: 228,
    barText: 189,
    title: 141,
    prompt: 84,
    diffFile: 255,
    diffMeta: 244,
    diffHunk: 141,
    diffAdd: 84,
    diffDel: 203,
  },
  solarized: {
    barBg: 17,
    barName: 230,
    idle: 64,
    busy: 136,
    barText: 109,
    title: 33,
    prompt: 64,
    diffFile: 230,
    diffMeta: 240,
    diffHunk: 33,
    diffAdd: 64,
    diffDel: 160,
  },
  github: {
    barBg: 236,
    barName: 255,
    idle: 114,
    busy: 214,
    barText: 250,
    title: 75,
    prompt: 114,
    diffFile: 255,
    diffMeta: 244,
    diffHunk: 75,
    diffAdd: 114,
    diffDel: 203,
  },
  monokai: {
    barBg: 235,
    barName: 231,
    idle: 148,
    busy: 208,
    barText: 223,
    title: 81,
    prompt: 148,
    diffFile: 231,
    diffMeta: 244,
    diffHunk: 81,
    diffAdd: 148,
    diffDel: 197,
  },
  light: {
    barBg: 254,
    barName: 232,
    idle: 28,
    busy: 130,
    barText: 238,
    title: 25,
    prompt: 28,
    diffFile: 232,
    diffMeta: 245,
    diffHunk: 25,
    diffAdd: 28,
    diffDel: 160,
    userBg: 254,
    inputBg: 253,
  },
}

export type ThemeMode = "dark" | "light"

/** 내장 테마와 사용자 테마 이름을 합쳐 돌려준다. 사용자 테마가 같은 이름을 덮어쓴다. */
export function themeNames(custom: Record<string, ThemeColors> = {}): string[] {
  return [...Object.keys(THEMES), ...Object.keys(custom).filter((name) => !(name in THEMES))]
}

export function resolveTheme(
  name: string | undefined,
  overrides?: Partial<ThemeColors>,
  custom: Record<string, ThemeColors> = {},
): Theme {
  const key = name && (custom[name] || THEMES[name]) ? name : "opencode"
  return { ...DEFAULT_THEME, ...(custom[key] ?? THEMES[key]!), ...readColors(overrides), name: key }
}

const KEYBIND_DEFINITIONS = {
  app_exit: { default: "ctrl+q", description: "세션을 중단하고 TUI를 닫는다" },
  input_submit: { default: "enter", description: "입력한 내용을 보낸다" },
  prompt_submit_now: { default: "alt+s", description: "현재 답변을 중단하고 입력을 바로 보낸다" },
  input_newline: { default: "shift+enter,alt+enter", description: "입력창에 줄바꿈을 넣는다" },
  session_abort: { default: "escape", description: "진행 중인 모델 요청을 중단하고 세션은 유지한다" },
  input_backspace: { default: "backspace", description: "커서 앞 글자를 지운다" },
  input_delete: { default: "delete", description: "커서 뒤 글자를 지운다" },
  input_delete_or_exit: { default: "ctrl+d", description: "커서 뒤 글자를 지우고, 빈 입력이면 종료한다" },
  input_move_left: { default: "left", description: "커서를 왼쪽으로 옮긴다" },
  input_move_right: { default: "right", description: "커서를 오른쪽으로 옮긴다" },
  input_home: { default: "home,ctrl+a", description: "입력 줄 맨 앞으로 간다" },
  input_end: { default: "end,ctrl+e", description: "입력 줄 맨 뒤로 간다" },
  input_clear_after: { default: "ctrl+k", description: "커서 뒤를 지운다" },
  input_clear_before: { default: "ctrl+u", description: "커서 앞을 지운다" },
  history_prev: { default: "up", description: "이전 입력을 불러온다" },
  history_next: { default: "down", description: "다음 입력으로 돌아간다" },
  messages_page_up: { default: "pageup", description: "로그를 한 페이지 위로 스크롤한다" },
  messages_page_down: { default: "pagedown", description: "로그를 한 페이지 아래로 스크롤한다" },
  completion_accept: { default: "tab", description: "입력줄의 자동완성 제안을 수락한다" },
  permission_mode_toggle: { default: "shift+tab", description: "도구 자동 승인을 켜고 끈다" },
  agent_cycle: { default: "none", description: "다음 에이전트 역할로 바꾼다(기본 미바인딩)" },
  session_share: { default: "none", description: "세션 공유를 요청한다(외부 업로드는 거부된다)" },
  session_unshare: { default: "none", description: "세션 공유 해제를 요청한다" },
  messages_copy: { default: "none", description: "마지막 assistant 메시지를 클립보드에 복사한다" },
  session_copy: { default: "none", description: "세션 트랜스크립트를 클립보드에 복사한다" },
  display_thinking: { default: "ctrl+r", description: "AI 작업 내역(사고)을 펼치거나 접는다" },
  sidebar_toggle: { default: "tab", description: "사이드바를 열고 닫는다(자동완성 메뉴가 없을 때)" },
  which_key_toggle: { default: "ctrl+alt+k", description: "which-key 키바인드 패널을 열고 닫는다" },
  which_key_close: { default: "escape,q", description: "which-key 패널을 닫는다" },
  which_key_scroll_up: { default: "up,k", description: "which-key 패널을 한 줄 위로 스크롤한다" },
  which_key_scroll_down: { default: "down,j", description: "which-key 패널을 한 줄 아래로 스크롤한다" },
  which_key_page_up: { default: "pageup", description: "which-key 패널을 한 페이지 위로 스크롤한다" },
  which_key_page_down: { default: "pagedown", description: "which-key 패널을 한 페이지 아래로 스크롤한다" },
  image_paste: { default: "ctrl+v", description: "클립보드 이미지를 첨부한다" },
  palette_open: { default: "ctrl+g", description: "명령 팔레트를 연다" },
  stash_save: { default: "ctrl+s", description: "현재 입력을 stash에 보관한다" },
  stash_pop: { default: "ctrl+p", description: "마지막 stash를 복원한다" },
  stash_list: { default: "ctrl+o", description: "stash 목록을 연다" },
  input_editor: { default: "ctrl+x", description: "$VISUAL/$EDITOR로 현재 입력을 편집한다" },
  viewer_close: { default: "q,escape,ctrl+c", description: "뷰어를 닫는다" },
  viewer_scroll_down: { default: "j,down", description: "뷰어를 한 줄 아래로 스크롤한다" },
  viewer_scroll_up: { default: "k,up", description: "뷰어를 한 줄 위로 스크롤한다" },
  viewer_page_down: { default: "space,pagedown", description: "뷰어를 한 페이지 아래로 스크롤한다" },
  viewer_page_up: { default: "pageup", description: "뷰어를 한 페이지 위로 스크롤한다" },
  dialog_close: { default: "q,escape,ctrl+c", description: "대화상자를 닫는다" },
  dialog_select: { default: "enter", description: "대화상자에서 선택한다" },
  dialog_up: { default: "up,k", description: "대화상자 선택을 위로 옮긴다" },
  dialog_down: { default: "down,j", description: "대화상자 선택을 아래로 옮긴다" },
  dialog_page_up: { default: "pageup", description: "대화상자 목록을 한 페이지 위로 스크롤한다" },
  dialog_page_down: { default: "pagedown", description: "대화상자 목록을 한 페이지 아래로 스크롤한다" },
} as const

export type KeybindAction = keyof typeof KEYBIND_DEFINITIONS
export type Keybinds = Record<KeybindAction, string>

export const EDITOR_ACTIONS = [
  ...Object.keys(KEYBIND_DEFINITIONS).filter(
    (action) => !action.startsWith("viewer_") && !action.startsWith("which_key_") && !action.startsWith("dialog_"),
  ),
  "which_key_toggle",
] as KeybindAction[]
export const VIEWER_ACTIONS = Object.keys(KEYBIND_DEFINITIONS).filter((action) =>
  action.startsWith("viewer_"),
) as KeybindAction[]
export const WHICH_KEY_ACTIONS = Object.keys(KEYBIND_DEFINITIONS).filter((action) =>
  action.startsWith("which_key_"),
) as KeybindAction[]
export const DIALOG_ACTIONS = Object.keys(KEYBIND_DEFINITIONS).filter((action) =>
  action.startsWith("dialog_"),
) as KeybindAction[]

export function keybindActions(): Array<{ action: KeybindAction; default: string; description: string }> {
  return (Object.entries(KEYBIND_DEFINITIONS) as Array<[KeybindAction, { default: string; description: string }]>).map(
    ([action, definition]) => ({ action, ...definition }),
  )
}

export function defaultKeybinds(): Keybinds {
  return Object.fromEntries(
    Object.entries(KEYBIND_DEFINITIONS).map(([action, definition]) => [action, definition.default]),
  ) as Keybinds
}

export type TuiConfig = {
  theme: string
  mode?: ThemeMode
  /** UI 언어. 없으면 CROAKCODE_TUI_LANG/로캘을 보고 한국어로 기본 설정한다. */
  language?: "ko" | "en"
  colors?: Partial<ThemeColors>
  keybinds: Keybinds
  /** `themes/*.json`에서 읽은 사용자 테마. 내장 테마를 같은 이름으로 덮어쓸 수 있다. */
  themes?: Record<string, ThemeColors>
  /** 마우스 캡처 사용 여부(기본 true). */
  mouse?: boolean
  /** `agent_cycle` 키바인드를 눌렀을 때 역할을 바꿀지 여부(기본 true). 기본 키바인드는 `none`이다. */
  agentCycle?: boolean
  /** 빈 세션에서 시작 안내(런치패드)를 보여 줄지 여부(기본 true). */
  launchpad?: boolean
  /** 세션 중 사이드바를 켜 둘지 여부(기본 false). Tab(자동완성 메뉴가 없을 때)은 이 값을 뒤집는다. */
  sidebar?: boolean
  /** 슬래시/@ 인라인 후보와 Tab 다음 행동 제안을 표시할지 여부(기본 false). */
  autocomplete?: boolean
  /** 사용자가 지정한 프롬프트 단축키. 키 토큰 → 삽입할 텍스트. 기본값은 없다. */
  promptShortcuts?: Record<string, string>
}

export function defaultTuiConfig(): TuiConfig {
  return {
    theme: "opencode",
    mode: "dark",
    keybinds: defaultKeybinds(),
    themes: {},
    mouse: true,
    agentCycle: true,
    launchpad: true,
    sidebar: false,
    autocomplete: false,
  }
}

const KEY_ALIASES: Record<string, string> = {
  esc: "escape",
  return: "enter",
  del: "delete",
  ins: "insert",
  pgup: "pageup",
  pgdn: "pagedown",
  spacebar: "space",
  period: ".",
  comma: ",",
  slash: "/",
  minus: "-",
  plus: "+",
}

const MODIFIER_ORDER = ["ctrl", "alt", "shift", "meta", "super"]

function canonicalModifiers(parts: string[]): string[] {
  const mods = parts.map((part) =>
    part === "control" ? "ctrl" : part === "opt" ? "alt" : part === "cmd" || part === "command" ? "super" : part,
  )
  return [...new Set(mods)].sort((a, b) => {
    const ai = MODIFIER_ORDER.indexOf(a)
    const bi = MODIFIER_ORDER.indexOf(b)
    return (ai === -1 ? MODIFIER_ORDER.length : ai) - (bi === -1 ? MODIFIER_ORDER.length : bi)
  })
}

export function normalizeKeyToken(token: string): string {
  const value = token.trim().toLowerCase()
  if (!value) return ""
  if (KEY_ALIASES[value]) return KEY_ALIASES[value]
  const parts = value.split("+").filter(Boolean)
  if (parts.length <= 1) return KEY_ALIASES[value] ?? value
  const key = parts[parts.length - 1]!
  const mods = canonicalModifiers(parts.slice(0, -1))
  return [...mods, KEY_ALIASES[key] ?? key].join("+")
}

/** "ctrl+s, alt+s" 같은 설정을 정규화된 키 목록으로 바꾼다. "none"은 빈 목록이다. */
export function parseKeybind(value: string | undefined): string[] {
  if (!value || value.trim().toLowerCase() === "none") return []
  return value
    .split(",")
    .map(normalizeKeyToken)
    .filter(Boolean)
}

const SEQUENCE_KEYS: Record<string, string> = {
  "\x1b[13;2u": "shift+enter",
  "\x1b[27;2;13~": "shift+enter",
  "\x1b[A": "up",
  "\x1b[B": "down",
  "\x1b[C": "right",
  "\x1b[D": "left",
  "\x1b[H": "home",
  "\x1b[F": "end",
  "\x1bOH": "home",
  "\x1bOF": "end",
  "\x1bOA": "up",
  "\x1bOB": "down",
  "\x1bOC": "right",
  "\x1bOD": "left",
  "\x1b[1~": "home",
  "\x1b[3~": "delete",
  "\x1b[4~": "end",
  "\x1b[5~": "pageup",
  "\x1b[6~": "pagedown",
  "\x1b[Z": "shift+tab",
}

/** 터미널 원시 시퀀스를 설정과 비교할 수 있는 키 이름으로 바꾼다. */
export function keyFromSequence(sequence: string): string {
  const known = SEQUENCE_KEYS[sequence]
  if (known) return known
  if (sequence.length === 1) {
    const code = sequence.charCodeAt(0)
    if (code === 0) return "ctrl+space"
    if (code === 8 || code === 127) return "backspace"
    if (code === 9) return "tab"
    if (code === 10 || code === 13) return "enter"
    if (code === 27) return "escape"
    if (code >= 1 && code <= 26) return `ctrl+${String.fromCharCode(96 + code)}`
    if (code >= 28 && code <= 31) return `ctrl+${["\\", "]", "^", "_"][code - 28]}`
    if (sequence === " ") return "space"
    if (sequence >= "A" && sequence <= "Z") return `shift+${sequence.toLowerCase()}`
    return sequence.toLowerCase()
  }
  if (sequence.startsWith("\x1b") && sequence.length === 2) {
    return normalizeKeyToken(`alt+${keyFromSequence(sequence[1]!)}`)
  }
  return sequence
}

export function matchAction(
  key: string,
  bindings: Keybinds,
  actions: readonly KeybindAction[] = [...EDITOR_ACTIONS, ...VIEWER_ACTIONS],
): KeybindAction | undefined {
  for (const action of actions) {
    if (parseKeybind(bindings[action]).includes(key)) return action
  }
  return undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

/** 프롬프트 단축키로 삽입할 수 있는 텍스트의 최대 길이. */
const PROMPT_SHORTCUT_MAX_LENGTH = 4096

/**
 * 프롬프트 단축키 키 토큰을 정규화한다. 현재 터미널 파서가 보고할 수 있는
 * alt+ASCII 글자/숫자, ctrl+ASCII 글자만 허용하고 나머지는 undefined.
 */
function normalizePromptShortcutKey(token: string): string | undefined {
  const key = normalizeKeyToken(token)
  return /^(?:alt\+[a-z0-9]|ctrl\+[a-z])$/.test(key) ? key : undefined
}

/**
 * 프롬프트 단축키로 삽입할 텍스트를 검증한다. 비문자열, 공백뿐인 값,
 * LF/탭 외의 제어 문자, 길이 초과는 undefined. CRLF는 LF로 정규화한다.
 */
function normalizePromptShortcutText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const text = value.replace(/\r\n/g, "\n")
  if (text.trim().length === 0) return undefined
  if (text.length > PROMPT_SHORTCUT_MAX_LENGTH) return undefined
  if (/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(text)) return undefined
  return text
}

function readColors(value: unknown): Partial<ThemeColors> {
  if (!isRecord(value)) return {}
  const colors: Partial<ThemeColors> = {}
  for (const key of THEME_COLOR_KEYS) {
    const color = value[key]
    if (typeof color === "number" && Number.isInteger(color) && color >= 0 && color <= 255) {
      colors[key] = color
    }
  }
  return colors
}

/** 문자열 안의 주석은 건드리지 않고 // 와 /* *\/ 주석만 제거한다. */
export function stripJsonComments(text: string): string {
  let out = ""
  let inString = false
  let escaped = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    const next = text[i + 1]
    if (inString) {
      out += ch
      if (escaped) escaped = false
      else if (ch === "\\") escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      out += ch
      continue
    }
    if (ch === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i++
      out += "\n"
      continue
    }
    if (ch === "/" && next === "*") {
      i += 2
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++
      i++
      continue
    }
    out += ch
  }
  return out
}

export function parseTuiConfig(raw: unknown): TuiConfig {
  const config = defaultTuiConfig()
  if (!isRecord(raw)) return config

  if (raw.mode === "dark" || raw.mode === "light") config.mode = raw.mode
  if (raw.language === "ko" || raw.language === "en") config.language = raw.language
  else if (raw.language === "korean" || raw.language === "kr") config.language = "ko"
  else if (raw.language === "english" || raw.language === "en-US" || raw.language === "en_US") config.language = "en"

  const themeValue = raw.theme
  if (typeof themeValue === "string") {
    config.theme = themeValue
  } else if (isRecord(themeValue)) {
    if (typeof themeValue.name === "string") config.theme = themeValue.name
    if (themeValue.mode === "dark" || themeValue.mode === "light") config.mode = themeValue.mode
    const colors = readColors(themeValue.colors)
    if (Object.keys(colors).length > 0) config.colors = colors
  }
  const colors = readColors(raw.colors)
  if (Object.keys(colors).length > 0) config.colors = { ...config.colors, ...colors }
  if (typeof raw.mouse === "boolean") config.mouse = raw.mouse
  if (typeof raw.agentCycle === "boolean") config.agentCycle = raw.agentCycle
  if (typeof raw.launchpad === "boolean") config.launchpad = raw.launchpad
  if (typeof raw.sidebar === "boolean") config.sidebar = raw.sidebar
  if (typeof raw.autocomplete === "boolean") config.autocomplete = raw.autocomplete

  if (isRecord(raw.promptShortcuts)) {
    const shortcuts: Record<string, string> = {}
    for (const [token, value] of Object.entries(raw.promptShortcuts)) {
      const key = normalizePromptShortcutKey(token)
      if (!key) continue
      const text = normalizePromptShortcutText(value)
      if (text === undefined) continue
      shortcuts[key] = text
    }
    if (Object.keys(shortcuts).length > 0) config.promptShortcuts = shortcuts
  }

  if (isRecord(raw.keybinds)) {
    for (const [action, value] of Object.entries(raw.keybinds)) {
      if (!(action in KEYBIND_DEFINITIONS)) continue
      if (typeof value === "string") config.keybinds[action as KeybindAction] = value
    }
  }
  return config
}

const THEME_FILE_TOKENS: ReadonlyArray<readonly [keyof ThemeColors, readonly string[]]> = [
  ["barBg", ["backgroundPanel", "background", "barBg"]],
  ["barName", ["text", "barName"]],
  ["idle", ["success", "idle"]],
  ["busy", ["warning", "busy"]],
  ["barText", ["textMuted", "barText"]],
  ["title", ["primary", "accent", "title"]],
  ["prompt", ["secondary", "primary", "prompt"]],
  ["diffFile", ["text", "diffFile"]],
  ["diffMeta", ["textMuted", "diffMeta"]],
  ["diffHunk", ["diffHunkHeader", "diffContext", "info", "diffHunk"]],
  ["diffAdd", ["diffAdded", "success", "diffAdd"]],
  ["diffDel", ["diffRemoved", "error", "diffDel"]],
]

const XTERM_CUBE = [0, 95, 135, 175, 215, 255] as const

function xtermColor(index: number): [number, number, number] {
  if (index >= 232) {
    const level = 8 + (index - 232) * 10
    return [level, level, level]
  }
  const n = index - 16
  return [XTERM_CUBE[Math.floor(n / 36)]!, XTERM_CUBE[Math.floor((n % 36) / 6)]!, XTERM_CUBE[n % 6]!]
}

/** `#rrggbb`/`#rgb`/`#rrggbbaa` 색을 xterm 256색 팔레트에서 가장 가까운 번호로 바꾼다. */
export function hexTo256(hex: string): number | undefined {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(hex.trim())
  if (!match) return undefined
  let value = match[1]!
  if (value.length === 3) value = [...value].map((ch) => ch + ch).join("")
  if (value.length === 8) value = value.slice(0, 6)
  const r = Number.parseInt(value.slice(0, 2), 16)
  const g = Number.parseInt(value.slice(2, 4), 16)
  const b = Number.parseInt(value.slice(4, 6), 16)
  let best = 16
  let bestDistance = Number.POSITIVE_INFINITY
  for (let i = 16; i <= 255; i++) {
    const [cr, cg, cb] = xtermColor(i)
    const distance = (r - cr) ** 2 + (g - cg) ** 2 + (b - cb) ** 2
    if (distance < bestDistance) {
      best = i
      bestDistance = distance
    }
  }
  return best
}

function resolveThemeColor(
  value: unknown,
  defs: Record<string, unknown>,
  mode: ThemeMode,
  seen: Set<string> = new Set(),
): number | undefined {
  if (typeof value === "number") {
    return Number.isInteger(value) && value >= 0 && value <= 255 ? value : undefined
  }
  if (typeof value === "string") {
    const token = value.trim()
    if (!token || token === "transparent" || token === "none") return undefined
    if (/^\d+$/.test(token)) {
      const n = Number(token)
      return n >= 0 && n <= 255 ? n : undefined
    }
    const def = defs[token]
    if (def !== undefined && !seen.has(token)) {
      seen.add(token)
      return resolveThemeColor(def, defs, mode, seen)
    }
    return hexTo256(token)
  }
  if (isRecord(value)) {
    return resolveThemeColor(value[mode] ?? value.dark ?? value.light, defs, mode, seen)
  }
  return undefined
}

/**
 * 업스트림 테마 JSON(`defs` + `theme`) 또는 `colors` 형식을 256색 토큰으로 바꾼다.
 * 인식 가능한 색이 하나도 없으면 undefined를 돌려 사용자 테마로 등록하지 않는다.
 */
export function themeColorsFromJson(raw: unknown, mode: ThemeMode = "dark"): ThemeColors | undefined {
  if (!isRecord(raw)) return undefined
  const defs = isRecord(raw.defs) ? raw.defs : {}
  const scope = isRecord(raw.colors) ? raw.colors : isRecord(raw.theme) ? raw.theme : raw
  const colors: ThemeColors = { ...DEFAULT_THEME }
  let found = false
  for (const [target, sources] of THEME_FILE_TOKENS) {
    for (const source of sources) {
      const value = resolveThemeColor(scope[source], defs, mode)
      if (value !== undefined) {
        colors[target] = value
        found = true
        break
      }
    }
  }
  return found ? colors : undefined
}

/** 전역 테마 디렉터리와 cwd에서 위로 올라가며 찾은 프로젝트 `.croakcode/themes`를 돌려준다. */
export function themeDirs(cwd = process.cwd()): string[] {
  const dirs = [join(dirname(tuiFile()), "themes")]
  const chain: string[] = []
  let current = resolvePath(cwd)
  while (true) {
    chain.push(join(current, ".croakcode", "themes"))
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return [...dirs, ...chain.reverse()]
}

export function loadThemeFiles(dirs: readonly string[], mode: ThemeMode = "dark"): Record<string, ThemeColors> {
  const themes: Record<string, ThemeColors> = {}
  for (const dir of dirs) {
    if (!existsSync(dir)) continue
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!(entry.isFile() || entry.isSymbolicLink()) || !entry.name.endsWith(".json")) continue
      try {
        const raw = JSON.parse(stripJsonComments(readFileSync(join(dir, entry.name), "utf8")))
        const colors = themeColorsFromJson(raw, mode)
        if (colors) themes[entry.name.slice(0, -5)] = colors
      } catch {
        // 깨진 테마 파일은 건너뛴다.
      }
    }
  }
  return themes
}

export function loadTuiConfig(file = tuiFile(), cwd = process.cwd()): TuiConfig {
  let config = defaultTuiConfig()
  if (existsSync(file)) {
    try {
      config = parseTuiConfig(JSON.parse(stripJsonComments(readFileSync(file, "utf8"))))
    } catch {
      config = defaultTuiConfig()
    }
  }
  config.themes = loadThemeFiles(themeDirs(cwd), config.mode ?? "dark")
  return config
}
