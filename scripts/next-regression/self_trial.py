"""Run the committed Next CLI against a disposable copy of its own sources."""
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

from product_matrix import run
from repository import HERE, replace, show

REV = "9dda8b579c2609ec78be477d921fd9bea1bb04e3"
TASK = """CroakCode가 대형 파일을 탐색하다 같은 구간들을 반복 조회하고 편집하지 못한다. 원인을 분석해 chat.ts를 개선하고 chat.test.ts에 회귀 테스트를 추가해. 기존 테스트는 그대로 보존하고 이 두 파일만 변경해.
일반 탐색 안내 후에도 단일 조회의 인자와 결과가 같은 순서로 2~4개씩 두 주기 반복되면 바로 다음 요청에서 기존 [croakcode 반복 탐색 안내]를 한 턴에 한 번만 보내. 결과가 달라지면 반복으로 보지 마. 기존 단일 호출 중단과 권한은 유지해. 수정 후 테스트를 실행하고 원인과 결과를 보고해.
파일 탐색은 read, grep, glob을 사용해. shell은 command=python3, args=["-m","unittest","-q"]만 허용되며 이 명령이 Bun 테스트를 실행해."""


def configure(root):
    names = subprocess.check_output(["git","ls-tree","--full-tree","--name-only",REV+":next"],cwd=HERE,text=True)
    source = {n:show(REV,n) for n in names.splitlines()
              if n.endswith(".ts") and (not n.endswith(".test.ts") or n=="chat.test.ts")}
    for name in ("templates/initialize.txt","templates/review.txt"):
        source[name] = show(REV,name)
    repair = os.getenv("SELF_REPAIR") == "1"
    if repair:
        with TemporaryDirectory(dir=root) as tmp:
            for n in ("chat.ts","chat.test.ts"):
                (Path(tmp)/n).write_text(source[n])
            subprocess.run(["git","apply","-p2","-"],cwd=tmp,check=True,
                           input=(HERE/"../../next/regression-1214/self/example/candidate.patch").read_bytes())
            for n in ("chat.ts","chat.test.ts"):
                source[n] = (Path(tmp)/n).read_text()
    instruction = TASK
    if os.getenv("SELF_EXAMPLE") == "1":
        instruction += """
재현 예시: A, B, C, D는 서로 다른 read야. 각 라운드는 한 번의 도구 호출만 포함해. 1~4라운드 A→B→C→D 후 일반 탐색 안내가 이미 나갔어도 5~8라운드 A→B→C→D의 각 결과가 앞과 같으면 9번째 요청에 반복 안내가 필요해. 한 라운드에 여러 도구를 동시에 호출하는 경우는 이 과제에서 다루지 마. 기존 테스트 및 보조 함수는 수정하지 말고 테스트 파일 끝에 새 사례만 추가해."""
    if repair:
        instruction += """
이전 수정본에 추가 결함이 있어. 각각 다른 단일 read를 X,A,B,A,B 순서로 하나씩 호출하면 6번째 요청에서 반복 안내가 빠져. 반복 앞에 관계없는 조회가 여러 개 있어도 2~4개 주기가 완료되는 즉시 알려야 해. 일반 탐색 안내와 반복 안내는 각각 최대 한 번이고, 기존 테스트와 도우미는 건드리지 말고 테스트를 끝에 추가해."""
    with (root/"workload.py").open("a") as out:
        launch = (HERE/"repo_task.py").read_text().split("def task(")[0].replace("tui.test.ts","chat.test.ts")
        out.write("\nREPO = "+repr(source)+"\n"+launch)
        out.write(f"""
def task(name):
    assert name == "self"
    return {{**REPO, "test_chat.py": LAUNCH}}, ("chat.ts","chat.test.ts"), {instruction!r} + VERIFY + STATUS, 1
""")
    with TemporaryDirectory(dir=root) as tmp:
        ref = Path(tmp)
        for n in ("chat.ts","chat.test.ts"):
            (ref/n).write_text(show(REV,n))
        subprocess.run(["git","apply","-p2","-"],cwd=ref,check=True,text=True,
                       input=show(REV,"regression-1214/locations/cycle.patch"))
        positive = {n:(ref/n).read_text() for n in ("chat.ts","chat.test.ts")}
    if repair:
        extra = (HERE/"../../next/regression-1214/self/prefix-cases.txt").read_text()
        positive["chat.test.ts"] = source["chat.test.ts"] + extra
    grade = (HERE/"repo_grade.py").read_text().replace("tui.","chat.")
    (root/"workload_grade.py").write_text("REFERENCE = "+repr(positive["chat.test.ts"])+"\n"+grade)
    replace(root/"run.py","        (project / name).write_text(content)","        (project / name).parent.mkdir(exist_ok=True)\n        (project / name).write_text(content)")
    replace(root/"run.py","local Python project","local TypeScript project with a Python test launcher")
    replace(root/"cli-worker.py","<= 65536","<= 262144")
    replace(root/"cli-worker.py","answer if suite and not minimum else", "answer if suite else")
    bridge = root/"live-cli.ts"
    replace(bridge,"{ verified, intervention,", "{ candidate:files, answer, verified, intervention,")
    for name in ("live-cli.ts","isolated-check.ts"):
        replace(root/name,'"--network", "none",','"--network", "none", "-v", process.execPath + ":/usr/local/bin/bun:ro",')
    for expected, files in [(False,{n:source[n] for n in positive}),(True,positive)]:
        payload = dict(name="self", files=files, answer="")
        code = """import {check} from './isolated-check.ts'
console.log(JSON.stringify(check(await Bun.stdin.json(), 'workload')))"""
        result = json.loads(subprocess.check_output(["bun","-e",code],cwd=root,text=True,input=json.dumps(payload)))
        print("preflight",expected,result,flush=True)
        if not result["baseline"] or result["hidden"] != expected or result["passed"] != expected:
            raise ValueError(result)


if __name__ == "__main__":
    os.environ["CROAK_EVAL_IMAGE"] = "node:22-bookworm"
    run(Path(sys.argv[1]),Path(sys.argv[2]),["next"],True,configure,["self"])
