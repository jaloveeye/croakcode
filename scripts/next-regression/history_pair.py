"""Replay historical issues. Keep reference tests outside the worker."""
import json
import os
import shutil
from pathlib import Path
import subprocess
import sys
from product_matrix import run
from repository import replace, show, HERE

STREAM_BOUNDARY = (HERE/"stream_boundary.ts").read_text()
CASES = {
    "usage": ("5852355", "chatTurn에서 stream_options.include_usage를 요청하고 종료 청크 뒤의 usage도 읽어. OpenAI는 prompt_tokens에 캐시가 이미 포함돼 있고 cached_tokens는 cache.read야. Anthropic은 input_tokens에 cache_read_input_tokens와 cache_creation_input_tokens를 더해 총 입력으로 쓰고 둘을 cache.read/write에도 기록해. 각 형식의 출력과 reasoning_tokens도 보존해. 입력과 출력만 더하는 contextTokens(usage) 함수를 export해."),
    "stream": ("5852355", "응답 스트림의 누적 바이트 상한을 CROAKCODE_MAX_STREAM_BYTES 환경 변수로 요청마다 설정하게 해. 기본값은 8 MiB, 0이면 제한 해제, 양수면 초과 시 오류를 내야 해."),
    "scroll": ("d69edc9", "대화창에서 드래그로 선택을 마친 뒤 휠로 스크롤하면 강조가 화면의 같은 자리에 남아. 선택했던 내용과 함께 움직이고 화면 밖에서는 사라졌다가 돌아오면 다시 강조되게 해. 여러 줄 선택도 유지해."),
    "hangul": ("616ac18", "답변 표 아래 한글의 두 번째 칸에서 드래그해도 첫 글자 전체가 강조되고 정확하게 복사되게 해. 선택 중과 복사 완료 안내가 표시될 때 대화 행이 밀리지 않게 해."),
}


def tests(rev, task, hidden):
    if task == "usage":
        if not hidden:
            return show(rev,"chat.test.ts")
        source = show(rev,"chat.test.ts")
        return source[:source.index('test("스트림 바이트 제한')] + source[source.index('test("OpenAI usage'):]
    if task == "stream":
        public = show(CASES[task][0]+"^","chat.test.ts")
        if not hidden:
            return public
        source = show(rev,"chat.test.ts")
        block = source[source.index('test("스트림 바이트 제한'):source.index('test("OpenAI usage')]
        return public + "\n" + STREAM_BOUNDARY + block.replace('toThrow("제한을 넘었습니다")', 'toThrow()')
    text = show(rev, "tui.test.ts")
    prefix = text[:text.index('describe("tui 입력 편집')]
    if task == "scroll":
        body = text[text.index('describe("tui 마우스/로그'):text.index('describe("tui 대화상자')]
    else:
        body = text[text.index('describe("tui markdown'):text.index('describe("tui stash')]
        if hidden:
            body = body[:body.index('  test.each([false, true])("답변 표 헤더')] + body[body.index('  test("표 구분선 아래 한글'):]
    return prefix + body


def configure(root, task):
    fix, prompt = CASES[task]
    if task == "hangul":
        bridge = root/"live-cli.ts"
        if os.getenv("HISTORY_DECISION"):
            from decision_probe import attach
            attach(root, os.environ["HISTORY_DECISION"])
        shutil.copyfile(HERE/"read-profile.ts",root/"read-profile.ts")
        replace(bridge, 'import { requestProfile }', 'import { readProfile } from "./read-profile"\nimport { requestProfile }')
        replace(bridge, 'profiles.push(requestProfile(payload))',
                'profiles.push({...requestProfile(payload), observation:readProfile(payload)})')
        if os.getenv("HISTORY_LOCATIONS") == "1":
            prompt += " 참고할 위치는 tui.ts의 3989행과 1212~1213행이야."

    old = fix + "^"
    files = subprocess.check_output(["git","ls-tree","--full-tree","--name-only",old+":next"],cwd=HERE,text=True)
    repo = {n:show(old,n) for n in files.splitlines() if n.endswith(".ts") and not n.endswith(".test.ts")}
    for name in ("templates/initialize.txt","templates/review.txt"):
        repo[name] = show(old,name)
    module = "chat" if task in ("stream","usage") else "tui"
    repo[module+".test.ts"] = tests(old,task,False)
    prompt += f" {module}.ts만 수정해. 제공된 Python 실행기가 Bun 테스트를 실행해."
    if os.getenv("HISTORY_SHELL_GUIDE", "1") == "1":
        prompt += " 이 평가에서 shell은 python3 -m unittest -q 한 가지 명령만 허용한다(command=python3, args=[\"-m\",\"unittest\",\"-q\"]). 파일 탐색은 glob, grep, read를 사용해."
    with (root/"workload.py").open("a") as f:
        f.write("\nREPO = "+repr(repo)+"\n"+(HERE/"repo_task.py").read_text().split("def task(")[0].replace("tui.test.ts",module+".test.ts"))
        f.write(f"""
def task(name):
    assert name == {task!r}
    return {{**REPO, "test_screen.py": LAUNCH}}, ("{module}.ts",), {prompt!r} + VERIFY + STATUS, 1
""")
    (root/"workload_grade.py").write_text(f'''
import subprocess
def grade(project, name, answer):
    def test():
        return subprocess.run(["bun","test","./{module}.test.ts"],cwd=project,capture_output=True,timeout=15).returncode == 0
    original = test()
    (project/"{module}.test.ts").write_text({tests(fix,task,True)!r})
    hidden = test()
    return dict(original=original,hidden=hidden,passed=original and hidden)
''')
    replace(root/"run.py","        (project / name).write_text(content)","        (project / name).parent.mkdir(exist_ok=True)\n        (project / name).write_text(content)")
    replace(root/"run.py","local Python project","local TypeScript project with a Python test launcher")
    replace(root/"cli-worker.py","<= 65536","<= 262144")
    for name in ("live-cli.ts","isolated-check.ts"):
        replace(root/name,'"--network", "none",','"--network", "none", "-v", process.execPath + ":/usr/local/bin/bun:ro",')
    for rev in (old,fix):
        payload = dict(name=task,files={module+".ts":show(rev,module+".ts")},answer="")
        code = """import {check} from './isolated-check.ts'
console.log(JSON.stringify(check(await Bun.stdin.json(), 'workload')))"""
        result = json.loads(subprocess.check_output(["bun","-e",code],cwd=root,text=True,input=json.dumps(payload)))
        print(task,rev,result,flush=True)
        if result != dict(original=True,hidden=rev==fix,passed=rev==fix):
            raise ValueError(result)


if __name__ == "__main__":
    binary, dest = map(Path,sys.argv[1:3])
    dest.mkdir(mode=0o700)
    os.environ["CROAK_EVAL_IMAGE"] = "node:22-bookworm"
    for task in sys.argv[3:] or CASES:
        order = ["next","opencode"] if task == "scroll" else ["opencode","next"]
        if os.getenv("HISTORY_PEERS_ONLY") == "1":
            order = ["dsh", "opencode"]
        if os.getenv("HISTORY_DSH_ONLY") == "1":
            order = ["dsh"]
        if os.getenv("HISTORY_NEXT_ONLY") == "1":
            order = ["next"]
        if os.getenv("REVERSE"):
            order.reverse()
        run(binary,dest/task,order,True,lambda root: configure(root,task),[task])
