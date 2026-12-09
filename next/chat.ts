import type { TurnPhase } from "./turn-timing"
import { randomUUID } from "node:crypto"
import { canonicalJson, type openGate } from "./gate"
import { imageDataUrl, type ImageAttachment } from "./image"
import {
  runChatHeaders,
  runChatParams,
  runMessagesTransform,
  runSystemTransform,
  runTextComplete,
  runToolDefinitions,
  type ChatPluginContext,
  type PluginEvent,
} from "./plugins"

export interface Call {
  id: string
  type: "function"
  function: { name: string; arguments: string }
}

export type Message = {
  role: "system" | "user" | "assistant" | "tool"
  content: string | null
  /** 사용자 메시지에 붙인 이미지. 저장소에는 그대로 두고 요청 직렬화 때만 파트로 바꾼다. */
  images?: ImageAttachment[]
  tool_calls?: Call[]
  tool_call_id?: string
  /** 이 응답을 만든 모델 별칭. 통계의 모델별 집계에 쓴다. */
  model?: string
  /** 이 응답의 토큰 사용량. 통계의 토큰 집계에 쓴다. */
  usage?: TokenUsage
  /** 이 응답의 USD 비용. 가격표를 아는 모델이면 채운다. */
  cost?: number
}

type WireContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } }

/** 내부 Message 를 OpenAI 호환 요청 본문으로 바꾼다. 이미지는 user content 파트로 펼친다. */
export function toWireMessage(message: Message): Record<string, unknown> {
  const { images, ...rest } = message
  // model/usage/cost 는 저장·통계용 메타데이터이므로 서버 요청에는 보내지 않는다.
  delete rest.model
  delete rest.usage
  delete rest.cost
  if (message.role !== "user" || !images?.length) return rest
  const parts: WireContentPart[] = []
  if (typeof message.content === "string" && message.content.length > 0) {
    parts.push({ type: "text", text: message.content })
  }
  for (const image of images) parts.push({ type: "image_url", image_url: { url: imageDataUrl(image) } })
  return { ...rest, content: parts }
}

export const DEFAULT_MODEL = "croak"

/** 설정은 `litellm-head/croak` 처럼 공급자 접두사를 붙이지만 게이트는 모델 별칭만 받는다. */
export function gateModelID(value?: string): string {
  const model = value?.trim()
  if (!model) return DEFAULT_MODEL
  const prefix = "litellm-head/"
  return model.startsWith(prefix) ? model.slice(prefix.length) || DEFAULT_MODEL : model
}
const DEFAULT_MAX_STREAM_BYTES = 8 * 1024 * 1024
const MAX_TOOL_CALLS = 32
const MAX_PARALLEL_TOOL_CALLS = 4
const DOOM_LOOP_THRESHOLD = 3

/** 환경 변수 밀리초. 0은 "제한 없음"으로 쓸 수 있게 그대로 돌려준다. */
function envMs(name: string, fallback: number): number {
  const raw = Number(process.env[name])
  return Number.isFinite(raw) && raw >= 0 ? raw : fallback
}

/** 정상 턴의 전체 상한. 기본은 두지 않고 스트림 idle로만 끊는다. 0이면 상한 없음. */
export function chatTimeoutMs(): number {
  return envMs("CROAKCODE_CHAT_TIMEOUT_MS", 0)
}

/** compaction 요청의 전체 상한. idle을 끄는 대신 넉넉한 전체 상한을 둔다. */
export function compactionTimeoutMs(): number {
  return envMs("CROAKCODE_COMPACTION_TIMEOUT_MS", 30 * 60_000)
}

/** 스트림 원시 바이트 상한. 기본 8MiB, 0이면 끈다. */
export function maxStreamBytes(): number {
  return envMs("CROAKCODE_MAX_STREAM_BYTES", DEFAULT_MAX_STREAM_BYTES)
}

/** 정상 턴의 스트림 idle 상한. 기본 120초. 0이면 끈다. */
export function streamIdleTimeoutMs(): number {
  return envMs("CROAKCODE_STREAM_IDLE_TIMEOUT_MS", 120_000)
}

/** compaction 요청의 스트림 idle 상한. 기본은 예외로 끈다. 0이면 끈다. */
export function compactionIdleTimeoutMs(): number {
  return envMs("CROAKCODE_COMPACTION_IDLE_TIMEOUT_MS", 0)
}

export type ChatTurnOptions = {
  /** 요청 전체 상한(ms). 0이면 상한 없음. */
  timeoutMs?: number
  /** 정상 턴의 스트림 idle 상한(ms). compaction 중에는 무시된다. */
  idleTimeoutMs?: number
  /** compaction 요청이면 idle guard를 기본적으로 끈다. */
  compaction?: boolean
  /** compaction 요청에만 적용할 idle 상한(ms). */
  compactionIdleTimeoutMs?: number
  /** 자동 압축이 필요한 턴이면 idle halt를 미룬다. */
  compactionPending?: boolean
  /** 같은 도구 호출이 3번 반복됐을 때 계속할지 결정한다. 없으면 중단한다. */
  doomLoop?: (call: Call) => "continue" | "stop" | Promise<"continue" | "stop">
}

/** 실행 허가를 받지 못한 도구 결과 대신 보내는 고정 문자열(게이트 계약). */
export const UNRUN_RESULT = "[croak] 이 도구 호출은 실행되지 않았다."

/** 게이트 HTTP 오류. 403 unpermitted_tool 복구에 상태와 본문이 필요하다. */
export class ChatHttpError extends Error {
  readonly status: number
  readonly detail: string
  constructor(status: number, detail: string) {
    const suffix = detail.slice(0, 300)
    super(`chat request failed: HTTP ${status}${suffix ? ` (${suffix})` : ""}`)
    this.status = status
    this.detail = detail
  }
}

const TOOLS = [
  {
    type: "function",
    function: {
      name: "read",
      parameters: {
        type: "object",
        properties: { filePath: { type: "string" } },
        required: ["filePath"],
        additionalProperties: false,
      },
    },
  },
]

const TOOL_CHOICE = { type: "function", function: { name: "read" } }

function httpError(status: number, detail?: string): Error {
  const normalized = detail?.replace(/\s+/g, " ").trim() ?? ""
  return new ChatHttpError(status, normalized.slice(0, 2000))
}

function streamError(reason: string): Error {
  return new Error(`chat stream invalid: ${reason}`)
}

/**
 * 일부 모델/프록시가 native tool_calls 대신 본문 맨 앞에 레거시 XML 도구 호출을
 * 흉내 내는 경우가 있다. 그런 텍스트는 절대 실행하지 않고 명확히 거부한다.
 * 코드블록이나 설명 중간의 XML 은 건드리지 않도록 "맨 앞"만 본다.
 */
const TEXT_TOOL_CALL_PATTERNS: Array<{ marker: string; pattern: RegExp }> = [
  { marker: "function_calls", pattern: /^<function_calls(?:\s|>)/i },
  { marker: "invoke", pattern: /^<invoke(?:\s|>)/i },
  { marker: "antml:invoke", pattern: /^<antml:invoke(?:\s|>)/i },
  { marker: "tool_call", pattern: /^<tool_call(?:\s|>)/i },
  { marker: "function", pattern: /^<function(?:\s|=|>)/i },
]

export function textToolCallMarker(text: string): string | null {
  const trimmed = text.trimStart()
  for (const { marker, pattern } of TEXT_TOOL_CALL_PATTERNS) {
    if (pattern.test(trimmed)) return marker
  }
  return null
}

export class TextToolCallError extends Error {
  readonly code = "text_tool_call"
  readonly marker: string
  constructor(marker: string) {
    super(
      `도구 호출이 텍스트로 출력되었다(${marker}). 실행하지 않았다. ` +
        "모델/서버가 native tool calling을 지원하는지, tools 스키마가 전달되는지 확인하라.",
    )
    this.name = "TextToolCallError"
    this.marker = marker
  }
}

type ToolCallState = { id: string; name: string; args: string }

export type TokenUsage = {
  input: number
  output: number
  reasoning: number
  cache: { read: number; write: number }
}

const EMPTY_USAGE: TokenUsage = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }

/** 다음 요청의 맥락 크기. 입력 토큰에는 캐시가, 출력 토큰에는 추론이 이미 포함된다. */
export function contextTokens(usage: TokenUsage): number {
  return usage.input + Math.max(usage.output, usage.reasoning)
}

type StreamState = {
  text: string
  reasoning: string
  calls: Map<number, ToolCallState>
  finishReason: string | null
  usage: TokenUsage
  started: boolean
}

type StreamResult = StreamState

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
}

/** 여러 공급자(OpenAI·Anthropic·OpenRouter/LiteLLM) usage를 공통 토큰 수로 바꾼다. */
function parseUsage(raw: unknown): TokenUsage | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const usage = raw as Record<string, unknown>
  const prompt = usage.prompt_tokens_details as Record<string, unknown> | undefined
  const completion = usage.completion_tokens_details as Record<string, unknown> | undefined
  const outputDetails = usage.output_tokens_details as Record<string, unknown> | undefined
  const inputDetails = usage.input_tokens_details as Record<string, unknown> | undefined
  const cache = usage.cache as Record<string, unknown> | undefined
  const first = (...values: unknown[]): number => {
    for (const value of values) {
      const parsed = count(value)
      if (parsed > 0) return parsed
    }
    return 0
  }
  const cacheRead = first(
    prompt?.cached_tokens,
    inputDetails?.cached_tokens,
    usage.cache_read_input_tokens,
    usage.cache_read_tokens,
    usage.prompt_cache_hit_tokens,
    cache?.read,
  )
  const cacheWrite = first(
    usage.cache_creation_input_tokens,
    usage.cache_write_input_tokens,
    usage.cache_write_tokens,
    cache?.write,
  )
  const promptTokens = count(usage.prompt_tokens)
  // Anthropic input_tokens는 캐시를 제외하므로 총 입력으로 정규화한다.
  const input = promptTokens > 0 ? promptTokens : count(usage.input_tokens) + cacheRead + cacheWrite
  const output = first(usage.completion_tokens, usage.output_tokens)
  const reasoning = first(
    completion?.reasoning_tokens,
    outputDetails?.reasoning_tokens,
    usage.reasoning_tokens,
  )
  return {
    input,
    output,
    reasoning,
    cache: { read: cacheRead, write: cacheWrite },
  }
}

type StreamProgress = (phase: TurnPhase, preview: { text: string; reasoning: string }) => void

function parseEvent(data: string, state: StreamState, onFirst?: () => void, onProgress?: StreamProgress): boolean {
  if (data === "[DONE]") return true

  let chunk: unknown
  try {
    chunk = JSON.parse(data)
  } catch {
    throw streamError("malformed JSON event")
  }
  if (!chunk || typeof chunk !== "object") throw streamError("event is not an object")

  const record = chunk as Record<string, unknown>
  if (record.error !== undefined && record.error !== null) throw streamError("event reported an error")
  const usage = parseUsage(record.usage)
  if (usage) state.usage = usage

  const choices = record.choices
  if (choices === undefined) return false
  if (Array.isArray(choices) && choices.length > 0 && !state.started) {
    state.started = true
    onFirst?.()
  }
  if (!Array.isArray(choices)) throw streamError("choices is not an array")
  if (choices.length === 0) return false

  for (const choice of choices) {
    if (!choice || typeof choice !== "object") throw streamError("choice is not an object")
    const c = choice as Record<string, unknown>
    if (c.index !== 0) continue

    const delta = c.delta
    const d = delta && typeof delta === "object" ? (delta as Record<string, unknown>) : null
    const hasPayload =
      d !== null &&
      ((typeof d.content === "string" && d.content.length > 0) ||
        (typeof d.reasoning_content === "string" && d.reasoning_content.length > 0) ||
        (typeof d.reasoning === "string" && d.reasoning.length > 0) ||
        (Array.isArray(d.tool_calls) && d.tool_calls.length > 0))
    // include_usage 청크는 finish 뒤에 빈 delta와 usage만 다시 보낸다.
    if (state.finishReason !== null) {
      if (hasPayload) throw streamError("delta after finish")
      continue
    }

    if (d) {
      const d = delta as Record<string, unknown>
      let phase: TurnPhase | undefined
      if (typeof d.content === "string" && d.content.length > 0) {
        state.text += d.content
        phase = "responding"
      }
      // LiteLLM/OpenAI 호환 서버는 추론 조각을 reasoning_content 로 보낸다.
      // 일부 서버는 reasoning 을 쓰므로 둘 다 받되, 같은 조각을 두 번 더하지 않는다.
      if (typeof d.reasoning_content === "string" && d.reasoning_content.length > 0) {
        state.reasoning += d.reasoning_content
        phase ??= "reasoning"
      } else if (typeof d.reasoning === "string" && d.reasoning.length > 0) {
        state.reasoning += d.reasoning
        phase ??= "reasoning"
      }
      const toolCalls = d.tool_calls
      if (toolCalls !== undefined) {
        if (!Array.isArray(toolCalls)) throw streamError("tool_calls is not an array")
        if (toolCalls.length) phase ??= "tool-call"
        for (const raw of toolCalls) {
          if (!raw || typeof raw !== "object") throw streamError("tool call is not an object")
          const tc = raw as Record<string, unknown>
          const index = tc.index === undefined ? 0 : tc.index
          if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= MAX_TOOL_CALLS) {
            throw streamError("tool call index is invalid")
          }
          let call = state.calls.get(index)
          if (!call) {
            call = { id: "", name: "", args: "" }
            state.calls.set(index, call)
          }
          // id/name은 보통 첫 조각에만 오지만, 같은 값을 반복하는 서버도 있어 비어 있을 때만 채운다.
          if (typeof tc.id === "string" && tc.id.length > 0 && !call.id) call.id = tc.id
          const fn = tc.function
          if (fn && typeof fn === "object") {
            const f = fn as Record<string, unknown>
            if (typeof f.name === "string" && f.name.length > 0) call.name += f.name
            if (typeof f.arguments === "string") call.args += f.arguments
          }
        }
      }
      if (phase && onProgress) onProgress(phase, { text: state.text, reasoning: state.reasoning })
    }

    if (typeof c.finish_reason === "string" && c.finish_reason.length > 0) {
      if (state.finishReason !== null) throw streamError("duplicate finish reason")
      state.finishReason = c.finish_reason
    }
  }

  return false
}

async function readStream(
  response: Response,
  onFirst?: () => void,
  onProgress?: StreamProgress,
  idleTimeoutMs = 0,
): Promise<StreamResult> {
  if (!response.body) throw streamError("missing body")

  const reader = response.body.getReader()
  const decoder = new TextDecoder("utf-8", { fatal: true })
  const state: StreamState = {
    text: "",
    reasoning: "",
    calls: new Map(),
    finishReason: null,
    usage: EMPTY_USAGE,
    started: false,
  }

  let buffer = ""
  let total = 0
  let done = false
  let sawDone = false
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  let idleTimedOut = false
  const idleLabel = idleTimeoutMs >= 1000 ? `${Math.round(idleTimeoutMs / 1000)}초` : `${idleTimeoutMs}ms`
  const idleMessage = `모델 응답 스트림이 ${idleLabel} 동안 새 데이터를 보내지 않았습니다.`
  const armIdle = () => {
    if (idleTimeoutMs <= 0) return
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = setTimeout(() => {
      idleTimedOut = true
      void reader.cancel().catch(() => {})
    }, idleTimeoutMs)
  }
  const clearIdle = () => {
    if (!idleTimer) return
    clearTimeout(idleTimer)
    idleTimer = null
  }

  const consume = (event: string): boolean => {
    const lines = event.split("\n")
    const dataLines: string[] = []
    for (const line of lines) {
      if (line.startsWith("data:")) {
        let value = line.slice(5)
        if (value.startsWith(" ")) value = value.slice(1)
        dataLines.push(value)
      }
    }
    if (dataLines.length === 0) return false
    return parseEvent(dataLines.join("\n"), state, onFirst, onProgress)
  }

  try {
    while (!done) {
      armIdle()
      const { value, done: eof } = await reader.read()
      clearIdle()
      if (idleTimedOut) throw new Error(idleMessage)
      if (eof) break
      if (!value) continue

      total += value.byteLength
      const maxBytes = maxStreamBytes()
      if (maxBytes > 0 && total > maxBytes) {
        const label = maxBytes >= 1024 * 1024 ? `${Math.round(maxBytes / (1024 * 1024))}MiB` : `${maxBytes}B`
        throw streamError(`응답 스트림이 ${label} 제한을 넘었습니다`)
      }

      buffer += decoder.decode(value, { stream: true })
      buffer = buffer.replace(/\r\n/g, "\n")

      let boundary = buffer.indexOf("\n\n")
      while (boundary !== -1) {
        const event = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        if (consume(event)) {
          sawDone = true
          done = true
          break
        }
        boundary = buffer.indexOf("\n\n")
      }
    }

    if (!done) {
      buffer += decoder.decode()
      buffer = buffer.replace(/\r\n/g, "\n")
      if (buffer.trim().length > 0) {
        if (consume(buffer)) sawDone = true
      }
    }
  } catch (error) {
    if (idleTimedOut) throw new Error(idleMessage)
    if ((error as { name?: string })?.name === "TimeoutError") {
      throw new Error("모델 응답 스트림이 전체 요청 제한 시간을 넘었습니다.")
    }
    throw error
  } finally {
    clearIdle()
    try {
      await reader.cancel()
    } catch {
      // 취소 실패는 무시한다
    }
  }

  if (!sawDone && state.finishReason === null) throw streamError("stream ended without finish")

  const calls: Call[] = []
  for (const [, call] of [...state.calls.entries()].sort((a, b) => a[0] - b[0])) {
    if (!call.id) throw streamError("tool call id missing")
    if (!call.name) throw streamError("tool call name missing")
    calls.push({
      id: call.id,
      type: "function",
      function: { name: call.name, arguments: call.args },
    })
  }

  return { text: state.text, reasoning: state.reasoning, calls, finishReason: state.finishReason, usage: state.usage }
}

export async function completion(
  gate: ReturnType<typeof openGate>,
  ids: { sid: string; rid: string },
  messages: Message[],
  first: boolean,
  options?: {
    tools?: unknown[]
    toolChoice?: unknown
    expect?: "tool" | "stop" | "any"
    model?: string
    reasoning?: string
    plugin?: ChatPluginContext
    /** 첫 스트림 청크가 도착했을 때. step-start 이벤트 타이밍에 쓴다. */
    onFirst?: () => void
    onProgress?: StreamProgress
    /** 실행 중단 신호. 요청과 스트림 읽기를 함께 취소한다. */
    signal?: AbortSignal
    /** 이 응답의 메시지 ID. `experimental.text.complete` 훅 입력에 쓴다. */
    messageID?: string
    /** 응답 최대 토큰. MCP sampling 처럼 서버가 한도를 지정할 때 쓴다. */
    maxTokens?: number
    /** 요청 전체 상한(ms). 0이면 상한 없음. */
    timeoutMs?: number
    /** 스트림 idle 상한(ms). 0이면 끈다. */
    idleTimeoutMs?: number
  },
): Promise<{ text: string; reasoning: string; calls: Call[]; finishReason: string | null; usage: TokenUsage }> {
  const tools = options?.tools ?? TOOLS
  const toolChoice = options?.toolChoice ?? TOOL_CHOICE
  const expect = options?.expect ?? (first ? "tool" : "stop")
  let requestMessages = messages
  let requestTools = tools
  if (options?.plugin?.hooks.length) {
    requestMessages = await runMessagesTransform(options.plugin, requestMessages)
    requestTools = await runToolDefinitions(options.plugin, requestTools)
    const system = requestMessages
      .filter((message) => message.role === "system")
      .map((message) => (typeof message.content === "string" ? message.content : ""))
    const transformed = await runSystemTransform(
      options.plugin,
      { sessionID: options.plugin.sessionID, model: String(options.model ?? DEFAULT_MODEL) },
      system,
    )
    if (transformed.join("\u0000") !== system.join("\u0000")) {
      requestMessages = [
        ...transformed.map((content) => ({ role: "system" as const, content })),
        ...requestMessages.filter((message) => message.role !== "system"),
      ]
    }
  }
  const model = gateModelID(options?.model)
  const body: Record<string, unknown> = {
    model,
    stream: true,
    // OpenAI 호환 서버가 스트리밍 마지막 청크에 usage를 싣도록 요청한다.
    stream_options: { include_usage: true },
    messages: requestMessages.map(toWireMessage),
  }
  if (options?.reasoning) body.reasoning_effort = options.reasoning
  if (typeof options?.maxTokens === "number" && options.maxTokens > 0) body.max_tokens = options.maxTokens
  let pluginHeaders: Record<string, string> | undefined
  if (options?.plugin?.hooks.length) {
    await runChatParams(options.plugin, model, body)
    pluginHeaders = await runChatHeaders(options.plugin, String(body.model))
  }
  if (expect === "tool") {
    body.tools = requestTools
    body.tool_choice = toolChoice
  } else if (requestTools.length > 0) {
    body.tools = requestTools
  }

  const totalTimeoutMs = options?.timeoutMs ?? 30 * 60_000
  let response: Response
  try {
    response = await gate.post("/v1/chat/completions", body, ids, totalTimeoutMs, pluginHeaders, options?.signal)
  } catch (error) {
    const status = (error as { status?: unknown }).status
    if (typeof status === "number") throw httpError(status)
    if ((error as { name?: string })?.name === "TimeoutError" && totalTimeoutMs > 0) {
      throw new Error(`모델 응답 대기 시간이 ${Math.round(totalTimeoutMs / 1000)}초를 넘었습니다.`)
    }
    throw new Error("chat request failed")
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => "")
    throw httpError(response.status, detail)
  }

  let result: StreamResult
  try {
    result = await readStream(response, options?.onFirst, options?.onProgress, options?.idleTimeoutMs ?? 0)
  } catch (error) {
    if ((error as { name?: string })?.name === "TimeoutError" && totalTimeoutMs > 0) {
      throw new Error(`모델 응답이 ${Math.round(totalTimeoutMs / 1000)}초 안에 끝나지 않았습니다.`)
    }
    throw error
  }

  const allowed = new Set(
    (requestTools as Array<{ function?: { name?: unknown } }>)
      .map((tool) => tool.function?.name)
      .filter((name): name is string => typeof name === "string"),
  )
  for (const call of result.calls) {
    if (!allowed.has(call.function.name)) throw streamError("unknown tool call name")
  }

  if (expect === "tool") {
    if (result.finishReason !== "tool_calls") throw streamError("expected tool_calls finish")
    if (result.calls.length === 0) throw streamError("missing tool call")
  } else if (expect === "stop") {
    if (result.finishReason !== "stop") throw streamError("expected stop finish")
    if (result.calls.length > 0) throw streamError("unexpected tool call")
    if (result.text.trim().length === 0) throw streamError("empty response text")
  }

  if (options?.plugin?.hooks.length && options.messageID) {
    result.text = await runTextComplete(
      options.plugin,
      { sessionID: options.plugin.sessionID, messageID: options.messageID, partID: `prt_${options.messageID}` },
      result.text,
    )
  }

  return { text: result.text, reasoning: result.reasoning, calls: result.calls, finishReason: result.finishReason, usage: result.usage }
}

/** TUI 상태줄에 보여 줄 한 턴의 진행 단계. */
/** 세션 모드용: 도구를 여러 번 호출할 수 있는 한 턴. execute는 도구 이름별 실행기다. */
export async function chatTurn(
  gate: ReturnType<typeof openGate>,
  ids: { sid: string; rid: string },
  messages: Message[],
  tools: unknown[],
  execute: (call: Call) => Promise<string>,
  maxRounds = 8,
  model?: string,
  reasoning?: string,
  plugin?: ChatPluginContext,
  parallel?: (call: Call) => boolean,
  signal?: AbortSignal,
  onPhase?: (phase: TurnPhase, detail?: string) => void,
  onPreview?: (preview: { text: string; reasoning: string }) => void,
  onRecover?: (tool: string) => void,
  turnOptions?: ChatTurnOptions,
): Promise<{ text: string; reasoning: string; messages: Message[]; usage: TokenUsage | null; repairedTool?: string }> {
  const history = [...messages]
  let reasoningText = ""
  let repairedTool: string | undefined
  const totalTimeoutMs =
    turnOptions?.timeoutMs ?? (turnOptions?.compaction ? compactionTimeoutMs() : chatTimeoutMs())
  const idleTimeoutMs = turnOptions?.compaction
    ? (turnOptions.compactionIdleTimeoutMs ?? compactionIdleTimeoutMs())
    : turnOptions?.compactionPending
      ? 0
      : (turnOptions?.idleTimeoutMs ?? streamIdleTimeoutMs())
  const recentCalls: string[] = []
  const approvedDoomLoops = new Set<string>()
  const callSignature = (call: Call): string => {
    let args = call.function.arguments
    try {
      args = canonicalJson(JSON.parse(args))
    } catch {
      // 모델이 깨진 JSON을 보내면 문자열 그대로 비교한다.
    }
    return `${call.function.name}\u0000${args}`
  }
  const checkDoomLoop = async (call: Call) => {
    const signature = callSignature(call)
    recentCalls.push(signature)
    if (recentCalls.length > DOOM_LOOP_THRESHOLD) recentCalls.shift()
    if (recentCalls.length !== DOOM_LOOP_THRESHOLD || !recentCalls.every((item) => item === signature)) return
    if (approvedDoomLoops.has(signature)) return
    const decision = turnOptions?.doomLoop ? await turnOptions.doomLoop(call) : "stop"
    if (decision === "stop") {
      throw new Error(`같은 도구 호출이 ${DOOM_LOOP_THRESHOLD}번 반복되어 턴을 중단했다: ${call.function.name}`)
    }
    approvedDoomLoops.add(signature)
  }
  const unpermittedTool = (error: unknown): string | null => {
    if (!(error instanceof ChatHttpError) || error.status !== 403 || !error.detail.includes("unpermitted_tool")) return null
    const match =
      /도구의 결과가 있다:\s*([A-Za-z0-9_.:-]+)/.exec(error.detail) ??
      /"tool"\s*:\s*"([^"]+)"/.exec(error.detail)
    return match?.[1]?.replace(/[.,;:]+$/, "") ?? null
  }
  const repairUnpermitted = (tool: string): boolean => {
    const ids = new Set<string>()
    for (const message of history) {
      for (const call of message.tool_calls ?? []) {
        if (call.function.name === tool) ids.add(call.id)
      }
    }
    if (ids.size === 0) return false
    let changed = false
    for (let index = 0; index < history.length; index++) {
      const message = history[index]!
      if (
        message.role === "tool" &&
        message.tool_call_id &&
        ids.has(message.tool_call_id) &&
        message.content !== UNRUN_RESULT
      ) {
        history[index] = { ...message, content: UNRUN_RESULT }
        changed = true
      }
    }
    return changed
  }
  const throwIfAborted = () => {
    if (signal?.aborted) throw new DOMException("aborted", "AbortError")
  }
  // 마지막 라운드의 사용량이 다음 요청의 맥락 크기에 가장 가깝다.
  let lastUsage: TokenUsage | null = null
  const emit = async (event: PluginEvent) => {
    try {
      await plugin?.onEvent?.(event)
    } catch {
      // 플러그인 이벤트 오류는 대화를 막지 않는다.
    }
  }
  const modelID = model ?? DEFAULT_MODEL
  if (plugin && history.at(-1)?.role === "user") {
    await emit({
      type: "message.updated",
      properties: {
        info: {
          id: `msg_${randomUUID()}`,
          sessionID: plugin.sessionID,
          role: "user",
          agent: plugin.agent,
          providerID: "litellm-head",
          modelID,
          time: { created: Date.now() },
        },
      },
    })
  }
  for (let round = 0; round < maxRounds; round++) {
    throwIfAborted()
    onPhase?.("requesting")
    const messageID = `msg_${randomUUID()}`
    const created = Date.now()
    let stepStarted = false
    const onFirst = () => {
      if (!plugin || stepStarted) return
      stepStarted = true
      void emit({
        type: "message.part.updated",
        properties: {
          part: { id: `prt_${randomUUID()}`, sessionID: plugin.sessionID, messageID, type: "step-start" },
        },
      })
    }
    if (plugin) {
      await emit({
        type: "message.updated",
        properties: {
          info: {
            id: messageID,
            sessionID: plugin.sessionID,
            role: "assistant",
            agent: plugin.agent,
            providerID: "litellm-head",
            modelID,
            time: { created },
          },
        },
      })
    }
    let result: Awaited<ReturnType<typeof completion>> | undefined
    for (let attempt = 0; attempt <= 3; attempt++) {
      try {
        result = await completion(gate, ids, history, round === 0, {
          tools,
          toolChoice: "auto",
          expect: "any",
          model,
          reasoning,
          plugin,
          onFirst,
          onProgress: onPhase || onPreview ? (phase, preview) => {
            onPhase?.(phase)
            onPreview?.(preview)
          } : undefined,
          signal,
          messageID,
          timeoutMs: totalTimeoutMs,
          idleTimeoutMs,
        })
        break
      } catch (error) {
        // 이전에 허가 없이 실행된 도구 결과가 이력에 남아 게이트가 거부하면,
        // 그 결과를 미실행 표식으로 바꾸고 같은 요청을 다시 보낸다.
        const tool = unpermittedTool(error)
        if (!tool || !repairUnpermitted(tool)) throw error
        repairedTool = tool
        onRecover?.(tool)
        if (attempt === 3) throw error
      }
    }
    if (!result) throw new Error("chat request failed")
    if (result.reasoning.trim()) {
      reasoningText += (reasoningText ? "\n\n" : "") + result.reasoning
    }
    lastUsage = result.usage
    if (plugin) {
      await emit({
        type: "message.part.updated",
        properties: {
          part: {
            id: `prt_${randomUUID()}`,
            sessionID: plugin.sessionID,
            messageID,
            type: "step-finish",
            reason: result.finishReason,
            tokens: result.usage,
          },
        },
      })
      await emit({
        type: "message.updated",
        properties: {
          info: {
            id: messageID,
            sessionID: plugin.sessionID,
            role: "assistant",
            agent: plugin.agent,
            providerID: "litellm-head",
            modelID,
            finish: result.finishReason,
            tokens: result.usage,
            time: { created, completed: Date.now() },
          },
        },
      })
    }
    const assistant: Message = {
      role: "assistant",
      content: result.text.length > 0 ? result.text : null,
      tool_calls: result.calls.length > 0 ? result.calls : undefined,
      model: modelID,
      usage: result.usage,
      ...(plugin?.costFor ? { cost: plugin.costFor(result.usage, modelID) } : {}),
    }
    history.push(assistant)
    if (result.calls.length === 0) {
      return { text: result.text, reasoning: reasoningText, messages: history, usage: lastUsage, repairedTool }
    }
    // 같은 도구·같은 인자가 임계값만큼 연속되면 실행 전에 멈추거나 사용자에게 확인한다.
    for (const call of result.calls) await checkDoomLoop(call)
    const parallelCalls =
      parallel && result.calls.length > 1 && result.calls.every((call) => parallel(call))
        ? result.calls
        : null
    if (parallelCalls) {
      onPhase?.("tool", parallelCalls[0]?.function.name)
      // 위임처럼 서로 독립적인 도구 호출은 동시에 실행하되, 대화에 남는 tool 메시지 순서는 원래 호출 순서를 유지한다.
      const contents = new Array<string>(parallelCalls.length)
      let next = 0
      const worker = async (): Promise<void> => {
        while (true) {
          const index = next++
          if (index >= parallelCalls.length) return
          throwIfAborted()
          contents[index] = await execute(parallelCalls[index]!)
        }
      }
      await Promise.all(
        Array.from({ length: Math.min(MAX_PARALLEL_TOOL_CALLS, parallelCalls.length) }, () => worker()),
      )
      for (const [index, call] of parallelCalls.entries()) {
        history.push({ role: "tool", content: contents[index]!, tool_call_id: call.id })
      }
    } else {
      for (const call of result.calls) {
        throwIfAborted()
        onPhase?.("tool", call.function.name)
        history.push({ role: "tool", content: await execute(call), tool_call_id: call.id })
      }
    }
  }
  return {
    text: `도구 호출이 너무 많아 턴을 종료했다 (${maxRounds}라운드). CROAKCODE_MAX_TOOL_ROUNDS로 한도를 늘릴 수 있다.`,
    reasoning: reasoningText,
    messages: history,
    usage: lastUsage,
    repairedTool,
  }
}
