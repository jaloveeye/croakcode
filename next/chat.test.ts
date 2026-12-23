import { generateKeyPairSync } from "node:crypto"
import { describe, expect, test } from "bun:test"
import { chatTurn, contextTokens, gateModelID, toWireMessage, type ChatTraceEvent, type Message } from "./chat"
import { GateLoginRequiredError } from "./gate"

describe("toWireMessage", () => {
  test("모델·사용량·비용 메타데이터는 서버 요청에서 뺀다", () => {
    const message: Message = {
      role: "assistant",
      content: "안녕",
      model: "croak",
      usage: { input: 10, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
      cost: 0.001,
    }
    expect(toWireMessage(message)).toEqual({ role: "assistant", content: "안녕" })
  })

  test("사용자 이미지는 content 파트로 펼친다", () => {
    const wire = toWireMessage({
      role: "user",
      content: "봐",
      images: [{ mime: "image/png", data: "AAAA", size: 3, filename: "a.png" }],
    })
    expect(wire.role).toBe("user")
    expect(Array.isArray(wire.content)).toBe(true)
    expect((wire.content as unknown[]).length).toBe(2)
  })
})

describe("gateModelID", () => {
  test("공급자 접두사를 떼고 게이트 모델 별칭만 남긴다", () => {
    expect(gateModelID("litellm-head/croak")).toBe("croak")
    expect(gateModelID("croak")).toBe("croak")
    expect(gateModelID(undefined)).toBe("croak")
    expect(gateModelID("")).toBe("croak")
  })
})


test("스트림은 추론·답변을 구분하고 답변이 완료되기 전에도 본문을 전달한다", async () => {
  const phaseLog: string[] = []
  let firstAnswer!: () => void
  const receivedFirst = new Promise<void>((resolve) => { firstAnswer = resolve })
  const stream = new TransformStream<Uint8Array, Uint8Array>()
  const writer = stream.writable.getWriter()
  const encoder = new TextEncoder()
  const send = (payload: unknown) => writer.write(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`))
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    post: async () => new Response(stream.readable, { headers: { "content-type": "text/event-stream" } }),
  }
  const turn = chatTurn(
    gate,
    { sid: "s", rid: "r" },
    [{ role: "user", content: "hello" }],
    [],
    async () => "",
    1,
    undefined, undefined, undefined, undefined, undefined,
    (phase) => phaseLog.push(phase),
    ({ text }) => { if (text === "hello") firstAnswer() },
  )
  try {
    await send({ choices: [{ index: 0, delta: { reasoning_content: "thinking" } }] })
    await send({ choices: [{ index: 0, delta: { content: "hello" } }] })
    await receivedFirst
    expect(phaseLog).toEqual(["requesting", "reasoning", "responding"])
    await send({ choices: [{ index: 0, delta: { content: " world" }, finish_reason: "stop" }] })
    await writer.write(encoder.encode("data: [DONE]\n\n"))
    expect((await turn).text).toBe("hello world")
  } finally {
    await writer.abort().catch(() => {})
  }
})

test("도구를 실행하는 동안 도구 이름과 함께 tool 단계를 알린다", async () => {
  const phases: Array<[string, string | undefined]> = []
  const encoder = new TextEncoder()
  const response = (chunks: unknown[]) =>
    new Response(
      encoder.encode(chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n"),
      { headers: { "content-type": "text/event-stream" } },
    )
  let call = 0
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post() {
      call += 1
      if (call === 1) {
        return response([
          {
            choices: [{
              index: 0,
              delta: {
                tool_calls: [{
                  index: 0,
                  id: "call_1",
                  type: "function",
                  function: { name: "read", arguments: "{\"filePath\":\"a\"}" },
                }],
              },
            }],
          },
          { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
        ])
      }
      return response([{ choices: [{ index: 0, delta: { content: "done" }, finish_reason: "stop" }] }])
    },
  }
  const turn = await chatTurn(
    gate,
    { sid: "s", rid: "r" },
    [{ role: "user", content: "hello" }],
    [{ type: "function", function: { name: "read" } }],
    async () => "ok",
    2,
    undefined, undefined, undefined, undefined, undefined,
    (phase, detail) => phases.push([phase, detail]),
  )
  expect(phases).toContainEqual(["tool", "read"])
  expect(turn.text).toBe("done")
})

test("게이트가 허가 없는 도구 결과를 거부하면 미실행 표식으로 고쳐 다시 요청한다", async () => {
  const encoder = new TextEncoder()
  const response = (chunks: unknown[]) =>
    new Response(
      encoder.encode(chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n"),
      { headers: { "content-type": "text/event-stream" } },
    )
  const bodies: Array<{ messages: Message[] }> = []
  let call = 0
  const recovered: string[] = []
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post(_route: string, raw: unknown) {
      call += 1
      bodies.push(raw as { messages: Message[] })
      if (call === 1) {
        return new Response(
          JSON.stringify({
            error: {
              message: "[croak] 실행 허가 없이 실행한 도구의 결과가 있다: websearch.",
              code: "403",
              provider_specific_fields: { violation: "unpermitted_tool" },
            },
          }),
          { status: 403, headers: { "content-type": "application/json" } },
        )
      }
      return response([{ choices: [{ index: 0, delta: { content: "복구됨" }, finish_reason: "stop" }] }])
    },
  }
  const turn = await chatTurn(
    gate,
    { sid: "s", rid: "r" },
    [
      { role: "user", content: "검색해" },
      {
        role: "assistant",
        content: null,
        tool_calls: [{ id: "call_search", type: "function", function: { name: "websearch", arguments: "{\"query\":\"뉴스\"}" } }],
      },
      { role: "tool", content: "검색 결과", tool_call_id: "call_search" },
    ],
    [],
    async () => "",
    1,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    (tool) => recovered.push(tool),
  )
  expect(call).toBe(2)
  expect(recovered).toEqual(["websearch"])
  expect(turn.repairedTool).toBe("websearch")
  expect(turn.text).toBe("복구됨")
  const retried = bodies[1]?.messages.find((message) => message.role === "tool")
  expect(retried?.content).toBe("[croak] 이 도구 호출은 실행되지 않았다.")
})

function sseResponse(events: Array<{ content?: string; tool?: boolean; finish?: string; usage?: unknown; filePath?: string }>): Response {
  const encoder = new TextEncoder()
  const body = events
    .map((event) => {
      const delta = event.tool
        ? {
            tool_calls: [{
              index: 0,
              id: event.filePath ? `call_${event.filePath}` : "call_loop",
              type: "function",
              function: { name: "read", arguments: JSON.stringify({ filePath: event.filePath ?? "a" }) },
            }],
          }
        : event.content
          ? { content: event.content }
          : {}
      return `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: event.finish ?? null }], ...(event.usage ? { usage: event.usage } : {}) })}\n\n`
    })
    .join("")
  return new Response(`${body}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } })
}

test("이미지 68장 이력은 요청을 64장으로 제한하고 저장 이력을 보존한다", async () => {
  const history: Message[] = Array.from({ length: 17 }, (_, index) => ({
    role: "user",
    content: `turn-${index}`,
    images: Array.from({ length: 4 }, (_, offset) => ({
      mime: "image/png", size: 2, data: Buffer.from([index, offset]).toString("base64"),
    })),
  }))
  const requests: unknown[][] = []
  const notices: number[] = []
  const trace: ChatTraceEvent[] = []
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post(_route: string, raw: unknown) {
      const { messages } = raw as { messages: { content: unknown }[] }
      const parts = messages.flatMap((message) => Array.isArray(message.content) ? message.content : [])
      requests.push(parts)
      if (parts.filter((part) => part.type === "image_url").length > 67) {
        return Response.json({ error: "At most 67 images may be provided" }, { status: 400 })
      }
      return requests.length === 1
        ? sseResponse([{ tool: true }, { finish: "tool_calls" }])
        : sseResponse([{ content: "완료", finish: "stop" }])
    },
  }
  const turn = await chatTurn(
    gate, { sid: "s", rid: "r" }, history, [{ type: "function", function: { name: "read" } }], async () => "읽기 완료", 4,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    { onTrace: (event) => trace.push(event), onImageLimit: (count) => notices.push(count) },
  )
  expect(turn.outcome).toBe("completed")
  for (const parts of requests) {
    const images = (parts as Array<{ type: string; image_url?: { url: string } }>)
      .filter((part) => part.type === "image_url")
    expect(images).toHaveLength(64)
    expect(images.at(-1)?.image_url?.url).toBe(`data:image/png;base64,${history[16]?.images?.[3]?.data}`)
  }
  expect(requests).toHaveLength(2)
  expect(trace.filter((event) => event.type === "model_request")).toEqual([
    expect.objectContaining({ imageCount: 64, omittedImageCount: 4 }),
    expect.objectContaining({ imageCount: 64, omittedImageCount: 4 }),
  ])
  expect(notices).toEqual([4])
  expect(turn.messages.slice(0, 17)).toEqual(history)
  expect(turn.messages.flatMap((message) => message.images ?? [])).toHaveLength(68)
})

test("텍스트 맥락 초과에서 이미 실행한 도구를 다시 실행하지 않고 턴을 완료한다", async () => {
  const original = "가나다 ".repeat(4500)
  const requests: Message[][] = []
  const checkpoints: Message[][] = []
  const traces: ChatTraceEvent[] = []
  const executed: string[] = []
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post(_route: string, body: { messages: Message[] }) {
      requests.push(body.messages)
      if (Buffer.byteLength(JSON.stringify(body)) > 32 * 1024) {
        return Response.json({ error: { code: "context_length_exceeded" } }, { status: 400 })
      }
      return requests.length === 1
        ? sseResponse([{ tool: true, filePath: "fixture.txt" }, { finish: "tool_calls" }])
        : sseResponse([{ content: "완료", finish: "stop" }])
    },
  }
  const input: Message[] = [
    { role: "system", content: "변경 범위를 지킨다." },
    { role: "user", content: "fixture.txt를 읽고 결과를 정리해 줘." },
  ]
  const turn = await chatTurn(
    gate, { sid: "s", rid: "r" }, input, [{ type: "function", function: { name: "read" } }],
    async (call) => {
      executed.push(call.id)
      return original
    }, 4, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    { onTrace: (event) => traces.push(event), onCheckpoint: (messages) => checkpoints.push(messages.slice()) },
  )
  expect(turn.outcome).toBe("completed")
  expect(turn.text).toBe("완료")
  expect(executed).toEqual(["call_fixture.txt"])
  expect(requests).toHaveLength(3)
  expect(requests[2]!.slice(0, 3)).toEqual(requests[1]!.slice(0, 3))
  const full = requests[1]!.find((message) => message.role === "tool")
  const shortened = requests[2]!.find((message) => message.role === "tool")
  expect(full?.content).toBe(original)
  expect(shortened?.tool_call_id).toBe(full?.tool_call_id)
  expect(shortened?.content).toContain("맥락 한도")
  expect(Buffer.byteLength(shortened!.content!)).toBeLessThan(2400)
  expect(shortened?.content).not.toContain("\uFFFD")
  expect(checkpoints).toHaveLength(1)
  expect(checkpoints[0]!.at(-1)?.content).toBe(original)
  expect(turn.messages.find((message) => message.role === "tool")).toEqual(checkpoints[0]!.at(-1))
  expect(traces.filter((event) => event.type === "model_error")).toEqual([
    { type: "model_error", round: 2, attempt: 1, reason: "context_overflow_retry", httpStatus: 400 },
  ])
  expect(traces.filter((event) => event.type === "model_request").map(({ round, attempt }) => [round, attempt]))
    .toEqual([[1, 1], [2, 1], [2, 2]])
})

test.each([
  { label: "줄일 도구 결과가 없는 입력", hasResult: false, error: "This model's maximum context length is 32768 tokens including text and images", requests: 1, reason: "context_overflow" },
  { label: "축소 뒤에도 넘는 요청", hasResult: true, error: "context_length_exceeded", requests: 2, reason: "context_overflow" },
  { label: "이미지 개수 제한", hasResult: true, error: "At most 67 image(s) may be provided", requests: 1, reason: "error" },
])("텍스트 맥락 초과 재시도 범위 — $label", async ({ hasResult, error, requests, reason }) => {
  const original = "fixture-result ".repeat(3000)
  const input: Message[] = [{ role: "user", content: original }]
  if (hasResult) {
    input.push({
      role: "assistant", content: null,
      tool_calls: [{ id: "done", type: "function", function: { name: "read", arguments: "{}" } }],
    }, { role: "tool", tool_call_id: "done", content: original })
  }
  const traces: ChatTraceEvent[] = []
  let requestCount = 0
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post() {
      requestCount += 1
      return Response.json({ error: { message: error } }, { status: 400 })
    },
  }
  await expect(chatTurn(
    gate, { sid: "s", rid: "r" }, input, [], async () => { throw new Error("실행되면 안 된다") }, 4,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    { onTrace: (event) => traces.push(event) },
  )).rejects.toThrow("HTTP 400")
  expect(requestCount).toBe(requests)
  const errors = traces.filter((event) => event.type === "model_error")
  expect(errors.map((event) => event.reason)).toEqual(requests === 2 ? ["context_overflow_retry", reason] : [reason])
  expect(input.at(-1)?.content).toBe(original)
})

test("오래된 이력 요약으로 맥락 초과에서 같은 라운드를 완료한다", async () => {
  const oldRequest = "원래 요구: 파일 하나만 변경한다. " + "a".repeat(17_500) + " 끝 조건: 배포 금지"
  const toolOutput = "large read ".repeat(3500)
  const system: Message = { role: "system", content: "현재 승인 규칙을 적용한다." }
  const user: Message = { role: "user", content: "최종 결과를 확인해서 마무리해." }
  const input: Message[] = [
    system,
    { role: "user", content: oldRequest },
    { role: "assistant", content: "변경 파일: main.py. 검증 통과: 4개. 네트워크 승인은 없었다." },
    user,
  ]
  const summary = "요구: 파일 하나만 변경. main.py 변경. 검증 4개 통과. 네트워크 승인 없음."
  const requests: { model: string; messages: Message[]; tools?: unknown[] }[] = []
  const calls: string[] = []
  const trace: ChatTraceEvent[] = []
  const checkpoints: Message[][] = []
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post(_route: string, raw: unknown) {
      const body = raw as typeof requests[number]
      requests.push(body)
      if (Buffer.byteLength(JSON.stringify(raw)) > 18_600) {
        return Response.json({ error: { code: "context_length_exceeded" } }, { status: 400 })
      }
      if (requests.length === 1) return sseResponse([{ tool: true, filePath: "main.py" }, { finish: "tool_calls" }])
      if (body.messages[0]?.content?.includes("이전 대화를 요약한다")) return sseResponse([{ content: summary, finish: "stop" }])
      return sseResponse([{ content: "확인 완료", finish: "stop" }])
    },
  }
  const turn = await chatTurn(
    gate, { sid: "s", rid: "r" }, input, [{ type: "function", function: { name: "read" } }],
    async (call) => { calls.push(call.id); return toolOutput }, 4, "croak",
    undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    { allowContextSummary: true, onTrace: (e) => trace.push(e), onCheckpoint: (messages) => checkpoints.push(messages.slice()) },
  )
  expect(turn.outcome).toBe("completed")
  expect(turn.text).toBe("확인 완료")
  expect(calls).toEqual(["call_main.py"])
  expect(requests).toHaveLength(5)
  expect(requests[3]?.tools).toBeUndefined()
  expect(requests[3]?.model).toBe("croak")
  expect(requests[3]?.messages[1]?.content).toContain("원래 요구: 파일 하나만 변경한다.")
  expect(requests[3]?.messages[1]?.content).toContain("검증 통과: 4개")
  expect(requests[4]?.messages[0]).toEqual(system)
  expect(requests[4]?.messages[1]?.content).toContain(summary)
  expect(requests[4]?.messages[1]?.content).toContain("원래 요구: 파일 하나만 변경한다.")
  expect(requests[4]?.messages[1]?.content).toContain("끝 조건: 배포 금지")
  expect(requests[4]?.messages[2]).toEqual(user)
  expect(requests[4]?.messages[3]?.tool_calls?.[0]?.id).toBe("call_main.py")
  expect(requests[4]?.messages[4]?.tool_call_id).toBe("call_main.py")
  expect(checkpoints[0]?.at(-1)?.content).toBe(toolOutput)
  expect(turn.messages.slice(0, 4)).toEqual(input)
  expect(turn.messages[5]?.content).toBe(toolOutput)
  expect(trace.filter((e) => e.type === "model_error").map((e) => [e.round, e.attempt, e.reason])).toEqual([
    [2, 1, "context_overflow_retry"], [2, 2, "context_summary_retry"],
  ])
})

test("요청 발췌가 요약 한도를 넘으면 원래 유효한 요약으로 복구한다", async () => {
  const current: Message = { role: "user", content: "계속 검토만 해" }
  const summary = "s".repeat(8192)
  const requests: { messages: Message[] }[] = []
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post(_route: string, raw: unknown) {
      requests.push(raw as typeof requests[number])
      if (requests.length === 1) return Response.json({ error: { code: "context_length_exceeded" } }, { status: 400 })
      return sseResponse([{ content: requests.length === 2 ? summary : "완료", finish: "stop" }])
    },
  }
  const turn = await chatTurn(
    gate, { sid: "s", rid: "r" }, [{ role: "user", content: "과거 요청".repeat(2000) }, current],
    [], async () => "", 4, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    { allowContextSummary: true },
  )
  expect(turn.outcome).toBe("completed")
  expect(requests[2]!.messages[0]!.content).toEndWith(summary)
  expect(requests[2]!.messages[0]!.content).not.toContain("과거 요청")
  expect(requests[2]!.messages[1]).toEqual(current)
})

test.each([
  { label: "요약 실패", summary: "", allowed: true, requestCount: 2 },
  { label: "요약 후에도 초과", summary: "확인된 요약", allowed: true, requestCount: 3 },
  { label: "자동 요약 끔", summary: "", allowed: false, requestCount: 1 },
])("오래된 이력 요약의 재시도 상한 — $label", async ({ summary, allowed, requestCount }) => {
  const input: Message[] = [
    { role: "user", content: "earlier ".repeat(2000) },
    { role: "assistant", content: "이전 답변" },
    { role: "user", content: "현재 요구" },
  ]
  let n = 0
  const partial: Message[][] = []
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post() {
      n += 1
      return n === 2
        ? sseResponse([{ content: summary, finish: "stop" }])
        : Response.json({ error: { code: "context_length_exceeded" } }, { status: 400 })
    },
  }
  await expect(chatTurn(
    gate, { sid: "s", rid: "r" }, input, [], async () => { throw new Error("unexpected tool") }, 4,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    { allowContextSummary: allowed, onPartial: (messages) => partial.push(messages) },
  )).rejects.toThrow("HTTP 400")
  expect(n).toBe(requestCount)
  expect(partial).toEqual([input])
})

test("요청 실험은 첫 라운드의 도구만 지연하고 시스템 접두부와 안내를 분리한다", async () => {
  const tools = ["read", "repo_overview", "skill"].map((name) => ({ type: "function", function: { name } }))
  const captures: { messages: Message[]; tools: typeof tools }[] = []
  const trace: ChatTraceEvent[] = []
  const stable: Message = { role: "system", content: "고정 역할과 프로젝트 지시" }
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post(_route: string, raw: unknown) {
      captures.push(raw as typeof captures[number])
      return captures.length === 1
        ? sseResponse([{ tool: true }, { finish: "tool_calls" }])
        : sseResponse([{ content: "완료", finish: "stop" }])
    },
  }
  const input: Message[] = [stable, { role: "user", content: "진행해" }]
  const result = await chatTurn(
    gate, { sid: "s", rid: "r" }, input, tools, async () => "ok", 4,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    { deferToolDefinitions: true, runtimeContext: "다시 실행 전 상태 확인", onTrace: (e) => trace.push(e) },
  )
  expect(captures[0]?.tools.map((tool) => tool.function.name)).toEqual(["read", "repo_overview"])
  expect(captures[1]?.tools).toEqual(tools)
  expect(captures[0]?.messages[0]).toEqual(stable)
  expect(captures[1]?.messages[0]).toEqual(stable)
  expect(captures[0]?.messages[1]).toEqual({ role: "system", content: "다시 실행 전 상태 확인" })
  expect(captures[0]?.messages.at(-1)?.content).toContain("repo_overview")
  expect(result.messages.slice(0, 2)).toEqual(input)
  expect(trace.filter((e) => e.type === "model_request").map((e) => e.deferredToolCount)).toEqual([1, undefined])
})

test("스트림 바이트 제한은 환경 변수로 조정하고 0이면 끈다", async () => {
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post() {
      return sseResponse([{ content: "안녕", finish: "stop" }])
    },
  }
  const run = () =>
    chatTurn(gate, { sid: "s", rid: "r" }, [{ role: "user", content: "hi" }], [], async () => "", 1)
  const previous = process.env.CROAKCODE_MAX_STREAM_BYTES
  try {
    process.env.CROAKCODE_MAX_STREAM_BYTES = "50"
    await expect(run()).rejects.toThrow("제한을 넘었습니다")
    process.env.CROAKCODE_MAX_STREAM_BYTES = "0"
    const turn = await run()
    expect(turn.text).toBe("안녕")
  } finally {
    if (previous === undefined) delete process.env.CROAKCODE_MAX_STREAM_BYTES
    else process.env.CROAKCODE_MAX_STREAM_BYTES = previous
  }
})

test("OpenAI usage와 cached_tokens를 읽고 include_usage를 요청한다", async () => {
  let body: Record<string, unknown> | undefined
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post(_route: string, raw: unknown) {
      body = raw as Record<string, unknown>
      return sseResponse([
        { content: "안녕", finish: "stop" },
        {
          usage: {
            prompt_tokens: 100,
            completion_tokens: 20,
            completion_tokens_details: { reasoning_tokens: 5 },
            prompt_tokens_details: { cached_tokens: 40 },
          },
        },
      ])
    },
  }
  const turn = await chatTurn(
    gate,
    { sid: "s", rid: "r" },
    [{ role: "user", content: "hi" }],
    [],
    async () => "",
    1,
  )
  expect(turn.usage).toEqual({ input: 100, output: 20, reasoning: 5, cache: { read: 40, write: 0 } })
  expect(contextTokens(turn.usage!)).toBe(120)
  expect(body?.stream_options).toEqual({ include_usage: true })
})

test("Anthropic usage를 총 입력·캐시 쓰기로 정규화한다", async () => {
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post() {
      return sseResponse([
        {
          content: "안녕",
          finish: "stop",
          usage: {
            input_tokens: 10,
            output_tokens: 5,
            cache_read_input_tokens: 40,
            cache_creation_input_tokens: 2,
            output_tokens_details: { reasoning_tokens: 3 },
          },
        },
      ])
    },
  }
  const turn = await chatTurn(
    gate,
    { sid: "s", rid: "r" },
    [{ role: "user", content: "hi" }],
    [],
    async () => "",
    1,
  )
  expect(turn.usage).toEqual({ input: 52, output: 5, reasoning: 3, cache: { read: 40, write: 2 } })
  expect(contextTokens(turn.usage!)).toBe(57)
})

test("같은 도구 호출이 3번 반복되면 실행 전에 중단한다", async () => {
  let posted = 0
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post() {
      posted += 1
      return sseResponse([{ tool: true }, { finish: "tool_calls" }])
    },
  }
  let executed = 0
  const asked: string[] = []
  await expect(
    chatTurn(
      gate,
      { sid: "s", rid: "r" },
      [{ role: "user", content: "loop" }],
      [{ type: "function", function: { name: "read" } }],
      async () => {
        executed += 1
        return "ok"
      },
      5,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        doomLoop: (call) => {
          asked.push(call.function.name)
          return "stop"
        },
      },
    ),
  ).rejects.toThrow("같은 도구 호출이 3번 반복")
  expect(posted).toBe(3)
  expect(executed).toBe(2)
  expect(asked).toEqual(["read"])
})

test("한도 뒤 정리 요청에서 모델이 도구를 보내도 실행하지 않고 상태를 저장한다", async () => {
  const choices: unknown[] = []
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post(_route: string, raw: unknown) {
      choices.push((raw as { tool_choice?: unknown }).tool_choice)
      return sseResponse([{ tool: true }, { finish: "tool_calls" }])
    },
  }
  let executed = 0
  const turn = await chatTurn(
    gate,
    { sid: "s", rid: "r" },
    [{ role: "user", content: "파일을 읽어" }],
    [{ type: "function", function: { name: "read" } }],
    async () => { executed += 1; return "파일 내용" },
    1,
  )

  expect(choices).toEqual([undefined, "none"])
  expect(executed).toBe(1)
  expect(turn.outcome).toBe("tool_round_limit")
  expect(turn.messages.map((message) => message.role)).toEqual(["user", "assistant", "tool", "assistant"])
  expect(turn.messages.at(-1)?.content).toBe(turn.text)
  expect(turn.text).toContain("모델이 진행 상황을 정리하지 못했습니다")
})

test("라운드 상한이 없으면 도구를 계속 실행하고 경고 없이 완료한다", async () => {
  const bodies: Message[][] = []
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post(_route: string, raw: unknown) {
      const body = raw as { messages: Message[] }
      bodies.push(body.messages)
      if (bodies.length <= 40) return sseResponse([{ tool: true, filePath: `f-${bodies.length}.txt` }, { finish: "tool_calls" }])
      return sseResponse([{ content: "끝", finish: "stop" }])
    },
  }
  let executed = 0
  const turn = await chatTurn(gate, { sid: "s", rid: "r" }, [{ role: "user", content: "계속" }],
    [{ type: "function", function: { name: "read" } }],
    async () => { executed += 1; return `결과 ${executed}` }, Infinity)
  expect(executed).toBe(40)
  expect(turn.outcome).toBe("completed")
  expect(turn.text).toBe("끝")
  expect(bodies.every((messages) => !messages.some((message) =>
    typeof message.content === "string" && message.content.includes("라운드가")))).toBe(true)
})

test("갱신할 수 없는 게이트 세션은 인증 오류 코드와 로그인 안내를 남긴다", async () => {
  const trace: ChatTraceEvent[] = []
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post() { throw new GateLoginRequiredError("PRIVATE_AUTH_DETAIL") },
  }
  await expect(chatTurn(
    gate, { sid: "s", rid: "r" }, [{ role: "user", content: "hi" }], [], async () => "", 1,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    { onTrace: (event) => trace.push(event) },
  )).rejects.toThrow("croak login required: CroakCode에서 /login을 실행하세요.")
  expect(trace.filter((event) => event.type === "model_error")).toEqual([
    { type: "model_error", round: 1, attempt: 1, reason: "login_required" },
  ])
})

test("연속 탐색 안내는 쓰기 도구가 있는 일반 턴의 다섯 번째 요청에 한 번 붙는다", async () => {
  const run = async (names: string[]) => {
    const notices: boolean[] = []
    const gate = {
      publicKey: generateKeyPairSync("ed25519").publicKey,
      async post(_route: string, raw: unknown) {
        const body = raw as { messages: Message[] }
        expect(body.messages.filter(m => m.role === "user" && m.content === "파일을 읽어")).toHaveLength(1)
        notices.push(body.messages.some((message) =>
          message.role === "user" && typeof message.content === "string" &&
          message.content.includes("[croakcode 탐색 안내]"),
        ))
        if (notices.length <= 6) {
          return sseResponse([{ tool: true, filePath: `file-${notices.length}` }, { finish: "tool_calls" }])
        }
        return sseResponse([{ content: "끝", finish: "stop" }])
      },
    }
    const turn = await chatTurn(
      gate, { sid: "s", rid: "r" }, [{ role: "user", content: "파일을 읽어" }],
      names.map((name) => ({ type: "function", function: { name } })),
      async () => "파일 내용", 20,
    )
    expect(turn.outcome).toBe("completed")
    return notices
  }

  expect(await run(["read", "write"])).toEqual([false, false, false, false, true, false, false])
  expect(await run(["read"])).toEqual([false, false, false, false, false, false, false])
})

test("편집 없는 탐색이 상한을 넘으면 한 번 전환을 안내하고, 계속 탐색하면 도구를 끄고 정리 답변을 요청한다", async () => {
  const bodies: Array<{ messages: Message[]; tool_choice?: unknown; tools?: unknown[] }> = []
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post(_route: string, raw: unknown) {
      const body = raw as { messages: Message[]; tool_choice?: unknown; tools?: unknown[] }
      bodies.push(body)
      if (body.tool_choice === "none") {
        return sseResponse([{ content: "조사 결과 정리", finish: "stop" }])
      }
      return sseResponse([{ tool: true, filePath: `f-${bodies.length}.txt` }, { finish: "tool_calls" }])
    },
  }
  let executed = 0
  const turn = await chatTurn(
    gate, { sid: "s", rid: "r" }, [{ role: "user", content: "조사해" }],
    [{ type: "function", function: { name: "read" } }, { type: "function", function: { name: "write" } }],
    async () => { executed += 1; return "내용" },
    Infinity, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    { explorationLimit: 3 },
  )
  expect(executed).toBe(4)
  expect(bodies).toHaveLength(5)
  expect(bodies[3]?.tool_choice).not.toBe("none")
  expect(bodies[3]?.messages.some((message) =>
    message.role === "user" && typeof message.content === "string" &&
    message.content.includes("[croakcode 조사 전환]"),
  )).toBe(true)
  expect(bodies.at(-1)?.tool_choice).toBe("none")
  expect(bodies.at(-1)?.messages.some((message) =>
    message.role === "user" && typeof message.content === "string" &&
    message.content.includes("[croakcode 조사 한도]"),
  )).toBe(true)
  expect(turn.outcome).toBe("completed")
  expect(turn.text).toBe("조사 결과 정리")
})

test("탐색 전환 안내 뒤 편집을 시작하면 강제 마무리 없이 작업을 이어간다", async () => {
  const encoder = new TextEncoder()
  const toolResponse = (name: string, args: Record<string, unknown>, id: string) =>
    new Response(
      `data: ${JSON.stringify({
        choices: [{
          index: 0,
          delta: { tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify(args) } }] },
          finish_reason: "tool_calls",
        }],
      })}\n\ndata: [DONE]\n\n`,
      { headers: { "content-type": "text/event-stream" } },
    )
  const bodies: Array<{ messages: Message[]; tool_choice?: unknown }> = []
  let posted = 0
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post(_route: string, raw: unknown) {
      posted += 1
      const body = raw as { messages: Message[]; tool_choice?: unknown }
      bodies.push(body)
      if (body.tool_choice === "none") {
        return new Response(
          encoder.encode(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "강제 마무리" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`),
          { headers: { "content-type": "text/event-stream" } },
        )
      }
      if (posted <= 3) return sseResponse([{ tool: true, filePath: `f-${posted}.txt` }, { finish: "tool_calls" }])
      const last = body.messages.at(-1)?.content
      if (typeof last === "string" && last.includes("[croakcode 조사 전환]")) {
        return toolResponse("write", { filePath: "result.txt", content: "done" }, "call_write")
      }
      return sseResponse([{ content: "작업을 마쳤다", finish: "stop" }])
    },
  }
  let reads = 0
  let writes = 0
  const turn = await chatTurn(
    gate, { sid: "s", rid: "r" }, [{ role: "user", content: "큰 리팩토링 작업을 진행해" }],
    [{ type: "function", function: { name: "read" } }, { type: "function", function: { name: "write" } }],
    async (call) => {
      if (call.function.name === "read") { reads += 1; return "파일 내용" }
      writes += 1
      return "result.txt를 썼다"
    },
    Infinity, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    { explorationLimit: 3 },
  )
  expect(reads).toBe(3)
  expect(writes).toBe(1)
  expect(bodies.some((body) => body.tool_choice === "none")).toBe(false)
  expect(bodies[3]?.messages.some((message) =>
    message.role === "user" && typeof message.content === "string" &&
    message.content.includes("[croakcode 조사 전환]"),
  )).toBe(true)
  expect(turn.outcome).toBe("completed")
  expect(turn.text).toBe("작업을 마쳤다")
})

test("강제 마무리 응답에 도구 호출 마크업이 오면 텍스트 답변을 한 번 재요청한다", async () => {
  const open = "<" + "\uFF5C" + "DSML" + "\uFF5C"
  const markup = "\n\n" + open + " calls>\n" + open + " invoke name=\"grep\">\n" + open + " parameter name=\"pattern\">x</" + open + " parameter>\n</" + open + " invoke>\n</" + open + " calls>"
  const bodies: Array<{ messages: Message[]; tool_choice?: unknown }> = []
  let posted = 0
  let finalCalls = 0
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post(_route: string, raw: unknown) {
      posted += 1
      const body = raw as { messages: Message[]; tool_choice?: unknown }
      bodies.push(body)
      if (body.tool_choice === "none") {
        finalCalls += 1
        if (finalCalls === 1) return sseResponse([{ content: markup, finish: "stop" }])
        return sseResponse([{ content: "조사 결과 정리", finish: "stop" }])
      }
      return sseResponse([{ tool: true, filePath: `f-${posted}.txt` }, { finish: "tool_calls" }])
    },
  }
  let executed = 0
  const turn = await chatTurn(
    gate, { sid: "s", rid: "r" }, [{ role: "user", content: "조사해" }],
    [{ type: "function", function: { name: "read" } }, { type: "function", function: { name: "write" } }],
    async () => { executed += 1; return "내용" },
    Infinity, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    { explorationLimit: 1 },
  )
  expect(executed).toBe(2)
  expect(bodies).toHaveLength(4)
  expect(bodies[3]?.messages.some((message) =>
    message.role === "user" && typeof message.content === "string" &&
    message.content.includes("지금은 도구를 호출할 수 없다"),
  )).toBe(true)
  expect(turn.outcome).toBe("completed")
  expect(turn.text).toBe("조사 결과 정리")
  expect(turn.text).not.toContain(open)
})

test("강제 마무리에서 도구 호출 마크업이 반복되면 원문을 답변으로 내보내지 않는다", async () => {
  const open = "<" + "\uFF5C" + "DSML" + "\uFF5C"
  const markup = "\n\n" + open + " calls>\n" + open + " invoke name=\"grep\">\n</" + open + " invoke>\n</" + open + " calls>"
  let finalCalls = 0
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post(_route: string, raw: unknown) {
      const body = raw as { tool_choice?: unknown }
      if (body.tool_choice === "none") {
        finalCalls += 1
        return sseResponse([{ content: markup, finish: "stop" }])
      }
      return sseResponse([{ tool: true, filePath: `f-${finalCalls}.txt` }, { finish: "tool_calls" }])
    },
  }
  const turn = await chatTurn(
    gate, { sid: "s", rid: "r" }, [{ role: "user", content: "조사해" }],
    [{ type: "function", function: { name: "read" } }, { type: "function", function: { name: "write" } }],
    async () => "내용",
    Infinity, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    { explorationLimit: 1 },
  )
  expect(finalCalls).toBe(2)
  expect(turn.outcome).toBe("error")
  expect(turn.text).not.toContain(open)
  expect(turn.text.length).toBeGreaterThan(0)
})

test("doom loop를 허용하면 같은 호출을 계속하고 한 번만 묻는다", async () => {
  let posted = 0
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post() {
      posted += 1
      if (posted <= 3) return sseResponse([{ tool: true }, { finish: "tool_calls" }])
      return sseResponse([{ content: "끝" }, { finish: "stop" }])
    },
  }
  let executed = 0
  let asked = 0
  const turn = await chatTurn(
    gate,
    { sid: "s", rid: "r" },
    [{ role: "user", content: "loop" }],
    [{ type: "function", function: { name: "read" } }],
    async () => {
      executed += 1
      return "ok"
    },
    5,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      doomLoop: () => {
        asked += 1
        return "continue"
      },
    },
  )
  expect(turn.text).toBe("끝")
  expect(executed).toBe(3)
  expect(asked).toBe(1)
})

test("스트림이 조용해지면 idle 제한으로 중단하고 부분 답변을 남긴다", async () => {
  const encoder = new TextEncoder()
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post() {
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "부분" }, finish_reason: null }] })}\n\n`,
              ),
            )
            // 끝내지 않아 idle 제한이 걸리게 한다.
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      )
    },
  }
  let preview = ""
  await expect(
    chatTurn(
      gate,
      { sid: "s", rid: "r" },
      [{ role: "user", content: "hi" }],
      [],
      async () => "",
      1,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      (value) => {
        preview = value.text
      },
      undefined,
      { idleTimeoutMs: 50, timeoutMs: 0 },
    ),
  ).rejects.toThrow("새 데이터를 보내지 않았습니다")
  expect(preview).toBe("부분")
})

test("compaction 중에는 idle 제한을 적용하지 않는다", async () => {
  const encoder = new TextEncoder()
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post() {
      return new Response(
        new ReadableStream({
          async start(controller) {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "부분" }, finish_reason: null }] })}\n\n`,
              ),
            )
            await Bun.sleep(120)
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "완료" }, finish_reason: "stop" }] })}\n\n` +
                  "data: [DONE]\n\n",
              ),
            )
            controller.close()
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      )
    },
  }
  const turn = await chatTurn(
    gate,
    { sid: "s", rid: "r" },
    [{ role: "user", content: "compact" }],
    [],
    async () => "",
    1,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { compaction: true, idleTimeoutMs: 50, timeoutMs: 0 },
  )
  expect(turn.text).toBe("부분완료")
})

test("permit 403 복구는 같은 이름의 과거 결과를 모두 지우지 않고 최근 결과만 고친다", async () => {
  const encoder = new TextEncoder()
  const response = (chunks: unknown[]) =>
    new Response(
      encoder.encode(chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n"),
      { headers: { "content-type": "text/event-stream" } },
    )
  const bodies: Array<{ messages: Message[] }> = []
  let call = 0
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post(_route: string, raw: unknown) {
      call += 1
      bodies.push(raw as { messages: Message[] })
      if (call === 1) {
        return new Response(
          JSON.stringify({
            error: {
              message: "[croak] 실행 허가 없이 실행한 도구의 결과가 있다: grep.",
              provider_specific_fields: { violation: "unpermitted_tool" },
            },
          }),
          { status: 403, headers: { "content-type": "application/json" } },
        )
      }
      return response([{ choices: [{ index: 0, delta: { content: "복구됨" }, finish_reason: "stop" }] }])
    },
  }
  const turn = await chatTurn(
    gate,
    { sid: "s", rid: "r" },
    [
      { role: "user", content: "검색해" },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          { id: "call_old", type: "function", function: { name: "grep", arguments: "{\"pattern\":\"old\"}" } },
          { id: "call_new", type: "function", function: { name: "grep", arguments: "{\"pattern\":\"new\"}" } },
        ],
      },
      { role: "tool", content: "old result", tool_call_id: "call_old" },
      { role: "tool", content: "new result", tool_call_id: "call_new" },
    ],
    [],
    async () => "",
    1,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    () => {},
  )
  expect(turn.repairedTool).toBe("grep")
  const results = bodies[1]?.messages.filter((message) => message.role === "tool")
  expect(results?.map((message) => message.content)).toEqual(["old result", "[croak] 이 도구 호출은 실행되지 않았다."])
})

test("게이트의 표식 없는 403 목록으로 긴 이전 세션을 복구한다", async () => {
  const tools = [...Array.from({length:20}, () => "shell"), "todowrite", "write", "read"]
  const prior: Message[] = tools.flatMap((name,i) => [
    {role:"assistant",content:null,tool_calls:[{id:`call_${i}`,type:"function",function:{name,arguments:"{}"}}]},
    {role:"tool",content:`local-${i}`,tool_call_id:`call_${i}`},
  ])
  const bodies: {messages:Message[]}[] = []
  const recovered: string[] = []
  const reason = "[croak] 실행 허가 없이 실행한 도구의 결과가 있다: shell, todowrite, write. croakcode의 실행 허가 설정을 켜고 새 세션에서 다시 시작한다."
  const turn = await chatTurn({
    publicKey:generateKeyPairSync("ed25519").publicKey,
    async post(_route,raw) {
      bodies.push(raw as {messages:Message[]})
      return bodies.length === 1 ? Response.json({error:{
        message:reason,type:"None",param:"None",code:"403",provider_specific_fields:{error:reason},
      }},{status:403}) : sseResponse([{content:"복구됨",finish:"stop"}])
    },
  }, {sid:"s",rid:"r"}, [...prior,{role:"user",content:"hi"}], [],
  async () => { throw Error("이전 도구를 다시 실행해서는 안 된다") }, 1,
  undefined,undefined,undefined,undefined,undefined,undefined,undefined,names => recovered.push(names))

  expect(recovered).toEqual(["shell, todowrite, write"])
  expect(bodies).toHaveLength(2)
  const sent = bodies[1]!.messages.filter(m => m.role === "tool")
  expect(sent.slice(0,-1).every(m => m.content === "[croak] 이 도구 호출은 실행되지 않았다.")).toBe(true)
  expect(sent.at(-1)?.content).toBe("local-22")
  expect(JSON.stringify(bodies[1])).not.toContain('"withheldToolOutput"')
  expect(bodies[1]!.messages.at(-1)?.content).toContain("현재 파일이나 상태부터 확인")
  expect(turn.messages.find(m => m.tool_call_id === "call_0")?.withheldToolOutput).toBe("local-0")
  expect(prior[1]?.content).toBe("local-0")
  expect(turn.text).toBe("복구됨")
})

test("다른 403은 이전 이력 복구로 재시도하지 않는다", async () => {
  let sent = 0
  await expect(chatTurn({
    publicKey:generateKeyPairSync("ed25519").publicKey,
    async post() {
      sent++
      return Response.json({error:{message:"모델 접근이 금지됐다"}},{status:403})
    },
  }, {sid:"s",rid:"r"}, [{role:"user",content:"hi"}], [], async () => "", 1))
    .rejects.toThrow("HTTP 403")
  expect(sent).toBe(1)
})

test("5xx 응답은 지수 백오프로 다시 요청한다", async () => {
  const previous = process.env.CROAKCODE_RETRY_BASE_MS
  process.env.CROAKCODE_RETRY_BASE_MS = "0"
  try {
    let call = 0
    const gate = {
      publicKey: generateKeyPairSync("ed25519").publicKey,
      async post() {
        call += 1
        if (call === 1) return new Response("temporary", { status: 503 })
        return new Response(
          'data: {"choices":[{"index":0,"delta":{"content":"복구"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
          { headers: { "content-type": "text/event-stream" } },
        )
      },
    }
    const turn = await chatTurn(gate, { sid: "s", rid: "r" }, [{ role: "user", content: "hi" }], [], async () => "", 1)
    expect(call).toBe(2)
    expect(turn.text).toBe("복구")
  } finally {
    if (previous === undefined) delete process.env.CROAKCODE_RETRY_BASE_MS
    else process.env.CROAKCODE_RETRY_BASE_MS = previous
  }
})

test("빈 응답은 턴마다 한 번 다시 요청한다", async () => {
  let call = 0
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post() {
      call += 1
      if (call === 1) {
        return new Response('data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', {
          headers: { "content-type": "text/event-stream" },
        })
      }
      return new Response(
        'data: {"choices":[{"index":0,"delta":{"content":"두 번째"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        { headers: { "content-type": "text/event-stream" } },
      )
    },
  }
  const turn = await chatTurn(gate, { sid: "s", rid: "r" }, [{ role: "user", content: "hi" }], [], async () => "", 1)
  expect(call).toBe(2)
  expect(turn.text).toBe("두 번째")
})

test("도구 실행이 중단되면 지금까지의 이력과 중단된 도구 결과를 돌려준다", async () => {
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post() {
      return sseResponse([{ tool: true }, { finish: "tool_calls" }])
    },
  }
  let partial: Message[] | undefined
  await expect(
    chatTurn(
      gate,
      { sid: "s", rid: "r" },
      [{ role: "user", content: "읽어" }],
      [{ type: "function", function: { name: "read" } }],
      async () => { throw new DOMException("aborted", "AbortError") },
      2,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      { onPartial: (messages) => { partial = messages } },
    ),
  ).rejects.toThrow("aborted")
  const assistant = partial?.find((message) => message.role === "assistant")
  expect(assistant?.tool_calls?.[0]?.function.name).toBe("read")
  expect(partial?.find((message) => message.role === "tool")?.content).toBe("[croak] 도구 실행이 중단되었다.")
})

test.each([
  { label: "동일 결과 반복", paths: "ababab", changed: false, notices: [5] },
  { label: "갱신된 결과", paths: "ababab", changed: true, notices: [] },
  { label: "다른 파일 탐색", paths: "abacbd", changed: false, notices: [] },
])("읽기 전용 교대 탐색 — $label", async ({ paths, changed, notices }) => {
  const seen: number[] = []
  let posted = 0
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post(_route: string, raw: unknown) {
      const filePath = paths[posted++]
      if (JSON.stringify(raw).includes("[croakcode 반복 탐색 안내]")) seen.push(posted)
      return filePath
        ? sseResponse([{ tool: true, filePath }, { finish: "tool_calls" }])
        : sseResponse([{ content: "done", finish: "stop" }])
    },
  }
  const turn = await chatTurn(
    gate, { sid: "s", rid: "r" }, [{ role: "user", content: "compare" }],
    [{ type: "function", function: { name: "read" } }],
    async () => changed ? String(posted) : "same", 10,
  )
  expect(seen).toEqual(notices)
  expect(turn.text).toBe("done")
  expect(turn.messages.filter((m) => m.role === "tool")).toHaveLength(paths.length)
  expect(JSON.stringify(turn.messages)).not.toContain("[croakcode 반복 탐색 안내]")
})

test.each(["length", "stop"])("빈 응답 뒤 재시도는 출력 한도일 때만 분할을 안내한다: %s", async (reason) => {
  const bodies: string[] = []
  let reads = 0
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post(_route: string, body: unknown) {
      bodies.push(JSON.stringify(body))
      if (bodies.length === 1) return sseResponse([{ tool: true, filePath: "a" }, { finish: "tool_calls" }])
      if (bodies.length === 2) return sseResponse([{ finish: reason }])
      if (bodies.length === 3) return sseResponse([{ tool: true, filePath: "b" }, { finish: "tool_calls" }])
      return sseResponse([{ content: "done", finish: "stop" }])
    },
  }
  const result = await chatTurn(gate, { sid: "s", rid: "r" }, [{ role: "user", content: "inspect" }],
    [{ type: "function", function: { name: "read" } }], async () => { reads++; return reads === 1 ? "prior evidence" + "x".repeat(6000) : "y".repeat(6000) }, 8)
  expect(bodies).toHaveLength(4)
  expect(bodies[3]!.includes("x".repeat(6000))).toBe(reason !== "length")
  expect(bodies[3]).toContain("y".repeat(6000))
  expect(bodies[2]).toContain("prior evidence")
  expect(bodies[1]).toContain("x".repeat(6000))
  expect(bodies[2]!.includes("x".repeat(6000))).toBe(reason !== "length")
  expect(JSON.stringify(result.messages)).toContain("x".repeat(6000))
  expect(bodies[2]!.includes("[croakcode 출력 한도 안내]")).toBe(reason === "length")
  expect(JSON.stringify(result.messages)).not.toContain("[croakcode 출력 한도 안내]")
  expect(reads).toBe(2)
})

test("출력 한도로 빈 응답이 반복되면 한 번만 재시도하고 오류로 끝낸다", async () => {
  let requests = 0
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post() {
      requests++
      return sseResponse([{ finish: "length" }])
    },
  }
  const result = await chatTurn(gate, { sid: "s", rid: "r" }, [{ role: "user", content: "test" }], [], async () => "", 8)
  expect(requests).toBe(2)
  expect(result.outcome).toBe("error")
})

function batchResponse(names: string[], paths?: string[], commands?: string[][]) {
  const tool_calls = names.map((name, index) => ({
    index, id: "batch_" + index, type: "function",
    function: { name, arguments: JSON.stringify({ index, filePath: paths?.[index], command: commands?.[index]?.[0], args: commands?.[index]?.slice(1) }) },
  }))
  const packet = { choices: [{ index: 0, delta: { tool_calls }, finish_reason: "tool_calls" }] }
  return new Response("data: " + JSON.stringify(packet) + "\n\ndata: [DONE]\n\n", {
    headers: { "content-type": "text/event-stream" },
  })
}

test.each([
  { names: ["read", "read", "read", "read"], output: "file", hint: "" },
  { names: ["edit", "shell"], output: "exit=0\nOK", hint: "검증 안내" },
  { names: ["write", "shell"], output: "exit=1\nfailed", hint: "" },
  { names: ["shell", "edit"], output: "exit=0\nOK", hint: "" },
])("한 배치 진행 신호: $names / $output", async ({ names, output, hint }) => {
  const requests: string[] = []
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post(_route: string, raw: unknown) {
      requests.push(JSON.stringify(raw))
      return requests.length === 1 ? batchResponse(names) : sseResponse([{ content: "done", finish: "stop" }])
    },
  }
  const result = await chatTurn(gate, { sid: "s", rid: "r" }, [{ role: "user", content: "fix" }],
    ["read", "write", "edit", "shell"].map(name => ({ type: "function", function: { name } })),
    async call => call.function.name === "shell" ? output : "file", 20)
  expect(requests[1]?.includes("[croakcode 탐색 안내]")).toBe(hint === "탐색 안내")
  expect(requests[1]?.includes("[croakcode 검증 안내]")).toBe(hint === "검증 안내")
  if (hint === "검증 안내") expect(requests[1]).toContain("검증되지 않은")
  expect(JSON.stringify(result.messages)).not.toContain("[croakcode")
  expect(result.outcome).toBe("completed")
})

test("시간 예산 소진 뒤 추가 호출 없이 마지막 도구 결과와 미완료 상태를 보존한다", async () => {
  const requests: unknown[] = []
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post(_route: string, raw: unknown) {
      requests.push(raw)
      return requests.length === 1 ? batchResponse(["read"]) : sseResponse([{ content: "done", finish: "stop" }])
    },
  }
  const result = await chatTurn(gate, { sid: "s", rid: "r" }, [{ role: "user", content: "inspect" }],
    [{ type: "function", function: { name: "read" } }], async () => { await Bun.sleep(10); return "evidence" },
    20, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, { progressBudgetMs: 1 })
  expect(requests).toHaveLength(1)
  expect(result.outcome).toBe("timeout")
  expect(result.messages.at(-2)?.content).toBe("evidence")
  expect(result.messages.at(-1)?.content).toContain("시간 예산")
})

test.each(["edit", "write", "failed"])("수정 전 같은 파일의 큰 읽기만 요청에서 줄인다: %s", async mode => {
  const requests: string[] = []
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post(_route: string, raw: unknown) {
      requests.push(JSON.stringify(raw))
      return requests.length === 1
        ? batchResponse(["read", "read", mode === "write" ? "write" : "edit", "read"], ["a", "b", "a", "a"])
        : sseResponse([{ content: "done", finish: "stop" }])
    },
  }
  const turn = await chatTurn(gate, { sid: "s", rid: "r" }, [{ role: "user", content: "fix" }],
    ["read", "edit", "write"].map(name => ({ type: "function", function: { name } })),
    async call => call.function.name === "read" ? call.id.repeat(900) : mode === "failed" ? "오류: failed" : "ok", 20)
  expect(requests[1]!.includes("batch_0".repeat(900))).toBe(mode === "failed")
  expect(requests[1]).toContain("batch_1".repeat(900))
  expect(requests[1]).toContain("batch_3".repeat(900))
  expect(JSON.stringify(turn.messages)).toContain("batch_0".repeat(900))
})

test.each(["progress", "failed", "consecutive", "unbudgeted"])("예산 내 출력 한도 추가 복구: %s", async mode => {
  let requests = 0
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post() {
      requests++
      if (requests === 2 && mode !== "consecutive") return batchResponse(["read"])
      return sseResponse([{ finish: "length" }])
    },
  }
  const result = await chatTurn(gate, { sid: "s", rid: "r" }, [{ role: "user", content: "inspect" }],
    [{ type: "function", function: { name: "read" } }], async () => mode === "failed" ? "오류: denied" : "evidence",
    20, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    { progressBudgetMs: mode === "unbudgeted" ? undefined : 180000 })
  expect(requests).toBe(mode === "progress" ? 4 : mode === "consecutive" ? 2 : 3)
  expect(result.outcome).toBe("error")
})

test.each([true, false])("단계 안내 %s: 동일한 큰 읽기만 중복 제거한다", async phaseHints => {
  const requests: string[] = []
  const steps = ["read", "read", "shell", "edit", "shell", "edit", "shell"]
  const evidence = "file data".repeat(600)
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post(_route: string, raw: unknown) {
      const step = steps[requests.length]
      requests.push(JSON.stringify(raw))
      return step ? batchResponse([step], ["a"]) : sseResponse([{ content: "done", finish: "stop" }])
    },
  }
  const turn = await chatTurn(gate, { sid: "s", rid: "r" }, [{ role: "user", content: "fix" }],
    ["read", "edit", "shell"].map(name => ({ type: "function", function: { name } })),
    async call => call.function.name === "read" ? evidence : call.function.name === "edit" ? "ok"
      : requests.length === 7 ? "exit=0\nOK" : "exit=1\nfailed", 20,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, phaseHints ? { phaseHints } : {})
  expect(requests[2]!.split(evidence)).toHaveLength(2)
  expect(requests[3]!.includes("분석 요청")).toBe(phaseHints)
  expect(requests[4]!.includes("수정 후")).toBe(phaseHints)
  expect(requests[5]!.includes("[croakcode 재검사 안내]")).toBe(phaseHints)
  expect(requests[7]).toContain("검증 안내")
  expect(JSON.stringify(turn.messages).split(evidence)).toHaveLength(3)
  expect(JSON.stringify(turn.messages)).not.toContain("[croakcode")
})

test.each(["enabled", "disabled", "failed"])("첫 요청과 수정 검증에서 요구사항을 대조한다: %s", async mode => {
  const requests: string[] = []
  const task = "구현해\n- 성공 조건\n- 실패 조건"
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post(_route: string, raw: unknown) {
      const messages = (raw as { messages: Message[] }).messages
      requests.push(messages.at(-1)?.content ?? "")
      return requests.length <= 2 ? batchResponse(["edit", "shell"]) : sseResponse([{ content: "done", finish: "stop" }])
    },
  }
  const result = await chatTurn(gate, { sid: "s", rid: "r" }, [
    { role: "user", content: "previous task" }, { role: "assistant", content: "done" }, { role: "user", content: task },
  ], ["edit", "shell"].map(name => ({ type: "function", function: { name } })),
  async call => call.function.name === "edit" ? "edit evidence" : mode === "failed" ? "exit=1" : "exit=0",
  20, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
  { requirementReview: mode !== "disabled" })
  expect(requests[0]!.includes("검증 계획")).toBe(mode !== "disabled")
  expect(requests[1]!.includes("요구사항 대조")).toBe(mode === "enabled")
  expect(requests[1]).not.toContain("실패 조건")
  expect(requests[1]).not.toContain("previous task")
  expect(requests[1]).not.toContain("검증 계획")
  expect(JSON.stringify(result.messages)).not.toContain("검증 계획")
  expect(requests[2]).not.toContain("요구사항 대조")
  expect(JSON.stringify(result.messages)).not.toContain("요구사항 대조")
})

test("현재 요청의 목록만 검증 안내에서 참조하고 코드 예시와 과거 요청은 제외한다", async () => {
  const task = "구현해\n1. 실패 시 수량 보존\n```text\n- 예시\n```\n2. 종료 코드 유지"
  const bodies: Message[][] = []
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post(_route: string, raw: unknown) {
      bodies.push((raw as { messages: Message[] }).messages)
      return bodies.length === 1 ? batchResponse(["edit", "shell", "shell"]) : sseResponse([{ content: "done", finish: "stop" }])
    },
  }
  const result = await chatTurn(gate, { sid: "s", rid: "r" }, [
    { role: "user", content: "- 과거\n- 작업" }, { role: "assistant", content: "done" }, { role: "user", content: task },
  ], ["edit", "shell"].map(name => ({ type: "function", function: { name } })),
  async call => call.function.name === "edit" ? "ok" : "exit=0\nOK", 20)
  expect(bodies).toHaveLength(2)
  expect(bodies[1]!.at(-1)!.content).toContain("원문 2, 6행")
  expect(bodies[1]!.at(-1)!.content).not.toContain("수량 보존")
  for (const messages of [...bodies, result.messages]) {
    expect(messages.filter(m => m.content === task)).toHaveLength(1)
  }
  expect(JSON.stringify(result.messages)).not.toContain("검증 안내")
})

test.each(["edit", "failed", "denied", "timeout"])("변경 뒤 셸 성공 근거 갱신: %s", async mode => {
  const notices: string[] = []
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post(_route: string, raw: unknown) {
      notices.push((raw as { messages: Message[] }).messages.at(-1)?.content ?? "")
      if (notices.length === 1) return batchResponse(["edit", "shell"])
      if (notices.length === 2) return batchResponse([mode === "edit" ? "apply_patch" : "shell"])
      if (notices.length === 3) return batchResponse(["shell"])
      return sseResponse([{ content: "done", finish: "stop" }])
    },
  }
  const turn = await chatTurn(gate, { sid: "s", rid: "r" }, [{ role: "user", content: "수정해" }],
    ["edit", "apply_patch", "shell"].map(name => ({ type: "function", function: { name } })),
    async call => {
      if (call.function.name !== "shell") return "ok"
      if (notices.length !== 2) return "exit=0\nOK"
      return mode === "denied" ? { unrun: "denied" } : mode === "timeout" ? "timeout" : "exit=1\nfailed"
    }, 20)
  expect(notices[1]).toContain("[croakcode 검증 안내]")
  expect(notices[2]).toContain("[croakcode 재검증 안내]")
  expect(notices[2]).not.toContain("[croakcode 검증 안내]")
  expect(notices[3]).toContain("[croakcode 검증 안내]")
  expect(turn.outcome).toBe("completed")
  expect(JSON.stringify(turn.messages)).not.toContain("재검증 안내")
})

test.each(["success", "edited", "failed"])("마지막 도구 묶음의 최신 상태로 정리한다: %s", async mode => {
  const bodies: { messages: Message[]; tool_choice?: string }[] = []
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post(_route: string, raw: unknown) {
      bodies.push(raw as typeof bodies[number])
      if (bodies.length === 1) return batchResponse(["edit", "shell", mode === "edited" ? "write" : "shell"])
      return sseResponse([{ content: "summary", finish: "stop" }])
    },
  }
  const turn = await chatTurn(gate, { sid: "s", rid: "r" }, [{ role: "user", content: "- A\n- B" }],
    ["edit", "write", "shell"].map(name => ({ type: "function", function: { name } })),
    async call => call.function.name !== "shell" ? "ok" :
      mode === "failed" && call.id === "batch_2" ? "exit=1" : "exit=0", 1)
  expect(bodies).toHaveLength(2)
  expect(bodies[1]!.tool_choice).toBe("none")
  const notice = bodies[1]!.messages.at(-1)!.content!
  expect(notice.includes("원문 1, 2행")).toBe(mode === "success")
  expect(notice.includes("성공을 확인하지 못했다")).toBe(mode !== "success")
  expect(turn.outcome).toBe("tool_round_limit")
})

test.each([
  ["edit,test,status", "실패 1건"],
  ["pass,edit,status", "마지막 편집 전 결과만 있음 1건"],
  ["edit,test,pass", ""],
  ["edit,blocked", "종료 코드 미확인 1건"],
  ["edit,test,other", "실패 1건"],
  ["test,status", ""],
  ["edit,status", ""],
] as const)("종료 시 이번 턴의 테스트 명령별 최신 근거만 계산한다 %s", async (sequence, gap) => {
  const steps = sequence.split(",")
  const traces: ChatTraceEvent[] = []
  let requests = 0
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post() {
      if (++requests > 1) return sseResponse([{ content: "done", finish: "stop" }])
      return batchResponse(steps.map(s => s === "edit" ? s : "shell"), undefined,
        steps.map(s => s === "status" ? ["git", "status"] : ["bun", "test", s === "other" ? "other" : "private-path"]))
    },
  }
  const result = await chatTurn(gate, { sid: "s", rid: "r" }, [{ role: "user", content: "fix" }],
    ["edit", "shell"].map(name => ({ type: "function", function: { name } })),
    async call => {
      const step = steps[JSON.parse(call.function.arguments).index]
      return step === "blocked" ? { unrun: "denied" } : step === "test" ? "exit=1" : step === "edit" ? "edited" : "exit=0"
    }, 20, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    { onTrace: e => traces.push(e) })
  expect(requests).toBe(2)
  if (gap) expect(result.text).toContain(gap)
  else expect(result.text).toBe("done")
  expect(result.messages.at(-1)?.content).toBe(result.text)
  const audit = traces.find(e => e.type === "verification")
  expect(!!audit).toBe(steps.includes("edit"))
  expect(JSON.stringify(audit ?? {})).not.toContain("private-path")
})

test("복합 조회 11주기 재생 시 일반 탐색 안내와 반복 탐색 안내를 구분한다", async () => {
  // d74b409의 both 네 건에서 첫 편집 전까지 공통인 호출 순서. 인자와 결과는 합성한다.
  const batches = [["repo_overview", "shell"], ["read", "read", "read"],
    ...Array.from({ length: 11 }, () => [["glob", "grep"], ["read"]]).flat()]
  const notices: number[] = []
  const repeats: number[] = []
  let posted = 0
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post(_route: string, raw: unknown) {
      const batch = batches[posted++]
      const request = JSON.stringify(raw)
      if (request.includes("[croakcode 탐색 안내]")) notices.push(posted)
      if (request.includes("[croakcode 반복 탐색 안내]")) repeats.push(posted)
      return batch ? batchResponse(batch) : sseResponse([{ content: "done", finish: "stop" }])
    },
  }
  const turn = await chatTurn(gate, { sid: "s", rid: "r" }, [{ role: "user", content: "fix" }],
    ["repo_overview", "shell", "read", "glob", "grep", "edit"].map(name => ({ type: "function", function: { name } })),
    async call => call.function.name === "shell" ? "exit=1\nfailed" : "same", 32)
  expect(notices).toEqual([5])
  expect(repeats).toEqual([])
  expect(turn.messages.filter(m => m.role === "tool")).toHaveLength(38)
})

test("셸로만 이어진 조사 턴에도 탐색 안내와 조사 정리 안내를 한 번씩 보낸다", async () => {
  const notices: number[] = []
  const escalations: number[] = []
  let posted = 0
  const shellResponse = (n: number) => {
    const packet = { choices: [{ index: 0, delta: { tool_calls: [{
      index: 0, id: `shell_${n}`, type: "function",
      function: { name: "shell", arguments: JSON.stringify({ command: "ls", args: [String(n)] }) },
    }] }, finish_reason: "tool_calls" }] }
    return new Response(`data: ${JSON.stringify(packet)}\n\ndata: [DONE]\n\n`, {
      headers: { "content-type": "text/event-stream" },
    })
  }
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post(_route: string, raw: unknown) {
      posted += 1
      const request = JSON.stringify(raw)
      if (request.includes("[croakcode 탐색 안내]")) notices.push(posted)
      if (request.includes("[croakcode 조사 정리 안내]")) escalations.push(posted)
      if (posted <= 10) return shellResponse(posted)
      return sseResponse([{ content: "확인한 결과를 정리한다.", finish: "stop" }])
    },
  }
  const turn = await chatTurn(
    gate, { sid: "s", rid: "r" }, [{ role: "user", content: "이유를 찾아보자" }],
    ["shell", "write"].map((name) => ({ type: "function", function: { name } })),
    async () => "exit=1\n(출력 없음)", 20,
  )
  expect(notices).toEqual([5])
  expect(escalations).toEqual([9])
  expect(turn.outcome).toBe("completed")
})

const truncatedMarkup = '작업 중\n<｜DSML｜ calls>\n<｜DSML｜ invoke name="write">\nprivate-fragment'

test.each(["retry", "repeat", "prose", "example", "disabled"])("본문에 잘린 호출이 있어도 직접 실행하지 않는다 %s", async mode => {
  const requests: string[] = []
  const executed: string[] = []
  const gate = {
    publicKey: generateKeyPairSync("ed25519").publicKey,
    async post(_route: string, raw: unknown) {
      requests.push(JSON.stringify(raw))
      if (mode === "retry" && requests.length === 2) return batchResponse(["read"])
      if (mode === "retry" && requests.length === 3) return sseResponse([{ content: "done", finish: "stop" }])
      return sseResponse([{ content: mode === "prose" ? "부분 답변" : truncatedMarkup,
        finish: mode === "example" ? "stop" : "length" }])
    },
  }
  const result = await chatTurn(gate, { sid: "s", rid: "r" }, [{ role: "user", content: "check" }],
    mode === "disabled" ? [] : [{ type: "function", function: { name: "read" } }],
    async call => { executed.push(call.function.name); return "file" }, 8)
  expect(executed).toEqual(mode === "retry" ? ["read"] : [])
  expect(requests.length).toBe(mode === "retry" ? 3 : mode === "repeat" ? 2 : 1)
  if (requests.length > 1) {
    expect(requests[1]).toContain("[croakcode 도구 호출 안내]")
    expect(requests[1]).not.toContain("private-fragment")
  }
  const complete = mode === "retry" || mode === "example"
  expect(result.outcome).toBe(complete ? "completed" : "error")
  expect(result.text.includes("[미완료]")).toBe(!complete)
  if (mode === "prose") expect(result.text).toContain("부분 답변")
})

for (const rounds of [1, 2]) {
  test.each(["verified", "failed", "stale", "partial"])(
    `검사 근거와 종료 사유를 분리한다 (허용 ${rounds}라운드) %s`, async mode => {
      const events: ChatTraceEvent[] = []
      const files = new Set<string>()
      let requests = 0
      const gate = {
        publicKey: generateKeyPairSync("ed25519").publicKey,
        async post() {
          if (++requests === 1) {
            const names = mode === "stale" ? ["edit", "shell", "edit"] : ["edit", "shell"]
            return batchResponse(names, ["a.ts", "", "a.ts"], [[], ["bun", "test"], []])
          }
          return sseResponse([{ content: "RESULT=PASS", finish: "stop" }])
        },
      }
      const targets = mode === "partial" ? ["a.ts", "b.ts"] : ["a.ts"]
      const turn = await chatTurn(gate, { sid: "s", rid: "r" },
        [{ role: "user", content: targets.map(file => "- " + file + " 수정").join("\n") }],
        ["edit", "shell"].map(name => ({ type: "function", function: { name } })),
        async call => {
          if (call.function.name === "shell") return mode === "failed" ? "exit=1" : "exit=0"
          files.add(JSON.parse(call.function.arguments).filePath)
          return "edited"
        }, rounds, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
        { onTrace: e => events.push(e) })
      expect(requests).toBe(2)
      expect(turn.text).toContain("RESULT=PASS")
      expect(turn.outcome).toBe(rounds === 1 ? "tool_round_limit" : "completed")
      const audit = events.find(e => e.type === "verification")
      expect(audit).toMatchObject({
        zero: Number(mode === "verified" || mode === "partial"),
        failed: Number(mode === "failed"), stale: Number(mode === "stale"), unknown: 0,
      })
      expect(targets.every(file => files.has(file))).toBe(mode !== "partial")
    })
}
