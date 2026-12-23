"""Export candidate edits as an inert patch, never applying them to the checkout."""
import difflib
import json
from pathlib import Path
import sys
from product_summary import rows
from self_trial import REV, show


def export(folder, dest):
    score, = rows(folder, ["self"])
    data = json.loads((folder/"next-self.json").read_text())
    meta = json.loads((folder/"manifest.json").read_text())
    trace = [dict(request=i, previous=[a["tool"] for a in p["actions"]], hints=t["hints"])
             for i,(p,t) in enumerate(zip(data["profiles"],data["timings"]),1)]
    dest.mkdir(parents=True,exist_ok=False)
    changes = []
    for name in ("chat.ts","chat.test.ts"):
        old = show(REV,name)
        new = data["candidate"][name]
        changes.extend(difflib.unified_diff(old.splitlines(True),new.splitlines(True),
                                           "a/next/"+name,"b/next/"+name))
    if changes:
        (dest/"candidate.patch").write_text("".join("\n" if line == " \n" else line for line in changes))
    result = dict(base=REV, binary=meta["binary"], image=meta["image"], score=score,
                  judge=data["judge"], changed=data["report"]["changed"], limit=data["limitReached"],
                  tool_errors=data["report"]["tool_errors"],trace=trace)
    (dest/"result.json").write_text(json.dumps(result,indent=2,ensure_ascii=False)+"\n")
    print(score,data["judge"])


if __name__ == "__main__":
    export(*map(Path,sys.argv[1:]))
