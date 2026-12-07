import { describe, expect, test } from "bun:test"
import { toWireMessage, type Message } from "./chat"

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
