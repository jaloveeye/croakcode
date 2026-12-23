import {expect,test} from "bun:test"
import {chatRequest,responseEvents} from "./matrix_responses"

const tools=[{type:"namespace",name:"functions",tools:[{type:"function",name:"read"}]},
  {type:"custom",name:"patch"}]

test("parallel history retains call IDs and names",()=>{
  const {messages}=chatRequest({tools,input:[
    {role:"developer",content:"rules"},
    {type:"function_call",namespace:"functions",name:"read",call_id:"a",arguments:"{}"},
    {type:"custom_tool_call",name:"patch",call_id:"b",input:"diff"},
    {type:"function_call_output",call_id:"a",output:"ok"},
    {type:"custom_tool_call_output",call_id:"b",output:"ok"}]})
  expect(messages.map(m=>m.role)).toEqual(["system","assistant","tool","tool"])
  expect(messages[1].tool_calls.map((c:any)=>[c.id,c.function.name])).toEqual([["a","functions__read"],["b","patch"]])
})

test("streamed calls reconstruct namespace and custom input",()=>{
  const raw=["{","}"].map((s,i)=>"data: "+JSON.stringify({choices:[{delta:{tool_calls:[
    {index:0,function:{name:i?"":"functions__read",arguments:s}},
    {index:1,function:{name:i?"":"patch",arguments:i?'":"diff"}':'{"input'}}]}}]})).join("\n")
  const events=responseEvents(raw,tools,1)
  const last=JSON.parse(events.trim().split("\n").at(-1)!.slice(6))
  expect(last.response.output[0]).toMatchObject({namespace:"functions",name:"read",arguments:"{}"})
  expect(last.response.output[1]).toMatchObject({type:"custom_tool_call",input:"diff"})
})
test("unsupported tools fail explicitly",()=>{
  expect(()=>chatRequest({input:[],tools:[{type:"web_search"}]})).toThrow()
})
