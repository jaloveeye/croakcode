import { test, expect } from "bun:test"
import { rangeProfile } from "./range-profile"

test("호출 ID로 응답을 연결하고 실제 반환 구간과 검색 실패만 남긴다", () => {
  const messages = [{role:"assistant",tool_calls:["read","grep"].map(name => ({
    id:name, function:{name,arguments:JSON.stringify({filePath:"tui.ts",pattern:"private"})}
  }))}, {role:"tool",tool_call_id:"grep",content:"오류: 정규식 검색에는 ripgrep(rg)이 필요하다"},
  {role:"tool",tool_call_id:"read",content:"[4-5/10]\n4: private\n5: test\n... (다음 offset 6)"}]
  const profile = rangeProfile({messages}, ["tui.ts"])
  expect(profile[0]).toMatchObject({file:"tui.ts",start:4,end:5})
  expect(profile[1].status).toBe("no_rg")
  expect(JSON.stringify(profile)).not.toContain("private")
})

test("전체 파일, 불완전한 구간, 검색 위치를 구분하고 알 수 없는 경로는 숨긴다", () => {
  const calls = ["read","read","grep"].map((name,i) => ({id:String(i),
    function:{name,arguments:JSON.stringify({filePath:i ? "private" : "tui.ts"})}}))
  const messages = [{role:"assistant", tool_calls:calls},
    ...["a\nb\n","[4-5]\n4: private","tui.ts:15: private\nother.ts:3: private"].map(
      (content,i) => ({role:"tool",tool_call_id:String(i),content}))]
  const results = rangeProfile({messages},["tui.ts"])
  expect(results[0]).toMatchObject({start:1,end:2})
  expect(results[1]).toMatchObject({file:null,status:"unknown"})
  expect(results[2]).toMatchObject({hits:2,tui:[15]})
  expect(JSON.stringify(results)).not.toContain("private")
})

test("검색 결과는 허용 파일의 위치만 보존한다", () => {
  const messages = [{role:"assistant",tool_calls:[{id:"x",function:{name:"grep",arguments:"{}"}}]},
    {role:"tool",tool_call_id:"x",content:"./tui.ts:42: secret\nother.ts:5: secret\ntui.test.ts:7: secret"}]
  const result = rangeProfile({messages}, ["tui.ts","tui.test.ts"])
  expect(result[0].locations).toEqual([["tui.ts",42],["tui.test.ts",7]])
  expect(JSON.stringify(result)).not.toContain("secret")
  expect(JSON.stringify(result)).not.toContain("other.ts")
})
