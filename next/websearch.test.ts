import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { parseMcpResponse, searchWeb, selectWebSearchProvider, WebSearchError } from "./websearch"

const originalFetch = globalThis.fetch
const originalEnv = {
  provider: process.env.CROAKCODE_WEBSEARCH_PROVIDER,
  parallel: process.env.PARALLEL_API_KEY,
  exa: process.env.EXA_API_KEY,
}

function restoreEnv() {
  if (originalEnv.provider === undefined) delete process.env.CROAKCODE_WEBSEARCH_PROVIDER
  else process.env.CROAKCODE_WEBSEARCH_PROVIDER = originalEnv.provider
  if (originalEnv.parallel === undefined) delete process.env.PARALLEL_API_KEY
  else process.env.PARALLEL_API_KEY = originalEnv.parallel
  if (originalEnv.exa === undefined) delete process.env.EXA_API_KEY
  else process.env.EXA_API_KEY = originalEnv.exa
}

beforeEach(() => {
  delete process.env.CROAKCODE_WEBSEARCH_PROVIDER
  delete process.env.PARALLEL_API_KEY
  delete process.env.EXA_API_KEY
})

afterEach(() => {
  globalThis.fetch = originalFetch
  restoreEnv()
})

function capture(response: Response) {
  const calls: { url: string; init?: RequestInit }[] = []
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init })
    return response
  }) as typeof fetch
  return calls
}

function mcpJson(text: string): string {
  return JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text }] } })
}

describe("websearch", () => {
  test("Exa MCP 에 질의하고 JSON 응답을 읽는다", async () => {
    const calls = capture(new Response(mcpJson("검색 결과 본문"), { status: 200 }))
    const text = await searchWeb({ query: "2026 AI 뉴스", numResults: 3 }, { provider: "exa", sessionId: "ses_1" })

    expect(text).toBe("검색 결과 본문")
    expect(calls[0]?.url).toContain("mcp.exa.ai/mcp")
    expect(calls[0]?.url).not.toContain("exaApiKey")
    const body = JSON.parse(String(calls[0]?.init?.body)) as {
      params: { name: string; arguments: Record<string, unknown> }
    }
    expect(body.params.name).toBe("web_search_exa")
    expect(body.params.arguments).toMatchObject({
      query: "2026 AI 뉴스",
      numResults: 3,
      type: "auto",
      livecrawl: "fallback",
      contextMaxCharacters: 10000,
    })
  })

  test("SSE 응답과 Parallel 인자를 처리한다", async () => {
    const calls = capture(
      new Response(`data: ${mcpJson("병렬 결과")}\n\n`, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      }),
    )
    process.env.PARALLEL_API_KEY = "secret"
    const text = await searchWeb({ query: "질의" }, { provider: "parallel", sessionId: "ses_2" })

    expect(text).toBe("병렬 결과")
    expect(calls[0]?.url).toBe("https://search.parallel.ai/mcp")
    expect(new Headers(calls[0]?.init?.headers).get("authorization")).toBe("Bearer secret")
    const body = JSON.parse(String(calls[0]?.init?.body)) as {
      params: { name: string; arguments: Record<string, unknown> }
    }
    expect(body.params.name).toBe("web_search")
    expect(body.params.arguments).toEqual({ objective: "질의", search_queries: ["질의"], session_id: "ses_2" })
  })

  test("Exa 키는 URL이 아니라 x-api-key 헤더로 보낸다", async () => {
    const calls = capture(new Response(mcpJson("키 결과"), { status: 200 }))
    process.env.EXA_API_KEY = "exa-secret"
    expect(await searchWeb({ query: "q" }, { provider: "exa" })).toBe("키 결과")
    expect(calls[0]?.url).toBe("https://mcp.exa.ai/mcp")
    expect(String(calls[0]?.url)).not.toContain("exa-secret")
    expect(new Headers(calls[0]?.init?.headers).get("x-api-key")).toBe("exa-secret")
  })

  test("MCP isError 응답은 검색 결과가 아니라 오류로 처리한다", async () => {
    const errorBody = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      result: { isError: true, content: [{ type: "text", text: "web_search_exa error (401): Invalid API key" }] },
    })
    expect(() => parseMcpResponse(errorBody)).toThrow("Invalid API key")
    capture(new Response(errorBody, { status: 200 }))
    await expect(searchWeb({ query: "q" }, { provider: "exa" })).rejects.toThrow("Invalid API key")
    expect(() =>
      parseMcpResponse(JSON.stringify({ result: { isError: true, content: [] } })),
    ).toThrow("검색 서비스가 오류를 돌려줬다")
  })

  test("여러 줄 data: 로 나뉜 SSE 이벤트를 읽는다", () => {
    const payload = JSON.stringify(
      { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "여러 줄 결과" }] } },
      null,
      2,
    )
    const body = payload
      .split("\n")
      .map((line) => `data: ${line}`)
      .join("\r\n")
    expect(parseMcpResponse(`event: message\r\n${body}\r\n\r\ndata: [DONE]\r\n\r\n`)).toBe("여러 줄 결과")
  })

  test("결과가 없거나 응답이 망가지면 안내/오류를 돌려준다", async () => {
    capture(new Response(JSON.stringify({ result: { content: [] } }), { status: 200 }))
    expect(await searchWeb({ query: "없음" }, { provider: "exa" })).toContain("검색 결과가 없다")
    expect(parseMcpResponse("not json")).toBeUndefined()
    expect(() => parseMcpResponse(JSON.stringify({ error: { message: "quota" } }))).toThrow("quota")
  })

  test("리다이렉트를 따르지 않고 content-length 상한을 지킨다", async () => {
    const oversized = String(5 * 1024 * 1024 + 1)
    const calls = capture(
      new Response("x", { status: 200, headers: { "content-length": oversized } }),
    )
    await expect(searchWeb({ query: "q" }, { provider: "exa" })).rejects.toThrow("너무 크다")
    expect(calls[0]?.init?.redirect).toBe("error")
  })

  test("잘못된 인자와 HTTP 오류를 거부한다", async () => {
    await expect(searchWeb({ query: " " })).rejects.toBeInstanceOf(WebSearchError)
    await expect(searchWeb({ query: "q", numResults: 0 })).rejects.toThrow("1~20")
    await expect(searchWeb({ query: "q", type: "slow" as never })).rejects.toThrow("auto")
    capture(new Response("bad", { status: 503 }))
    await expect(searchWeb({ query: "q" }, { provider: "exa" })).rejects.toThrow("HTTP 503")
  })

  test("provider 선택은 override, 환경변수, 키 순서다", () => {
    expect(selectWebSearchProvider("exa")).toBe("exa")
    process.env.CROAKCODE_WEBSEARCH_PROVIDER = "parallel"
    expect(selectWebSearchProvider()).toBe("parallel")
    delete process.env.CROAKCODE_WEBSEARCH_PROVIDER
    process.env.PARALLEL_API_KEY = "k"
    expect(selectWebSearchProvider()).toBe("parallel")
  })
})
