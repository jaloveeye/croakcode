import { expect, test } from "bun:test"
import { parserIntervention, shellVariants } from "./shell-history"
import { firstAction } from "./first-action"

const assistant = (...names: string[]) => ({
  role: "assistant", content: "", tool_calls: names.map(name => ({ function: { name } })),
})
const path = '"/tmp/tmp12345678/next-1/project/test_results.py"'
const output = `exit=1\n${path}\n${path}\nRan 3 tests in 0.004s\n\nFAILED (failures=2)`
const fixture = {
  stream: true, tools: [{ function: { name: "read" } }],
  messages: [{ role: "user", content: output }, assistant("repo_overview", "shell"),
    { role: "tool", content: output }, assistant("glob"), assistant("read","read","read","read"),
    { role: "tool", content: path }],
}

test("실패한 셸 결과에서 경로 두 곳과 시간만 독립적으로 변경한다", () => {
  const cases = shellVariants(fixture)
  expect(new Set(cases.map(c => JSON.stringify(c))).size).toBe(4)
  for (const [i,c] of cases.entries()) {
    const result = c.messages[2]!.content
    expect(result).toBe(output.replaceAll("tmp12345678", i & 1 ? "tmpbetaabcd" : "tmpalfaabcd")
      .replace("0.004s", i & 2 ? "0.001s" : "0.000s"))
    expect({ ...c, messages: c.messages.with(2, fixture.messages[2]!) }).toEqual(fixture)
  }
  expect(fixture.messages[2]!.content).toBe(output)
})

test("작업 순서나 출력 형식이 달라진 표본은 거부한다", () => {
  expect(() => shellVariants({ ...fixture, messages: fixture.messages.slice(0,4) })).toThrow()
  for (const content of [output.replace(path,""),output.replace("Ran 3","Ran 4"),"exit=0"]) {
    expect(() => shellVariants({ ...fixture, messages: fixture.messages.with(2,{role:"tool",content}) })).toThrow()
  }
})

test("검색 인자의 직렬화 순서와 검색어 변화를 구분한다", () => {
  const grep = (args: string) => firstAction("data: " + JSON.stringify({
    choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "grep", arguments: args } }] }, finish_reason: "tool_calls" }],
    usage: { prompt_tokens: 10, completion_tokens: 10 },
  })).actions[0]!
  const first = grep('{"pattern":"SECRET","path":"."}')
  const second = grep('{"path":".", "pattern":"SECRET"}')
  expect(first.key).not.toBe(second.key)
  expect(first.argsKey).toBe(second.argsKey)
  expect(first.patternKey).not.toBe(grep('{"pattern":"different"}').patternKey)
  expect(JSON.stringify(first)).not.toContain("SECRET")
})

test("두 번째 요청은 같은 이력에서 경로 3개와 시간 2개만 교차한다", () => {
  const early = { ...fixture, messages: fixture.messages.slice(0, 3) }
  const cases = shellVariants(early, "second")
  expect(new Set(cases.map(c => JSON.stringify(c))).size).toBe(6)
  for (const [i, c] of cases.entries()) {
    const name = ["alfa", "beta", "zeta"][i % 3]
    expect(c.messages[2]?.content).toBe(output.replaceAll("12345678", name + "abcd")
      .replace("0.004s", i < 3 ? "0.000s" : "0.001s"))
    expect(c.messages.slice(0,2)).toEqual(early.messages.slice(0,2))
  }
  expect(() => shellVariants(fixture, "second")).toThrow()
})

test("실패 재현 이후만 로그 정리와 읽기 안내를 독립 적용한다", () => {
  for (const mode of ["raw", "clean", "hint", "both"]) {
    const body = structuredClone(fixture)
    expect(parserIntervention({ ...body, messages: body.messages.slice(0, 1) }, mode)).toBe(false)
    expect(parserIntervention(body, mode)).toBe(true)
    expect(body.messages[0]!.content).toBe(output + (["hint","both"].includes(mode)
      ? "\n실패를 재현한 직후 첫 조회에 test_results.py 읽기를 포함해." : ""))
    expect(body.messages[2]!.content).toBe(["clean","both"].includes(mode)
      ? output.replaceAll(path, '"test_results.py"').replace(" in 0.004s", "") : output)
    expect(body.messages.slice(3)).toEqual(fixture.messages.slice(3))
  }
})
