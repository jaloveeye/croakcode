"""Validate the three symptom checks against one-fix-only implementations."""
from pathlib import Path
import json
import subprocess
from tempfile import TemporaryDirectory

from requirements import HERE, OLD, FIX, configure, suite
from repository import show


def variants():
    old, fixed = (show(rev, "tui.ts") for rev in (OLD,FIX))
    # Boundaries between the three independent groups of hunks in 616ac18.
    def split(text):
        a = text.index("function renderLine(")
        b = text.index("function highlightColumns(")
        return text[:a],text[a:b],text[b:]
    for i,name in enumerate(("toast","rule","select")):
        parts = list(split(old))
        parts[i] = split(fixed)[i]
        yield name,"".join(parts)


if __name__=="__main__":
    with TemporaryDirectory(dir=HERE.parent) as tmp:
        root=Path(tmp)
        configure(root)
        code="""import {check} from './isolated-check.ts'
console.log(JSON.stringify(check(await Bun.stdin.json(),"workload")))"""
        for name,implementation in variants():
            payload = dict(name="repository",files={"tui.ts":implementation,"tui.test.ts":suite(OLD)},answer="")
            grade = json.loads(subprocess.check_output(["bun","-e",code],cwd=root,text=True,input=json.dumps(payload)))
            print(name,grade,flush=True)
            if (not grade["tests"] or grade["hidden"] or grade["passed"] or
                    grade["symptoms"] != {k:k==name for k in ("rule","select","toast")}):
                raise ValueError(name)
