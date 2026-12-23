"""Summarize observed calls from the eight caps runs. Last response is not replayed."""
import csv
import hashlib
import json
from pathlib import Path
import sys

from cap_summary import row

# request-profile.ts hashes JSON.stringify(fn.arguments), including original spaces.
COMMAND = json.dumps(dict(command="python3", args=["-m", "unittest", "-q"]))
KEY = hashlib.sha256(json.dumps(COMMAND).encode()).hexdigest()[:16]


def phases(path):
    base = row(path)
    data = json.loads(path.read_text())
    # The call seen in profile[i] came from request i (one-based).
    calls = [(i, a) for i, p in enumerate(data["profiles"]) for a in p["actions"]]
    first = base["first_edit"]
    before = [(i,a) for i,a in calls if first is None or i < first]
    reads = [a["key"] for _,a in before if a["tool"] == "read"]
    search = {"grep", "repo_overview", "glob"}
    explore = {i for i,a in before if a["tool"] in search | {"read"}}
    tests = [i for i,a in calls if a["tool"] == "shell" and a["key"] == KEY]
    results = data["report"]["test_runs"]
    if base["client"] == "next" and len(tests) != len(results):
        raise ValueError("Cannot align Next checks in " + path.name)
    return dict(trial=base["trial"], client=base["client"], first_edit=first,
                remaining=base["requests"]-first if first else None,
                explore_requests=len(explore), reads=len(reads),
                repeated_read_args=len(reads)-len(set(reads)),
                searches=sum(a["tool"] in search for _,a in before),
                shell_or_bash=sum(a["tool"] in {"shell","bash"} for _,a in before),
                checks=len(results), next_checks=" ".join(
                    f"{i}={'pass' if n else 'unconfirmed'}" for i,n in zip(tests,results)),
                unprofiled_calls=data["report"]["tools"]-len(calls))


if __name__ == "__main__":
    rows = [phases(p) for p in sorted(Path(sys.argv[1]).glob("[1-8]-*.json"))]
    if [r["trial"] for r in rows] != list(range(1,9)):
        raise ValueError("Expected eight caps runs")
    writer = csv.DictWriter(sys.stdout, fieldnames=rows[0], lineterminator="\n")
    writer.writeheader()
    writer.writerows(rows)
