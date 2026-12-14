"""Paired Next parser runs in disposable containers. Keep raw reports in a new private directory."""
import argparse
import json
import os
from pathlib import Path
import subprocess


def run(binary, output):
    output.mkdir(mode=0o700, parents=True, exist_ok=False)
    for index, fixed in enumerate([0, 1, 1, 0] * 2 + [0, 1], 1):
        env = dict(os.environ, CROAK_EVAL_PROFILE="1", CROAK_EVAL_FIXED_PATH=str(fixed),
                   CROAK_EVAL_COUNTEREXAMPLE="0", CROAK_EVAL_THINKING="off", CROAK_EVAL_FILTER_TOOLS="0",
                   CROAK_EVAL_INDEPENDENT_REVIEW="0", CROAK_EVAL_FIRST_ACTION="0", CROAK_EVAL_SHELL_HISTORY="0",
                   CROAKCODE_PHASE_HINTS="0", CROAKCODE_REQUIREMENT_REVIEW="0", CROAK_EVAL_REQUEST_LIMIT="32",
                   CROAK_EVAL_MAX_TOKENS="1536", CROAKCODE_TURN_BUDGET_MS="0")
        cmd = ["bun", str(Path(__file__).with_name("live-cli.ts")), "next", str(binary.resolve()), "--parser"]
        trial = subprocess.run(cmd, env=env, stdout=subprocess.PIPE, text=True)
        data = json.loads(trial.stdout)
        report = data["report"]
        if (trial.returncode != int(not data["passed"]) or report.get("fixed_path", False) != fixed
                or report["kind"] != "next" or report["sandbox_error"] or not data["requests"]
                or len(data["profiles"]) != data["requests"]):
            raise RuntimeError(f"Invalid trial {index}")
        (output / f"{index:02}.json").write_text(trial.stdout)
        print(index, "fixed" if fixed else "random", data["passed"], data["requests"], flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    run(args.binary, args.output)
