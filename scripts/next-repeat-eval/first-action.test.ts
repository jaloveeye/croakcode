import { expect, test } from "bun:test"
import { firstAction, order, variants } from "./first-action"

test("첫 요청에서 repo_overview와 턴 지침만 따로 제거한다", () => {
  const body = {
    messages: [
      { role: "system", content: "role\n\n변경이나 산출물을 요청받으면 구현에 필요한 근거부터 확인하고, 구현과 핵심 검증을 일찍 시작한다. 독립적인 조회는 한 라운드에 묶고, 이미 확인한 자료나 같은 조건에서 실패한 조회는 반복하지 않는다." },
      { role: "user", content: "task" },
    ],
    tools: ["read", "repo_overview", "shell"].map(name => ({ function: { name } })),
    stream: true,
  }
  const original = structuredClone(body)
  const cases = variants(body)
  expect(cases[0]).toEqual(original)
  expect(cases[1]).toEqual({ ...original, tools: [body.tools[0], body.tools[2]] })
  expect(cases[2]).toEqual({ ...original, messages: [{ role: "system", content: "role" }, body.messages[1]] })
  expect(cases[3]).toEqual({ ...cases[2], tools: cases[1]!.tools })
  expect(() => variants(cases[1]!)).toThrow()
  expect(() => variants(cases[2]!)).toThrow()
  for (let i = 0; i < 4; i++) {
    expect(new Set(order.filter((_, j) => j % 4 === i)).size).toBe(4)
    expect(new Set(order.slice(4*i, 4*i+4)).size).toBe(4)
  }
})

test("스트림 조각을 인덱스 순서로 결합하고 본문과 인자 원문을 남기지 않는다", () => {
  const data = [
    { choices: [{ delta: { content: "SECRET", tool_calls: [
      { index: 1, function: { name: "shell", arguments: "{}" } },
      { index: 0, function: { name: "repo_", arguments: "{" } },
    ] } }] },
    { choices: [{ delta: { tool_calls: [
      { index: 0, function: { name: "overview", arguments: '"x":"SECRET"}' } },
    ] }, finish_reason: "tool_calls" }] },
    { choices: [], usage: { prompt_tokens: 15, completion_tokens: 9 } },
  ].map(v => "data: " + JSON.stringify(v)).join("\r\n\r\n")
  const result = firstAction(data + "\ndata: [DONE]\n")
  expect(result.actions.map(a => a.tool)).toEqual(["repo_overview", "shell"])
  expect(JSON.stringify(result)).not.toContain("SECRET")
  expect(result.input).toBe(15)
  expect(firstAction(data).responseHash).toBe(result.responseHash)
  expect(() => firstAction("data: [DONE]")).toThrow()
})
