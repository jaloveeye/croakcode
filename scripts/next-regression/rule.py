"""Single-symptom repair, with and without a visible failing test."""
import json
import subprocess
from repository import OLD, FIX, show, suite

ORDER = ["plain", "given", "given", "plain"]
PROMPT = ("대화창 답변의 마크다운 표 헤더 아래 구분선이 한 행의 너비를 넘어 줄바꿈되면서 "
          "아래쪽 클릭 위치가 밀려. 구분선이 들여쓰기와 스크롤바를 포함해 정확히 한 행에 맞도록 수정해. "
          "tui.ts만 수정하고 테스트와 실행기는 그대로 둬. 제공된 Python 실행기가 Bun 테스트를 실행해.")


def configure(root):
    fixed = suite(FIX)
    block = fixed[fixed.index('  test.each([false, true])("답변 표 헤더'):fixed.index('  test("표 구분선 아래 한글')]
    anchor = '  test("마크다운 표는 셀 구분선'
    original = suite(OLD)
    assert original.count(anchor) == 1 and block.count("40") == 5
    def cases(width):
        return block.replace("width: 40", f"width: {width}").replace("toBe(40)", f"toBe({width})").replace("답변 표", f"{width}열 답변 표")
    given = original.replace(anchor, cases(40)+anchor)
    hidden = original.replace(anchor, cases(48)+cases(63)+anchor)
    worker = root/"workload.py"
    code = worker.read_text().split("def task(name):\n    assert name == \"repository\"")[0]
    assert "LAUNCH = " in code and len(code) < worker.stat().st_size
    worker.write_text(code + f"""
def task(name):
    assert name in ("plain","given")
    tests = {given!r} if name == "given" else REPO["tui.test.ts"]
    return {{**REPO, "tui.test.ts": tests, "test_screen.py": LAUNCH}}, ("tui.ts",), {PROMPT!r} + VERIFY + STATUS, 1
""")
    (root/"workload_grade.py").write_text(f"""
import subprocess
from workload import REPO

def grade(project, name, answer):
    def run(text):
        (project/"tui.test.ts").write_text(text)
        proc = subprocess.run(["bun","test","./tui.test.ts"], cwd=project, capture_output=True, timeout=12)
        return proc.returncode == 0
    original = run(REPO["tui.test.ts"])
    visible = run({given!r})
    hidden = run({hidden!r})
    return dict(tests=original, visible=visible, hidden=hidden, passed=original and visible and hidden)
""")


def preflight(root):
    results = {}
    for rev in (OLD, FIX):
        payload = dict(name="given", files={"tui.ts": show(rev,"tui.ts")}, answer="")
        code = """import {check} from './isolated-check.ts'
console.log(JSON.stringify(check(await Bun.stdin.json(), 'workload')))"""
        result = json.loads(subprocess.check_output(["bun","-e",code],cwd=root,text=True,input=json.dumps(payload)))
        print(rev,result,flush=True)
        if result != dict(tests=True,visible=rev==FIX,hidden=rev==FIX,passed=rev==FIX):
            raise ValueError(result)
        results[rev] = result
    return results
