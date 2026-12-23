"""Controlled transient requirement evidence after the first passing check."""
from pathlib import Path
import sys
import json
from change_state import setup, run, replace, HINT

ORDER = ("list","evidence","evidence","list")
LIST = ("[요구 대조] 표 구분선 줄바꿈, 아래 클릭·드래그 위치, 한글 두 번째 칸 선택, 복사 안내 시 화면 위치, "
        "기존 파일에 회귀 테스트 추가, 기존 테스트 보존, 무관한 파일 변경 금지. 미확인 항목을 대조하고 작업을 계속한다.")
EVIDENCE = (" 현재 지정 검사 통과. 구분선·좌표·한글·안내는 각각 직접 확인한 결과가 이 검사 출력에 없다. "
            "테스트 파일은 원본과 같아 기존 테스트 보존, 회귀 테스트 추가 미충족. 변경 범위는 별도 확인이 필요하다.")


def instrument(root):
    bridge=setup(root)
    replace(bridge,"let fork:any = null","let fork:any = null\nlet prompted = false")
    replace(bridge,"if (!fork && changed.length && body.tools?.length) {",'''const lastMsg = body.messages.at(-1)
      const result = body.messages.at(-2)
      const check = prompted && changed.length===1 && changed[0]==="tui.ts" &&
        lastMsg?.role==="user" && lastMsg.content.includes("[croakcode 검증 안내]") &&
        result?.role==="tool" && /^exit=0\\n/.test(result.content) && /Ran \\d+ tests? in /.test(result.content)
      if (!prompted && changed.length && body.tools?.length) {
        prompted = true
        body.messages.push({role:"user",content:''' + json.dumps(HINT,ensure_ascii=False) + '''})
      }
      if (!fork && check && body.tools?.length) {''')
    replace(bridge,'(process.env.EVAL_STATE ? " 현재 원본 대비 "+status+"." : "")','(process.env.EVAL_STATE ?? "")')
    return bridge


if __name__=="__main__":
    run(*map(Path,sys.argv[1:]),instrument=instrument,order=ORDER,hint=LIST,evidence=EVIDENCE)
