"""Next only. Counterbalance availability of a local rg binary in the disposable container."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
from repository import HERE, OLD, prepare, replace


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def run(binary, folder):
    rg = Path(shutil.which("rg")).resolve()
    image = subprocess.check_output(["docker", "image", "inspect", "--format", "{{.Id}}", "node:22-bookworm"], text=True).strip()
    folder.mkdir(mode=0o700)
    with TemporaryDirectory(dir=HERE.parent) as tmp:
        root = Path(tmp)
        prepare(root)
        files = subprocess.check_output(["git", "ls-tree", "--full-tree", "--name-only", OLD+":next"], cwd=HERE, text=True)
        known = [p for p in files.splitlines() if p.endswith(".ts") and not p.endswith(".test.ts")]
        known += ["tui.test.ts", "test_screen.py"]
        shutil.copyfile(HERE/"range-profile.ts", root/"range-profile.ts")
        bridge = root / "live-cli.ts"
        replace(bridge, 'import { requestProfile }', 'import { rangeProfile } from "./range-profile"\nimport { requestProfile }')
        replace(bridge, 'profiles.push(requestProfile(payload))',
                'profiles.push({...requestProfile(payload), observed:rangeProfile(payload,' + json.dumps(known) + ')})')
        replace(bridge, '"--pids-limit", "160"', '...(process.env.EVAL_RG ? ["-v", process.env.EVAL_RG + ":/usr/local/bin/rg:ro"] : []), "--pids-limit", "160"')
        meta = dict(binary=sha(binary), rg=sha(rg), image=image, reported_model_build="DeepSeek V4.1 Flash 1214",
                    source=OLD, evaluator={f.name:sha(f) for f in root.iterdir()})
        (folder/"manifest.json").write_text(json.dumps(meta, indent=2)+"\n")
        env = {k:v for k,v in os.environ.items() if not k.startswith(("CROAKCODE_", "CROAK_EVAL_", "EVAL_RG"))}
        env.update(CROAK_EVAL_OPENCODE_ORIGIN=os.environ["CROAK_EVAL_OPENCODE_ORIGIN"],
                   CROAK_EVAL_IMAGE=image, CROAK_EVAL_WORKLOAD="repository", CROAK_EVAL_PROFILE="1",
                   CROAK_EVAL_FIXED_PATH="A", CROAK_EVAL_THINKING="off", CROAKCODE_TURN_BUDGET_MS="0",
                   CROAKCODE_MAX_TOOL_ROUNDS="32")
        for i, enabled in enumerate([False, True, True, False], 1):
            trial = subprocess.run(["bun", str(bridge), "next", str(binary.resolve())], text=True,
                                   env={**env, **({"EVAL_RG":str(rg)} if enabled else {})}, stdout=subprocess.PIPE)
            data = json.loads(trial.stdout)
            (folder/f"{i}.json").write_text(trial.stdout)
            if (trial.returncode != int(not data["passed"]) or not data["requests"] or data["report"]["sandbox_error"]
                    or data["requests"] != len(data["profiles"])):
                raise ValueError(i)
            print(i, enabled, data["passed"], data["requests"], flush=True)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("binary", type=Path)
    cli.add_argument("folder", type=Path)
    args = cli.parse_args()
    run(args.binary, args.folder)
