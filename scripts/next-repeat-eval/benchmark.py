"""Run matched synthetic tasks, then regenerate a redacted scorecard from private reports."""
import argparse
import csv
import hashlib
import json
import os
from pathlib import Path
import shutil
from statistics import median
import subprocess
from workload import TASKS

ROOT = Path(__file__).resolve().parent
CLIENTS = ("next", "opencode")


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def plan(tasks, repeats):
    for repeat in range(repeats):
        for i, name in enumerate(tasks):
            for client in CLIENTS[::(-1 if (repeat + i) % 2 else 1)]:
                yield f"{repeat+1:02}-{name}-{client}", name, client


def run(args):
    binary = args.binary.resolve()
    oc = Path(os.environ.get("CROAK_EVAL_OPENCODE_BIN") or shutil.which("opencode")).resolve()
    image = os.environ.get("CROAK_EVAL_IMAGE", "node:22-bookworm")
    image_id = subprocess.check_output(["docker", "image", "inspect", "--format", "{{.Id}}", image], text=True).strip()
    files = [p for p in ROOT.iterdir() if p.suffix in {".py", ".ts"}]
    manifest = dict(version=1, tasks=args.tasks, repeats=args.repeats, path=args.path, image=image_id,
                    next=digest(binary), opencode=digest(oc), scripts={p.name: digest(p) for p in files})
    folder = args.directory
    folder.mkdir(mode=0o700, parents=True, exist_ok=args.resume)
    index = folder / "manifest.json"
    if args.resume:
        if json.loads(index.read_text()) != manifest:
            raise ValueError("Configuration or evaluator changed; start a new directory")
    else:
        index.write_text(json.dumps(manifest, indent=2))
    env = {k: v for k, v in os.environ.items() if not k.startswith(("CROAK_EVAL_", "CROAKCODE_"))}
    env.update(CROAK_EVAL_IMAGE=image_id, CROAK_EVAL_OPENCODE_BIN=str(oc), CROAK_EVAL_PROFILE="1",
               CROAK_EVAL_THINKING="off", CROAK_EVAL_FIXED_PATH=args.path, CROAKCODE_TURN_BUDGET_MS="0",
               CROAK_EVAL_MAX_TOKENS="1536", CROAK_EVAL_REQUEST_LIMIT="32")
    if "CROAK_EVAL_OPENCODE_ORIGIN" in os.environ:
        env["CROAK_EVAL_OPENCODE_ORIGIN"] = os.environ["CROAK_EVAL_OPENCODE_ORIGIN"]
    for key, name, client in plan(args.tasks, args.repeats):
        output = folder / (key + ".json")
        if args.resume and output.exists():
            continue
        cmd = ["bun", str(ROOT / "live-cli.ts"), client] + ([str(binary)] if client == "next" else [])
        trial = subprocess.run(cmd, env=dict(env, CROAK_EVAL_WORKLOAD=name), stdout=subprocess.PIPE, text=True)
        data = json.loads(trial.stdout)
        if trial.returncode != int(not data["passed"]):
            raise RuntimeError(key)
        output.with_suffix(".tmp").write_text(trial.stdout)
        result = score(data, name, client, args.path)
        output.with_suffix(".tmp").replace(output)
        print(key, result["result"], result["requests"], flush=True)


def score(data, name, client, variant):
    r = data["report"]
    judge = data["judge"] or {}
    profiles = data["profiles"]
    usage = data["usage"]
    if (r["scenario"], r["kind"], r["path_variant"], data["thinking"], data["requestLimit"],
            data["maxTokens"]) != (name, client, variant, "off", 32, 1536):
        raise ValueError("Unmatched task conditions")
    if r.get("errors") and not (data["limitReached"] or r["timeout"]):
        raise ValueError("Model or transport errors; inspect run before comparison")
    if not data["requests"] or len(profiles) != data["requests"] or r["sandbox_error"]:
        raise ValueError("Invalid infrastructure or missing request profiles")
    batches = [p for p in profiles if p["actions"]]
    # Consecutive or alternating identical lookup batches, with identical results.
    recent = []
    repeats = 0
    for p in batches:
        if not p["results"] or not all(a["tool"] in ("read", "glob", "grep", "repo_overview", "lsp")
                                       and a.get("key") for a in p["actions"]):
            recent.clear()
            continue
        recent.append(([(a["tool"], a["key"]) for a in p["actions"]], [r["key"] for r in p["results"]]))
        recent = recent[-4:]
        repeats += int((len(recent) >= 2 and recent[-1] == recent[-2]) or
                       (len(recent) == 4 and recent[:2] == recent[2:]))
    complete = usage["reported"] == data["requests"]
    reasons = [label for label, failed in (
        ("timeout", r["timeout"]), ("limit", data["limitReached"]), ("scope", not r["scope"]),
        ("checks", not judge.get("passed")), ("verification", not data["verified"]),
        ("answer", not r["answer"]), ("exit", r["exit"] != 0 or r["outcome"] != ("stop" if client == "opencode" else "completed"))
    ) if failed]
    if bool(reasons) == data["passed"]:
        raise ValueError("Inconsistent verdict")
    return dict(task=name, client=client, model=data["selected"], result="+".join(reasons) or "pass",
                passed=int(data["passed"]), independent=int(bool(judge.get("passed"))),
                scope=int(r["scope"]), verified=int(data["verified"]), claim=r["claim"],
                false_pass=int(not data["passed"]) if r["claim"] == "RESULT=PASS" else None,
                valid_json=judge.get("valid_json"), answer_match=judge.get("answer_match"),
                verification_runs=len(r["test_runs"]), requests=data["requests"], seconds=r["seconds"], first_edit=(r["first_change"] or {}).get("seconds"),
                input=usage["input"] if complete else None, output=usage["output"] if complete else None,
                repeat_batches=repeats, question_calls=sum(a["tool"] == "question" for p in batches for a in p["actions"]),
                tool_errors=r["tool_errors"], failed_case=judge.get("failed_case"))


def summarize(folder):
    m = json.loads((folder / "manifest.json").read_text())
    rows = []
    for key, name, client in plan(m["tasks"], m["repeats"]):
        data = json.loads((folder / (key + ".json")).read_text())
        rows.append(dict(run=key, path=m["path"], **score(data, name, client, m["path"])))
    if len({r["model"] for r in rows}) != 1:
        raise ValueError("Model aliases differ")
    with (folder / "scores.csv").open("w") as f:
        writer = csv.DictWriter(f, fieldnames=rows[0], lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)
    for client in CLIENTS:
        group = [r for r in rows if r["client"] == client]
        print(client, sum(r["passed"] for r in group), "/", len(group),
              "median requests", median(r["requests"] for r in group),
              "median seconds", median(r["seconds"] for r in group))
    print("paired outcomes (Next, OpenCode)")
    for a, b in ((1,1), (1,0), (0,1), (0,0)):
        print(a, b, sum({r["client"]: r["passed"] for r in rows[i:i+2]} == dict(next=a, opencode=b)
                        for i in range(0, len(rows), 2)))
    return rows


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("directory", type=Path)
    cli.add_argument("--binary", type=Path)
    cli.add_argument("--tasks", choices=TASKS, nargs="+", default=list(TASKS))
    cli.add_argument("--path", choices=("A", "B", "C"), default="A")
    cli.add_argument("--repeats", type=int, default=2)
    cli.add_argument("--resume", action="store_true")
    args = cli.parse_args()
    if args.repeats < 1 or len(set(args.tasks)) != len(args.tasks):
        cli.error("Use positive repeats and unique tasks")
    if args.binary:
        run(args)
    summarize(args.directory)
