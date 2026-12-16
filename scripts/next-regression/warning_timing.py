"""Move only the final progress notice. Replay 28 tool batches in offline workspaces."""
from pathlib import Path
import sys
from evidence_compare import instrument, LIST
from change_state import replace, run
from coordinate_check import coordinate_case

ORDER = ("late","early","early","late")


def setup(root):
    bridge=instrument(root)
    replace(root/"workload_grade.py","    for key, code in CASES.items():",
            "    for key, code in dict(CASES, coordinate="+repr(coordinate_case())+").items():")
    replace(bridge,"let prompted = false",'''let prompted = false
let checked = false
let pattern = ""
const warnings:number[] = []''')
    replace(bridge,"if (!fork && check && body.tools?.length) {",'''if (!checked && check && body.tools?.length) {
        checked = true
        body.messages.push({role:"user",content:process.env.EVAL_HINT})
      }
      const remaining = 32-body.messages.filter((m:any)=>m.role==="assistant" && m.tool_calls?.length).length
      const progress = "[croakcode 진행 안내]"
      if (remaining===8 && lastMsg?.role==="user" && lastMsg.content.includes(progress)) {
        pattern = lastMsg.content.split("\\n\\n").find((s:string)=>s.startsWith(progress))
        if (!pattern?.includes("8회")) throw new Error("Missing template")
        warnings.push(8)
      }
      if (!fork && checked && remaining===4 && body.tools?.length) {
        if (!pattern || requests!==28) throw new Error("Ambiguous fork")''')
    replace(bridge,'''        const status = ["tui.ts","tui.test.ts"].map(n=>n+" "+(changed.includes(n)?"변경됨":"변경 없음")).join(", ")
        body.messages.push({role:"user",content:process.env.EVAL_HINT+
            (process.env.EVAL_STATE ?? "")})''','''        if (process.env.EVAL_STATE) {
          if (lastMsg.role!=="tool") throw new Error("Unexpected extra notice")
          body.messages.push({role:"user",content:pattern.replace("8회","4회")})
          warnings.push(4)
        }''')
    replace(bridge,"      if (!fork && saved) {",'''      if (fork && remaining===1 && body.tools?.length) {
        const expected = pattern.replace("8회","1회")
        if (lastMsg.role!=="user" || !lastMsg.content.startsWith(expected)) throw new Error("Unexpected final notice")
        if (!process.env.EVAL_STATE) warnings.push(1)
        else {
          const rest=lastMsg.content.slice(expected.length).trimStart()
          if (rest) lastMsg.content=rest
          else body.messages.pop()
        }
      }
      if (!fork && saved) {''')
    replace(bridge,"{ verified, fork, states,","{ verified, warnings, fork, states,")
    return bridge


if __name__=="__main__":
    run(*map(Path,sys.argv[1:]),instrument=setup,order=ORDER,hint=LIST)
