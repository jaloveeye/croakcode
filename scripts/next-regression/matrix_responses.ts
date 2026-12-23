// Text-only conversion. Reject unsupported input instead of silently removing it.
function flatten(tools:any[]) {
  return tools.flatMap(t=>t.type==="namespace"
    ? t.tools.map((sub:any)=>({...sub,namespace:t.name,alias:t.name+"__"+sub.name,
        description:[t.description,sub.description].filter(Boolean).join("\n")}))
    : [{...t,alias:t.name}])
}

export function chatRequest(body:any) {
  const messages:any[]=[]
  if (body.instructions) messages.push({role:"system",content:body.instructions})
  for (const item of body.input) {
    if (item.type==="message" || item.role) {
      const content=typeof item.content==="string" ? item.content : item.content.map((p:any)=>{
        if (typeof p.text!=="string") throw Error("Non-text fixture")
        return p.text
      }).join("\n")
      messages.push({role:item.role==="developer"?"system":item.role,content})
    } else if (["function_call","custom_tool_call"].includes(item.type)) {
      if (!messages.at(-1)?.tool_calls) messages.push({role:"assistant",content:null,tool_calls:[]})
      messages.at(-1).tool_calls.push({type:"function",id:item.call_id,
        function:{name:item.namespace?item.namespace+"__"+item.name:item.name,arguments:item.arguments??JSON.stringify({input:item.input})}})
    } else if (["function_call_output","custom_tool_call_output"].includes(item.type)) {
      messages.push({role:"tool",tool_call_id:item.call_id,
        content:typeof item.output==="string"?item.output:JSON.stringify(item.output)})
    } else if (item.type!=="reasoning") throw Error("Unsupported item: "+item.type)
  }
  const tools=flatten(body.tools??[]).map((t:any)=>{
    if (t.type==="function") return {type:"function",function:{name:t.alias,description:t.description,parameters:t.parameters}}
    if (t.type==="custom") return {type:"function",function:{name:t.alias,description:t.description,
      parameters:{type:"object",properties:{input:{type:"string"}},required:["input"]}}}
    throw Error("Unsupported tool: "+t.type)
  })
  return {messages,tools,stream:true,stream_options:{include_usage:true},chat_template_kwargs:body.chat_template_kwargs}
}

export function responseEvents(raw:string,tools:any[],seq:number) {
  const calls:any[]=[]
  let text="",usage:any,finish=""
  for (const line of raw.split("\n")) {
    if (!line.startsWith("data:") || line.includes("[DONE]") && line.trim()==="data: [DONE]") continue
    const c=JSON.parse(line.slice(5))
    if (c.usage) usage=c.usage
    const choice=c.choices?.[0]
    if (!choice) continue
    if (choice.finish_reason) finish=choice.finish_reason
    text+=choice.delta?.content??""
    for (const part of choice.delta?.tool_calls??[]) {
      const call=calls[part.index]??={name:"",args:""}
      if (part.id) call.id=part.id
      call.name+=part.function?.name??""
      call.args+=part.function?.arguments??""
    }
  }
  const events:string[]=[]
  const emit=(type:string,fields:object)=>events.push("event: "+type+"\ndata: "+JSON.stringify({type,...fields})+"\n\n")
  const id="resp_"+seq,output:any[]=[]
  emit("response.created",{response:{id,status:"in_progress"}})
  if (text) {
    const item={type:"message",id:"msg_"+seq,status:"completed",role:"assistant",
      content:[{type:"output_text",text,annotations:[]}]}
    emit("response.output_item.added",{output_index:0,item:{...item,status:"in_progress",content:[]}})
    emit("response.output_text.delta",{output_index:0,content_index:0,item_id:item.id,delta:text})
    emit("response.output_item.done",{output_index:0,item})
    output.push(item)
  }
  for (const [i,c] of calls.entries()) {
    const spec=flatten(tools).find(t=>t.alias===c.name)
    const custom=spec?.type==="custom"
    const item={id:"fc_"+seq+"_"+i,namespace:spec?.namespace,name:spec?.name??c.name,call_id:c.id||"call_"+seq+"_"+i,status:"completed",
      ...(custom?{type:"custom_tool_call",input:JSON.parse(c.args).input}:{type:"function_call",arguments:c.args})}
    emit("response.output_item.added",{output_index:output.length,item:{...item,status:"in_progress"}})
    emit("response.output_item.done",{output_index:output.length,item})
    output.push(item)
  }
  if (finish==="length") emit("response.incomplete",{response:{id,status:"incomplete",incomplete_details:{reason:"max_output_tokens"}}})
  else emit("response.completed",{response:{id,status:"completed",output,usage:usage&&{
    input_tokens:usage.prompt_tokens,output_tokens:usage.completion_tokens,total_tokens:usage.total_tokens}}})
  return events.join("")
}
