"""Validate the one-shot intervention and report the independent repository grades."""
import csv
import json
from pathlib import Path
import shutil
import sys

from focus_summary import row
from termination_summary import evidence


def score(path):
    result = row(path)
    data = json.loads(path.read_text())
    report = data["report"]
    profiles = data["profiles"]
    trigger = data["triggered"]
    hints = [i for i,t in enumerate(data["timings"], 1) if "결함 재현 안내" in t["hints"]]
    expected = [trigger] if result["condition"] == "hint" and trigger else []
    if hints != expected or (trigger and not any(report["test_runs"])):
        raise ValueError(f"Check intervention timing: {path}")
    if (result["sandbox_error"] or result["requests"] != len(profiles)
            or len(data["timings"]) != len(profiles)
            or any(t["enableThinking"] is not False for t in data["timings"])
            or any((p["settings"]["max_tokens"], p["settings"]["temperature"]) != (1536,0)
                   for p in profiles)):
        raise ValueError(f"Invalid settings: {path}")
    grade = data["judge"] or {}
    first = result["first_edit"]
    stop = evidence(path, "1214")
    for key in ("length_count", "retry_hint", "main_finish", "outcome"):
        result[key] = stop[key]
    result.update(trigger=trigger, hint=hints[0] if hints else None,
                  explore_before_edit=sum(any(a["tool"] in {"read","grep","glob","repo_overview"}
                                              for a in p["actions"])
                                          for p in profiles[:first]),
                  implementation=int("tui.ts" in report["changed"]),
                  test_file=int("tui.test.ts" in report["changed"]), extras=int(report["extras"]),
                  public=grade.get("tests"), preserved=grade.get("preserved"),
                  paired=all(grade.get(k) for k in ("baseline","tests","added","preserved","catches")),
                  seconds=report["seconds"])
    return result


def export(source, target):
    records = [score(p) for p in sorted(source.glob("*-next-*.json"))]
    if ([(r["trial"],r["condition"]) for r in records] !=
            list(zip("1234", ("base","hint","hint","base"))) or
            len({(r["model"],r["task"],r["system"],r["schema"]) for r in records}) != 1):
        raise ValueError("Unmatched conditions")
    target.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source/"manifest.json",target/"manifest.json")
    with (target/"scores.csv").open("w") as stream:
        writer = csv.DictWriter(stream,fieldnames=records[0],lineterminator="\n")
        writer.writeheader()
        writer.writerows(records)


if __name__ == "__main__":
    export(Path(sys.argv[1]), Path(sys.argv[2]))
