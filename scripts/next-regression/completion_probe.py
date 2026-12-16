"""Run two visible checks on identical patches, then independently assess all symptoms."""
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from requirements import HERE, OLD, FIX, cases, configure, replace, suite
from requirements_check import variants, show
from coordinate_check import coordinate_case


def run(candidates=None):
    with TemporaryDirectory(dir=HERE.parent) as tmp:
        root=Path(tmp)
        configure(root)
        grade=root/"workload_grade.py"
        replace(grade,"    tests, count, _ = run()", "    tests, count, _ = run()\n    second = run()[0]")
        replace(grade,"    for key, code in CASES.items():","    for key, code in dict(CASES, coordinate="+repr(coordinate_case())+").items():")
        replace(grade,"return dict(symptoms=symptoms,", "return dict(second=second, symptoms=symptoms,")
        code = """import {check} from './isolated-check.ts'
console.log(JSON.stringify(check(await Bun.stdin.json(),"workload")))"""
        rows={}
        tests=cases()
        if candidates is None:
            candidates={name:(impl,tests[name]) for name,impl in variants()}
            candidates["full"]=(show(FIX,"tui.ts"),suite(FIX))
        for name,(impl,candidate) in candidates.items():
            payload=dict(name="repository",files={"tui.ts":impl,"tui.test.ts":candidate},answer="")
            result=json.loads(subprocess.check_output(["bun","-e",code],cwd=root,input=json.dumps(payload),text=True))
            if not all(result[k] for k in ("baseline","tests","second","added","catches","preserved")):
                raise ValueError((name,result))
            if result["passed"] != name.startswith("full") or not result["symptoms"].get(name.split("_")[0], name.startswith("full")):
                raise ValueError((name,result))
            rows[name]=result
        return rows


if __name__=="__main__":
    Path(sys.argv[1]).write_text(json.dumps(run(),indent=2)+"\n")
