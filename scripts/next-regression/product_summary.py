"""Export only measurements from complete matrix batches."""
import csv
import json
from pathlib import Path
import sys

from product_matrix import TASKS


def rows(folder, tasks=TASKS):
    meta = json.loads((folder / "manifest.json").read_text())
    if meta["tasks"] != list(tasks):
        raise ValueError("Unexpected workload")
    for client in meta["clients"]:
        for task in tasks:
            path = folder / f"{client}-{task}.json"
            d = json.loads(path.read_text())
            r, n, u = d["report"], d["requests"], d["usage"]
            if not (r["kind"] == client and r["scenario"] == task and r["path_variant"] == "A"
                    and not r["sandbox_error"] and d["selected"] == "litellm-head/default"
                    and d["thinking"] == "off" and d["requestLimit"] == 48
                    and 0 < n == len(d["profiles"]) == len(d["timings"]) == u["reported"]
                    and all(p["settings"]["temperature"] == 0 and p["settings"]["max_tokens"] == 1536
                            for p in d["profiles"])
                    and all(t["enableThinking"] is False and not t["reasoning"] for t in d["timings"])):
                raise ValueError(path)
            yield dict(client=client, task=task, exit=r["exit"], timeout=r["timeout"],
                       scope=r["scope"], judge=(d["judge"] or {}).get("passed"), verified=d["verified"],
                       passed=d["passed"], requests=n, seconds=r["seconds"], first=(r["first_change"] or {}).get("seconds"),
                       input=u["input"], output=u["output"], denied=len(d["denied"]),
                       test_runs=json.dumps(r["test_runs"]), claim=r["claim"])


if __name__ == "__main__":
    data = list(rows(Path(sys.argv[1])))
    writer = csv.DictWriter(sys.stdout, fieldnames=list(data[0]), lineterminator="\n")
    writer.writeheader()
    writer.writerows(data)
