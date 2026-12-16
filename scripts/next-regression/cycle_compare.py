"""Compare redacted calls and results up to the first difference in two runs."""
import json
import sys
from pathlib import Path
from location_report import report


def compare(left, right):
    a, b = report(left), report(right)
    if a["workload"] != b["workload"]:
        raise ValueError("Different workloads")
    def events(t):
        return t["arguments"], t["results"], t["previous"]
    first = next((x["request"] for x,y in zip(a["trace"],b["trace"])
                  if events(x) != events(y)), None)
    return dict(first_different_observation=first, hints=[
        [(t["request"],t["hints"]) for t in r["trace"] if t["hints"]] for r in (a,b)
    ], candidate=b)


if __name__ == "__main__":
    print(json.dumps(compare(*map(Path,sys.argv[1:])),indent=2,ensure_ascii=False))
