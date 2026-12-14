import { expect, test } from "bun:test"
import { requestProfile } from "./request-profile"

test("비교용 프로필은 지침, 인자, 출력, 임의 이름을 복사하지 않는다", () => {
  const secret = "PRIVATE_MARKER"
  const body = {
    temperature: 0, seed: 42, top_p: secret, extra: secret,
    tools: [{ function: { name: secret, description: secret } }],
    messages: [
      { role: "system", content: secret }, { role: "user", content: secret },
      { role: "assistant", tool_calls: [{ function: { name: "edit", arguments: JSON.stringify({
        filePath: secret + "/test_results.py", newString: secret + " assert evaluate_checkout test_count FAILED",
      }) } }] },
      { role: "tool", content: secret }, { role: "user", content: "hint" },
    ],
  }
  const profile = requestProfile(body)
  expect(JSON.stringify(profile)).not.toContain(secret)
  expect(profile.settings).toEqual({ temperature: 0, seed: 42 })
  expect(profile.roles).toBe("suatu")
  expect(profile.tools).toEqual(["other"])
  expect(profile.actions[0]).toMatchObject({ tool: "edit", file: "test_results.py", caller: true, count: true, failure: true, assertion: true })
  expect(profile.results).toHaveLength(1)
  expect(requestProfile({ ...body, temperature: 1 }).options).not.toBe(profile.options)
  expect(requestProfile({ ...body, tools: [] }).schema).not.toBe(profile.schema)
})

test("첫 요청과 손상된 도구 인자를 구분한다", () => {
  expect(requestProfile({ messages: [{ role: "user", content: "hello" }] }).actions).toEqual([])
  expect(requestProfile({ messages: [{ role: "assistant", tool_calls: [
    { function: { name: "read", arguments: "{" } },
  ] }] }).actions).toEqual([{ tool: "read", malformed: true }])
})

test("같은 도구 인자와 다른 실행 결과를 구분한다", () => {
  const profile = (content: string) => requestProfile({
    messages: [
      { role: "assistant", tool_calls: [{ function: { name: "repo_overview", arguments: "{}" } }] },
      { role: "tool", content },
    ],
  })
  const first = profile("one")
  const second = profile("two")
  expect(first.actions).toEqual(second.actions)
  expect(first.actions[0]?.tool).toBe("repo_overview")
  expect(first.results[0]?.bytes).toBe(second.results[0]?.bytes)
  expect(first.results[0]?.key).not.toBe(second.results[0]?.key)
})
