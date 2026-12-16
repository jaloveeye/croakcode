"""Use only observed action batches. Never infer a final test from a pre-edit run."""
import json
from pathlib import Path
import sys
from location_report import report


def longest_cycle(trace):
    """Longest contiguous repeats of identical single reads/searches and responses."""
    keys = []
    for t in trace:
        actions = t["previous"]
        if (len(actions) == len(t["arguments"]) == len(t["results"]) == 1
                and actions[0]["kind"] in ("read","grep","glob") and t["arguments"][0]):
            keys.append((actions[0]["kind"], t["arguments"][0], t["results"][0]))
        else:
            keys.append(None)
    best = None
    for start in range(len(keys)):
        for period in range(1, (len(keys)-start)//2+1):
            block = keys[start:start+period]
            if None in block:
                break
            end = start+period
            while keys[end:end+period] == block:
                end += period
            if end-start >= 2*period and (not best or end-start > best["length"]):
                best = dict(start=trace[start]["request"], end=trace[end-1]["request"],
                            period=period, length=end-start, repeats=(end-start)//period)
    return best


def summarize(run):
    edits, checks, unknown = [], [], 0
    for item in run["trace"]:
        for step in item["previous"]:
            if step["kind"] in ("edit", "write", "apply_patch"):
                edits.append(item["request"])
            if step.get("category") == "test":
                checks.append(item["request"])
            if step["kind"] == "read" and (not step["start"] or step["file"] == "other"):
                unknown += 1
    return dict(cycle=longest_cycle(run["trace"]), edit_results=edits, test_results=checks, unclassified_reads=unknown,
                test_after_last_edit=bool(checks and checks[-1] > edits[-1]) if edits else None)


if __name__ == "__main__":
    runs = [report(Path(folder), client) for client, folder in
            zip(["next", "opencode", "dsh"], sys.argv[1:], strict=True)]
    if len({r["workload"] for r in runs}) != 1:
        raise ValueError("Workload mismatch")
    initial = report(Path(sys.argv[2]), "dsh")
    if initial["workload"] != runs[-1]["workload"] or initial["binary"] != runs[-1]["binary"]:
        raise ValueError("DSH trial mismatch")
    # The first collector only recognized filePath, not DSH file_path.
    first = dict(score=initial["score"], binary=initial["binary"], workload=initial["workload"],
                 edit_request=initial["edit_request"], limit=initial["limit"],
                 trace=initial["trace"], first_visible=None, **summarize(initial))
    print(json.dumps(dict(runs=[dict(**r, **summarize(r)) for r in runs], dsh_initial=first),
                     ensure_ascii=False, indent=2))
