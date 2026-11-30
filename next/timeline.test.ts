import { describe, expect, test } from "bun:test"
import type { Message } from "./chat"
import { buildTimeline, oneLine, renderTimeline } from "./timeline"

const messages: Message[] = [
  { role: "user", content: "첫 질문\n둘째 줄" },
  {
    role: "assistant",
    content: "도구를 부른다",
    tool_calls: [
      { id: "c1", type: "function", function: { name: "read", arguments: '{"filePath":"a.txt"}' } },
      { id: "c2", type: "function", function: { name: "grep", arguments: '{"pattern":"x"}' } },
    ],
  },
  { role: "tool", content: "파일 내용", tool_call_id: "c1" },
]

describe("timeline", () => {
  test("메시지를 순번·역할·내용·도구 호출로 바꾼다", () => {
    const timeline = buildTimeline(messages)
    expect(timeline.total).toBe(3)
    expect(timeline.entries.map((entry) => entry.seq)).toEqual([1, 2, 3])
    expect(timeline.entries.map((entry) => entry.role)).toEqual(["user", "assistant", "tool"])
    expect(timeline.entries[1]?.toolCalls).toEqual([
      { name: "read", arguments: '{"filePath":"a.txt"}' },
      { name: "grep", arguments: '{"pattern":"x"}' },
    ])
  })

  test("limit 은 최근 메시지만 남기고 원래 순번을 유지한다", () => {
    const timeline = buildTimeline(messages, 2)
    expect(timeline.total).toBe(3)
    expect(timeline.entries.map((entry) => entry.seq)).toEqual([2, 3])
  })

  test("limit 0 은 전체를 남긴다", () => {
    expect(buildTimeline(messages, 0).entries).toHaveLength(3)
  })

  test("표는 한 줄 미리보기와 도구 이름을 보여준다", () => {
    const text = renderTimeline(buildTimeline(messages))
    expect(text).toContain("타임라인: 3개 메시지")
    expect(text).toContain("1\tuser\t첫 질문 둘째 줄")
    expect(text).toContain("2\tassistant\t도구를 부른다 [도구 2: read, grep]")
    expect(text).toContain("3\ttool\t파일 내용")
  })

  test("oneLine 은 공백을 접고 길이를 자른다", () => {
    expect(oneLine("  a\n\tb  ")).toBe("a b")
    expect(oneLine("abcdef", 4)).toBe("abc…")
  })
})
