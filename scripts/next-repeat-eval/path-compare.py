"""Paired Next parser runs in disposable containers. Keep raw reports in a new private directory."""
import argparse
import json
import os
from pathlib import Path
import subprocess


def run(binary, output, names=False, interventions=False, mirror=False, paired=False):
    output.mkdir(mode=0o700, parents=True, exist_ok=False)
    order = "ABCCBA" if names else "0110011001"
    if interventions:
        order = "BABAABAB" if mirror else "ABABBABA"
    if paired:
        order = "AABBBBAA"
    for index, fixed in enumerate(order, 1):
        env = dict(os.environ, CROAK_EVAL_PROFILE="1", CROAK_EVAL_FIXED_PATH=str(fixed),
                   CROAK_EVAL_COUNTEREXAMPLE="0", CROAK_EVAL_THINKING="off", CROAK_EVAL_FILTER_TOOLS="0",
                   CROAK_EVAL_INDEPENDENT_REVIEW="0", CROAK_EVAL_FIRST_ACTION="0", CROAK_EVAL_SHELL_HISTORY="0",
                   CROAKCODE_PHASE_HINTS="0", CROAKCODE_REQUIREMENT_REVIEW="0", CROAK_EVAL_REQUEST_LIMIT="32",
                   CROAK_EVAL_MAX_TOKENS="1536", CROAKCODE_TURN_BUDGET_MS="0")
        env.pop("CROAK_EVAL_INTERVENTION", None)
        if interventions:
            mode = "raw clean both hint hint both clean raw".split()[index-1]
            env["CROAK_EVAL_INTERVENTION"] = mode
        client = "opencode" if paired and index in (1, 4, 5, 8) else "next"
        cmd = ["bun", str(Path(__file__).with_name("live-cli.ts")), client, *([str(binary.resolve())] if client == "next" else []), "--parser"]
        trial = subprocess.run(cmd, env=env, stdout=subprocess.PIPE, text=True)
        data = json.loads(trial.stdout)
        if interventions and (data.get("intervention") != mode or not data.get("applied")
                              or data["report"]["path_variant"] != fixed):
            raise RuntimeError(f"Missing intervention {index}")
        report = data["report"]
        if (trial.returncode != int(not data["passed"]) or report.get("fixed_path", False) != (fixed != "0")
                or ((names or paired) and report.get("path_variant") != fixed)
                or report["kind"] != client or report["sandbox_error"] or not data["requests"]
                or len(data["profiles"]) != data["requests"]):
            raise RuntimeError(f"Invalid trial {index}")
        (output / f"{index:02}.json").write_text(trial.stdout)
        print(index, report.get("path_variant", "random"), data["passed"], data["requests"], flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    parser.add_argument("output", type=Path)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--interventions", action="store_true")
    group.add_argument("--names", action="store_true", help="compare three fixed names in forward and reverse order")
    group.add_argument("--mirror", action="store_true", help="swap paths for the second intervention block")
    group.add_argument("--paired", action="store_true", help="cross Next and OpenCode at two identical paths")
    args = parser.parse_args()
    run(args.binary, args.output, args.names, args.interventions or args.mirror, args.mirror, args.paired)
