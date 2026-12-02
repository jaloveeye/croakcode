import { existsSync, readdirSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import { basename, extname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { parseProviderAuth, providerAuthGet, providerAuthSet } from "./provider-auth"
import { loadConfig } from "./config"
import { installedPluginDirectory, isPathPluginSpec, pluginEntrypoint } from "./plugin-spec"

/**
 * `.croakcode/plugin(s)/*.{js,ts}` 플러그인 로더.
 *
 * 기존 croakcode는 설정 디렉터리의 플러그인을 그대로 import한다. next/도 같은
 * 모양(`export const server`, `export default {id, server}`)을 받지만, 프로젝트
 * 플러그인은 사용자가 `CROAKCODE_TRUST_PROJECT_PLUGINS=1`로 허용할 때만 실행한다.
 * import 자체가 임의 코드 실행이므로 파일을 읽는 것과 실행하는 것을 분리한다.
 */

export type PluginClient = {
  tui: {
    showToast(input: {
      body: { title?: string; message: string; variant?: "info" | "warning" | "error"; duration?: number }
    }): void | Promise<void>
  }
  session: {
    abort(input: { path: { id: string } }): void | Promise<void>
  }
  auth: {
    get(input: { path: { id: string } }): unknown | Promise<unknown>
    set(input: { path: { id: string }; body: unknown }): void | Promise<void>
  }
}

export type PluginAsk = {
  permission?: string
  patterns?: string[]
  always?: string[]
  metadata?: Record<string, unknown>
}

export type PluginEvent = {
  type: string
  properties: Record<string, unknown>
}

export type PluginToolContext = {
  directory: string
  worktree: string
  sessionID: string
  agent: string
  callID: string
  /** 쓰기처럼 사용자 승인이 필요한 작업. 허용하지 않으면 예외를 던진다. */
  ask?(input: PluginAsk): void | Promise<void>
}

export type PluginTool = {
  description?: string
  args?: Record<string, unknown>
  execute(args: Record<string, unknown>, context: PluginToolContext): unknown | Promise<unknown>
}

export type PluginAuthPrompt =
  | {
      type: "text"
      key: string
      message: string
      placeholder?: string
      validate?: (value: string) => string | undefined
      /** @deprecated `when`을 쓴다. */
      condition?: (inputs: Record<string, string>) => boolean
      when?: { key: string; op: "eq" | "neq"; value: string }
    }
  | {
      type: "select"
      key: string
      message: string
      options: Array<{ label: string; value: string; hint?: string }>
      /** @deprecated `when`을 쓴다. */
      condition?: (inputs: Record<string, string>) => boolean
      when?: { key: string; op: "eq" | "neq"; value: string }
    }

export type PluginAuthSuccess = { type: "success"; provider?: string } & (
  | { refresh: string; access: string; expires: number; accountId?: string; enterpriseUrl?: string }
  | { key: string; metadata?: Record<string, string> }
)

export type PluginAuthOAuthResult = { url: string; instructions: string } & (
  | { method: "auto"; callback(): Promise<PluginAuthSuccess | { type: "failed" }> }
  | { method: "code"; callback(code: string): Promise<PluginAuthSuccess | { type: "failed" }> }
)

export type PluginAuthMethod =
  | {
      type: "oauth"
      label: string
      prompts?: PluginAuthPrompt[]
      authorize(inputs?: Record<string, string>): Promise<PluginAuthOAuthResult>
    }
  | {
      type: "api"
      label: string
      prompts?: PluginAuthPrompt[]
      authorize?(inputs?: Record<string, string>): Promise<
        { type: "success"; key: string; provider?: string; metadata?: Record<string, string> } | { type: "failed" }
      >
    }

export type PluginAuthHook = {
  provider: string
  loader?: (auth: () => Promise<unknown>, provider: Record<string, unknown>) => Promise<Record<string, unknown>>
  methods: PluginAuthMethod[]
}

export type PluginProviderHook = {
  id: string
  models?: (
    provider: Record<string, unknown>,
    context: { auth?: unknown },
  ) => Promise<Record<string, unknown>>
}

export type PluginHooks = {
  dispose?: () => void | Promise<void>
  event?: (input: { event: PluginEvent }) => void | Promise<void>
  config?: (config: PluginConfig) => void | Promise<void>
  /** 공급자 인증 방법. 서버 `/provider/auth`와 CLI `providers login`이 쓴다. */
  auth?: PluginAuthHook
  /** 공급자 모델 목록을 플러그인이 덧붙이거나 바꾼다. 게이트 단일 공급자 범위에서만 쓴다. */
  provider?: PluginProviderHook
  tool?: Record<string, PluginTool>
  "chat.message"?: (
    input: Record<string, unknown>,
    output: { message: { role: string; content: string | null }; parts: Array<{ type?: string; text?: string }> },
  ) => void | Promise<void>
  "chat.params"?: (
    input: Record<string, unknown>,
    output: {
      temperature?: number
      topP?: number
      topK?: number
      maxOutputTokens?: number
      options: Record<string, unknown>
    },
  ) => void | Promise<void>
  "chat.headers"?: (input: Record<string, unknown>, output: { headers: Record<string, string> }) => void | Promise<void>
  /** 사용자 승인 요청 전에 플러그인이 허용·거부·질문을 고를 수 있다. */
  "permission.ask"?: (
    input: Record<string, unknown>,
    output: { status: "ask" | "deny" | "allow" },
  ) => void | Promise<void>
  "command.execute.before"?: (
    input: { command: string; sessionID: string; arguments: string },
    output: { parts: Array<{ type?: string; text?: string }> },
  ) => void | Promise<void>
  "tool.execute.before"?: (
    input: { tool: string; sessionID: string; callID: string },
    output: { args: Record<string, unknown> },
  ) => void | Promise<void>
  "tool.execute.after"?: (
    input: { tool: string; sessionID: string; callID: string; args: Record<string, unknown> },
    output: { title: string; output: string; metadata: Record<string, unknown> },
  ) => void | Promise<void>
  /** 압축 시작 전. `prompt`가 있으면 기본 압축 프롬프트를 교체하고, `context`는 덧붙인다. */
  "experimental.session.compacting"?: (
    input: { sessionID: string },
    output: { context: string[]; prompt?: string },
  ) => void | Promise<void>
  /** 압축 뒤 자동 계속 여부. `enabled:false`면 합성 계속 턴을 넣지 않는다. */
  "experimental.compaction.autocontinue"?: (
    input: {
      sessionID: string
      agent: string
      model: Record<string, unknown>
      provider: Record<string, unknown>
      message: Record<string, unknown>
      overflow: boolean
    },
    output: { enabled: boolean },
  ) => void | Promise<void>
  /** 셸 실행 환경에 추가할 변수. */
  "shell.env"?: (
    input: { cwd: string; sessionID?: string; callID?: string },
    output: { env: Record<string, string> },
  ) => void | Promise<void>
  /** 모델로 보내기 전에 메시지 배열을 바꾼다. */
  "experimental.chat.messages.transform"?: (
    input: Record<string, unknown>,
    output: { messages: Array<import("./chat").Message> },
  ) => void | Promise<void>
  /** 모델로 보내기 전에 시스템 프롬프트 배열을 바꾼다. */
  "experimental.chat.system.transform"?: (
    input: { sessionID?: string; model: Record<string, unknown> },
    output: { system: string[] },
  ) => void | Promise<void>
  /** 응답 텍스트가 완성되기 전에 본문을 바꾼다. */
  "experimental.text.complete"?: (
    input: { sessionID: string; messageID: string; partID: string },
    output: { text: string },
  ) => void | Promise<void>
  /** 모델에 보내는 도구 정의(설명·파라미터)를 바꾼다. */
  "tool.definition"?: (
    input: { toolID: string },
    output: { description: string; parameters: unknown },
  ) => void | Promise<void>
  /** 세션 종료 시 정리 작업. */
  dispose?: () => void | Promise<void>
  [hook: string]: unknown
}

export type PluginConfig = Record<string, unknown>

export type PluginLoadError = { file: string; message: string }
export type PluginSkip = { file: string; reason: "untrusted" | "duplicate" }

export type LoadedPlugins = {
  hooks: PluginHooks[]
  tools: Record<string, PluginTool>
  /** 플러그인 config 훅이 수정한 설정. 로더가 만든 객체를 그대로 돌려준다. */
  config: PluginConfig
  files: string[]
  skipped: PluginSkip[]
  errors: PluginLoadError[]
}

export type PluginHost = {
  /** 플러그인이 TUI 알림을 보낼 때 호출된다. 없으면 조용히 무시한다. */
  notify?: (toast: { title?: string; message: string; variant?: "info" | "warning" | "error"; duration?: number }) => void
  /** 플러그인이 세션 중단을 요청할 때 호출된다. */
  abort?: (sessionID: string) => void | Promise<void>
}

export type ChatPluginContext = {
  hooks: PluginHooks[]
  sessionID: string
  agent: string
  baseURL?: string
  connection?: "gate" | "direct"
  message?: unknown
  /** 세션 이벤트를 플러그인 `event` 훅으로 보낸다. */
  onEvent?: (event: PluginEvent) => void | Promise<void>
  /** 모델/사용량을 USD 비용으로 바꾼다. 이력에 비용을 남겨 stats 집계에 쓴다. */
  costFor?: (usage: import("./chat").TokenUsage, model: string) => number
}

const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/
const PLUGIN_FILE = /\.(?:js|mjs|cjs|ts)$/
const PROTECTED_HEADERS = new Set([
  "authorization",
  "content-length",
  "content-type",
  "host",
  "connection",
  "x-croak-session",
  "x-croak-agent",
  "x-croak-run",
])
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/

export function emptyPlugins(): LoadedPlugins {
  return { hooks: [], tools: {}, config: {}, files: [], skipped: [], errors: [] }
}

function uniqueReal(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

type Candidate = { dir: string; scope: "global" | "project" }

function globalDisabled(): boolean {
  return process.env.CROAKCODE_DISABLE_GLOBAL_PLUGINS === "1"
}

function projectTrusted(): boolean {
  return process.env.CROAKCODE_TRUST_PROJECT_PLUGINS === "1"
}

/** 전역 설정 디렉터리와 cwd 위쪽의 `.croakcode` 디렉터리를 가까운 순서로 돌려준다. */
export function pluginDirectories(cwd = process.cwd()): Candidate[] {
  const found: Candidate[] = []
  if (!globalDisabled()) {
    found.push({ dir: join(homedir(), ".config", "croakcode"), scope: "global" })
    found.push({ dir: join(homedir(), ".croakcode"), scope: "global" })
  }
  const ancestors: string[] = []
  let dir = resolve(cwd)
  while (true) {
    ancestors.push(join(dir, ".croakcode"))
    const parent = resolve(dir, "..")
    if (parent === dir) break
    dir = parent
  }
  for (const item of ancestors) found.push({ dir: item, scope: "project" })

  const seen = new Set<string>()
  return found.filter((item) => {
    const key = uniqueReal(item.dir)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

type Discovered = { file: string; scope: "global" | "project" }

/** 플러그인 디렉터리의 파일 후보. 실행하지 않고 이름만 확인한다. */
export function discoverPlugins(cwd = process.cwd()): Discovered[] {
  const out: Discovered[] = []
  const seen = new Set<string>()
  for (const { dir, scope } of pluginDirectories(cwd)) {
    if (!existsSync(dir)) continue
    for (const folder of ["plugin", "plugins"]) {
      const target = join(dir, folder)
      if (!existsSync(target)) continue
      let names: string[]
      try {
        names = readdirSync(target)
      } catch {
        continue
      }
      for (const name of names.sort()) {
        if (!PLUGIN_FILE.test(name)) continue
        const file = uniqueReal(join(target, name))
        if (seen.has(file)) continue
        // 디렉터리와 깨진 링크는 건너뛴다.
        if (!existsSync(file)) continue
        try {
          readdirSync(file)
          continue
        } catch {
          // 디렉터리가 아니면 계속한다.
        }
        seen.add(file)
        out.push({ file, scope })
      }
    }
  }
  return out
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

function pluginServer(mod: unknown): ((input: unknown, options?: PluginConfig) => unknown) | null {
  if (!mod || (typeof mod !== "object" && typeof mod !== "function")) return null
  const record = mod as Record<string, unknown>
  const fallback = record.default
  if (fallback && typeof fallback === "object") {
    const server = (fallback as Record<string, unknown>).server
    if (typeof server === "function") return server as (input: unknown, options?: PluginConfig) => unknown
  }
  if (typeof record.server === "function") return record.server as (input: unknown, options?: PluginConfig) => unknown
  if (typeof fallback === "function") return fallback as (input: unknown, options?: PluginConfig) => unknown
  return null
}

function pluginIdentity(mod: unknown, file: string): string {
  const id = (mod as { default?: { id?: unknown } } | null)?.default?.id
  if (typeof id === "string" && id.trim()) return id.trim()
  return basename(file, extname(file))
}

function pluginOptions(mod: unknown): PluginConfig | undefined {
  const fallback = (mod as { default?: unknown } | null)?.default
  const options = (fallback as { options?: unknown } | null)?.options
  return options && typeof options === "object" && !Array.isArray(options) ? (options as PluginConfig) : undefined
}

function isTool(value: unknown): value is PluginTool {
  return !!value && typeof value === "object" && typeof (value as { execute?: unknown }).execute === "function"
}

function toolNames(mod: unknown): string[] {
  const hooks = mod as { tool?: Record<string, unknown> } | null
  return hooks?.tool ? Object.keys(hooks.tool) : []
}

/**
 * 신뢰한 플러그인만 import하고 `server`를 호출해 훅과 도구를 모은다.
 * 실패한 플러그인은 errors에 남기고 나머지는 계속 로드한다.
 */
export async function loadPlugins(options: {
  cwd?: string
  host?: PluginHost
  config?: PluginConfig
  /** 세션의 내장 도구 이름. 같은 이름의 플러그인 도구는 거부한다. */
  reservedTools?: readonly string[]
} = {}): Promise<LoadedPlugins> {
  const cwd = resolve(options.cwd ?? process.cwd())
  const config = options.config ?? {}
  const out: LoadedPlugins = { ...emptyPlugins(), config }
  const reserved = new Set(options.reservedTools ?? [])
  const trustProject = projectTrusted()
  const notify = options.host?.notify
  const abort = options.host?.abort
  const seenIds = new Set<string>()
  const client: PluginClient = {
    tui: {
      async showToast(input) {
        notify?.(input.body)
      },
    },
    session: {
      async abort(input) {
        await abort?.(input.path.id)
      },
    },
    auth: {
      async get(input) {
        return providerAuthGet(input.path.id)
      },
      async set(input) {
        providerAuthSet(input.path.id, parseProviderAuth(input.body))
      },
    },
  }
  const input = {
    client,
    project: { id: "croakcode-next", worktree: cwd },
    directory: cwd,
    worktree: cwd,
    serverUrl: new URL("http://localhost:4096"),
    $: typeof Bun === "undefined" ? undefined : Bun.$,
  }

  type Candidate = { file: string; scope: "global" | "project"; options?: PluginConfig }
  const candidates: Candidate[] = discoverPlugins(cwd).map((item) => ({ ...item }))
  for (const plugin of loadConfig(cwd).plugins ?? []) {
    if (plugin.scope === "project" && !trustProject) {
      out.skipped.push({ file: plugin.source, reason: "untrusted" })
      continue
    }
    const target = isPathPluginSpec(plugin.spec) ? plugin.spec : installedPluginDirectory(plugin.spec)
    if (!isPathPluginSpec(plugin.spec) && !existsSync(target)) {
      out.errors.push({ file: plugin.source, message: `플러그인이 설치되지 않았다: ${plugin.spec} (plugin ${plugin.spec})` })
      continue
    }
    try {
      const file = await pluginEntrypoint(plugin.spec, target, "server")
      if (!file) {
        out.errors.push({ file: plugin.source, message: `서버 엔트리를 찾을 수 없다: ${plugin.spec}` })
        continue
      }
      candidates.push({ file, scope: plugin.scope, options: plugin.options })
    } catch (error) {
      out.errors.push({ file: plugin.source, message: messageOf(error) })
    }
  }

  for (const item of candidates) {
    if (item.scope === "project" && !trustProject) {
      out.skipped.push({ file: item.file, reason: "untrusted" })
      continue
    }
    let mod: unknown
    try {
      const file = item.file.startsWith("file://") ? fileURLToPath(item.file) : item.file
      mod = await import(pathToFileURL(file).href)
    } catch (error) {
      out.errors.push({ file: item.file, message: messageOf(error) })
      continue
    }
    // 전역과 프로젝트에 같은 플러그인이 복사돼 있으면 한 번만 실행한다.
    const identity = pluginIdentity(mod, item.file)
    if (seenIds.has(identity)) {
      out.skipped.push({ file: item.file, reason: "duplicate" })
      continue
    }
    seenIds.add(identity)
    const server = pluginServer(mod)
    if (!server) {
      const tools = toolNames(mod)
      out.errors.push({
        file: item.file,
        message: tools.length
          ? `server 함수가 없다 (도구만 내보낸 플러그인은 지원하지 않는다: ${tools.join(", ")})`
          : "server 함수를 내보내지 않는다",
      })
      continue
    }
    let hooks: unknown
    try {
      hooks = await server(input, item.options ?? pluginOptions(mod))
    } catch (error) {
      out.errors.push({ file: item.file, message: messageOf(error) })
      continue
    }
    if (!hooks || typeof hooks !== "object" || Array.isArray(hooks)) {
      out.errors.push({ file: item.file, message: "server가 훅 객체를 돌려주지 않았다" })
      continue
    }
    const value = hooks as PluginHooks
    if (value.config) {
      try {
        await value.config(config)
      } catch (error) {
        out.errors.push({ file: item.file, message: `config 훅 실패: ${messageOf(error)}` })
        continue
      }
    }
    // config가 실패한 플러그인의 도구가 남지 않도록 훅을 먼저 통과시킨 뒤 등록한다.
    const tools: Array<[string, PluginTool]> = []
    for (const [name, tool] of Object.entries(value.tool ?? {})) {
      if (!TOOL_NAME.test(name)) {
        out.errors.push({ file: item.file, message: `도구 이름이 올바르지 않다: ${name}` })
        continue
      }
      if (reserved.has(name)) {
        out.errors.push({ file: item.file, message: `내장 도구와 이름이 겹친다: ${name}` })
        continue
      }
      if (out.tools[name]) {
        out.errors.push({ file: item.file, message: `다른 플러그인이 이미 정의한 도구다: ${name}` })
        continue
      }
      if (!isTool(tool)) {
        out.errors.push({ file: item.file, message: `도구 정의가 올바르지 않다: ${name}` })
        continue
      }
      tools.push([name, tool])
    }
    for (const [name, tool] of tools) out.tools[name] = tool
    out.files.push(item.file)
    out.hooks.push(value)
  }
  return out
}

/** 플러그인 `event` 훅. 플러그인 오류가 세션을 막지 않도록 삼킨다. */
export async function runEvent(plugins: LoadedPlugins, event: PluginEvent): Promise<void> {
  for (const hooks of plugins.hooks) {
    if (!hooks.event) continue
    try {
      await hooks.event({ event })
    } catch {
      // 이벤트 처리 실패는 대화 흐름을 막지 않는다.
    }
  }
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

/** 세션 종료 시 플러그인 정리 훅을 모두 호출한다. 실패는 다음 정리를 막지 않는다. */
export async function runDispose(plugins: LoadedPlugins): Promise<void> {
  for (const hooks of plugins.hooks) {
    if (!hooks.dispose) continue
    try {
      await hooks.dispose()
    } catch {
      // 정리 실패는 세션 종료를 막지 않는다.
    }
  }
}

/** 같은 공급자에 auth 훅이 여러 개면 업스트림처럼 마지막 플러그인이 이긴다. */
export function pluginAuthHook(plugins: Pick<LoadedPlugins, "hooks">, provider: string): PluginAuthHook | null {
  let found: PluginAuthHook | null = null
  for (const hooks of plugins.hooks) {
    if (hooks.auth?.provider === provider && Array.isArray(hooks.auth.methods)) found = hooks.auth
  }
  return found
}

/**
 * auth 훅의 loader로 공급자 옵션을 만든다. loader는 저장된 자격 증명이 있을 때만
 * 호출하고, 실패하거나 객체가 아닌 값을 돌려주면 옵션 없음으로 본다.
 */
export async function runAuthLoader(
  plugins: Pick<LoadedPlugins, "hooks">,
  provider: Record<string, unknown> & { id: string },
  auth?: unknown,
): Promise<Record<string, unknown>> {
  if (!auth) return {}
  const hook = pluginAuthHook(plugins, provider.id)
  if (!hook?.loader) return {}
  try {
    // loader의 getAuth는 호출 시점의 저장소를 다시 읽는다(로그인/로그아웃 반영).
    const options = await hook.loader(async () => providerAuthGet(provider.id) ?? auth, provider)
    if (!options || typeof options !== "object" || Array.isArray(options)) return {}
    return options
  } catch {
    return {}
  }
}

/** auth 훅이 선언한 공급자 id를 처음 나온 순서대로 돌려준다. */
export function pluginAuthProviders(plugins: Pick<LoadedPlugins, "hooks">): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const hooks of plugins.hooks) {
    const id = hooks.auth?.provider
    if (!id || !Array.isArray(hooks.auth?.methods) || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

/** provider 훅이 선언한 공급자 id를 처음 나온 순서대로 돌려준다. */
export function pluginProviderIDs(plugins: Pick<LoadedPlugins, "hooks">): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const hooks of plugins.hooks) {
    const id = hooks.provider?.id
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

/**
 * provider 훅이 돌려준 모델을 합친다. 훅이 실패하면 그 플러그인만 건너뛰고
 * 나머지 모델 목록은 유지한다. 반환값은 `modelsFromProviderHook`이 검증한다.
 */
export async function runProviderModels(
  plugins: Pick<LoadedPlugins, "hooks">,
  provider: Record<string, unknown> & { id: string },
  auth?: unknown,
): Promise<Record<string, unknown>> {
  const models: Record<string, unknown> = {}
  for (const hooks of plugins.hooks) {
    const hook = hooks.provider
    if (!hook || hook.id !== provider.id || !hook.models) continue
    try {
      const next = await hook.models(provider, { auth })
      if (!next || typeof next !== "object" || Array.isArray(next)) continue
      Object.assign(models, next)
    } catch {
      // 모델 목록을 못 만든 플러그인은 건너뛴다.
    }
  }
  return models
}

/** 셸 환경 훅이 추가한 변수만 검증해 돌려준다. */
export async function runShellEnv(
  plugins: Pick<LoadedPlugins, "hooks">,
  input: { cwd: string; sessionID?: string; callID?: string },
): Promise<Record<string, string>> {
  const output = { env: {} as Record<string, string> }
  for (const hooks of plugins.hooks) {
    if (!hooks["shell.env"]) continue
    await hooks["shell.env"](input, output)
  }
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(output.env ?? {})) {
    if (!ENV_NAME.test(key) || typeof value !== "string" || value.includes("\0")) continue
    env[key] = value
  }
  return env
}

function cloneMessage(message: import("./chat").Message): import("./chat").Message {
  return {
    ...message,
    ...(message.images ? { images: message.images.map((image) => ({ ...image })) } : {}),
    ...(message.tool_calls
      ? { tool_calls: message.tool_calls.map((call) => ({ ...call, function: { ...call.function } })) }
      : {}),
  }
}

/** 모델 요청 직전에 메시지 배열을 플러그인이 바꿀 수 있게 한다. 이력은 건드리지 않는다. */
export async function runMessagesTransform(
  plugins: Pick<LoadedPlugins, "hooks">,
  messages: import("./chat").Message[],
): Promise<import("./chat").Message[]> {
  const output = { messages: messages.map(cloneMessage) }
  for (const hooks of plugins.hooks) {
    if (!hooks["experimental.chat.messages.transform"]) continue
    await hooks["experimental.chat.messages.transform"]({}, output)
  }
  if (!Array.isArray(output.messages)) return messages
  return output.messages.filter(
    (message) =>
      message &&
      typeof message === "object" &&
      ["system", "user", "assistant", "tool"].includes((message as { role?: unknown }).role as string),
  )
}

/** 시스템 프롬프트 배열을 플러그인이 바꿀 수 있게 한다. */
export async function runSystemTransform(
  plugins: Pick<LoadedPlugins, "hooks">,
  context: { sessionID?: string; model: string },
  system: string[],
): Promise<string[]> {
  const output = { system: [...system] }
  const input = {
    sessionID: context.sessionID,
    model: { providerID: "litellm-head", modelID: context.model, id: context.model },
  }
  for (const hooks of plugins.hooks) {
    if (!hooks["experimental.chat.system.transform"]) continue
    await hooks["experimental.chat.system.transform"](input, output)
  }
  return Array.isArray(output.system) ? output.system.filter((item) => typeof item === "string") : system
}

/** 스트림이 끝난 응답 본문을 플러그인이 마지막으로 고칠 수 있게 한다. */
export async function runTextComplete(
  plugins: Pick<LoadedPlugins, "hooks">,
  input: { sessionID: string; messageID: string; partID: string },
  text: string,
): Promise<string> {
  const output = { text }
  for (const hooks of plugins.hooks) {
    if (!hooks["experimental.text.complete"]) continue
    await hooks["experimental.text.complete"](input, output)
  }
  return typeof output.text === "string" ? output.text : text
}

function cloneToolSchema(tool: unknown): unknown {
  if (!tool || typeof tool !== "object") return tool
  const fn = (tool as { function?: unknown }).function
  if (!fn || typeof fn !== "object") return tool
  const record = fn as Record<string, unknown>
  let parameters = record.parameters
  if (parameters !== undefined) {
    try {
      parameters = JSON.parse(JSON.stringify(parameters))
    } catch {
      parameters = record.parameters
    }
  }
  return { ...(tool as Record<string, unknown>), function: { ...record, parameters } }
}

/** 모델에 보내는 도구 정의를 플러그인이 바꿀 수 있게 한다. 원본 스키마는 보존한다. */
export async function runToolDefinitions(
  plugins: Pick<LoadedPlugins, "hooks">,
  tools: unknown[],
): Promise<unknown[]> {
  const cloned = tools.map(cloneToolSchema)
  for (const tool of cloned) {
    if (!tool || typeof tool !== "object") continue
    const fn = (tool as { function?: Record<string, unknown> }).function
    if (!fn || typeof fn.name !== "string") continue
    const output = {
      description: typeof fn.description === "string" ? fn.description : "",
      parameters: fn.parameters,
    }
    for (const hooks of plugins.hooks) {
      if (!hooks["tool.definition"]) continue
      await hooks["tool.definition"]({ toolID: fn.name }, output)
    }
    fn.description = output.description
    fn.parameters = output.parameters
  }
  return cloned
}

export async function runSessionCompacting(
  plugins: LoadedPlugins,
  input: { sessionID: string },
): Promise<{ context: string[]; prompt?: string }> {
  const output: { context: string[]; prompt?: string } = { context: [] }
  for (const hooks of plugins.hooks) {
    if (!hooks["experimental.session.compacting"]) continue
    await hooks["experimental.session.compacting"](input, output)
  }
  return {
    context: output.context.filter((item) => typeof item === "string" && item.length > 0),
    ...(typeof output.prompt === "string" && output.prompt.length > 0 ? { prompt: output.prompt } : {}),
  }
}

export async function runAutocontinue(
  plugins: LoadedPlugins,
  input: {
    sessionID: string
    agent: string
    model: Record<string, unknown>
    provider: Record<string, unknown>
    message: Record<string, unknown>
    overflow: boolean
  },
): Promise<boolean> {
  const output = { enabled: true }
  for (const hooks of plugins.hooks) {
    if (!hooks["experimental.compaction.autocontinue"]) continue
    await hooks["experimental.compaction.autocontinue"](input, output)
  }
  return output.enabled !== false
}

function textParts(parts: Array<{ type?: string; text?: string }>): string[] {
  const out: string[] = []
  for (const part of parts) {
    if (typeof part?.text === "string" && part.text.length > 0) out.push(part.text)
  }
  return out
}

/** `command.execute.before`가 본문을 바꿨으면 그 텍스트를 돌려준다. */
export async function runCommandBefore(
  plugins: LoadedPlugins,
  input: { command: string; sessionID: string; arguments: string },
): Promise<string[] | null> {
  const output = { parts: [] as Array<{ type?: string; text?: string }> }
  let changed = false
  for (const hooks of plugins.hooks) {
    if (!hooks["command.execute.before"]) continue
    await hooks["command.execute.before"](input, output)
    if (output.parts.length > 0) changed = true
  }
  return changed ? textParts(output.parts) : null
}

/** 도구 실행 전 훅. 예외는 모델이 읽을 수 있는 오류 문자열로 바꾼다. */
export async function runToolBefore(
  plugins: LoadedPlugins,
  input: { tool: string; sessionID: string; callID: string },
  args: Record<string, unknown>,
): Promise<{ args: Record<string, unknown>; error?: string }> {
  const output = { args }
  try {
    for (const hooks of plugins.hooks) {
      if (!hooks["tool.execute.before"]) continue
      await hooks["tool.execute.before"](input, output)
    }
    return { args: output.args }
  } catch (error) {
    return { args, error: `오류: ${messageOf(error)}` }
  }
}

/** 도구 실행 후 훅. 출력이 바뀌면 바뀐 문자열을 쓴다. */
export async function runToolAfter(
  plugins: LoadedPlugins,
  input: { tool: string; sessionID: string; callID: string; args: Record<string, unknown> },
  result: string,
): Promise<string> {
  const output = { title: "", output: result, metadata: {} as Record<string, unknown> }
  try {
    for (const hooks of plugins.hooks) {
      if (!hooks["tool.execute.after"]) continue
      await hooks["tool.execute.after"](input, output)
    }
    return typeof output.output === "string" ? output.output : result
  } catch (error) {
    return `${result}\n오류: 플러그인 후처리에 실패했다: ${messageOf(error)}`
  }
}

/** 보호 헤더는 플러그인이 덮어쓰지 못한다. 게이트가 붙이는 인증·식별 헤더가 기준이다. */
export function mergePluginHeaders(target: Record<string, string>, extra: Record<string, string> | undefined): void {
  if (!extra) return
  for (const [name, value] of Object.entries(extra)) {
    if (typeof name !== "string" || typeof value !== "string") continue
    if (!HEADER_NAME.test(name) || /[\r\n]/.test(value)) continue
    const lower = name.toLowerCase()
    if (PROTECTED_HEADERS.has(lower) || lower.startsWith("x-croak-")) continue
    target[name] = value
  }
}

function pluginChatInput(plugin: ChatPluginContext, model: string): Record<string, unknown> {
  const baseURL = plugin.baseURL ?? ""
  const provider = {
    id: "litellm-head",
    info: { id: "litellm-head", options: { baseURL } },
    options: { baseURL },
  }
  return {
    sessionID: plugin.sessionID,
    agent: plugin.agent,
    model: { providerID: "litellm-head", modelID: model, id: model },
    provider,
    message: plugin.message,
    connection: { mode: plugin.connection ?? "gate" },
  }
}

/** 권한 요청의 기본값은 `ask`. 플러그인이 allow/deny로 바꿀 수 있다. */
export async function runPermissionAsk(
  plugins: LoadedPlugins,
  input: Record<string, unknown>,
): Promise<"ask" | "deny" | "allow"> {
  const output: { status: "ask" | "deny" | "allow" } = { status: "ask" }
  for (const hooks of plugins.hooks) {
    if (!hooks["permission.ask"]) continue
    await hooks["permission.ask"](input, output)
  }
  return output.status
}

/** 새 사용자 메시지의 본문을 플러그인이 바꿀 수 있게 한다. */
export async function runChatMessage<T extends { role: string; content: string | null }>(
  plugins: LoadedPlugins,
  input: { sessionID: string; agent: string; model: { providerID: string; modelID: string } },
  message: T,
): Promise<T> {
  const original = typeof message.content === "string" ? message.content : ""
  const output = { message, parts: [{ type: "text", text: original }] }
  for (const hooks of plugins.hooks) {
    if (!hooks["chat.message"]) continue
    await hooks["chat.message"](input, output)
  }
  const text = output.parts
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text ?? "")
    .join("")
  if (text !== original) output.message.content = text
  return output.message
}

export async function runChatHeaders(plugin: ChatPluginContext, model: string): Promise<Record<string, string>> {
  const output = { headers: {} as Record<string, string> }
  const input = pluginChatInput(plugin, model)
  for (const hooks of plugin.hooks) {
    if (!hooks["chat.headers"]) continue
    await hooks["chat.headers"](input, output)
  }
  const merged: Record<string, string> = {}
  mergePluginHeaders(merged, output.headers)
  return merged
}

export async function runChatParams(
  plugin: ChatPluginContext,
  model: string,
  body: Record<string, unknown>,
): Promise<void> {
  const input = pluginChatInput(plugin, model)
  const output = {
    temperature: undefined as number | undefined,
    topP: undefined as number | undefined,
    topK: undefined as number | undefined,
    maxOutputTokens: undefined as number | undefined,
    options: {} as Record<string, unknown>,
  }
  for (const hooks of plugin.hooks) {
    if (!hooks["chat.params"]) continue
    await hooks["chat.params"](input, output)
  }
  if (output.temperature !== undefined) body.temperature = output.temperature
  if (output.topP !== undefined) body.top_p = output.topP
  if (output.topK !== undefined) body.top_k = output.topK
  if (output.maxOutputTokens !== undefined) body.max_tokens = output.maxOutputTokens
  for (const [key, value] of Object.entries(output.options)) {
    if (key === "model" || key === "stream" || key === "messages") continue
    body[key] = value
  }
}

/** 플러그인 도구를 채팅 도구 스키마로 바꾼다. */
export function pluginToolSchema(name: string, tool: PluginTool): unknown {
  const properties = tool.args && typeof tool.args === "object" && !Array.isArray(tool.args) ? tool.args : {}
  return {
    type: "function",
    function: {
      name,
      description: typeof tool.description === "string" && tool.description ? tool.description : name,
      parameters: {
        type: "object",
        properties,
        required: Object.keys(properties),
        additionalProperties: false,
      },
    },
  }
}

export function pluginToolSchemas(plugins: LoadedPlugins): unknown[] {
  return Object.entries(plugins.tools)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, tool]) => pluginToolSchema(name, tool))
}

/** 실행 결과를 모델이 읽을 문자열로 바꾼다. */
export function pluginResult(value: unknown): string {
  if (typeof value === "string") return value
  if (value === undefined || value === null) return ""
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

/** `/plugins` 표시용 이름. */
export function pluginName(file: string): string {
  return basename(file, extname(file))
}
