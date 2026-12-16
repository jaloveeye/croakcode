"""Export pairs only. Keep tool calls hashed and answer text private."""
import csv
import json
from pathlib import Path
import sys

from history_pair import CASES
from product_summary import rows


def export(dest, batches):
    dest.mkdir(exist_ok=True)
    scores = []
    traces = {}
    counts = dict.fromkeys(CASES, 0)
    for batch in batches:
        for task in CASES:
            folder = batch/task
            if not folder.exists():
                continue
            meta = json.loads((folder/"manifest.json").read_text())
            if not meta["product"] or sorted(meta["clients"]) != ["next", "opencode"]:
                raise ValueError(folder)
            counts[task] += 1
            pair = f"{task}-{counts[task]}"
            (dest/f"{pair}.json").write_text(json.dumps(meta,indent=2)+"\n")
            for row in rows(folder,[task]):
                client = row["client"]
                d = json.loads((folder/f"{client}-{task}.json").read_text())
                judge = d["judge"] or {}
                scores.append(dict(pair=pair, **row, original=judge.get("original"), hidden=judge.get("hidden"),
                                   limit=d["limitReached"], errors=d["report"]["tool_errors"]))
                traces[pair+"-"+client] = [
                    dict(request=j, previous=[(a["tool"],a.get("key")) for a in p["actions"]],
                         results=[(r["bytes"],r["key"]) for r in p["results"]])
                    for j,p in enumerate(d["profiles"],1)]
    (dest/"steps.json").write_text(json.dumps(traces,ensure_ascii=False)+"\n")
    with (dest/"scores.csv").open("w") as out:
        writer = csv.DictWriter(out, fieldnames=list(scores[0]), lineterminator="\n")
        writer.writeheader()
        writer.writerows(scores)


if __name__ == "__main__":
    export(Path(sys.argv[1]),list(map(Path,sys.argv[2:])))
