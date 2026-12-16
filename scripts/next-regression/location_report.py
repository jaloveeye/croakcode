"""Report line exposure before the first observed edit batch, not inferred comprehension."""
import json
from collections import Counter
from pathlib import Path
import sys
from product_summary import rows


def report(folder, client="next"):
    meta = json.loads((folder/"manifest.json").read_text())
    score, = (r for r in rows(folder, ["hangul"]) if r["client"] == client)
    data = json.loads((folder/f"{client}-hangul.json").read_text())
    first = {}
    seen = Counter()
    actions = Counter()
    trace = []
    edit = None
    for request, profile in enumerate(data["profiles"], 1):
        steps = profile["observation"]["steps"]
        trace.append(dict(request=request, previous=steps, hints=data["timings"][request-1]["hints"],
                          arguments=[a.get("key") for a in profile["actions"]],
                          results=[r["key"] for r in profile["results"]]))
        if any(s["kind"] in ("edit","write","apply_patch") for s in steps):
            edit = edit or request - 1
        if edit is not None:
            continue
        for step in steps:
            kind = step["kind"]
            actions[kind] += 1
            if kind == "read" and step["file"] == "tui.ts" and step["start"]:
                lines = range(step["start"],step["end"]+1)
                seen.update(lines)
            elif kind == "grep":
                lines = step["tuiLines"]
            else:
                continue
            for n in (1212,1213,3989):
                if n in lines:
                    first.setdefault(f"{kind}-{n}", request)
    return dict(score=score, binary=meta["binary" if client == "next" else client], workload=meta["evaluator"]["workload.py"],
                limit=data["limitReached"], edit_request=edit, before=actions, first_visible=first,
                read_lines=sum(seen.values()), unique_lines=len(seen), trace=trace)


if __name__ == "__main__":
    results = [report(Path(folder)) for folder in sys.argv[1:]]
    if len({r["binary"] for r in results}) != 1:
        raise ValueError("Build mismatch")
    print(json.dumps(results,ensure_ascii=False,indent=2))
