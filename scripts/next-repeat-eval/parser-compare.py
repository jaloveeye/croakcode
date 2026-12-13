"""Run matched OpenCode/Next/DSH/Codex trials. Store only structured reports, never credentials."""
import argparse
import json
import os
from pathlib import Path
import statistics
import subprocess


CLIENTS = ("opencode", "next", "dsh", "codex")


def run(binary, output, rounds, clients):
    output.mkdir(parents=True, exist_ok=False)
    variants = [(c, False) for c in clients] + [(c, True) for c in reversed(clients)]
    for number in range(1, rounds + 1):
        for client, example in variants if number % 2 else reversed(variants):
            name = f"{client}-{'public' if example else 'original'}-{number}"
            cmd = ["bun", str(Path(__file__).with_name("live-cli.ts")), client]
            if client == "next":
                cmd.append(str(binary))
            env = dict(os.environ, CROAK_EVAL_COUNTEREXAMPLE=str(int(example)),
                       CROAK_EVAL_THINKING="off", CROAK_EVAL_INDEPENDENT_REVIEW="0",
                       CROAKCODE_PHASE_HINTS="0", CROAKCODE_REQUIREMENT_REVIEW="0",
                       CROAK_EVAL_REQUEST_LIMIT="32", CROAK_EVAL_MAX_TOKENS="1536",
                       CROAKCODE_TURN_BUDGET_MS="0")
            if client == "dsh" and env.get("CROAK_EVAL_DSH_IMAGE"):
                env["CROAK_EVAL_IMAGE"] = env["CROAK_EVAL_DSH_IMAGE"]
            trial = subprocess.run([*cmd, "--parser"], env=env, stdout=subprocess.PIPE, text=True)
            # live-cli returns 1 for a valid but failing trial too.
            if trial.returncode not in (0, 1) or not trial.stdout.strip():
                raise RuntimeError(f"{name}: missing evaluation report")
            data = json.loads(trial.stdout)
            if data["report"]["kind"] != client or data["counterexample"] != example:
                raise ValueError(f"{name}: unexpected trial configuration")
            (output / f"{name}.json").write_text(trial.stdout)
            print(name, data["passed"], data["requests"], flush=True)
    summarize(output, rounds, clients)


def summarize(output, rounds, clients=CLIENTS):
    for client, example in [(c, e) for e in (False, True) for c in clients]:
        prefix = f"{client}-{'public' if example else 'original'}"
        rows = [json.loads(path.read_text()) for path in output.glob(prefix + "-*.json")]
        if len(rows) != rounds:
            raise ValueError(f"{prefix}: expected {rounds} reports")
        edits = [row["report"]["first_change"]["seconds"] for row in rows if row["report"]["first_change"]]
        complete = all(row["usage"]["reported"] == row["requests"] for row in rows)
        print(prefix, "protocol", "responses" if client == "codex" else "chat",
              "sandbox errors", sum(bool(row["report"].get("sandbox_error")) for row in rows),
              "independent passes", sum(bool((row.get("judge") or {}).get("passed")) for row in rows),
              "completed", f'{sum(row["passed"] for row in rows)}/{rounds}',
              "median seconds", statistics.median(row["report"]["seconds"] for row in rows),
              "median first edit", statistics.median(edits) if edits else None,
              "median requests", statistics.median(row["requests"] for row in rows),
              "median input", statistics.median(row["usage"]["input"] for row in rows) if complete else None,
              "median output", statistics.median(row["usage"]["output"] for row in rows) if complete else None)


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("binary", type=Path)
    args.add_argument("output", type=Path)
    args.add_argument("--rounds", type=int, default=5)
    args.add_argument("--clients", nargs="+", choices=CLIENTS, default=CLIENTS)
    options = args.parse_args()
    if options.rounds < 1 or not options.binary.is_file():
        args.error("provide a Next binary and at least one round")
    run(options.binary.resolve(), options.output, options.rounds, options.clients)
