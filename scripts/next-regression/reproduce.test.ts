import { expect, test } from "bun:test"
import { passedLauncher } from "./reproduce"

const call = {role:"assistant", tool_calls:[{id:"a", function:{name:"shell",
  arguments:JSON.stringify({command:"python3",args:["-m","unittest","-q"]})}}]}
const result = {role:"tool", tool_call_id:"a", content:"exit=0\nRan 1 test in 0.015s\n\nOK\n"}

test("only the matching launcher result in the latest batch triggers", () => {
  expect(passedLauncher([call,result])).toBe(true)
  expect(passedLauncher([call,result,{role:"assistant"}])).toBe(false)
  expect(passedLauncher([call,{...result,tool_call_id:"b"}])).toBe(false)
  expect(passedLauncher([call,{...result,content:result.content.replace("exit=0","exit=1")}])).toBe(false)
  expect(passedLauncher([call,{...result,content:result.content.replace("OK","FAILED")}])).toBe(false)
  expect(passedLauncher([call,{...result,content:"exit=0\nOK"}])).toBe(false)
})
