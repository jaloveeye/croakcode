import { describe, expect, test } from "bun:test"
import { askQuestions, formatQuestionPrompt, parseQuestionArgs, resolveQuestionAnswer } from "./question"

const valid = [
  {
    header: "색상",
    question: "어떤 색으로 할까?",
    options: [{ label: "빨강", description: "따뜻함" }, { label: "파랑" }],
    custom: true,
  },
]

describe("question", () => {
  test("질문 인자를 검증하고 기본값을 채운다", () => {
    const parsed = parseQuestionArgs(valid)
    if ("error" in parsed) throw new Error(parsed.error)
    expect(parsed.questions[0]).toEqual({
      header: "색상",
      question: "어떤 색으로 할까?",
      options: [{ label: "빨강", description: "따뜻함" }, { label: "파랑" }],
      multiple: false,
      custom: true,
    })
  })

  test("잘못된 선택지·빈 질문·과도한 개수를 거부한다", () => {
    expect(parseQuestionArgs([])).toEqual({ error: "오류: 질문은 1~5개여야 한다" })
    expect(parseQuestionArgs([{ question: " " }])).toMatchObject({ error: expect.stringContaining("비어 있다") })
    expect(parseQuestionArgs([{ question: "q", options: [{ label: "a" }, { label: "A" }] }])).toMatchObject({
      error: expect.stringContaining("중복"),
    })
    expect(parseQuestionArgs([{ question: "q", options: [], custom: false }])).toMatchObject({
      error: expect.stringContaining("custom"),
    })
  })

  test("질문 본문에 선택지와 직접 입력 안내를 넣는다", () => {
    const parsed = parseQuestionArgs(valid)
    if ("error" in parsed) throw new Error(parsed.error)
    const text = formatQuestionPrompt(parsed.questions[0]!, 0, 1)
    expect(text).toContain("[질문 1/1] 색상")
    expect(text).toContain("1. 빨강 — 따뜻함")
    expect(text).toContain("3. 직접 입력")
    expect(text).toContain("번호, 라벨 또는 직접 입력")
  })

  test("번호·라벨·직접 입력과 복수 선택을 해석한다", () => {
    const parsed = parseQuestionArgs(valid)
    if ("error" in parsed) throw new Error(parsed.error)
    const q = parsed.questions[0]!
    expect(resolveQuestionAnswer(q, "1")).toEqual({ answer: "빨강" })
    expect(resolveQuestionAnswer(q, "파랑")).toEqual({ answer: "파랑" })
    expect(resolveQuestionAnswer(q, "초록")).toEqual({ answer: "초록" })

    const multi = parseQuestionArgs([{ question: "q", options: [{ label: "a" }, { label: "b" }], multiple: true }])
    if ("error" in multi) throw new Error(multi.error)
    expect(resolveQuestionAnswer(multi.questions[0]!, "1, b")).toEqual({ answer: "a, b" })

    const fixed = parseQuestionArgs([{ question: "q", options: [{ label: "a" }], custom: false }])
    if ("error" in fixed) throw new Error(fixed.error)
    expect(resolveQuestionAnswer(fixed.questions[0]!, "z")).toMatchObject({ error: expect.stringContaining("선택지") })
  })

  test("잘못 입력하면 다시 묻고 최종 응답을 만든다", async () => {
    const replies = ["9", "2"]
    const prompts: string[] = []
    const result = await askQuestions([{ question: "어떤 색으로 할까?", options: [{ label: "빨강" }, { label: "파랑" }], custom: false }], async (prompt) => {
      prompts.push(prompt)
      return replies.shift() ?? ""
    })
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toContain("(다시)")
    expect(result).toContain("어떤 색으로 할까? => 파랑")
    expect(result).toContain("사용자 응답:")
  })
})
