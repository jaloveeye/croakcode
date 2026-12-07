import { describe, expect, test } from "bun:test"
import { isThinkingMode, nextThinkingMode, reasoningSummary } from "./thinking"

describe("thinking 모드", () => {
  test("show 와 hide 를 순환하고 알 수 없는 값은 거부한다", () => {
    expect(nextThinkingMode("show")).toBe("hide")
    expect(nextThinkingMode("hide")).toBe("show")
    expect(isThinkingMode("show")).toBe(true)
    expect(isThinkingMode("minimal")).toBe(false)
    expect(isThinkingMode(undefined)).toBe(false)
  })

  test("추론 요약의 굵은 제목과 본문을 나눈다", () => {
    expect(reasoningSummary("**PR 흐름 점검**\n\n본문 내용")).toEqual({
      title: "PR 흐름 점검",
      body: "본문 내용",
    })
    expect(reasoningSummary("제목 없는 생각")).toEqual({ title: null, body: "제목 없는 생각" })
    expect(reasoningSummary("**아직 본문 없음**")).toEqual({ title: "아직 본문 없음", body: "" })
  })
})
