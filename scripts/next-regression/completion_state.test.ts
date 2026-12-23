import {expect,test} from "bun:test"
import {receipt,verification} from "./completion_state"

const old = {digest:"before",changed:[]}
const current = {digest:"after",changed:["chat.ts"]}
const testCall = {id:"t",function:{name:"shell",arguments:JSON.stringify({command:"python3",args:["-m","unittest","-q"]})}}
const editCall = {id:"e",function:{name:"edit",arguments:"{}"}}
const outcome = (content: string, calls=[testCall]) => [
  {role:"assistant",tool_calls:calls},
  {role:"tool",content,tool_call_id:"t"},
]
const ok = "exit=0\nRan 2 tests in 0.1s\n\nOK"

test("bind successful checks to the exact file state", () => {
  const prior = receipt(4,[old],old,outcome(ok))
  expect(verification(prior,old)).toBe("passed")
  expect(verification(prior,current)).toBe("stale")
  const fresh = receipt(7,[current],current,outcome(ok))
  expect(verification(fresh,current)).toBe("passed")
  expect(verification(fresh,{...current,digest:"another-edit"})).toBe("stale")
})
test("leave mismatched, overlapping and unconfirmed executions unknown", () => {
  expect(receipt(3,[old],current,outcome(ok)).outcome).toBe("unknown")
  expect(receipt(3,[current],current,outcome(ok,[testCall,editCall])).outcome).toBe("unknown")
  expect(receipt(3,[current,current],current,outcome(ok)).outcome).toBe("unknown")
  expect(receipt(3,[current],current,outcome("exit=0")).outcome).toBe("unknown")
  expect(receipt(3,[current],current,outcome(ok).slice(0,1)).outcome).toBe("unknown")
})
test("record a failing test separately", () => {
  expect(verification(receipt(3,[current],current,outcome("exit=1\nFAILED")),current)).toBe("failed")
  expect(verification(undefined,current)).toBe("unverified")
})
