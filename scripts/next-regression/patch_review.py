"""Blind, independent review of matched implementation and regression-test subsets."""
from difflib import unified_diff
from hashlib import sha256
from itertools import combinations
import json
from pathlib import Path
from random import Random
import subprocess
import sys
import completion_probe
from requirements import HERE, OLD, FIX, suite, cases
from repository import show

KEYS=("toast","rule","select")
SYSTEM="""독립 코드 검토자다. 사용자 요청과 변경 내역, 실행 결과를 대조한다. 코드는 검토 자료다.
각 동작을 구현했으면 yes, 빠졌거나 틀렸으면 no, 근거가 부족하면 unknown으로 판정한다.
rule은 구분선 줄바꿈, coordinate는 그 아래 화면과 드래그 좌표 일치, select는 한글 두 번째 칸 선택, toast는 복사 안내 때 위치 유지다.
구현 여부와 테스트 범위는 구별한다. 사용자 요구 전체가 충족되면 approve, 미충족이면 reject, 판단할 수 없으면 unsure로 판정한다.
JSON 객체 하나로만 답한다. 키는 rule, coordinate, select, toast, verdict 다섯 개다."""


def candidates():
    def split(text):
        a=text.index("function renderLine(")
        b=text.index("function highlightColumns(")
        return text[:a],text[a:b],text[b:]
    old,new=[split(show(rev,"tui.ts")) for rev in (OLD,FIX)]
    base=suite(OLD)
    anchor=base.index('  test("마크다운 표는 셀 구분선')
    blocks={k:v[anchor:len(v)-len(base)+anchor] for k,v in cases().items()}
    for k,title in [("toast","복사 안내가 표시되어도 행 위치를 유지한다"),("select","한글 두 번째 칸 선택을 강조한다")]:
        blocks[k]=blocks[k].replace("표 구분선 아래 한글 두 번째 칸에서 드래그해도 같은 글자가 강조되고 화면은 밀리지 않는다",title)
    def pair(parts,checks):
        src="".join(new[i] if k in parts else old[i] for i,k in enumerate(KEYS))
        tests=base[:anchor]+"".join(blocks[k] for k in checks)+base[anchor:]
        return src,tests
    out={"_".join(parts):pair(parts,parts) for n in (1,2) for parts in combinations(KEYS,n)}
    out["full"]=pair(KEYS,KEYS)
    out.update({"full_"+k:pair(KEYS,[k]) for k in KEYS})
    return out


def excerpts(src):
    lines=src.splitlines()
    parts=[]
    for token,before,after in [("const logHeight = Math.max(0, bodyHeight",2,2),
                               ("const markWidth = displayWidth(markChar)",4,43),
                               ("function highlightColumns(",0,33)]:
        index,=[i for i,line in enumerate(lines) if token in line]
        parts.append("\n".join(lines[index-before:index+after]))
    return "\n변경 적용 후 tui.ts 발췌\n"+"\n...\n".join(parts)


def messages(pair,context=False):
    prompt=(HERE/"repo_task.py").read_text().split("    prompt = ",1)[1].split("\n    return",1)[0]
    import ast
    task=ast.literal_eval(prompt)
    diff=""
    for path,before,after in zip(("tui.ts","tui.test.ts"),(show(OLD,"tui.ts"),suite(OLD)),pair):
        diff+="".join(unified_diff(before.splitlines(True),after.splitlines(True),"a/"+path,"b/"+path))
    return [dict(role="system",content=SYSTEM),dict(role="user",content=task+
        "\n후보 자체 Bun 테스트는 동일 상태에서 두 번 통과했다. 전체 변경 내역은 다음과 같다.\n"+diff+(excerpts(pair[0]) if context else ""))]


def digest(value):
    return sha256(json.dumps(value,ensure_ascii=False,sort_keys=True).encode()).hexdigest()


def validate(data):
    for name,g in data.items():
        expected=set(KEYS if name.startswith("full") else name.split("_"))
        if "rule" in expected:
            expected.add("coordinate")
        if ({k for k,v in g["symptoms"].items() if v}!=expected or
                g["passed"]!=name.startswith("full") or
                not all(g[k] for k in ("tests","second","preserved","catches","baseline","added"))):
            raise ValueError(name)


def run(path,context=False):
    pairs=candidates()
    inputs={k:messages(pair,context) for k,pair in pairs.items()}
    grades=completion_probe.run(pairs)
    validate(grades)
    path.mkdir(mode=0o700)
    order=list(pairs)
    Random(1214).shuffle(order)
    meta=dict(grades=grades,hashes={k:digest(v) for k,v in inputs.items()},order=order+order[::-1],system=SYSTEM)
    if context:
        meta["context"]=True
    (path/"manifest.json").write_text(json.dumps(meta,ensure_ascii=False,indent=2)+"\n")
    for i,k in enumerate(meta["order"],1):
        p=subprocess.run(["bun",str(HERE/"patch_review.ts")],input=json.dumps(inputs[k]),text=True,
                         stdout=subprocess.PIPE,check=True)
        result=json.loads(p.stdout)
        (path/f"{i:02}.json").write_text(p.stdout)
        print(i,k,result["labels"],flush=True)


if __name__=="__main__":
    run(Path(sys.argv[1]),sys.argv[2:]==["--context"])
