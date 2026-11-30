/**
 * Exa/Parallel MCP 검색을 호출하는 `websearch` 도구.
 *
 * 엔드포인트는 고정하고, 사용자 질의만 JSON-RPC 도구 인자로 보낸다.
 * 응답은 JSON 또는 SSE(`data: ...`) 어느 쪽이어도 같은 방식으로 읽는다.
 */

const EXA_URL = "https://mcp.exa.ai/mcp"
const PARALLEL_URL = "https://search.parallel.ai/mcp"
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024
const TIMEOUT_MS = 25_000

export type WebSearchProvider = "exa" | "parallel"

export type WebSearchArgs = {
  query: string
  numResults?: number
  livecrawl?: "fallback" | "preferred"
  type?: "auto" | "fast" | "deep"
  contextMaxCharacters?: number
}

export class WebSearchError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

function fail(code: string, message: string): never {
  throw new WebSearchError(code, message)
}

export function selectWebSearchProvider(override?: WebSearchProvider): WebSearchProvider {
  const env = process.env.CROAKCODE_WEBSEARCH_PROVIDER
  if (override) return override
  if (env === "exa" || env === "parallel") return env
  // Parallel 키가 있으면 그쪽을 우선하고, 없으면 키 없이도 쓰는 Exa 를 쓴다.
  return process.env.PARALLEL_API_KEY ? "parallel" : "exa"
}

/** MCP JSON-RPC 응답(JSON 또는 SSE)에서 첫 번째 텍스트 결과를 꺼낸다. */
export function parseMcpResponse(body: string): string | undefined {
  const parsePayload = (payload: string): string | undefined => {
    const trimmed = payload.trim()
    if (!trimmed.startsWith("{")) return undefined
    let value: unknown
    try {
      value = JSON.parse(trimmed)
    } catch {
      return undefined
    }
    if (!value || typeof value !== "object") return undefined
    const record = value as Record<string, unknown>
    const error = record.error
    if (error && typeof error === "object") {
      const message = (error as { message?: unknown }).message
      fail("search_failed", typeof message === "string" ? message : "검색 서비스가 오류를 돌려줬다")
    }
    const result = record.result
    if (typeof result === "string") return result
    if (!result || typeof result !== "object") return undefined
    const resultRecord = result as { content?: unknown; isError?: unknown }
    const content = resultRecord.content
    let text: string | undefined
    if (Array.isArray(content)) {
      for (const item of content) {
        if (!item || typeof item !== "object") continue
        const value = (item as { text?: unknown }).text
        if (typeof value === "string" && value.trim()) {
          text = value
          break
        }
      }
    }
    if (resultRecord.isError === true) fail("search_failed", text ?? "검색 서비스가 오류를 돌려줬다")
    return text
  }

  const direct = parsePayload(body)
  if (direct) return direct
  // SSE는 이벤트 블록(빈 줄 구분) 안의 여러 data: 줄을 개행으로 이어 붙인다.
  for (const block of body.split(/\r?\n\r?\n/)) {
    const data: string[] = []
    for (const line of block.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue
      data.push(line.slice(5).replace(/^ /, ""))
    }
    if (data.length === 0) continue
    const payload = data.join("\n").trim()
    if (!payload || payload === "[DONE]") continue
    const text = parsePayload(payload)
    if (text) return text
  }
  return undefined
}

function validate(args: WebSearchArgs): WebSearchArgs {
  const query = (args.query ?? "").trim()
  if (!query) fail("query_invalid", "query가 비어 있다")
  if (query.length > 1000) fail("query_invalid", "query가 너무 길다")
  if (query.includes("\0")) fail("query_invalid", "query에 NUL 문자는 허용되지 않는다")
  const numResults = args.numResults ?? 8
  if (!Number.isInteger(numResults) || numResults < 1 || numResults > 20) {
    fail("num_invalid", "numResults는 1~20 정수다")
  }
  const type = args.type ?? "auto"
  if (type !== "auto" && type !== "fast" && type !== "deep") fail("type_invalid", "type은 auto, fast, deep 중 하나다")
  const livecrawl = args.livecrawl ?? "fallback"
  if (livecrawl !== "fallback" && livecrawl !== "preferred") {
    fail("livecrawl_invalid", "livecrawl은 fallback 또는 preferred 다")
  }
  const contextMaxCharacters = args.contextMaxCharacters ?? 10_000
  if (!Number.isInteger(contextMaxCharacters) || contextMaxCharacters < 1000 || contextMaxCharacters > 50_000) {
    fail("context_invalid", "contextMaxCharacters는 1000~50000 정수다")
  }
  return { query, numResults, type, livecrawl, contextMaxCharacters }
}

async function readBody(response: Response): Promise<string> {
  const length = Number(response.headers.get("content-length") ?? "0")
  if (Number.isFinite(length) && length > MAX_RESPONSE_BYTES) fail("search_failed", "검색 응답이 너무 크다")
  if (!response.body) return ""
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel()
        fail("search_failed", "검색 응답이 너무 크다")
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
}

async function callMcp(
  url: string,
  tool: string,
  args: Record<string, unknown>,
  headers: Record<string, string>,
): Promise<string | undefined> {
  let response: Response
  try {
    response = await fetch(url, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "user-agent": "croakcode-next/0.1",
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }),
    })
  } catch (error) {
    const name = (error as { name?: string }).name
    if (name === "TimeoutError" || name === "AbortError") fail("search_timeout", "검색 요청 시간이 초과됐다")
    fail("search_failed", "검색 서비스에 연결할 수 없다")
  }
  if (!response.ok) fail("search_failed", `검색 서비스가 HTTP ${response.status}를 돌려줬다`)
  let body: string
  try {
    body = await readBody(response)
  } catch (error) {
    if (error instanceof WebSearchError) throw error
    fail("search_failed", "검색 응답을 읽을 수 없다")
  }
  return parseMcpResponse(body)
}

/** 검색을 실행하고 모델에 돌려줄 텍스트를 만든다. 결과가 없으면 안내 문구를 돌려준다. */
export async function searchWeb(
  raw: WebSearchArgs,
  options: { provider?: WebSearchProvider; sessionId?: string } = {},
): Promise<string> {
  const args = validate(raw)
  const provider = selectWebSearchProvider(options.provider)
  const text =
    provider === "parallel"
      ? await callMcp(
          PARALLEL_URL,
          "web_search",
          {
            objective: args.query,
            search_queries: [args.query],
            session_id: options.sessionId,
          },
          process.env.PARALLEL_API_KEY ? { authorization: `Bearer ${process.env.PARALLEL_API_KEY}` } : {},
        )
      : await callMcp(
          EXA_URL,
          "web_search_exa",
          {
            query: args.query,
            type: args.type,
            numResults: args.numResults,
            livecrawl: args.livecrawl,
            contextMaxCharacters: args.contextMaxCharacters,
          },
          process.env.EXA_API_KEY ? { "x-api-key": process.env.EXA_API_KEY } : {},
        )
  return text?.trim() || "검색 결과가 없다. 다른 질의로 시도하라."
}
