import type { TurnActivity } from "./turn-timing"
import { spawnSync } from "node:child_process"
import { randomUUID, timingSafeEqual } from "node:crypto"
import { readdirSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { PassThrough, Writable } from "node:stream"
import { listAgents, resolveAgent } from "./agents"
import type { Message } from "./chat"
import { authUrl, clear as clearAuthSession, load as loadAuthSession, sessionFile } from "./auth"
import {
  hasProviderAuth,
  parseProviderAuth,
  providerAuthGet,
  providerAuthRemove,
  providerAuthSet,
  type ProviderAuth,
} from "./provider-auth"
import { nextTuiRequest, submitTuiResponse } from "./tui-control"
import { decodeV2Cursor, encodeV2Cursor, messagesV2, paginateByCursor, sessionInfoV2 } from "./v2"
import { deniedPath, readFileBounded, SafeError, validateReadTarget } from "./fsafe"
import { openGate, type Gate } from "./gate"
import { MAX_ATTACHMENTS, MAX_IMAGE_BYTES, sniffImageMime, type ImageAttachment } from "./image"
import {
  listModels,
  mergeModelLists,
  modelsFromPluginConfig,
  modelsFromProviderHook,
  providerModelMap,
  type ModelInfo,
} from "./models"
import {
  loadPlugins,
  pluginAuthHook,
  pluginAuthProviders,
  pluginProviderIDs,
  runAuthLoader,
  runProviderModels,
  type LoadedPlugins,
  type PluginAuthMethod,
  type PluginAuthOAuthResult,
  type PluginAuthPrompt,
  type PluginAuthSuccess,
  type PluginConfig,
} from "./plugins"
import {
  configFile,
  dataDir,
  dbFile,
  peersDir,
  repoCacheDir,
  socketDir,
} from "./paths"
import { findFiles, grepFiles } from "./scan"
import {
  addWorkspace,
  getProject,
  listProjects,
  listWorkspaces,
  projectContains,
  registerProject,
  removeWorkspace,
} from "./project"
import { loadSettings, saveSettings } from "./settings"
import { discoverSkills } from "./skills"
import {
  createHistoryStore,
  deleteHistory,
  exportHistoryV2,
  forkHistory,
  importLegacyHistory,
  legacyMirrorFile,
  legacySessionFile,
  listHistory,
  loadHistory,
} from "./store"
import { isThinkingMode } from "./thinking"
import { loadTodos } from "./todo"
import { getPrincipal, getTask, getTaskRun, listTaskAudit, listTaskGrants, listTasks, type TaskRecord } from "./tasks"
import { answerCroakForHistory, SessionError, startSession, type RedoEntry, type Session } from "./session"
import { CROAK_TIMEOUT_MS, MAX_CROAK_QUESTION_CHARS } from "./croak"
import { WEB_HTML } from "./web"

const MAX_BODY_BYTES = 32 * 1024 * 1024
const MAX_PROMPT_BYTES = 8 * 1024
const MAX_LIST_LIMIT = 200

export type ServeOptions = {
  version: string
  hostname?: string
  port?: number
  cors?: string[]
  cwd?: string
  /** 테스트/임베딩용. 없으면 요청 시 openGate()로 만든다. */
  gate?: Gate
  password?: string
  username?: string
  /** true면 루트(/)에서 자체 포함형 웹 UI를 제공한다. */
  web?: boolean
}

export type ServeHandle = {
  hostname: string
  port: number
  url: string
  stop(): Promise<void>
}

class ServerError extends Error {
  status: number
  code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  })
}

/** 서버 응답에는 태스크 프롬프트와 하위 대화를 넣지 않는다. */
function taskSummary(task: TaskRecord) {
  return {
    id: task.id,
    parentSessionId: task.parentSessionId,
    parentTaskId: task.parentTaskId,
    agent: task.agent,
    description: task.description,
    status: task.status,
    background: task.background,
    depth: task.depth,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    endedAt: task.endedAt,
  }
}

function taskDetail(task: TaskRecord) {
  return {
    ...taskSummary(task),
    result: task.result,
    error: task.error,
    run: getTaskRun(task.id),
    principal: task.principalId ? getPrincipal(task.principalId) : null,
    grants: listTaskGrants(task.id),
  }
}

function corsHeaders(origin: string | null, allowed: string[]): Record<string, string> {
  if (!origin || allowed.length === 0) return {}
  const value = allowed.includes("*") ? "*" : allowed.includes(origin) ? origin : null
  if (!value) return {}
  return {
    "access-control-allow-origin": value,
    "access-control-allow-methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "access-control-allow-headers": "authorization, content-type",
    "access-control-max-age": "600",
    vary: "origin",
  }
}

function withCors(response: Response, origin: string | null, allowed: string[]): Response {
  const headers = corsHeaders(origin, allowed)
  if (Object.keys(headers).length === 0) return response
  const merged = new Headers(response.headers)
  for (const [key, value] of Object.entries(headers)) merged.set(key, value)
  return new Response(response.body, { status: response.status, headers: merged })
}

function equalSecret(left: string, right: string): boolean {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}

function decodeCredential(value: string): { username: string; password: string } | null {
  let decoded: string
  try {
    decoded = Buffer.from(value, "base64").toString("utf8")
  } catch {
    return null
  }
  const separator = decoded.indexOf(":")
  if (separator < 0) return null
  return { username: decoded.slice(0, separator), password: decoded.slice(separator + 1) }
}

function authorized(request: Request, password: string, username: string): boolean {
  if (!password) return true
  const url = new URL(request.url)
  const query = url.searchParams.get("auth_token")
  if (query) {
    const credential = decodeCredential(query)
    if (credential) return credential.username === username && equalSecret(credential.password, password)
  }
  const match = /^Basic\s+(.+)$/i.exec(request.headers.get("authorization") ?? "")
  if (!match) return false
  const credential = decodeCredential(match[1] as string)
  if (!credential) return false
  return credential.username === username && equalSecret(credential.password, password)
}

function parseLimit(raw: string | null, fallback: number, max: number): number {
  if (!raw) return fallback
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < 1) throw new ServerError(400, "invalid_limit", "limit 값이 올바르지 않다")
  return Math.min(value, max)
}

async function readJsonValue(request: Request): Promise<unknown> {
  const declared = Number(request.headers.get("content-length"))
  if (Number.isSafeInteger(declared) && declared > MAX_BODY_BYTES) {
    throw new ServerError(413, "body_too_large", "요청 본문이 너무 크다")
  }
  const text = await request.text()
  if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES) {
    throw new ServerError(413, "body_too_large", "요청 본문이 너무 크다")
  }
  if (!text.trim()) return {}
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new ServerError(400, "invalid_json", "요청 본문이 올바른 JSON이 아니다")
  }
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  const raw = await readJsonValue(request)
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ServerError(400, "invalid_body", "요청 본문은 JSON 객체여야 한다")
  }
  return raw as Record<string, unknown>
}

// upstream croakcode 의 execute-command 별칭 표와 같다. 모르는 명령은 undefined 로 보낸다.
const TUI_COMMAND_ALIASES: Record<string, string> = {
  session_new: "session.new",
  session_share: "session.share",
  session_interrupt: "session.interrupt",
  session_compact: "session.compact",
  messages_page_up: "session.page.up",
  messages_page_down: "session.page.down",
  messages_line_up: "session.line.up",
  messages_line_down: "session.line.down",
  messages_half_page_up: "session.half.page.up",
  messages_half_page_down: "session.half.page.down",
  messages_first: "session.first",
  messages_last: "session.last",
  agent_cycle: "agent.cycle",
}

function decodePart(raw: string): string {
  try {
    return decodeURIComponent(raw)
  } catch {
    throw new ServerError(400, "invalid_path", "경로 인코딩이 올바르지 않다")
  }
}

function cleanFilename(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined
  return value.replace(/[\u0000-\u001f\u007f]/g, "?").slice(0, 120)
}

/** upstream file part 의 data URL 이미지를 첨부로 바꾼다. 파일 경로·비이미지는 거부한다. */
function promptImage(part: Record<string, unknown>): ImageAttachment {
  const url = typeof part.url === "string" ? part.url : ""
  const declared = typeof part.mime === "string" ? part.mime.toLowerCase() : ""
  if (!url.startsWith("data:") || !/^image\/(png|jpe?g|gif|webp)$/.test(declared)) {
    throw new ServerError(400, "unsupported_part", "file 파트는 png/jpeg/gif/webp data URL 이미지만 지원한다")
  }
  const match = /^data:[^,]*;base64,(.*)$/is.exec(url)
  if (!match) throw new ServerError(400, "invalid_part", "file 파트의 data URL이 올바르지 않다")
  const encoded = (match[1] as string).replace(/\s+/g, "")
  if (!encoded || encoded.length > Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 4) {
    throw new ServerError(413, "image_too_large", "이미지가 너무 크다")
  }
  let bytes: Buffer
  try {
    bytes = Buffer.from(encoded, "base64")
  } catch {
    throw new ServerError(400, "invalid_part", "이미지 base64가 올바르지 않다")
  }
  if (bytes.length === 0) throw new ServerError(400, "invalid_part", "이미지가 비어 있다")
  if (bytes.length > MAX_IMAGE_BYTES) throw new ServerError(413, "image_too_large", "이미지가 너무 크다")
  const mime = sniffImageMime(bytes)
  if (!mime) throw new ServerError(400, "unsupported_image", "지원하지 않는 이미지 형식이다")
  return {
    mime,
    data: bytes.toString("base64"),
    size: bytes.length,
    ...(cleanFilename(part.filename) ? { filename: cleanFilename(part.filename) } : {}),
  }
}

function promptInput(body: Record<string, unknown>): { text: string; images: ImageAttachment[] } {
  const parts = body.parts
  if (Array.isArray(parts)) {
    const texts: string[] = []
    const images: ImageAttachment[] = []
    for (const part of parts) {
      if (!part || typeof part !== "object" || Array.isArray(part)) {
        throw new ServerError(400, "invalid_part", "parts 항목이 올바르지 않다")
      }
      const record = part as Record<string, unknown>
      if (record.type === "text") {
        if (typeof record.text !== "string") {
          throw new ServerError(400, "invalid_part", "text 파트에 text 문자열이 필요하다")
        }
        const text = record.text.trim()
        if (text) texts.push(text)
        continue
      }
      if (record.type === "file") {
        images.push(promptImage(record))
        continue
      }
      throw new ServerError(400, "unsupported_part", "text 또는 file 파트만 지원한다")
    }
    if (images.length > MAX_ATTACHMENTS) {
      throw new ServerError(400, "too_many_attachments", `이미지는 메시지당 ${MAX_ATTACHMENTS}개까지 붙일 수 있다`)
    }
    const text = texts.join("\n\n").trim()
    if (!text && images.length === 0) throw new ServerError(400, "empty_prompt", "빈 프롬프트는 보낼 수 없다")
    return { text: text || "첨부한 이미지를 확인해 줘.", images }
  }
  if (typeof body.text === "string") {
    const text = body.text.trim()
    if (!text) throw new ServerError(400, "empty_prompt", "빈 프롬프트는 보낼 수 없다")
    return { text, images: [] }
  }
  throw new ServerError(400, "missing_prompt", "parts 또는 text가 필요하다")
}

function promptModel(body: Record<string, unknown>): string | undefined {
  const model = body.model
  if (typeof model === "string") return model.trim() || undefined
  if (!model || typeof model !== "object" || Array.isArray(model)) return undefined
  const modelID = (model as Record<string, unknown>).modelID
  return typeof modelID === "string" && modelID.trim() ? modelID.trim() : undefined
}

function promptAgent(body: Record<string, unknown>, cwd: string = process.cwd()): string | undefined {
  const agent = body.agent
  if (typeof agent !== "string" || !agent.trim()) return undefined
  try {
    return resolveAgent(agent, cwd).name
  } catch (error) {
    throw new ServerError(400, "agent_unknown", (error as Error).message)
  }
}

function isInbound(value: unknown): boolean {
  return value === "accept" || value === "hold" || value === "refuse"
}

function legacyWriteDisabled(): boolean {
  const value = process.env.CROAKCODE_LEGACY_WRITE?.trim().toLowerCase()
  return value === "0" || value === "false" || value === "no" || value === "off"
}

function historyInfo(id: string): Record<string, unknown> {
  const data = exportHistoryV2(id)
  if (!data) throw new ServerError(404, "history_not_found", `세션을 찾을 수 없다: ${id}`)
  return data.info
}

function historyMessages(id: string): Array<Record<string, unknown>> {
  const data = exportHistoryV2(id)
  if (!data) throw new ServerError(404, "history_not_found", `세션을 찾을 수 없다: ${id}`)
  return data.messages as Array<Record<string, unknown>>
}

function legacyOptions(id: string, title: string) {
  if (legacyWriteDisabled()) return undefined
  const existing = legacySessionFile(id)
  const file = existing ?? legacyMirrorFile()
  if (!file) return undefined
  return { legacyFile: file, legacyCreate: !existing, legacyTitle: title }
}

function newLegacyOptions(title: string) {
  if (legacyWriteDisabled()) return undefined
  const file = legacyMirrorFile()
  return file ? { legacyFile: file, legacyCreate: true, legacyTitle: title } : undefined
}

function sessionCwd(body: Record<string, unknown>, fallback: string): string {
  const requested = typeof body.cwd === "string" ? body.cwd : typeof body.directory === "string" ? body.directory : ""
  if (!requested) return fallback
  if (resolve(fallback, requested) !== resolve(fallback)) {
    throw new ServerError(400, "cwd_unsupported", "서버가 시작된 작업 디렉터리 밖의 세션은 만들 수 없다")
  }
  return fallback
}

function publicAuthPrompts(prompts: PluginAuthPrompt[] | undefined): Array<Record<string, unknown>> | undefined {
  if (!prompts || prompts.length === 0) return undefined
  return prompts.map((prompt) => {
    if (prompt.type === "select") {
      return {
        type: "select",
        key: prompt.key,
        message: prompt.message,
        options: prompt.options.map((option) => ({
          label: option.label,
          value: option.value,
          ...(option.hint ? { hint: option.hint } : {}),
        })),
        ...(prompt.when ? { when: prompt.when } : {}),
      }
    }
    return {
      type: "text",
      key: prompt.key,
      message: prompt.message,
      ...(prompt.placeholder ? { placeholder: prompt.placeholder } : {}),
      ...(prompt.when ? { when: prompt.when } : {}),
    }
  })
}

function publicAuthMethods(method: PluginAuthMethod): Record<string, unknown> {
  return {
    type: method.type,
    label: method.label,
    ...(publicAuthPrompts(method.prompts) ? { prompts: publicAuthPrompts(method.prompts) } : {}),
  }
}

function authMethodIndex(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null
}

function authInputs(value: unknown): Record<string, string> {
  if (value === undefined) return {}
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ServerError(400, "provider_auth_invalid", "inputs는 문자열 객체여야 한다")
  }
  const out: Record<string, string> = {}
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (typeof item !== "string") {
      throw new ServerError(400, "provider_auth_invalid", `inputs.${key} 는 문자열이어야 한다`)
    }
    out[key] = item
  }
  return out
}

function authPromptApplies(prompt: PluginAuthPrompt, inputs: Record<string, string>): boolean {
  if (prompt.when) {
    const equal = inputs[prompt.when.key] === prompt.when.value
    if (prompt.when.op === "eq" ? !equal : equal) return false
  }
  if (prompt.condition && !prompt.condition(inputs)) return false
  return true
}

function validateAuthInputs(method: PluginAuthMethod, inputs: Record<string, string>): void {
  for (const prompt of method.prompts ?? []) {
    if (prompt.type !== "text" || !prompt.validate) continue
    if (!authPromptApplies(prompt, inputs)) continue
    const value = inputs[prompt.key]
    if (value === undefined) continue
    const error = prompt.validate(value)
    if (error) throw new ServerError(400, "provider_auth_invalid", error)
  }
}

function authMethodsFor(plugins: Pick<LoadedPlugins, "hooks">): Record<string, Array<Record<string, unknown>>> {
  // 프로토타입 키("__proto__" 등)를 안전하게 다루고, 깨진 method 하나가 전체 목록을 깨지 않게 한다.
  const out: Record<string, Array<Record<string, unknown>>> = Object.create(null)
  for (const hooks of plugins.hooks) {
    if (!hooks.auth || !Array.isArray(hooks.auth.methods)) continue
    const methods: Array<Record<string, unknown>> = []
    for (const method of hooks.auth.methods) {
      if (!method || typeof method !== "object") continue
      try {
        methods.push(publicAuthMethods(method))
      } catch {
        // 형식이 깨진 method는 노출하지 않는다.
      }
    }
    if (methods.length > 0) out[hooks.auth.provider] = methods
  }
  return out
}

function providerAuthFromHook(result: PluginAuthSuccess): ProviderAuth {
  if ("key" in result) {
    return {
      type: "api",
      key: result.key,
      ...(result.metadata ? { metadata: result.metadata } : {}),
    }
  }
  return {
    type: "oauth",
    refresh: result.refresh,
    access: result.access,
    expires: result.expires,
    ...(result.accountId ? { accountId: result.accountId } : {}),
    ...(result.enterpriseUrl ? { enterpriseUrl: result.enterpriseUrl } : {}),
  }
}

async function providerHookModels(
  plugins: Pick<LoadedPlugins, "hooks">,
  provider: Record<string, unknown> & { id: string },
): Promise<ModelInfo[]> {
  const raw = await runProviderModels(plugins, provider, providerAuthGet(provider.id))
  return modelsFromProviderHook(raw)
}

export async function startServer(options: ServeOptions): Promise<ServeHandle> {
  const cwd = resolve(options.cwd ?? process.cwd())
  const hostname = options.hostname ?? "127.0.0.1"
  const port = options.port ?? 0
  const cors = options.cors ?? []
  const password = options.password ?? process.env.CROAKCODE_SERVER_PASSWORD ?? ""
  const username = options.username ?? process.env.CROAKCODE_SERVER_USERNAME ?? "croakcode"
  const gate = options.gate
  const providerID = "litellm-head"
  // 공급자 auth/provider 훅과 config 훅을 서버 수명 동안 한 번 로드한다.
  const pluginConfig: PluginConfig = { provider: { "litellm-head": { models: {} } } }
  const plugins = await loadPlugins({ cwd, config: pluginConfig })
  const pendingAuth = new Map<string, PluginAuthOAuthResult>()
  const active = new Map<string, Promise<Array<Record<string, unknown>>>>()
  const aborters = new Map<string, () => boolean>()
  // 진행 중인 프롬프트의 세션. 원격 태스크 취소가 실행 중인 하위 작업에 닿게 한다.
  const liveSessions = new Map<string, Session>()
  const cancelRequested = new Set<string>()
  const lastErrors = new Map<string, string>()
  const currentTurns = new Map<string, TurnActivity>()
  const approvals = new Map<
    string,
    {
      id: string
      sessionID: string
      permission: string
      prompt: string
      createdAt: number
      resolve: (answer: string) => void
    }
  >()
  // /undo 뒤 /redo 를 다른 요청에서도 이어 갈 수 있게 되돌리기 스택을 서버가 보관한다.
  const redoStacks = new Map<string, RedoEntry[]>()
  const approvalPermission = (prompt: string): string => {
    if (prompt.startsWith("shell 승인 필요")) return "shell"
    if (prompt.startsWith("MCP 도구")) return "mcp"
    const tool = /^도구 '([^']+)'/.exec(prompt)
    if (tool) return tool[1] as string
    return "unknown"
  }

  type EventClient = {
    controller: ReadableStreamDefaultController<Uint8Array>
    heartbeat: ReturnType<typeof setInterval>
  }
  const eventClients = new Set<EventClient>()
  const encoder = new TextEncoder()
  const encodeEvent = (type: string, properties: Record<string, unknown> = {}) =>
    encoder.encode(
      `event: message\ndata: ${JSON.stringify({ id: `evt_${randomUUID().replace(/-/g, "")}`, type, properties })}\n\n`,
    )
  const publish = (type: string, properties: Record<string, unknown> = {}) => {
    if (eventClients.size === 0) return
    const data = encodeEvent(type, properties)
    for (const client of eventClients) {
      try {
        client.controller.enqueue(data)
      } catch {
        clearInterval(client.heartbeat)
        eventClients.delete(client)
      }
    }
  }
  const publishSession = (id: string) => {
    const info = historyInfo(id)
    if (info) publish("session.updated", { info })
  }

  const approve = (requestID: string, answer: string) => {
    const approval = approvals.get(requestID)
    if (!approval) return false
    approvals.delete(requestID)
    approval.resolve(answer)
    publish("permission.replied", {
      sessionID: approval.sessionID,
      requestID,
      reply: answer === "y" ? "once" : "reject",
    })
    return true
  }

  const settleApprovals = (sessionID: string, answer: string): number => {
    let settled = 0
    for (const [id, approval] of approvals) {
      if (approval.sessionID !== sessionID) continue
      approve(id, answer)
      settled += 1
    }
    return settled
  }

  const authSession = () => {
    try {
      return loadAuthSession()
    } catch {
      return null
    }
  }
  // 모델 호출은 croak-gate 세션을 쓰지만, `/auth/:id`로 저장한 자격 증명도 enabled로 본다.
  const providerEnabled = () => Boolean(authSession()) || hasProviderAuth(providerID)
  const providerV2Enabled = (id: string): false | Record<string, string> => {
    const gate = isGateProvider(id)
    if (gate ? !providerEnabled() : !hasProviderAuth(id)) return false
    return { via: "account", service: gate ? "croak-gate" : id }
  }
  const providerModels = async (): Promise<Record<string, Record<string, unknown>>> => {
    let gateModels: ModelInfo[] = []
    try {
      gateModels = (await listModels(gate ?? openGate())).models
    } catch {
      // 게이트에 닿지 않아도 플러그인 config/provider 훅 모델은 보여준다.
    }
    const configured = modelsFromPluginConfig(plugins.config)
    const base = providerModelMap(mergeModelLists(gateModels, configured))
    // provider 훅은 업스트림처럼 지금까지 알려진 모델 맵을 받는다.
    const hooked = await providerHookModels(plugins, {
      id: providerID,
      name: "croak-gate",
      source: "custom",
      env: [],
      options: { baseURL: authUrl() ?? "croak-gate" },
      models: base,
    })
    return providerModelMap(mergeModelLists(mergeModelLists(gateModels, configured), hooked))
  }
  const providerList = async (): Promise<Record<string, unknown>> => {
    const models = await providerModels()
    const gate: Record<string, unknown> = {
      id: providerID,
      name: "croak-gate",
      source: "custom",
      env: [],
      options: { baseURL: authUrl() ?? "croak-gate" },
      models,
    }
    // auth 훅 loader가 있으면 저장된 자격 증명으로 공급자 옵션을 채운다.
    const gateOptions = await runAuthLoader(plugins, { ...gate, id: providerID }, providerAuthGet(providerID))
    if (Object.keys(gateOptions).length > 0) gate.options = gateOptions
    const all: Array<Record<string, unknown>> = [gate]
    const ids = [...pluginAuthProviders(plugins), ...pluginProviderIDs(plugins)]
    for (const id of ids) {
      if (id === providerID || all.some((item) => item.id === id)) continue
      const item: Record<string, unknown> = {
        id,
        name: id,
        source: "custom",
        env: [],
        options: {},
        models: {},
      }
      const hooked = await providerHookModels(plugins, item as Record<string, unknown> & { id: string })
      item.models = providerModelMap(hooked)
      const options = await runAuthLoader(plugins, { ...item, id }, providerAuthGet(id))
      if (Object.keys(options).length > 0) item.options = options
      all.push(item)
    }
    const connected = [providerEnabled() ? providerID : null, ...ids.map((id) => (hasProviderAuth(id) ? id : null))]
      .filter((id): id is string => id !== null)
      .filter((id, index, list) => list.indexOf(id) === index)
    return {
      all,
      default: Object.keys(models).length > 0 ? { [providerID]: Object.keys(models)[0] } : {},
      connected,
    }
  }
  const isGateProvider = (id: string) => id === providerID || id === "croak" || id === "croak-gate"
  const knownProvider = (id: string) =>
    isGateProvider(id) || pluginAuthHook(plugins, id) !== null || pluginProviderIDs(plugins).includes(id)
  const oauthHooks = authMethodsFor(plugins)

  const safe = <T>(operation: () => T): T => {
    try {
      return operation()
    } catch (error) {
      if (error instanceof SafeError) throw new ServerError(400, error.code, error.message)
      throw error
    }
  }

  const fileNodes = (absolute: string): Array<Record<string, unknown>> => {
    const nodes: Array<Record<string, unknown>> = []
    let entries
    try {
      entries = readdirSync(absolute, { withFileTypes: true })
    } catch {
      throw new ServerError(400, "file_read_failed", "디렉터리를 읽을 수 없다")
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      if (deniedPath(entry.name)) continue
      const path = relative(cwd, join(absolute, entry.name)).split("\\").join("/")
      nodes.push({
        name: entry.name,
        path: path || entry.name,
        absolute: join(absolute, entry.name),
        type: entry.isDirectory() ? "directory" : "file",
        ignored: false,
      })
    }
    return nodes.sort((a, b) => String(a.name).localeCompare(String(b.name)))
  }

  const output = new Writable({
    write(_chunk, _encoding, callback) {
      callback()
    },
  })

  const runPrompt = async (
    id: string,
    input: { text: string; images: ImageAttachment[] },
    body: Record<string, unknown>,
  ): Promise<Array<Record<string, unknown>>> => {
    let loaded = loadHistory(id)
    if (!loaded) throw new ServerError(404, "history_not_found", `세션을 찾을 수 없다: ${id}`)
    if (loaded.source === "legacy") {
      loaded = importLegacyHistory(id, loaded.cwd) ?? loaded
    }
    const before = loaded.messages.length
    const agent = promptAgent(body, loaded.cwd) ?? loaded.agent ?? undefined
    const model = promptModel(body)
    const store = createHistoryStore(loaded.cwd, id, agent, {
      ...(legacyOptions(id, `server-${id.replace(/^ses_/, "").slice(0, 8)}`) ?? {}),
      title: loaded.title ?? undefined,
    })
    let session: Session | null = null
    const priorHistoryLength = loaded.messages.filter((message) => message.role !== "system").length
    let pendingMessages: Message[] = []
    try {
      session = await startSession({
        name: id,
        taskParentID: id,
        toolJournal: store,
        cwd: loaded.cwd,
        input: new PassThrough(),
        output,
        gate: gate ?? openGate(),
        history: loaded.messages.filter((message) => message.role !== "system"),
        title: loaded.title ?? undefined,
        modelTitle: true,
        agent,
        model,
        redoStack: redoStacks.get(id),
        onRedo: (entries) => {
          if (entries.length === 0) redoStacks.delete(id)
          else redoStacks.set(id, entries)
        },
        ask: async (prompt) => {
          return new Promise<string>((resolve) => {
            const requestID = `per_${randomUUID().replace(/-/g, "").slice(0, 16)}`
            const permission = approvalPermission(prompt)
            approvals.set(requestID, {
              id: requestID,
              sessionID: id,
              permission,
              prompt,
              createdAt: Date.now(),
              resolve,
            })
            publish("permission.asked", {
              id: requestID,
              sessionID: id,
              permission,
              title: prompt,
              createdAt: Date.now(),
            })
          })
        },
        onTurnActivity: (activity) => {
          if (activity.turnOutcome) store.setTurnOutcome(activity.turnOutcome)
          currentTurns.set(id, {
            ...activity,
            turnOutcome: activity.turnOutcome ?? currentTurns.get(id)?.turnOutcome,
          })
          if (activity.activity === "busy") {
            const { activity: type, ...details } = activity
            publish("session.status", { sessionID: id, status: { type, ...details } })
          }
        },
        onAppend: (message) => {
          store.persist(message)
          pendingMessages.push(message)
        },
        onCheckpoint: (messages) => {
          store.persistBatch(messages)
          pendingMessages.push(...messages)
        },
        onToolRecovery: (notice) => publish("session.tool_recovery", { sessionID: id, ...notice }),
        onReplace: (messages, reason) => {
          store.replace(messages, reason)
          if (reason === undefined) {
            pendingMessages = messages.slice(priorHistoryLength)
            return
          }
          publish("session.updated", { info: historyInfo(id) })
        },
        onAgent: (name) => {
          store.setAgent(name)
          publishSession(id)
        },
        onTitle: (title) => {
          store.setTitle(title)
          publishSession(id)
        },
      })
      liveSessions.set(id, session)
      aborters.set(id, () => session?.abort() ?? false)
      if (cancelRequested.delete(id)) session.abort()
      if (input.images.length > 0) session.attach(input.images)
      await session.handleLine(input.text)
      for (const message of pendingMessages) {
        publish("message.updated", { sessionID: id, info: message })
      }
      store.setStatus("idle")
      publishSession(id)
    } catch (error) {
      store.setStatus("error")
      publishSession(id)
      publish("session.error", {
        sessionID: id,
        error: error instanceof Error ? error.message : String(error),
      })
      throw error
    } finally {
      liveSessions.delete(id)
      aborters.delete(id)
      cancelRequested.delete(id)
      settleApprovals(id, "n")
      if (session) await session.interrupt()
      store.close()
    }
    return historyMessages(id).slice(before)
  }

  const startRun = (
    id: string,
    input: { text: string; images: ImageAttachment[] },
    body: Record<string, unknown>,
  ): Promise<Array<Record<string, unknown>>> => {
    if (active.has(id)) throw new ServerError(409, "session_busy", "세션이 이미 실행 중이다")
    lastErrors.delete(id)
    const startedAt = Date.now()
    currentTurns.set(id, { activity: "busy", phase: "requesting", turnStartedAt: startedAt })
    publish("session.status", { sessionID: id, status: { type: "busy", phase: "requesting", turnStartedAt: startedAt } })
    const promise = runPrompt(id, input, body)
    active.set(id, promise)
    void promise
      .catch((error: unknown) => {
        lastErrors.set(id, error instanceof Error ? error.message : String(error))
      })
      .finally(() => {
        active.delete(id)
        const error = lastErrors.get(id)
        const turn = currentTurns.get(id)
        currentTurns.delete(id)
        publish("session.status", {
          sessionID: id,
          status: {
            type: error ? "error" : "idle",
            turnElapsedMs: turn?.turnElapsedMs,
            turnOutcome: error ? "error" : turn?.turnOutcome,
            ...(error ? { error } : {}),
          },
        })
      })
    return promise
  }

  const server = Bun.serve({
    hostname,
    port,
    idleTimeout: 255,
    async fetch(request) {
      const url = new URL(request.url)
      const path = url.pathname.replace(/\/+$/, "") || "/"
      const origin = request.headers.get("origin")
      const respond = (data: unknown, status = 200) => withCors(json(data, status), origin, cors)
      const fail = (status: number, code: string, message: string) => respond({ error: { code, message } }, status)
      try {
        if (request.method === "OPTIONS") {
          return withCors(new Response(null, { status: 204 }), origin, cors)
        }
        if (path !== "/global/health" && path !== "/" && !authorized(request, password, username)) {
          return withCors(
            new Response(JSON.stringify({ error: { code: "unauthorized", message: "인증이 필요하다" } }), {
              status: 401,
              headers: { "content-type": "application/json; charset=utf-8", "www-authenticate": 'Basic realm="croakcode"' },
            }),
            origin,
            cors,
          )
        }

        if (path === "/" && request.method === "GET") {
          if (options.web) {
            return withCors(
              new Response(WEB_HTML, {
                headers: {
                  "content-type": "text/html; charset=utf-8",
                  "content-security-policy":
                    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'",
                },
              }),
              origin,
              cors,
            )
          }
          return respond({
            name: "croakcode-next",
            version: options.version,
            endpoints: [
              "/global/health",
              "/global/config",
              "/path",
              "/project",
              "/project/current",
              "/project/init",
              "/event",
              "/agent",
              "/skill",
              "/models",
              "/provider",
              "/provider/auth",
              "/file",
              "/file/content",
              "/find",
              "/find/file",
              "/session",
              "/session/status",
              "/session/:id",
              "/session/:id/message",
              "/session/:id/prompt_async",
              "/session/:id/todo",
              "/session/:id/fork",
              "/permission",
              "/permission/:requestID/reply",
              "/tui/append-prompt",
              "/tui/submit-prompt",
              "/tui/clear-prompt",
              "/tui/execute-command",
              "/tui/show-toast",
              "/tui/publish",
              "/tui/select-session",
              "/tui/open-help",
              "/tui/open-sessions",
              "/tui/open-themes",
              "/tui/open-models",
              "/tui/control/next",
              "/tui/control/response",
              "/auth/:providerID",
              "/provider/:id/oauth/authorize",
              "/api/session",
              "/api/session/:id/prompt",
              "/api/session/:id/message",
              "/api/model",
              "/api/provider",
            ],
          })
        }

        if (path === "/global/health" && request.method === "GET") {
          return respond({ healthy: true, version: options.version, pid: process.pid })
        }

        if (path === "/event" && request.method === "GET") {
          let client: EventClient | null = null
          const cleanup = () => {
            if (!client) return
            clearInterval(client.heartbeat)
            eventClients.delete(client)
            client = null
          }
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              client = {
                controller,
                heartbeat: setInterval(() => {
                  try {
                    controller.enqueue(encodeEvent("server.heartbeat"))
                  } catch {
                    cleanup()
                  }
                }, 10_000),
              }
              eventClients.add(client)
              controller.enqueue(encodeEvent("server.connected"))
              request.signal.addEventListener("abort", cleanup, { once: true })
            },
            cancel() {
              cleanup()
            },
          })
          return withCors(
            new Response(stream, {
              headers: {
                "content-type": "text/event-stream; charset=utf-8",
                "cache-control": "no-cache, no-transform",
                connection: "keep-alive",
                "x-accel-buffering": "no",
              },
            }),
            origin,
            cors,
          )
        }

        if (path === "/global/config" && request.method === "GET") {
          return respond(loadSettings())
        }

        if (path === "/global/config" && request.method === "PATCH") {
          const body = await readJson(request)
          const current = loadSettings()
          if (body.inbound !== undefined && !isInbound(body.inbound)) {
            throw new ServerError(400, "invalid_inbound", "inbound 는 accept, hold, refuse 중 하나여야 한다")
          }
          if (body.thinking !== undefined && !isThinkingMode(body.thinking)) {
            throw new ServerError(400, "invalid_thinking", "thinking 은 show 또는 hide 여야 한다")
          }
          const next = {
            inbound: body.inbound === undefined ? current.inbound : body.inbound,
            thinking: body.thinking === undefined ? current.thinking : body.thinking,
          }
          saveSettings(next)
          return respond(next)
        }

        if (path === "/path" && request.method === "GET") {
          return respond({
            cwd,
            data: dataDir(),
            database: dbFile(),
            config: configFile(),
            auth: sessionFile(),
            gate: authUrl() ?? null,
            peers: peersDir(),
            repos: repoCacheDir(),
            sockets: socketDir(),
          })
        }

        if (path === "/project" && request.method === "GET") {
          try {
            registerProject(cwd)
          } catch {
            // 현재 디렉터리를 기록하지 못해도 기존 프로젝트 목록은 돌려준다.
          }
          return respond(listProjects())
        }

        if ((path === "/project/current" || path === "/project/init") && request.method === (path === "/project/init" ? "POST" : "GET")) {
          return respond(registerProject(cwd), path === "/project/init" ? 201 : 200)
        }

        if (path === "/project/workspaces" && request.method === "GET") {
          const project = registerProject(cwd)
          return respond(listWorkspaces(project.id))
        }

        const projectRoute = /^\/project\/([^/]+)(?:\/(session|workspace))?$/.exec(path)
        if (projectRoute) {
          const projectID = decodePart(projectRoute[1] as string)
          const project = getProject(projectID)
          if (!project) throw new ServerError(404, "project_not_found", `프로젝트를 찾을 수 없다: ${projectID}`)
          const sub = projectRoute[2]

          if (!sub && request.method === "GET") return respond(project)

          if (sub === "workspace" && request.method === "GET") {
            return respond(listWorkspaces(project.id))
          }

          if (sub === "workspace" && request.method === "POST") {
            const body = await readJson(request)
            const directory =
              typeof body.directory === "string" ? body.directory : typeof body.path === "string" ? body.path : ""
            if (!directory) {
              throw new ServerError(400, "invalid_workspace", "워크스페이스 directory 가 필요하다")
            }
            try {
              return respond(
                addWorkspace(project.id, directory, {
                  type: typeof body.type === "string" ? body.type : undefined,
                  name: typeof body.name === "string" ? body.name : undefined,
                }),
                201,
              )
            } catch (error) {
              throw new ServerError(400, "workspace_unavailable", (error as Error).message)
            }
          }

          if (sub === "session" && request.method === "GET") {
            const limit = parseLimit(url.searchParams.get("limit"), 20, MAX_LIST_LIMIT)
            const search = (url.searchParams.get("search") ?? "").trim().toLowerCase()
            const out: Array<Record<string, unknown>> = []
            for (const row of listHistory(MAX_LIST_LIMIT * 5)) {
              if (!row.cwd || !projectContains(project, row.cwd)) continue
              const info = exportHistoryV2(row.id)?.info
              if (!info) continue
              if (
                search &&
                !`${row.id} ${row.title ?? ""} ${String(info.title ?? "")} ${row.cwd}`.toLowerCase().includes(search)
              )
                continue
              out.push(info)
              if (out.length >= limit) break
            }
            return respond(out)
          }

          if (sub === "session" && request.method === "POST") {
            const body = await readJson(request)
            const target = sessionCwd(body, project.worktree)
            if (!projectContains(project, target)) {
              throw new ServerError(400, "invalid_cwd", "세션 디렉터리가 이 프로젝트 안에 있지 않다")
            }
            const agent = promptAgent(body, target)
            const title =
              typeof body.title === "string" && body.title.trim()
                ? body.title.trim().slice(0, 200)
                : `세션 ${new Date().toISOString()}`
            const store = createHistoryStore(target, undefined, agent, {
              ...(newLegacyOptions(title) ?? {}),
              title,
            })
            try {
              store.setStatus("idle")
            } finally {
              store.close()
            }
            const info = historyInfo(store.id)
            if (info) publish("session.updated", { info })
            return respond(info, 201)
          }
        }

        const workspaceRoute = /^\/project\/([^/]+)\/workspace\/([^/]+)$/.exec(path)
        if (workspaceRoute && request.method === "DELETE") {
          const projectID = decodePart(workspaceRoute[1] as string)
          const workspaceID = decodePart(workspaceRoute[2] as string)
          if (!getProject(projectID)) {
            throw new ServerError(404, "project_not_found", `프로젝트를 찾을 수 없다: ${projectID}`)
          }
          if (!removeWorkspace(projectID, workspaceID)) {
            throw new ServerError(404, "workspace_not_found", `워크스페이스를 찾을 수 없다: ${workspaceID}`)
          }
          return respond(true)
        }

        if (path === "/agent" && request.method === "GET") {
          return respond(listAgents(cwd))
        }

        if (path === "/skill" && request.method === "GET") {
          return respond(discoverSkills(cwd))
        }

        if ((path === "/models" || path === "/model") && request.method === "GET") {
          try {
            return respond(await listModels(gate ?? openGate()))
          } catch (error) {
            throw new ServerError(503, "models_unavailable", (error as Error).message)
          }
        }

        if (path === "/provider" && request.method === "GET") return respond(await providerList())

        if (path === "/provider/auth" && request.method === "GET") {
          const methods = { ...oauthHooks }
          if (!methods[providerID]) methods[providerID] = [{ type: "oauth", label: "croak-gate 로그인" }]
          return respond(methods)
        }

        const providerOAuth = /^\/provider\/([^/]+)\/oauth\/(authorize|callback)$/.exec(path)
        if (providerOAuth && request.method === "POST") {
          const id = decodePart(providerOAuth[1] as string)
          const hook = pluginAuthHook(plugins, id)
          if (!hook && !isGateProvider(id)) {
            throw new ServerError(404, "provider_not_found", `공급자를 찾을 수 없다: ${id}`)
          }
          const body = await readJson(request)
          if (providerOAuth[2] === "callback") {
            if (!hook) {
              throw new ServerError(
                400,
                "provider_auth_unsupported",
                "OAuth 콜백은 서버 API가 아니라 `croakcode auth login`에서 처리한다",
              )
            }
            const pending = pendingAuth.get(id)
            if (!pending) throw new ServerError(400, "provider_auth_missing", "진행 중인 OAuth 인증이 없다")
            if (pending.method === "code" && (typeof body.code !== "string" || body.code.length === 0)) {
              throw new ServerError(400, "provider_auth_code_missing", "OAuth 확인 코드가 필요하다")
            }
            let result: PluginAuthSuccess | { type: "failed" }
            try {
              result =
                pending.method === "code"
                  ? await pending.callback(body.code as string)
                  : await pending.callback()
            } catch (error) {
              throw new ServerError(400, "provider_auth_failed", (error as Error).message)
            }
            if (!result || result.type !== "success") {
              throw new ServerError(400, "provider_auth_failed", "OAuth 인증에 실패했다")
            }
            try {
              providerAuthSet(id, parseProviderAuth(providerAuthFromHook(result)))
            } catch (error) {
              throw new ServerError(500, "provider_auth_write_failed", (error as Error).message)
            }
            pendingAuth.delete(id)
            return respond(true)
          }
          if (hook) {
            const index = authMethodIndex(body.method)
            const method = index === null ? undefined : hook.methods[index]
            if (!method) throw new ServerError(400, "provider_auth_invalid", "인증 방법을 찾을 수 없다")
            const inputs = authInputs(body.inputs)
            if (method.type !== "oauth") {
              // 업스트림 서버는 API 키 저장을 `/auth/:id` PUT에 맡기고 authorize에서는 null만 돌려준다.
              validateAuthInputs(method, inputs)
              return respond(null)
            }
            validateAuthInputs(method, inputs)
            let authorization: PluginAuthOAuthResult
            try {
              authorization = await method.authorize(inputs)
            } catch (error) {
              throw new ServerError(400, "provider_auth_failed", (error as Error).message)
            }
            pendingAuth.set(id, authorization)
            return respond({
              url: authorization.url,
              method: authorization.method,
              instructions: authorization.instructions,
            })
          }
          const url = authUrl()
          if (!url) throw new ServerError(400, "provider_auth_unavailable", "CROAK_AUTH_URL 이 설정되지 않았다")
          return respond({ url, method: "auto", instructions: "croakcode auth login 으로 로그인한다" })
        }

        const providerAuth = /^\/auth\/([^/]+)$/.exec(path)
        if (providerAuth) {
          const id = decodePart(providerAuth[1] as string)
          if (!knownProvider(id)) {
            throw new ServerError(404, "provider_not_found", `공급자를 찾을 수 없다: ${id}`)
          }
          // 게이트 별칭(croak, croak-gate)은 정식 id로 저장해야 enabled 판정과 맞는다.
          const storeID = isGateProvider(id) ? providerID : id
          if (request.method === "PUT") {
            const body = await readJson(request)
            let info: ReturnType<typeof parseProviderAuth>
            try {
              info = parseProviderAuth(body)
            } catch (error) {
              throw new ServerError(400, "provider_auth_invalid", (error as Error).message)
            }
            try {
              providerAuthSet(storeID, info)
            } catch (error) {
              throw new ServerError(500, "provider_auth_write_failed", (error as Error).message)
            }
            return respond(true)
          }
          if (request.method === "DELETE") {
            try {
              providerAuthRemove(storeID)
            } catch (error) {
              throw new ServerError(500, "provider_auth_write_failed", (error as Error).message)
            }
            if (isGateProvider(id)) clearAuthSession()
            return respond(true)
          }
        }

        if (path === "/file" && request.method === "GET") {
          const raw = url.searchParams.get("path") ?? "."
          const abs = safe(() => validateReadTarget(cwd, raw))
          return respond(fileNodes(abs))
        }

        if (path === "/file/content" && request.method === "GET") {
          const raw = url.searchParams.get("path")
          if (!raw) throw new ServerError(400, "path_invalid", "path 파라미터가 필요하다")
          const abs = safe(() => validateReadTarget(cwd, raw))
          const content = safe(() => readFileBounded(abs))
          return respond({ type: "text", content })
        }

        if (path === "/file/status" && request.method === "GET") {
          const result = spawnSync("git", ["status", "--porcelain"], { cwd, encoding: "utf8" })
          if (result.status !== 0) return respond([])
          const files = String(result.stdout)
            .split("\n")
            .map((line) => line.trimEnd())
            .filter(Boolean)
            .map((line) => {
              const code = line.slice(0, 2)
              const file = line.slice(3).split(" -> ").at(-1) ?? line.slice(3)
              return {
                path: file,
                added: 0,
                removed: 0,
                status: code.includes("?") ? "added" : code.includes("D") ? "deleted" : "modified",
              }
            })
          return respond(files)
        }

        if (path === "/find" && request.method === "GET") {
          const pattern = url.searchParams.get("pattern") ?? ""
          const rawInclude = url.searchParams.get("include") ?? undefined
          const include = rawInclude && !rawInclude.includes("/") ? `**/${rawInclude}` : rawInclude
          const result = safe(() => grepFiles(cwd, pattern, include))
          return respond(
            result.hits.map((hit) => ({
              path: hit.file,
              lines: { text: hit.text },
              line_number: hit.line,
              absolute_offset: 0,
              submatches: [{ match: { text: pattern }, start: 0, end: 0 }],
            })),
          )
        }

        if (path === "/find/file" && request.method === "GET") {
          const query = (url.searchParams.get("query") ?? "").trim()
          if (!query) throw new ServerError(400, "query_invalid", "query 파라미터가 필요하다")
          const limit = parseLimit(url.searchParams.get("limit"), 50, MAX_LIST_LIMIT)
          const pattern = /[*?]/.test(query) ? query : `**/*${query}*`
          const result = safe(() => findFiles(cwd, pattern))
          return respond(result.files.slice(0, limit))
        }

        if (path === "/find/symbol" && request.method === "GET") return respond([])

        if (path === "/api/model" && request.method === "GET") {
          try {
            return respond(await listModels(gate ?? openGate()))
          } catch (error) {
            throw new ServerError(503, "models_unavailable", (error as Error).message)
          }
        }

        if (path === "/api/provider" && request.method === "GET") {
          const list = await providerList()
          const all = list.all as Array<Record<string, unknown>>
          return respond(
            all.map((provider) => ({
              id: provider.id,
              name: provider.name,
              enabled: providerV2Enabled(String(provider.id)),
              env: provider.env,
              endpoint: { type: "unknown" },
              options: provider.options,
            })),
          )
        }

        const v2Provider = /^\/api\/provider\/([^/]+)$/.exec(path)
        if (v2Provider && request.method === "GET") {
          const id = decodePart(v2Provider[1] as string)
          const canonical = isGateProvider(id) ? providerID : id
          const list = await providerList()
          const all = list.all as Array<Record<string, unknown>>
          const provider = all.find((item) => item.id === canonical)
          if (!provider) throw new ServerError(404, "provider_not_found", `공급자를 찾을 수 없다: ${id}`)
          return respond({
            id: canonical,
            name: provider.name,
            enabled: providerV2Enabled(canonical),
            env: provider.env,
            endpoint: { type: "unknown" },
            options: provider.options,
          })
        }

        if (path === "/api/session" && request.method === "GET") {
          const hasCursor = url.searchParams.has("cursor")
          const hasFilter = ["order", "path", "directory", "search", "roots", "start", "workspace"].some((key) =>
            url.searchParams.has(key),
          )
          if (hasCursor && hasFilter) {
            throw new ServerError(400, "invalid_cursor", "cursor 는 order·필터와 함께 쓸 수 없다")
          }
          const rawCursor = url.searchParams.get("cursor")
          const cursor = rawCursor === null ? null : decodeV2Cursor(rawCursor)
          if (rawCursor !== null && !cursor) throw new ServerError(400, "invalid_cursor", "cursor 가 올바르지 않다")
          const limit = parseLimit(url.searchParams.get("limit"), 50, MAX_LIST_LIMIT)
          const order = cursor?.order ?? (url.searchParams.get("order") === "asc" ? "asc" : "desc")
          const search = (url.searchParams.get("search") ?? "").trim().toLowerCase()
          const directory = url.searchParams.get("path") ?? url.searchParams.get("directory") ?? ""
          const rootsParam = url.searchParams.get("roots")
          const roots = rootsParam === "true" || rootsParam === "1"
          const startParam = url.searchParams.get("start")
          const start = startParam === null ? undefined : Number(startParam)
          if (start !== undefined && (!Number.isFinite(start) || start < 0)) {
            throw new ServerError(400, "invalid_request", "start 는 0 이상의 숫자여야 한다")
          }
          const items: Array<{ id: string; time: { updated: number } } & Record<string, unknown>> = []
          for (const row of listHistory(MAX_LIST_LIMIT * 5)) {
            if (directory && resolve(row.cwd) !== resolve(cwd, directory)) continue
            if (roots && row.parentId) continue
            if (start !== undefined && row.updatedAt < start) continue
            const info = sessionInfoV2(row.id)
            if (!info) continue
            if (search && !String(info.title ?? "").toLowerCase().includes(search)) continue
            const time = info.time as { created: number; updated: number }
            items.push({ ...info, id: row.id, time })
          }
          items.sort((a, b) =>
            order === "asc"
              ? a.time.updated - b.time.updated || a.id.localeCompare(b.id)
              : b.time.updated - a.time.updated || b.id.localeCompare(a.id),
          )
          const page = paginateByCursor(items, cursor, limit)
          const first = page[0]
          const last = page.at(-1)
          return respond({
            items: page,
            cursor: {
              ...(first
                ? { previous: encodeV2Cursor({ id: first.id, time: first.time.updated }, order, "previous") }
                : {}),
              ...(last ? { next: encodeV2Cursor({ id: last.id, time: last.time.updated }, order, "next") } : {}),
            },
          })
        }

        const v2Session = /^\/api\/session\/([^/]+)\/(prompt|message|context|wait|compact)$/.exec(path)
        if (v2Session) {
          const id = decodePart(v2Session[1] as string)
          const action = v2Session[2]
          if (action === "message" || action === "context") {
            if (request.method !== "GET") return fail(405, "method_not_allowed", "GET 만 허용된다")
            const messages = messagesV2(id)
            if (!messages) throw new ServerError(404, "history_not_found", `세션을 찾을 수 없다: ${id}`)
            if (action === "context") return respond(messages)
            const hasCursor = url.searchParams.has("cursor")
            const orderParam = url.searchParams.get("order")
            if (hasCursor && orderParam !== null) {
              throw new ServerError(400, "invalid_cursor", "cursor 는 order 와 함께 쓸 수 없다")
            }
            const rawCursor = url.searchParams.get("cursor")
            const cursor = rawCursor === null ? null : decodeV2Cursor(rawCursor)
            if (rawCursor !== null && !cursor) throw new ServerError(400, "invalid_cursor", "cursor 가 올바르지 않다")
            const limit = parseLimit(url.searchParams.get("limit"), 50, MAX_LIST_LIMIT * 5)
            const order = cursor?.order ?? (orderParam === "asc" ? "asc" : "desc")
            const ordered = (
              order === "asc" ? messages : [...messages].reverse()
            ) as Array<{ id: string; time: { created: number } } & Record<string, unknown>>
            const page = paginateByCursor(ordered, cursor, limit)
            const first = page[0]
            const last = page.at(-1)
            return respond({
              items: page,
              cursor: {
                ...(first
                  ? { previous: encodeV2Cursor({ id: first.id, time: first.time.created }, order, "previous") }
                  : {}),
                ...(last ? { next: encodeV2Cursor({ id: last.id, time: last.time.created }, order, "next") } : {}),
              },
            })
          }
          if (request.method !== "POST") return fail(405, "method_not_allowed", "POST 만 허용된다")
          if (action === "wait") {
            const running = active.get(id)
            if (running) await running.catch(() => {})
            return withCors(new Response(null, { status: 204 }), origin, cors)
          }
          if (action === "compact") {
            await startRun(id, { text: "/compact", images: [] }, {})
            return withCors(new Response(null, { status: 204 }), origin, cors)
          }
          const body = await readJson(request)
          const prompt = body.prompt
          let text = ""
          if (typeof prompt === "string") text = prompt
          else if (prompt && typeof prompt === "object" && !Array.isArray(prompt)) {
            const record = prompt as Record<string, unknown>
            if (typeof record.text === "string") text = record.text
            else if (Array.isArray(record.parts)) {
              text = record.parts
                .map((part) =>
                  part && typeof part === "object" && (part as Record<string, unknown>).type === "text"
                    ? String((part as Record<string, unknown>).text ?? "")
                    : "",
                )
                .filter(Boolean)
                .join("\n")
            }
          }
          if (!text.trim()) throw new ServerError(400, "prompt_invalid", "prompt 가 비어 있다")
          if (Buffer.byteLength(text, "utf8") > MAX_PROMPT_BYTES) {
            throw new ServerError(413, "prompt_too_large", "프롬프트가 너무 크다")
          }
          await startRun(id, { text, images: [] }, body)
          const projected = messagesV2(id) ?? []
          const user = [...projected].reverse().find((message) => message.type === "user")
          return respond(user ?? null)
        }

        if (path === "/tui/control/next" && request.method === "GET") {
          try {
            return respond(await nextTuiRequest(request.signal))
          } catch (error) {
            if ((error as Error).name === "AbortError") return withCors(new Response(null, { status: 204 }), origin, cors)
            throw error
          }
        }
        if (path === "/tui/control/response" && request.method === "POST") {
          submitTuiResponse(await readJsonValue(request))
          return respond(true)
        }

        const tuiAction =
          /^\/tui\/(append-prompt|submit-prompt|clear-prompt|execute-command|show-toast|publish|select-session|open-help|open-sessions|open-themes|open-models)$/.exec(
            path,
          )
        if (tuiAction && request.method === "POST") {
          const action = tuiAction[1] as string
          const body = await readJson(request)
          const textField = (record: Record<string, unknown>, field: string): string => {
            const value = record[field]
            if (typeof value !== "string" || value.length === 0) {
              throw new ServerError(400, "tui_payload_invalid", `${field} 가 필요하다`)
            }
            return value
          }
          const toastPayload = (record: Record<string, unknown>): Record<string, unknown> => {
            const variant = record.variant
            if (variant !== "info" && variant !== "success" && variant !== "warning" && variant !== "error") {
              throw new ServerError(400, "tui_payload_invalid", "variant 가 올바르지 않다")
            }
            const duration = record.duration
            if (duration !== undefined && (typeof duration !== "number" || !Number.isInteger(duration) || duration < 1)) {
              throw new ServerError(400, "tui_payload_invalid", "duration 이 올바르지 않다")
            }
            return {
              message: textField(record, "message"),
              variant,
              duration: duration ?? 5000,
              ...(typeof record.title === "string" ? { title: record.title } : {}),
            }
          }
          switch (action) {
            case "append-prompt":
              publish("tui.prompt.append", { text: textField(body, "text") })
              break
            case "submit-prompt":
              publish("tui.command.execute", { command: "prompt.submit" })
              break
            case "clear-prompt":
              publish("tui.command.execute", { command: "prompt.clear" })
              break
            case "open-help":
              publish("tui.command.execute", { command: "help.show" })
              break
            case "open-sessions":
            case "open-themes":
              publish("tui.command.execute", { command: "session.list" })
              break
            case "open-models":
              publish("tui.command.execute", { command: "model.list" })
              break
            case "execute-command":
              publish("tui.command.execute", { command: TUI_COMMAND_ALIASES[textField(body, "command")] })
              break
            case "show-toast":
              publish("tui.toast.show", toastPayload(body))
              break
            case "publish": {
              const type = textField(body, "type")
              const raw = body.properties
              if (raw !== undefined && (typeof raw !== "object" || raw === null || Array.isArray(raw))) {
                throw new ServerError(400, "tui_payload_invalid", "properties 는 객체여야 한다")
              }
              const properties = (raw as Record<string, unknown> | undefined) ?? {}
              if (type === "tui.prompt.append") publish(type, { text: textField(properties, "text") })
              else if (type === "tui.command.execute")
                publish(type, { command: textField(properties, "command") })
              else if (type === "tui.toast.show") publish(type, toastPayload(properties))
              else if (type === "tui.session.select") {
                const sessionID = textField(properties, "sessionID")
                if (!sessionID.startsWith("ses")) {
                  throw new ServerError(400, "tui_payload_invalid", "sessionID 가 올바르지 않다")
                }
                publish(type, { sessionID })
              } else throw new ServerError(400, "tui_payload_invalid", `알 수 없는 TUI 이벤트다: ${type}`)
              break
            }
            case "select-session": {
              const sessionID = textField(body, "sessionID")
              if (!sessionID.startsWith("ses")) {
                throw new ServerError(400, "tui_payload_invalid", "sessionID 가 올바르지 않다")
              }
              historyInfo(sessionID)
              publish("tui.session.select", { sessionID })
              break
            }
          }
          return respond(true)
        }

        if (path === "/session" && request.method === "GET") {
          const limit = parseLimit(url.searchParams.get("limit"), 20, MAX_LIST_LIMIT)
          const search = (url.searchParams.get("search") ?? "").trim().toLowerCase()
          const directory =
            url.searchParams.get("directory") ?? url.searchParams.get("path") ?? url.searchParams.get("cwd") ?? ""
          const rows = listHistory(MAX_LIST_LIMIT * 5)
          const out: Array<Record<string, unknown>> = []
          for (const row of rows) {
            if (directory && resolve(row.cwd) !== resolve(cwd, directory)) continue
            const info = exportHistoryV2(row.id)?.info
            if (!info) continue
            // 제목 컬럼이 생기기 전 세션은 첫 사용자 텍스트에서 파생한 제목으로도 찾는다.
            if (search && !`${row.id} ${row.title ?? ""} ${String(info.title ?? "")} ${row.cwd}`.toLowerCase().includes(search)) continue
            out.push(info)
            if (out.length >= limit) break
          }
          return respond(out)
        }

        if (path === "/session" && request.method === "POST") {
          const body = await readJson(request)
          const targetCwd = sessionCwd(body, cwd)
          const agent = promptAgent(body, targetCwd)
          const title = typeof body.title === "string" && body.title.trim() ? body.title.trim().slice(0, 200) : `세션 ${new Date().toISOString()}`
          const store = createHistoryStore(targetCwd, undefined, agent, {
            ...(newLegacyOptions(title) ?? {}),
            title,
          })
          try {
            store.setStatus("idle")
          } finally {
            store.close()
          }
          const info = historyInfo(store.id)
          if (info) publish("session.updated", { info })
          return respond(info, 201)
        }

        if (path === "/session/status" && request.method === "GET") {
          const status: Record<string, unknown> = {}
          for (const row of listHistory(MAX_LIST_LIMIT * 5)) {
            const turn = currentTurns.get(row.id)
            status[row.id] = {
              type: active.has(row.id) ? "busy" : row.status === "error" ? "error" : "idle",
              phase: turn?.phase,
              phaseDetail: turn?.phaseDetail,
              turnStartedAt: turn?.turnStartedAt,
              turnOutcome: active.has(row.id) ? undefined : row.lastTurnOutcome ?? undefined,
              ...(lastErrors.has(row.id) ? { error: lastErrors.get(row.id) } : {}),
            }
          }
          for (const id of active.keys()) status[id] ??= { type: "busy", turnStartedAt: currentTurns.get(id)?.turnStartedAt }
          return respond(status)
        }

        if (path === "/permission" && request.method === "GET") {
          const sessionID = url.searchParams.get("sessionID") ?? url.searchParams.get("sessionId") ?? ""
          return respond(
            [...approvals.values()]
              .filter((approval) => !sessionID || approval.sessionID === sessionID)
              .map((approval) => ({
                id: approval.id,
                sessionID: approval.sessionID,
                permission: approval.permission,
                title: approval.prompt,
                createdAt: approval.createdAt,
              })),
          )
        }

        const permissionReply = /^\/permission\/([^/]+)\/reply$/.exec(path)
        if (permissionReply && request.method === "POST") {
          const requestID = decodePart(permissionReply[1] as string)
          const approval = approvals.get(requestID)
          if (!approval) {
            throw new ServerError(404, "permission_not_found", `승인 요청을 찾을 수 없다: ${requestID}`)
          }
          const body = await readJson(request)
          const reply = body.reply ?? body.answer ?? body.response
          let answer = ""
          if (typeof reply === "string") {
            const value = reply.toLowerCase()
            if (["once", "allow", "allow_once", "always", "approve", "approved", "y", "yes"].includes(value)) {
              answer = "y"
            } else if (["reject", "deny", "reject_once", "n", "no"].includes(value)) {
              answer = "n"
            } else {
              throw new ServerError(400, "invalid_permission_reply", "reply 는 승인 또는 거부여야 한다")
            }
          } else if (body.approved === true) {
            answer = "y"
          } else if (body.approved === false) {
            answer = "n"
          } else {
            throw new ServerError(400, "invalid_permission_reply", "reply 문자열이나 approved 불리언이 필요하다")
          }
          approve(requestID, answer)
          return respond({ ok: true, requestID, sessionID: approval.sessionID })
        }

        const sessionPermission = /^\/session\/([^/]+)\/permission$/.exec(path)
        if (sessionPermission && request.method === "GET") {
          const id = decodePart(sessionPermission[1] as string)
          return respond(
            [...approvals.values()]
              .filter((approval) => approval.sessionID === id)
              .map((approval) => ({
                id: approval.id,
                sessionID: approval.sessionID,
                permission: approval.permission,
                title: approval.prompt,
                createdAt: approval.createdAt,
              })),
          )
        }

        const children = /^\/session\/([^/]+)\/children$/.exec(path)
        if (children && request.method === "GET") {
          const id = decodePart(children[1] as string)
          const out: Array<Record<string, unknown>> = []
          for (const row of listHistory(MAX_LIST_LIMIT * 5)) {
            if (row.parentId !== id) continue
            const info = exportHistoryV2(row.id)?.info
            if (info) out.push(info)
          }
          return respond(out)
        }

        const todo = /^\/session\/([^/]+)\/todo$/.exec(path)
        if (todo && request.method === "GET") {
          const id = decodePart(todo[1] as string)
          if (!loadHistory(id)) throw new ServerError(404, "history_not_found", `세션을 찾을 수 없다: ${id}`)
          return respond(loadTodos(id))
        }

        const message = /^\/session\/([^/]+)\/message$/.exec(path)
        if (message) {
          const id = decodePart(message[1] as string)
          if (request.method === "GET") {
            const limit = url.searchParams.get("limit")
            const messages = historyMessages(id)
            return respond(limit ? messages.slice(-parseLimit(limit, messages.length, MAX_LIST_LIMIT * 5)) : messages)
          }
          if (request.method === "POST") {
            const body = await readJson(request)
            const input = promptInput(body)
            if (Buffer.byteLength(input.text, "utf8") > MAX_PROMPT_BYTES) {
              throw new ServerError(413, "prompt_too_large", "프롬프트가 너무 크다")
            }
            const created = await startRun(id, input, body)
            return respond(created.at(-1) ?? null)
          }
        }

        const croak = /^\/session\/([^/]+)\/croak$/.exec(path)
        if (croak && request.method === "POST") {
          const id = decodePart(croak[1] as string)
          const body = await readJson(request)
          const question = typeof body.question === "string" ? body.question.trim() : ""
          if (!question) throw new ServerError(400, "invalid_question", "질문이 비어 있다")
          if (question.length > MAX_CROAK_QUESTION_CHARS) {
            throw new ServerError(413, "question_too_large", `질문은 ${MAX_CROAK_QUESTION_CHARS}자 이하여야 한다`)
          }
          const fromName = typeof body.fromName === "string" && body.fromName ? body.fromName.slice(0, 64) : "원격 세션"
          if (active.has(id)) return respond({ answer: "(다른 작업 중이라 지금은 답할 수 없다)" })
          const loaded = loadHistory(id)
          if (!loaded) throw new ServerError(404, "history_not_found", `세션을 찾을 수 없다: ${id}`)
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), CROAK_TIMEOUT_MS)
          try {
            const answer = await answerCroakForHistory({
              gate: gate ?? openGate(),
              cwd: loaded.cwd,
              sessionID: id,
              history: loaded.messages,
              question,
              fromName,
              ...(loaded.agent ? { agent: loaded.agent } : {}),
              ...(loaded.model ? { model: loaded.model } : {}),
              signal: controller.signal,
            })
            return respond({ answer })
          } catch (error) {
            if (controller.signal.aborted) throw new ServerError(504, "croak_timeout", "croak 답변 시간이 초과됐다")
            throw error
          } finally {
            clearTimeout(timer)
          }
        }

        const messageID = /^\/session\/([^/]+)\/message\/([^/]+)$/.exec(path)
        if (messageID && request.method === "GET") {
          const id = decodePart(messageID[1] as string)
          const target = decodePart(messageID[2] as string)
          const found = historyMessages(id).find((item) => {
            const info = item.info
            return info && typeof info === "object" && (info as Record<string, unknown>).id === target
          })
          if (!found) throw new ServerError(404, "message_not_found", `메시지를 찾을 수 없다: ${target}`)
          return respond(found)
        }

        const promptAsync = /^\/session\/([^/]+)\/prompt_async$/.exec(path)
        if (promptAsync && request.method === "POST") {
          const id = decodePart(promptAsync[1] as string)
          const body = await readJson(request)
          const input = promptInput(body)
          if (Buffer.byteLength(input.text, "utf8") > MAX_PROMPT_BYTES) {
            throw new ServerError(413, "prompt_too_large", "프롬프트가 너무 크다")
          }
          startRun(id, input, body).catch(() => {})
          return withCors(new Response(null, { status: 204 }), origin, cors)
        }

        const fork = /^\/session\/([^/]+)\/fork$/.exec(path)
        if (fork && request.method === "POST") {
          const id = decodePart(fork[1] as string)
          const body = await readJson(request)
          const at = body.at
          if (at !== undefined && (!Number.isSafeInteger(at) || (at as number) < 1)) {
            throw new ServerError(400, "invalid_fork_point", "at 은 1 이상의 정수여야 한다")
          }
          if (active.has(id)) throw new ServerError(409, "session_busy", "실행 중인 세션은 포크할 수 없다")
          try {
            const forked = forkHistory(id, cwd, undefined, at as number | undefined)
            const info = historyInfo(forked.id)
            if (info) publish("session.updated", { info })
            return respond(info, 201)
          } catch (error) {
            const message = (error as Error).message
            if (message === "history_not_found") {
              throw new ServerError(404, "history_not_found", `세션을 찾을 수 없다: ${id}`)
            }
            if (message === "fork_point_invalid") {
              throw new ServerError(400, "fork_point_invalid", "포크 지점이 올바르지 않다")
            }
            throw error
          }
        }

        const taskCancel = /^\/session\/([^/]+)\/tasks\/([^/]+)\/cancel$/.exec(path)
        if (taskCancel && request.method === "POST") {
          const id = decodePart(taskCancel[1] as string)
          const taskId = decodePart(taskCancel[2] as string)
          const task = getTask(taskId)
          if (!task || task.parentSessionId !== id) {
            throw new ServerError(404, "task_not_found", `세션의 태스크를 찾을 수 없다: ${taskId}`)
          }
          const live = liveSessions.get(id)
          if (!live) throw new ServerError(409, "session_not_running", "실행 중인 세션만 태스크를 취소할 수 있다")
          return respond({ cancelled: live.cancelTask(taskId) })
        }

        const taskList = /^\/session\/([^/]+)\/tasks$/.exec(path)
        if (taskList && request.method === "GET") {
          const id = decodePart(taskList[1] as string)
          return respond(listTasks(id, MAX_LIST_LIMIT).map(taskSummary))
        }

        const taskOne = /^\/session\/([^/]+)\/tasks\/([^/]+)$/.exec(path)
        if (taskOne && request.method === "GET") {
          const id = decodePart(taskOne[1] as string)
          const taskId = decodePart(taskOne[2] as string)
          const task = getTask(taskId)
          if (!task || task.parentSessionId !== id) {
            throw new ServerError(404, "task_not_found", `세션의 태스크를 찾을 수 없다: ${taskId}`)
          }
          return respond({ task: taskDetail(task), audit: listTaskAudit(taskId) })
        }

        const abort = /^\/session\/([^/]+)\/abort$/.exec(path)
        if (abort && request.method === "POST") {
          const id = decodePart(abort[1] as string)
          settleApprovals(id, "n")
          const stop = aborters.get(id)
          if (stop) stop()
          else if (active.has(id)) cancelRequested.add(id)
          return respond(true)
        }

        const session = /^\/session\/([^/]+)$/.exec(path)
        if (session) {
          const id = decodePart(session[1] as string)
          if (request.method === "GET") return respond(historyInfo(id))
          if (request.method === "DELETE") {
            if (active.has(id)) throw new ServerError(409, "session_busy", "실행 중인 세션은 삭제할 수 없다")
            publish("session.deleted", { sessionID: id })
            redoStacks.delete(id)
            return respond(deleteHistory(id))
          }
        }

        return fail(404, "not_found", `경로를 찾을 수 없다: ${request.method} ${path}`)
      } catch (error) {
        if (error instanceof ServerError) return withCors(json({ error: { code: error.code, message: error.message } }, error.status), origin, cors)
        if (error instanceof SessionError) return withCors(json({ error: { code: error.code, message: error.message } }, 400), origin, cors)
        const message = error instanceof Error ? error.message : String(error)
        return withCors(json({ error: { code: "internal", message } }, 500), origin, cors)
      }
    },
  })

  const actualHostname = server.hostname
  const actualPort = server.port
  return {
    hostname: actualHostname,
    port: actualPort,
    url: `http://${actualHostname}:${actualPort}`,
    async stop() {
      server.stop(true)
      for (const [id, approval] of approvals) {
        approvals.delete(id)
        approval.resolve("n")
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 2_000)
        void Promise.allSettled([...active.values()]).then(() => {
          clearTimeout(timer)
          resolve()
        })
      })
    },
  }
}
