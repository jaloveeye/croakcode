import {base,model,selected,inferenceHeaders} from "../next-repeat-eval/live-model"
const messages = await Bun.stdin.json()
const settings = {temperature:0,max_tokens:1536,chat_template_kwargs:{enable_thinking:false}}
const res = await fetch(base.href.replace(/\/$/,"")+"/chat/completions", {
  method:"POST",redirect:"error",headers:inferenceHeaders(),signal:AbortSignal.timeout(120000),
  body:JSON.stringify({model,messages,...settings})
})
if (!res.ok) throw new Error("Model request failed "+res.status)
const data = await res.json()
const c = data.choices[0]
let labels = null
try {
  const obj = JSON.parse(c.message.content.trim().replace(/^```(?:json)?\s*/,"").replace(/\s*```$/,""))
  if (c.finish_reason==="stop" && Object.keys(obj).length===5 &&
      ["rule","coordinate","select","toast"].every(k=>["yes","no","unknown"].includes(obj[k])) &&
      ["approve","reject","unsure"].includes(obj.verdict)) labels=obj
} catch {}
console.log(JSON.stringify({selected,settings,labels,finish:c.finish_reason,
  input:data.usage?.prompt_tokens,output:data.usage?.completion_tokens}))
