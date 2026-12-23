import { expect, test } from "bun:test"
import { decision, refocus } from "./decision_probe"

test("only guided request receives a reminder of the first user task", () => {
  const messages = [{role:"system",content:"rules"},{role:"user",content:"task"},{role:"tool",content:"result"}]
  const body = {messages,tools:["edit"]}
  const guided = refocus(body)
  expect(body.messages.length).toBe(3)
  expect(guided.messages.slice(0,3)).toEqual(messages)
  expect(guided.messages.at(-1).content).toEndWith("\ntask")
  expect(guided.tools).toEqual(body.tools)
  expect(() => refocus({messages:[]})).toThrow()
})

test("decision captures streamed names and usage without text or args", () => {
  const rows = [
    {choices:[{delta:{content:"private",tool_calls:[{index:0,function:{name:"ed",arguments:"secret"}}]}}]},
    {choices:[{delta:{tool_calls:[{index:0,function:{name:"it"}},{index:1,function:{name:"read"}}]},finish_reason:"tool_calls"}]},
    {usage:{prompt_tokens:30,completion_tokens:9},choices:[]},
  ].map(d=>"data: "+JSON.stringify(d))
  expect(decision(rows.join("\n"))).toEqual({tools:["edit","read"],finish:"tool_calls",input:30,output:9})
  expect(() => decision(rows[0]!)).toThrow()
})
