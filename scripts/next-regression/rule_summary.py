"""Compare implementation correctness and end-to-end completion separately."""
import csv
import json
from pathlib import Path
import shutil
import sys

from phases import KEY
from rule import ORDER
from termination_summary import evidence


def score(path, limit=32):
    data = json.loads(path.read_text())
    report = data["report"]
    grade = data["judge"]
    profiles = data["profiles"]
    index, client, condition = path.stem.split("-")
    if (client, condition, "A", limit, 1536, "off") != (
            report["kind"], report["scenario"], report["path_variant"], data["requestLimit"],
            data["maxTokens"], data["thinking"]):
        raise ValueError(path.name)
    if (not grade or report["sandbox_error"] or data["requests"] != data["usage"]["reported"]
            or any(t["enableThinking"] is not False for t in data["timings"])
            or any((p["settings"]["max_tokens"], p["settings"]["temperature"]) != (1536,0)
                   for p in profiles)):
        raise ValueError("Incomplete or mismatched run: " + path.name)
    stop = evidence(path, "1214")
    main = next(p for p in profiles if p["tools"])
    calls = [(i,a) for i,p in enumerate(profiles) for a in p["actions"]]
    edits = [i for i,a in calls if a["tool"] in {"write","edit","apply_patch"}]
    checks = [i for i,a in calls if a["tool"]=="shell" and a["key"]==KEY]
    runs = report["test_runs"]
    # SHA-256 prefix of JSON.stringify([summarizeTitle system prompt]) in next/session.ts.
    title = sum(not p["tools"] and p["system"] == "7bb2758a2b6f20b4" for p in profiles)
    first = edits[0] if edits else len(profiles)
    reads = [i for i,a in calls if a["tool"] == "read"]
    main_count = sum(bool(p["tools"]) for p in profiles)
    return dict(trial=index, client=client, request_limit=limit, condition=condition, model=data["selected"], task=main["task"],
                system=main["system"], schema=main["schema"], requests=data["requests"],
                first_edit=edits[0] if edits else None, edits=len(edits), changed=stop["changed"],
                checks=" ".join("pass" if n else "unconfirmed" for n in runs),
                check_requests=" ".join(map(str,checks)) if len(checks)==len(runs) else None,
                scope=report["scope"], original=grade["tests"], width40=grade["visible"],
                hidden=grade["hidden"], repair=grade["passed"] and report["scope"],
                passed=data["passed"], limit=data["limitReached"], timeout=report["timeout"],
                lengths=stop["length_count"], outcome=stop["outcome"], seconds=report["seconds"],
                claim=report["claim"], tool_requests=main_count, title_requests=title,
                main_last=stop["main_last"], main_finish=stop["main_finish"],
                reads_before=sum(i < first for i in reads), reads_after=sum(i > first for i in reads),
                input=data["usage"]["input"], output=data["usage"]["output"])


def export(source, target):
    manifest = json.loads((source/"manifest.json").read_text())
    limit = manifest.get("request_limit", 32)
    rows = [score(p, limit) for p in sorted(source.glob("[1-4]-*.json"))]
    clients = manifest.get("clients", ["next"]*4)
    expected = ORDER if limit == 32 else ["plain"]*4
    if (limit not in (32,48) or len(clients) != 4 or
            [(r["trial"],r["client"],r["condition"]) for r in rows] != list(zip("1234",clients,expected))
            or len({r["model"] for r in rows}) != 1):
        raise ValueError("Unmatched trials")
    for client in set(clients):
        group = [r for r in rows if r["client"] == client]
        if len({(r["task"],r["system"],r["schema"]) for r in group}) != 1:
            raise ValueError("Input mismatch for " + client)
    if "clients" not in manifest:
        for r in rows:
            for k in ("client", "request_limit", "claim", "tool_requests", "title_requests",
                      "main_last", "main_finish", "reads_before", "reads_after"):
                del r[k]
    target.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source/"manifest.json",target/"manifest.json")
    with (target/"scores.csv").open("w") as stream:
        writer = csv.DictWriter(stream, fieldnames=rows[0], lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)


if __name__ == "__main__":
    export(Path(sys.argv[1]), Path(sys.argv[2]))
