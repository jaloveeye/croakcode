"""Summarize observed tool results in follow-up requests, never raw code."""
import csv
import json
from pathlib import Path
import sys


def summarize(data, trial):
    records = []
    seen = {}
    reads = overlap = lines = unknown = 0
    edit = None
    targets = {1212: None, 3886: None, 3989: None}
    for request, p in enumerate(data["profiles"], 1):
        batch = p["observed"]
        if len(batch) != len(p["actions"]):
            raise ValueError("Unmatched actions")
        if not batch:
            continue
        # A single response may propose reads and edits together. Exclude that batch.
        if edit is None and any(a["kind"] in ("edit", "write", "apply_patch") for a in batch):
            edit = request - 1
        for a in batch:
            kind = a["kind"]
            if kind == "other":
                continue
            item = dict(trial=trial, request=request-1, before_edit=int(edit is None), kind=kind,
                        file=a.get("file"), status=a.get("status"), start=a.get("start"), end=a.get("end"),
                        overlap=None, hits=a.get("hits"), tui_hits=" ".join(map(str,a.get("tui", []))))
            records.append(item)
            if kind != "read" or edit is not None:
                continue
            reads += 1
            if not item["file"] or not item["start"]:
                unknown += 1
                continue
            segment = set(range(item["start"], item["end"]+1))
            previous = seen.setdefault(item["file"], set())
            item["overlap"] = len(segment & previous)
            overlap += item["overlap"]
            lines += len(segment)
            previous.update(segment)
            if item["file"] == "tui.ts":
                for line in targets:
                    if line in segment and targets[line] is None:
                        targets[line] = request-1
    r = data["report"]
    judge = data["judge"] or {}
    totals = dict(trial=trial, rg=int(trial in (2,3)), model=data["selected"], passed=int(data["passed"]),
                  requests=data["requests"], limit=int(data["limitReached"]), timeout=int(r["timeout"]),
                  first_edit_proposal=edit, first_change_s=(r["first_change"] or {}).get("seconds"),
                  reads=reads, unknown=unknown, lines=lines, overlap=overlap, unique=lines-overlap,
                  tui_unique=len(seen.get("tui.ts", ())), toast=targets[1212], rule=targets[3886], selection=targets[3989],
                  hidden=judge.get("hidden"), detects_original=judge.get("catches"), scope=r["scope"],
                  input=data["usage"]["input"] if data["usage"]["reported"] == data["requests"] else None)
    return totals, records


def export(source, output):
    runs = []
    steps = []
    for index in range(1,5):
        data = json.loads((source/f"{index}.json").read_text())
        row, records = summarize(data,index)
        runs.append(row)
        steps.extend(records)
    if len({r["model"] for r in runs}) != 1:
        raise ValueError("Model alias changed")
    output.mkdir(parents=True,exist_ok=True)
    for name, rows in [("runs",runs),("steps",steps)]:
        with (output/(name+".csv")).open("w") as stream:
            w = csv.DictWriter(stream, fieldnames=rows[0], lineterminator="\n")
            w.writeheader()
            w.writerows(rows)
    (output/"manifest.json").write_bytes((source/"manifest.json").read_bytes())


if __name__ == "__main__":
    export(Path(sys.argv[1]), Path(sys.argv[2]))
