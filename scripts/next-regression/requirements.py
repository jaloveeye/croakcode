"""Measure per-symptom outcomes independently of Next's own todo state."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory

from after_edit import HERE, image, replace, sha
from repository import OLD, FIX, prepare, suite, check

ORDER = ("base","track","track","base")
GUIDE = ("[croakcode 요구사항 추적 안내] 첫 작업으로 todowrite에 사용자가 요구한 각 동작과 테스트 요구를 "
         "별도 항목으로 기록한다. 작업을 진행하면서 항목별 상태를 갱신하고, 완료 보고 전에 남은 요구와 "
         "검증 근거를 대조한다. 검사 통과만으로 모든 항목을 완료 처리하지 않는다.")


def cases():
    fixed = suite(FIX)
    start = fixed.index('  test.each([false, true])("답변 표 헤더')
    middle = fixed.index('  test("표 구분선 아래 한글')
    end = fixed.index('  test("마크다운 표는 셀 구분선')
    drag = fixed[middle:end]
    select = drag[:drag.index('    drag(0, 6, "m")')] + "  })\n"
    toast = drag[:drag.index('    expect(open.raw())')] + drag[drag.index('    drag(0, 6, "m")'):]
    toast = toast.replace('drag(0, 4, "M")','drag(0, 3, "M")')
    assert fixed[:start]+fixed[end:] == suite(OLD)
    return {k:fixed[:start]+block+fixed[end:] for k,block in
            dict(rule=fixed[start:middle],select=select,toast=toast).items()}


def configure(root):
    prepare(root)
    grade = root/"workload_grade.py"
    with grade.open("a") as stream:
        stream.write("\nCASES = "+repr(cases())+"\n")
    replace(grade,'    current.write_text(REFERENCE)','''    symptoms = {}
    for key, code in CASES.items():
        current.write_text(code)
        symptoms[key] = run()[0]
    current.write_text(REFERENCE)''')
    replace(grade,'return dict(tests=tests, hidden=', 'return dict(symptoms=symptoms, tests=tests, hidden=')
    bridge = root/"live-cli.ts"
    replace(bridge, 'const allowed = ["repo_overview",', 'const allowed = ["todowrite", "repo_overview",')
    replace(bridge, '"--pids-limit", "160"', '"-v", process.env.EVAL_RG + ":/usr/local/bin/rg:ro", "--pids-limit", "160"')
    replace(bridge,"requestLimit > 32","requestLimit > 48")
    replace(bridge,"Expected request limit 1..32","Expected request limit 1..48")
    replace(bridge,"maxTokens === 1536 ? 60000 : 120000","120000")
    replace(bridge,"let applied = 0",'''let applied = 0
const todos: unknown[] = []''')
    replace(bridge,"const last = body.messages?.at(-1)",'''if (!permit && body.tools?.length) {
      const previous = body.messages.findLast((m:any)=>m.role==="assistant")
      for (const call of previous?.tool_calls ?? []) {
        if (call.function.name !== "todowrite") continue
        const result = body.messages.findLast((m:any)=>m.role==="tool" && m.tool_call_id===call.id)
        const match = /^할 일 (\\d+)개를 저장했다. 완료 (\\d+)개, 진행 중 (\\d+)개/.exec(result?.content ?? "")
        todos.push({request:requests, counts:match ? match.slice(1).map(Number) : null})
      }
      if (!requests && process.env.EVAL_TRACK) {
        body.messages.push({role:"user",content:process.env.EVAL_TRACK})
        applied++
      }
    }
    const last = body.messages?.at(-1)''')
    replace(bridge,'{ verified, intervention,','{ verified, todos, tracking:applied, intervention,')
    return bridge


REVIEW_ORDER = ("track","review","review","track")
REVIEW = "현재까지의 작업 근거와 남은 요구사항을 대조해 todowrite 상태를 갱신하고 다음 미완료 항목을 진행한다."


def run(binary, folder, review=False):
    order = REVIEW_ORDER if review else ORDER
    rg = Path(shutil.which("rg")).resolve()
    base = image("node:22-bookworm")
    folder.mkdir(mode=0o700)
    with TemporaryDirectory(dir=HERE.parent) as tmp:
        root = Path(tmp)
        bridge = configure(root)
        if review:
            replace(bridge, "let applied = 0", "let applied = 0\nconst reviews: number[] = []")
            replace(bridge, "if (!requests && process.env.EVAL_TRACK)", """if (process.env.EVAL_REVIEW && [8,16,24].includes(requests)) {
        body.messages.push({role:"user",content:process.env.EVAL_REVIEW})
        reviews.push(requests)
      }
      if (!requests && process.env.EVAL_TRACK)""")
            replace(bridge, "tracking:applied,", "tracking:applied, reviews,")
        preflight = {}
        for rev in (OLD,FIX):
            result = check(root,rev,rev)
            print(rev,result,flush=True)
            if not result["baseline"] or not result["tests"] or result["passed"] != (rev==FIX) or any(
                    v != (rev==FIX) for v in result["symptoms"].values()):
                raise ValueError(rev)
            preflight[rev]=result
        meta=dict(binary=sha(binary),image=base,rg=sha(rg),order=order,guide=GUIDE,preflight=preflight,
                  evaluator={p.name:sha(p) for p in root.iterdir()})
        if review:
            meta.update(review=REVIEW, checkpoints=[8,16,24])
        (folder/"manifest.json").write_text(json.dumps(meta,indent=2,ensure_ascii=False)+"\n")
        env = {k:v for k,v in os.environ.items() if not k.startswith(("CROAKCODE_", "CROAK_EVAL_", "EVAL_"))}
        env.update(CROAK_EVAL_OPENCODE_ORIGIN=os.environ["CROAK_EVAL_OPENCODE_ORIGIN"], EVAL_RG=str(rg),
                   CROAK_EVAL_IMAGE=base, CROAK_EVAL_WORKLOAD="repository", CROAK_EVAL_PROFILE="1",
                   CROAK_EVAL_FIXED_PATH="A", CROAK_EVAL_THINKING="off", CROAKCODE_TURN_BUDGET_MS="0",
                   CROAK_EVAL_REQUEST_LIMIT="48", CROAKCODE_MAX_TOOL_ROUNDS="32")
        for i, condition in enumerate(order,1):
            options=env.copy()
            if condition=="review":
                options["EVAL_REVIEW"]=REVIEW
            if condition!="base":
                options["EVAL_TRACK"]=GUIDE
            trial=subprocess.run(["bun",str(bridge),"next",str(binary.resolve())],env=options,
                                 text=True,stdout=subprocess.PIPE)
            data=json.loads(trial.stdout)
            (folder/f"{i}-{condition}.json").write_text(trial.stdout)
            print(i,condition,data["passed"],data["requests"],data["todos"],data["judge"],flush=True)
            if ("todowrite" in data["denied"] or trial.returncode!=int(not data["passed"]) or data["report"]["sandbox_error"] or
                    data["tracking"]!=int(condition!="base") or not data["requests"]):
                raise ValueError(i)


if __name__=="__main__":
    run(*map(Path,sys.argv[1:3]),review=sys.argv[3:]==["--review"])
