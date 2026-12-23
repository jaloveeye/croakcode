import { expect, test } from "bun:test"
import { turnProgress } from "./turn-progress"
import type { Message } from "./chat"

function batch(name: string, result: string, content = ""): Message[] {
  return [{ role: "assistant", content, tool_calls: [{ id: "a", type: "function",
    function: { name, arguments: JSON.stringify({ command: "bun", args: ["test", "secret"] }) } }] },
    { role: "tool", tool_call_id: "a", content: result }]
}

test("도구 전 설명은 남기고 반복 조회는 요약한다", () => {
  const progress = turnProgress()
  const first = progress(batch("read","secret","테스트를 확인합니다."))
  expect(first[0]).toBe("(나) 테스트를 확인합니다.")
  expect(first[1]).toContain("파일 읽기 1회")
  for (let i=0;i<4;i++) expect(progress(batch("grep","secret"))).toEqual([])
  expect(progress(batch("grep","secret"))[0]).toContain("구조 조회 5회")
  expect(progress(batch("edit","secret"))).toEqual(["(도구) 편집 1건 적용"])
  expect(progress(batch("shell","exit=1\nsecret"))).toEqual(["(도구) 테스트 실패 (종료 코드 1)"])
  expect(progress(batch("shell","exit=0\nsecret"))).toEqual(["(도구) 테스트 정상 종료"])
  expect(progress(batch("write","오류: secret"))).toEqual(["(도구) 도구 실패 또는 미실행 1건"])
})
