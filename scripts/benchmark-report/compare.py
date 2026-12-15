"""Report matched outcomes. Optionally compare a new Next build to an earlier archive."""
import argparse
import csv
import json
from pathlib import Path
from statistics import median


def read(folder):
    manifest = json.loads((folder / "manifest.json").read_text())
    with (folder / "scores.csv").open() as stream:
        rows = list(csv.DictReader(stream))
    indexed = {row["run"]: row for row in rows}
    expected = {f"{i:02}-{name}-{client}": (client, name)
                for name in manifest["tasks"] for client in ("next", "opencode")
                for i in range(1, manifest["repeats"] + 1)}
    if not rows or len(indexed) != len(rows) or set(indexed) != set(expected):
        raise ValueError("Missing or duplicate trials")
    if len({r["model"] for r in rows}) != 1:
        raise ValueError("Mixed models")
    for key, r in indexed.items():
        if (r["client"], r["task"]) != expected[key] or r["path"] != manifest["path"]:
            raise ValueError("Mismatched trial label")
        if r["passed"] not in ("0", "1") or (r["passed"] == "1") != (r["result"] == "pass"):
            raise ValueError("Inconsistent score")
    return manifest, indexed


def report(folder, baseline=None):
    manifest, rows = read(folder)
    if baseline:
        old, previous = read(baseline)
        for field in ("reported_model_build", "version", "tasks", "repeats", "path", "image", "scripts", "opencode"):
            if manifest.get(field) != old.get(field):
                raise ValueError("Changed control: " + field)
        if any(previous[k]["model"] != r["model"] for k, r in rows.items()):
            raise ValueError("Model alias changed")
    for task in manifest["tasks"]:
        group = [r for r in rows.values() if r["task"] == task]
        print(task, *(f"{client} {sum(int(r['passed']) for r in group if r['client'] == client)}/{manifest['repeats']}"
                      for client in ("next", "opencode")))
    for client in ("next", "opencode"):
        group = [r for r in rows.values() if r["client"] == client]
        passed = sum(int(r["passed"]) for r in group)
        total = sum(int(r["requests"]) for r in group)
        tokens = (sum(int(r["input"]) + int(r["output"]) for r in group)
                  if all(r["input"] and r["output"] for r in group) else None)
        print(client, f"{passed}/{len(group)}", "requests per success", round(total / passed, 2) if passed else None,
              "tokens per success", round(tokens / passed) if tokens is not None and passed else None,
              "median seconds", median(float(r["seconds"]) for r in group))
    if baseline:
        for key, r in rows.items():
            if r["passed"] != previous[key]["passed"]:
                print("gain" if r["passed"] == "1" else "regression", key, previous[key]["result"], "->", r["result"])


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("folder", type=Path)
    cli.add_argument("--baseline", type=Path)
    args = cli.parse_args()
    report(args.folder, args.baseline)
