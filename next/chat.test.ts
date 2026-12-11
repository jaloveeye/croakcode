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
