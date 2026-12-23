"""Export stop evidence only, omitting generated text, tool arguments, and user content."""
import csv
import json
import re
import sys
from pathlib import Path


def evidence(path, build):
    d = json.loads(path.read_text())
    report = d["report"]
    profiles = d["profiles"]
    if not (len(d["timings"]) == len(d["finishes"]) == len(profiles) == d["requests"]):
        raise ValueError(f"Incomplete stream at {path}")
    main = [i for i,p in enumerate(profiles) if p["tools"]]
    last = main[-1]
    answer = report.get("private_answer")
    marker = re.compile(r"<｜DSML｜\s*calls>\s*<｜DSML｜\s*invoke\s+name=")
    return dict(build=build, trial=path.stem, model=d["selected"], task=profiles[0]["task"],
                requests=d["requests"], main_last=last+1, main_finish=d["finishes"][last],
                main_output=d["timings"][last]["output"], final_finish=d["finishes"][-1],
                length_count=d["finishes"].count("length"),
                retry_hint=sum("도구 호출 안내" in t["hints"] for t in d["timings"]),
                dsml_in_answer=bool(marker.search(answer)) if answer is not None else None,
                status=report["claim"], outcome=report["outcome"], changed=len(report["changed"]),
                passed=int(d["passed"]), limit=int(d["limitReached"]))


if __name__ == "__main__":
    prior, before, after = map(Path, sys.argv[1:])
    rows = [evidence(p, "prior") for p in sorted(prior.glob("*-next-*.json"))]
    for label, folder in [("before", before), ("after", after)]:
        rows.extend(evidence(folder / f"{i}.json", label) for i in (1,2,3))
    writer = csv.DictWriter(sys.stdout, fieldnames=rows[0], lineterminator="\n")
    writer.writeheader()
    writer.writerows(rows)
