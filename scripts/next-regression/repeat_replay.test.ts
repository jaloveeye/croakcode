import {expect, test} from "bun:test"
import {replayResponse, withoutRepeatNotice} from "./repeat_replay"

test("strip the transient notice and keep prior messages and adjacent instruction", () => {
  const history = [{role:"user",content:"수정 요청"},{role:"tool",content:"조회 결과"}]
  const body = {stream:true,messages:[
    ...history,{role:"user",content:"[croakcode 반복 탐색 안내] 같은 두 탐색 호출에서 같은 결과가 반복됐다. 확보한 근거로 답하거나, 부족한 정보가 있다면 다른 허용된 방법으로 확인한다.\n\n다른 안내"},
  ]}
  expect(withoutRepeatNotice(body)).toEqual({stream:true,messages:[...history,{role:"user",content:"다른 안내"}]})
  expect(body.messages).toHaveLength(3)
  expect(withoutRepeatNotice({...body,messages:[
    ...history,{role:"user",content:"[croakcode 반복 탐색 안내] 같은 두 탐색 호출에서 같은 결과가 반복됐다. 확보한 근거로 답하거나, 부족한 정보가 있다면 다른 허용된 방법으로 확인한다."},
  ]}).messages).toEqual(history)
  expect(() => withoutRepeatNotice({messages:history})).toThrow()
})

test("scripted read and stop each deliver a complete stream", () => {
  const args = {filePath:"tui.ts",offset:3782,limit:30}
  const [data] = replayResponse(2,args).split("\n")
  const [choice] = JSON.parse(data!.slice(6)).choices
  expect(choice.finish_reason).toBe("tool_calls")
  expect(JSON.parse(choice.delta.tool_calls[0].function.arguments)).toEqual(args)
  expect(replayResponse(3)).toContain('"finish_reason":"stop"')
})
