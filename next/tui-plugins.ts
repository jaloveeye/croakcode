import { existsSync, readFileSync } from "node:fs"
import { basename, dirname, extname, join, resolve } from "node:path"
import { configPlugin, type ConfigPlugin } from "./config"
import { tuiFile } from "./paths"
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

export type TuiPluginApi = {
  client: {
    tui: {
      showToast(input: { body: TuiPluginToast & { variant?: "info" | "warning" | "error" } }): void | Promise<void>
    }
  }
  ui: {
    toast(input: TuiPluginToast | string): void
    dialog: Record<string, unknown>
    DialogPrompt: unknown
    DialogAlert: unknown
    DialogSelect: unknown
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
    on(...args: unknown[]): () => void
  }
  route: {
    current: Record<string, unknown>
  }
  lifecycle: {
    onDispose(fn: () => void | Promise<void>): void
  }
  theme: {
    current: Record<string, unknown>
  }
}

export type TuiPluginError = { file: string; message: string }
export type TuiPluginSkip = { file: string; reason: "untrusted" | "duplicate" }

export type LoadedTuiPlugins = {
  commands: TuiPluginCommand[]
  slots: TuiSlotRegistration[]
  files: string[]
  errors: TuiPluginError[]
  skipped: TuiPluginSkip[]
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

function globalTuiFiles(): string[] {
  const explicit = process.env.CROAKCODE_TUI_CONFIG?.trim()
  if (explicit) return [resolve(explicit)]
  const dir = dirname(tuiFile())
  return [join(dir, "tui.jsonc"), join(dir, "tui.json")]
}

function projectTuiFiles(cwd: string): string[] {
  const chain: string[] = []
  let dir = resolve(cwd)
  while (true) {
    chain.push(join(dir, ".croakcode", "tui.jsonc"))
    chain.push(join(dir, ".croakcode", "tui.json"))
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

function createApi(
  out: LoadedTuiPlugins,
  cleanups: Array<() => void | Promise<void>>,
  options: LoadTuiPluginsOptions,
): TuiPluginApi {
  const dispatch = async (name: string, args = ""): Promise<void> => {
    const command = out.commands.find((item) => item.name === name)
    if (command) await command.run(args)
  }
  return {
    client: {
      tui: {
        showToast(input) {
          if (input?.body?.message) options.toast?.(input.body)
        },
      },
    },
    ui: {
      toast(input) {
        const toast = typeof input === "string" ? { message: input } : input
        if (toast?.message) options.toast?.(toast)
      },
      dialog: {},
      DialogPrompt: undefined,
      DialogAlert: undefined,
      DialogSelect: undefined,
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
      on() {
        return () => {}
      },
    },
    route: { current: {} },
    lifecycle: {
      onDispose(fn) {
        if (typeof fn === "function") cleanups.push(fn)
      },
    },
    theme: { current: {} },
  }
}

/** `tui.json` plugin 항목을 import하고 `tui(api, options)`를 호출한다. */
export async function loadTuiPlugins(options: LoadTuiPluginsOptions = {}): Promise<LoadedTuiPlugins> {
  const cwd = resolve(options.cwd ?? process.cwd())
  const out: LoadedTuiPlugins = {
    commands: [],
    slots: [],
    files: [],
    errors: [],
    skipped: [],
    dispose: async () => {},
  }
  const cleanups: Array<() => void | Promise<void>> = []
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
      await tui(createApi(out, cleanups, options), entry.options ?? pluginOptions(mod))
      out.files.push(entrypoint)
    } catch (error) {
      out.errors.push({ file, message: messageOf(error) })
    }
  }

  out.dispose = async () => {
    for (const cleanup of cleanups.reverse()) {
      try {
        await cleanup()
      } catch {
        // 정리 실패가 TUI 종료를 막지 않는다.
      }
    }
    cleanups.length = 0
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
