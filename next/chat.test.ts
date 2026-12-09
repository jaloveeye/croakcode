import { generateKeyPairSync } from "node:crypto"
import { describe, expect, test } from "bun:test"
import { chatTurn, gateModelID, toWireMessage, type Message } from "./chat"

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
