import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, extname, join, resolve } from "node:path"
import { configPlugin, type ConfigPlugin } from "./config"
import { dataDir, tuiFile } from "./paths"
import { installedPluginDirectory, isPathPluginSpec, pluginEntrypoint } from "./plugin-spec"
import { stripJsonComments } from "./tui-config"

/**
 * `.croakcode/tui.json`(또는 전역 `tui.json`)의 `plugin` 배열 로더.
 *
 * upstream TUI 플러그인 계약 중 next/의 줄 기반 TUI가 실제로 쓸 수 있는 부분만
 * 연결한다: `export default { id, tui }` 모듈을 import하고 `tui(api, options)`를
 * 호출한 뒤 슬래시 명령과 텍스트 슬롯(`sidebar_content` 등)을 모은다. 슬롯이
 * JSX 엘리먼트를 돌려주면 렌더하지 않는다(next/에는 JSX 렌더러가 없다).
 * 프로젝트 설정의 플러그인은 서버 플러그인과 같은 신뢰 옵트인을 따른다.
 */

export type TuiPluginToast = {
  title?: string
  message: string
  variant?: "info" | "warning" | "error"
  duration?: number
}

export type TuiPluginCommand = {
  /** keymap 명령 이름(`croak.login`). */
  name?: string
  /** `/login` 처럼 슬래시로 실행할 이름. */
  slashName?: string
  run: (args: string) => unknown | Promise<unknown>
}

export type TuiSlotProps = { session_id?: string; message_id?: string }
export type TuiSlotContent = string | Array<string | null | undefined> | null | undefined
export type TuiSlot = (context: unknown, props: TuiSlotProps) => TuiSlotContent

export type TuiSlotRegistration = {
  order?: number
  slots: Record<string, TuiSlot>
}

/** 플러그인 이벤트. 서버 `PluginEvent`와 같은 모양(type + properties)을 쓴다. */
export type TuiPluginEvent = { type: string; properties: Record<string, unknown> }

/** 플러그인별 영속 키-값 저장소. 값은 JSON으로 직렬화한다. */
export type TuiPluginKV = {
  ready: boolean
  get<T = unknown>(key: string, fallback?: T): T | undefined
  set(key: string, value: unknown): void
}

/** 세션이 TUI 플러그인에 노출하는 현재 스냅샷. */
export type TuiSessionSnapshot = {
  /** 업스트림 TUI Message 모양(id·role·time·model/tokens)으로 편 message 목록. */
  messages?: readonly Record<string, unknown>[]
  /** 메시지 id 별 Part 목록. `api.state.part(messageID)`가 읽는다. */
  parts?: Readonly<Record<string, readonly unknown[]>>
  todo?: readonly unknown[]
  diff?: readonly unknown[]
  permission?: readonly unknown[]
  question?: readonly unknown[]
  status?: "idle" | "busy"
}

/** `bindState`로 TUI가 넘기는 현재 세션 접근자. 값은 그릴 때마다 읽는다. */
export type TuiPluginStateBinding = {
  sessionID?: string
  title?: () => string | undefined
  cwd?: () => string | undefined
  status?: () => "idle" | "busy"
  messages?: () => readonly unknown[]
  part?: (messageID: string) => readonly unknown[]
  todo?: () => readonly unknown[]
  diff?: () => readonly unknown[]
  permission?: () => readonly unknown[]
  question?: () => readonly unknown[]
  lsp?: () => readonly unknown[]
  mcp?: () => readonly unknown[]
  prompt?: (text: string) => void | Promise<void>
  abort?: () => boolean | void
}

export type TuiPluginState = {
  /** 세션 상태가 연결됐는지. `bindState` 전에는 false. */
  readonly ready: boolean
  config: Record<string, unknown>
  provider: readonly unknown[]
  path: Record<string, unknown>
  vcs: unknown
  part(messageID: string): readonly unknown[]
  session: {
    count(): number
    get(id?: string): Record<string, unknown> | undefined
    messages(id?: string): readonly unknown[]
    status(id?: string): { type: "idle" | "busy" | "retry" } | undefined
    diff(id?: string): readonly unknown[]
    todo(id?: string): readonly unknown[]
    permission(id?: string): readonly unknown[]
    question(id?: string): readonly unknown[]
  }
  lsp(): readonly unknown[]
  mcp(): readonly unknown[]
}

export type TuiPluginApi = {
  client: {
    tui: {
      showToast(input: { body: TuiPluginToast & { variant?: "info" | "warning" | "error" } }): void | Promise<void>
    }
    session: {
      /** 자식 세션 목록. next/ 줄 TUI는 자식 세션을 노출하지 않아 빈 배열이다. */
      children(input?: { sessionID?: string }): { data: unknown[] }
      abort(input?: { sessionID?: string }): Promise<boolean>
      prompt(input?: { sessionID?: string; parts?: unknown }): Promise<void>
      promptAsync(input?: { sessionID?: string; parts?: unknown }): Promise<void>
    }
  }
  ui: {
    toast(input: TuiPluginToast | string): void
    /** next/에는 JSX 렌더러가 없어 다이얼로그는 받기만 하고 그리지 않는다. */
    dialog: {
      replace(view: unknown): () => void
      push(view: unknown): () => void
      pop(): void
      clear(): void
    }
    DialogPrompt: unknown
    DialogAlert: unknown
    DialogSelect: unknown
    DialogConfirm: unknown
  }
  slots: {
    register(registration: TuiSlotRegistration): string
  }
  keymap: {
    /** 등록을 해제하는 함수를 돌려준다(업스트림 registerLayer와 같은 계약). */
    registerLayer(layer: { commands?: TuiPluginCommand[] }): () => void
    dispatchCommand(name: string): void | Promise<void>
  }
  permission: {
    mode(): string
  }
  event: {
    /** `type`이 일치하는 이벤트(또는 `*`)를 구독한다. 해제 함수를 돌려준다. */
    on(type: string, handler: (event: TuiPluginEvent) => void): () => void
  }
  route: {
    readonly current: Record<string, unknown>
    /** next/ 줄 TUI에는 라우트 화면이 없어 등록만 받고 해제 함수를 돌려준다. */
    register(routes: ReadonlyArray<Record<string, unknown>>): () => void
    navigate(name: string, params?: Record<string, unknown>): void
  }
  lifecycle: {
    /** 플러그인 정리 시(dispose) abort 된다. */
    signal: AbortSignal
    onDispose(fn: () => void | Promise<void>): () => void
  }
  state: TuiPluginState
  kv: TuiPluginKV
  theme: {
    current: Record<string, unknown>
  }
}

type TuiPluginShared = {
  state: { binding: TuiPluginStateBinding | null }
  route: { current: Record<string, unknown> }
  events: Array<{ type: string; handler: (event: TuiPluginEvent) => void }>
  lifecycle: AbortController
}

export type TuiPluginError = { file: string; message: string }
export type TuiPluginSkip = { file: string; reason: "untrusted" | "duplicate" | "jsx_unsupported" }

export type LoadedTuiPlugins = {
  commands: TuiPluginCommand[]
  slots: TuiSlotRegistration[]
  files: string[]
  errors: TuiPluginError[]
  skipped: TuiPluginSkip[]
  /** 세션 이벤트를 구독 중인 플러그인에 전달한다(동기, 예외는 격리). */
  emitEvent(event: TuiPluginEvent): void
  /** 현재 세션 상태를 연결한다. TUI 종료 시 null로 해제한다. */
  bindState(binding: TuiPluginStateBinding | null): void
  dispose(): Promise<void>
}

export type LoadTuiPluginsOptions = {
  cwd?: string
  /** 파일 탐색 대신 직접 넘길 plugin 항목(테스트/호출자 주입). */
  entries?: ConfigPlugin[]
  /** 플러그인이 보낸 토스트. TUI가 준비되기 전이면 호출자가 모아 둔다. */
  toast?: (toast: TuiPluginToast) => void
  /** `api.permission.mode()`가 돌려줄 값. 기본 `ask`. */
  permissionMode?: () => string
  /** `api.kv` 저장 파일. 테스트에서 임시 경로를 주입한다. */
  kvFile?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function projectTrusted(): boolean {
  return process.env.CROAKCODE_TRUST_PROJECT_PLUGINS === "1"
}

/**
 * 기존 croakcode(upstream)의 사용자 전역 TUI 설정 디렉터리(`~/.croakcode`).
 * 여기 있는 `tui.json`은 설치본에서 늘 써 오던 전역 설정이라 프로젝트로 취급하지 않는다.
 */
function legacyGlobalTuiDir(): string {
  return join(homedir(), ".croakcode")
}

function globalTuiFiles(): string[] {
  const explicit = process.env.CROAKCODE_TUI_CONFIG?.trim()
  if (explicit) return [resolve(explicit)]
  const dir = dirname(tuiFile())
  const files = [join(dir, "tui.jsonc"), join(dir, "tui.json")]
  // 데이터 디렉터리와 다른 위치에 있는 기존 전역 설정도 사용자 설정으로 읽는다.
  const legacy = legacyGlobalTuiDir()
  if (resolve(legacy) !== resolve(dir)) files.push(join(legacy, "tui.jsonc"), join(legacy, "tui.json"))
  return files
}

function projectTuiFiles(cwd: string): string[] {
  const chain: string[] = []
  // `~/.croakcode`는 전역 설정이다. 홈에서는 프로젝트 설정을 찾지 않는다.
  const home = resolve(homedir())
  let dir = resolve(cwd)
  while (true) {
    if (dir !== home) {
      chain.push(join(dir, ".croakcode", "tui.jsonc"))
      chain.push(join(dir, ".croakcode", "tui.json"))
    }
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  // 가까운 디렉터리 → 루트 순. 같은 id는 먼저 로드한(가까운) 항목을 남긴다.
  return chain
}

function readPluginEntries(
  file: string,
  scope: "global" | "project",
): { entries: ConfigPlugin[]; error?: string } {
  if (!existsSync(file)) return { entries: [] }
  try {
    const raw = JSON.parse(stripJsonComments(readFileSync(file, "utf8"))) as unknown
    if (!isRecord(raw) || !Array.isArray(raw.plugin)) return { entries: [] }
    const entries: ConfigPlugin[] = []
    for (const value of raw.plugin) {
      const parsed = configPlugin(value, file, scope)
      if (parsed) entries.push(parsed)
    }
    return { entries }
  } catch (error) {
    return { entries: [], error: messageOf(error) }
  }
}

/** 전역·프로젝트 `tui.json`의 plugin 항목을 가까운 순서로 모은다. */
export function discoverTuiPlugins(
  cwd = process.cwd(),
  options: { errors?: TuiPluginError[] } = {},
): ConfigPlugin[] {
  const files: Array<{ file: string; scope: "global" | "project" }> = [
    ...globalTuiFiles().map((file) => ({ file, scope: "global" as const })),
    ...projectTuiFiles(cwd).map((file) => ({ file, scope: "project" as const })),
  ]
  const seen = new Set<string>()
  const entries: ConfigPlugin[] = []
  for (const { file, scope } of files) {
    const key = resolve(file)
    if (seen.has(key)) continue
    seen.add(key)
    const result = readPluginEntries(file, scope)
    if (result.error) options.errors?.push({ file, message: result.error })
    entries.push(...result.entries)
  }
  return entries
}

/** next TUI에는 JSX/Solid 렌더러가 없어 upstream opentui 플러그인은 불러오지 않는다. */
function isJsxTuiPlugin(file: string): boolean {
  const ext = extname(file).toLowerCase()
  if (ext === ".tsx" || ext === ".jsx") return true
  if (ext !== ".ts" && ext !== ".js" && ext !== ".mjs" && ext !== ".mts") return false
  try {
    return /@opentui\/solid|from\s+["'](?:solid-js|@opentui)/.test(readFileSync(file, "utf8"))
  } catch {
    return false
  }
}

function pluginTui(mod: unknown): ((api: TuiPluginApi, options?: Record<string, unknown>) => unknown) | null {
  if (!mod || (typeof mod !== "object" && typeof mod !== "function")) return null
  const record = mod as Record<string, unknown>
  const fallback = record.default
  if (isRecord(fallback) && typeof fallback.tui === "function") {
    return fallback.tui as (api: TuiPluginApi, options?: Record<string, unknown>) => unknown
  }
  if (typeof record.tui === "function") {
    return record.tui as (api: TuiPluginApi, options?: Record<string, unknown>) => unknown
  }
  return null
}

function pluginIdentity(mod: unknown, file: string): string {
  const id = (mod as { default?: { id?: unknown } } | null)?.default?.id
  if (typeof id === "string" && id.trim()) return id.trim()
  return basename(file, extname(file))
}

function pluginOptions(mod: unknown): Record<string, unknown> | undefined {
  const fallback = (mod as { default?: unknown } | null)?.default
  const options = isRecord(fallback) ? fallback.options : undefined
  return isRecord(options) ? (options as Record<string, unknown>) : undefined
}

type TuiKvFile = Record<string, Record<string, unknown>>

function readKvFile(file: string): TuiKvFile {
  if (!existsSync(file)) return {}
  try {
    const value = JSON.parse(readFileSync(file, "utf8")) as unknown
    return isRecord(value) ? (value as TuiKvFile) : {}
  } catch {
    return {}
  }
}

function writeKvFile(file: string, value: TuiKvFile): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  // 같은 디렉터리에 쓴 뒤 rename 해 중간에 깨진 JSON 이 남지 않게 한다.
  const temporary = `${file}.${process.pid}.tmp`
  writeFileSync(temporary, JSON.stringify(value), { encoding: "utf8", mode: 0o600 })
  renameSync(temporary, file)
}

function unsafeKvKey(key: string): boolean {
  return key === "__proto__" || key === "constructor" || key === "prototype"
}

/** 플러그인 id 별로 분리된 작은 JSON 키-값 저장소. */
function createKv(file: string, identity: string): TuiPluginKV {
  // id 자체가 프로토타입 키여도 안전하도록 네임스페이스를 붙인다.
  const namespace = `plugin:${identity}`
  return {
    ready: true,
    get<T = unknown>(key: string, fallback?: T): T | undefined {
      if (!key || unsafeKvKey(key)) return fallback
      const data = readKvFile(file)
      const bucket = data[namespace]
      if (!isRecord(bucket)) return fallback
      const value = bucket[key]
      return value === undefined ? fallback : (value as T)
    },
    set(key: string, value: unknown): void {
      if (!key || unsafeKvKey(key)) return
      // 직렬화할 수 없는 값은 플러그인 실수이므로 그대로 알린다.
      if (value !== undefined) JSON.stringify(value)
      const data = readKvFile(file)
      const existing = data[namespace]
      const bucket = isRecord(existing) ? existing : Object.create(null)
      if (value === undefined) delete bucket[key]
      else bucket[key] = value
      if (Object.keys(bucket).length === 0) delete data[namespace]
      else data[namespace] = bucket
      writeKvFile(file, data)
    },
  }
}

/** prompt/promptAsync 인자에서 텍스트 파트만 뽑는다. */
function promptText(input: { parts?: unknown; text?: unknown } | undefined): string {
  if (!input) return ""
  if (typeof input.text === "string") return input.text
  if (typeof input.parts === "string") return input.parts
  if (!Array.isArray(input.parts)) return ""
  return input.parts
    .map((part) => (isRecord(part) && part.type === "text" && typeof part.text === "string" ? part.text : ""))
    .filter(Boolean)
    .join("\n")
}

function createApi(
  out: LoadedTuiPlugins,
  cleanups: Array<() => void | Promise<void>>,
  options: LoadTuiPluginsOptions,
  shared: TuiPluginShared,
  identity: string,
): TuiPluginApi {
  const dispatch = async (name: string, args = ""): Promise<void> => {
    const command = out.commands.find((item) => item.name === name)
    if (command) await command.run(args)
  }
  const bindingFor = (id?: string): TuiPluginStateBinding | null => {
    const binding = shared.state.binding
    if (!binding) return null
    if (id && binding.sessionID && id !== binding.sessionID) return null
    return binding
  }
  const sessionState = (): Record<string, unknown> | undefined => {
    const binding = shared.state.binding
    if (!binding?.sessionID) return undefined
    return {
      id: binding.sessionID,
      title: binding.title?.(),
      directory: binding.cwd?.(),
    }
  }
  const sendPrompt = async (input?: { sessionID?: string; parts?: unknown; text?: unknown }) => {
    const binding = bindingFor(input?.sessionID)
    const text = promptText(input)
    if (!binding?.prompt || !text) return
    await binding.prompt(text)
  }
  return {
    client: {
      tui: {
        showToast(input) {
          if (input?.body?.message) options.toast?.(input.body)
        },
      },
      session: {
        children() {
          return { data: [] }
        },
        async abort(input) {
          const binding = bindingFor(input?.sessionID)
          if (!binding?.abort) return false
          return Boolean(await binding.abort())
        },
        prompt: sendPrompt,
        promptAsync: sendPrompt,
      },
    },
    ui: {
      toast(input) {
        const toast = typeof input === "string" ? { message: input } : input
        if (toast?.message) options.toast?.(toast)
      },
      dialog: {
        replace() {
          return () => {}
        },
        push() {
          return () => {}
        },
        pop() {},
        clear() {},
      },
      DialogPrompt: undefined,
      DialogAlert: undefined,
      DialogSelect: undefined,
      DialogConfirm: undefined,
    },
    slots: {
      register(registration) {
        if (registration?.slots) out.slots.push(registration)
        return `slot-${out.slots.length}`
      },
    },
    keymap: {
      registerLayer(layer) {
        const added: TuiPluginCommand[] = []
        for (const command of layer?.commands ?? []) {
          if (typeof command?.run !== "function") continue
          const slashName = typeof command.slashName === "string" ? command.slashName.trim() : ""
          const entry = { ...command, ...(slashName ? { slashName } : {}) }
          added.push(entry)
          out.commands.push(entry)
        }
        return () => {
          for (const command of added) {
            const index = out.commands.indexOf(command)
            if (index >= 0) out.commands.splice(index, 1)
          }
        }
      },
      dispatchCommand(name) {
        return dispatch(name)
      },
    },
    permission: {
      mode() {
        return options.permissionMode?.() ?? "ask"
      },
    },
    event: {
      on(type, handler) {
        if (typeof handler !== "function") return () => {}
        const entry = { type, handler }
        shared.events.push(entry)
        return () => {
          const index = shared.events.indexOf(entry)
          if (index >= 0) shared.events.splice(index, 1)
        }
      },
    },
    route: {
      get current() {
        return shared.route.current
      },
      register() {
        return () => {}
      },
      navigate(name, params) {
        shared.route.current = { name, params: params ?? {} }
      },
    },
    lifecycle: {
      signal: shared.lifecycle.signal,
      onDispose(fn) {
        if (typeof fn !== "function") return () => {}
        cleanups.push(fn)
        return () => {
          const index = cleanups.indexOf(fn)
          if (index >= 0) cleanups.splice(index, 1)
        }
      },
    },
    state: {
      get ready() {
        return Boolean(shared.state.binding)
      },
      config: {},
      provider: [],
      get path() {
        const cwd = shared.state.binding?.cwd?.() ?? ""
        return { state: dataDir(), config: dirname(tuiFile()), worktree: cwd, directory: cwd }
      },
      vcs: undefined,
      part(messageID) {
        return shared.state.binding?.part?.(messageID) ?? []
      },
      session: {
        count() {
          return shared.state.binding?.sessionID ? 1 : 0
        },
        get(id) {
          const session = sessionState()
          if (!session || (id && id !== session.id)) return undefined
          return session
        },
        messages(id) {
          return bindingFor(id)?.messages?.() ?? []
        },
        status(id) {
          const binding = bindingFor(id)
          if (!binding) return undefined
          return { type: binding.status?.() ?? "idle" }
        },
        diff(id) {
          return bindingFor(id)?.diff?.() ?? []
        },
        todo(id) {
          return bindingFor(id)?.todo?.() ?? []
        },
        permission(id) {
          return bindingFor(id)?.permission?.() ?? []
        },
        question(id) {
          return bindingFor(id)?.question?.() ?? []
        },
      },
      lsp() {
        return shared.state.binding?.lsp?.() ?? []
      },
      mcp() {
        return shared.state.binding?.mcp?.() ?? []
      },
    },
    kv: createKv(options.kvFile ?? join(dataDir(), "tui-plugin-kv.json"), identity),
    theme: {
      get current() {
        return { name: "croakcode", text: "#e6e6e6", textMuted: "#8a8a8a", background: "#101010", primary: "#5ac8fa" }
      },
    },
  }
}

/** `tui.json` plugin 항목을 import하고 `tui(api, options)`를 호출한다. */
export async function loadTuiPlugins(options: LoadTuiPluginsOptions = {}): Promise<LoadedTuiPlugins> {
  const cwd = resolve(options.cwd ?? process.cwd())
  const shared: TuiPluginShared = {
    state: { binding: null },
    route: { current: { name: "home", params: {} } },
    events: [],
    lifecycle: new AbortController(),
  }
  const cleanups: Array<() => void | Promise<void>> = []
  const out: LoadedTuiPlugins = {
    commands: [],
    slots: [],
    files: [],
    errors: [],
    skipped: [],
    emitEvent(event) {
      for (const entry of [...shared.events]) {
        if (entry.type !== "*" && entry.type !== event.type) continue
        try {
          const result = entry.handler(event) as unknown
          // async 핸들러의 거부도 삼켜 unhandled rejection 을 만들지 않는다.
          if (result && typeof (result as Promise<unknown>).catch === "function") {
            void (result as Promise<unknown>).catch(() => {})
          }
        } catch {
          // 이벤트 하나가 실패해도 나머지 플러그인과 TUI는 계속한다.
        }
      }
    },
    bindState(binding) {
      shared.state.binding = binding
      shared.route.current = binding?.sessionID
        ? { name: "session", params: { sessionID: binding.sessionID } }
        : { name: "home", params: {} }
    },
    dispose: async () => {},
  }
  const entries = options.entries ?? discoverTuiPlugins(cwd, { errors: out.errors })
  const trustProject = projectTrusted()
  const seen = new Set<string>()

  for (const entry of entries) {
    if (entry.scope === "project" && !trustProject) {
      out.skipped.push({ file: entry.source, reason: "untrusted" })
      continue
    }
    let file = entry.source
    try {
      const target = isPathPluginSpec(entry.spec) ? entry.spec : installedPluginDirectory(entry.spec)
      if (!isPathPluginSpec(entry.spec) && !existsSync(target)) {
        out.errors.push({ file: entry.source, message: `TUI 플러그인이 설치되지 않았다: ${entry.spec}` })
        continue
      }
      const entrypoint = await pluginEntrypoint(entry.spec, target, "tui")
      if (!entrypoint) {
        out.errors.push({ file: entry.source, message: `TUI 엔트리를 찾을 수 없다: ${entry.spec}` })
        continue
      }
      file = entrypoint
      if (isJsxTuiPlugin(entrypoint)) {
        out.skipped.push({ file: entrypoint, reason: "jsx_unsupported" })
        continue
      }
      const mod = await import(entrypoint)
      const identity = pluginIdentity(mod, entrypoint)
      if (seen.has(identity)) {
        out.skipped.push({ file: entrypoint, reason: "duplicate" })
        continue
      }
      seen.add(identity)
      const tui = pluginTui(mod)
      if (!tui) {
        out.errors.push({ file: entrypoint, message: "tui 함수를 내보내지 않는다" })
        continue
      }
      await tui(createApi(out, cleanups, options, shared, identity), entry.options ?? pluginOptions(mod))
      out.files.push(entrypoint)
    } catch (error) {
      out.errors.push({ file, message: messageOf(error) })
    }
  }

  out.dispose = async () => {
    shared.lifecycle.abort()
    for (const cleanup of cleanups.reverse()) {
      try {
        await cleanup()
      } catch {
        // 정리 실패가 TUI 종료를 막지 않는다.
      }
    }
    cleanups.length = 0
    shared.events.length = 0
    shared.state.binding = null
  }
  return out
}

/** 슬래시 입력에서 TUI 플러그인 명령을 찾는다. 긴 이름을 먼저 본다. */
export function tuiCommandMatch(
  commands: readonly TuiPluginCommand[],
  line: string,
): { command: TuiPluginCommand; args: string } | null {
  const text = line.trim()
  if (!text.startsWith("/")) return null
  const ordered = [...commands].sort((a, b) => (b.slashName?.length ?? 0) - (a.slashName?.length ?? 0))
  for (const command of ordered) {
    const slash = command.slashName?.trim()
    if (!slash) continue
    if (text === `/${slash}`) return { command, args: "" }
    if (text.startsWith(`/${slash} `)) return { command, args: text.slice(slash.length + 2).trim() }
  }
  return null
}

/** 슬롯 등록을 order 순으로 호출해 텍스트 줄만 모은다. JSX/객체는 무시한다. */
export function tuiSlotLines(
  registrations: readonly TuiSlotRegistration[],
  name: string,
  props: TuiSlotProps,
): string[] {
  const ordered = [...registrations].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  const lines: string[] = []
  for (const registration of ordered) {
    const slot = registration.slots?.[name]
    if (typeof slot !== "function") continue
    try {
      const value = slot({}, props)
      const parts =
        typeof value === "string"
          ? value.split("\n")
          : Array.isArray(value)
            ? value.flatMap((item) => (typeof item === "string" ? item.split("\n") : []))
            : []
      for (const part of parts) {
        if (part.trim()) lines.push(part)
      }
    } catch {
      // 슬롯 하나가 실패해도 나머지 TUI 렌더는 계속한다.
    }
  }
  return lines
}
