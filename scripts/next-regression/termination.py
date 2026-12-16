"""Replay Next repository task with a private final-answer capture in the disposable worker."""
from pathlib import Path
from tempfile import TemporaryDirectory
import argparse
import json
import os
import shutil
import subprocess
from focus import image, HINT
from explore import sha
from repository import HERE, prepare, replace


def run(binary, folder, tokens):
    folder.mkdir(mode=0o700)
    rg = Path(shutil.which("rg")).resolve()
    with TemporaryDirectory(dir=HERE.parent) as tmp:
        root = Path(tmp)
        prepare(root)
        bridge = root / "live-cli.ts"
        replace(bridge, '"--pids-limit", "160"', '"-v", process.env.EVAL_RG + ":/usr/local/bin/rg:ro", "--pids-limit", "160"')
        replace(root / "cli-worker.py", 'report.update(minimum=minimum', 'report.update(private_answer=answer, minimum=minimum')
        replace(bridge, '...(fixedPath !== "0"', '...(process.env.EVAL_FOCUS ? ["-e", "EVAL_FOCUS=1"] : []), ...(fixedPath !== "0"')
        replace(root/"workload.py", 'prompt + VERIFY + STATUS, 1', 'prompt + (' + repr(HINT) + ' if __import__("os").environ.get("EVAL_FOCUS") else "") + VERIFY + STATUS, 1')
        env = {k:v for k,v in os.environ.items() if not k.startswith(("CROAKCODE_", "CROAK_EVAL_", "EVAL_"))}
        env.update(CROAK_EVAL_OPENCODE_ORIGIN=os.environ["CROAK_EVAL_OPENCODE_ORIGIN"], EVAL_RG=str(rg),
                   CROAK_EVAL_IMAGE=image("node:22-bookworm"), CROAK_EVAL_WORKLOAD="repository",
                   CROAK_EVAL_PROFILE="1", CROAK_EVAL_FIXED_PATH="A", CROAK_EVAL_THINKING="off",
                   CROAK_EVAL_MAX_TOKENS=str(tokens), CROAKCODE_TURN_BUDGET_MS="0", CROAKCODE_MAX_TOOL_ROUNDS="32")
        meta = dict(binary=sha(binary), rg=sha(rg), image=env["CROAK_EVAL_IMAGE"], maxTokens=tokens,
                    reported_model_build="DeepSeek V4.1 Flash 1214", evaluator={f.name:sha(f) for f in root.iterdir()})
        (folder/"manifest.json").write_text(json.dumps(meta, indent=2)+"\n")
        for i in range(1, 4):
            options = env.copy()
            if i==2:
                options["EVAL_FOCUS"]="1"
            result = subprocess.run(["bun",str(bridge),"next",str(binary.resolve())],env=options,
                                    stdout=subprocess.PIPE,text=True)
            data = json.loads(result.stdout)
            (folder/f"{i}.json").write_text(result.stdout)
            print(i, data["report"]["outcome"], data["finishes"][-3:],flush=True)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("binary",type=Path)
    cli.add_argument("folder",type=Path)
    cli.add_argument("--tokens",type=int,choices=(1536,4096),default=1536)
    args=cli.parse_args()
    run(args.binary,args.folder,args.tokens)
