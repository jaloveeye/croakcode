"""Matched Next and OpenCode trials plus separate DSH/Codex compatibility observations."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory

from explore import sha
from repository import HERE, OLD, prepare, replace

HINT = "한 번에 한 증상씩 진행해. 먼저 한 증상에 대한 회귀 테스트와 최소 수정을 마치고 검증한 뒤 나머지 증상을 처리해."
ORDER = ("next", "opencode", "opencode", "next")


def image(name):
    return subprocess.check_output(["docker", "image", "inspect", "--format", "{{.Id}}", name], text=True).strip()


def run(binary, folder, external, caps=False, reproduce=False, rule_test=False, comparison=None):
    rule_test = rule_test or bool(comparison)
    rg = Path(shutil.which("rg")).resolve()
    oc = Path(shutil.which("opencode")).resolve()
    base = image("node:22-bookworm")
    folder.mkdir(mode=0o700)
    with TemporaryDirectory(dir=HERE.parent) as tmp:
        root = Path(tmp)
        prepare(root)
        bridge = root / "live-cli.ts"
        replace(bridge, '"--pids-limit", "160"', '"-v", process.env.EVAL_RG + ":/usr/local/bin/rg:ro", "--pids-limit", "160"')
        replace(bridge, 'const fixedPath = (parser || suite) && ["next", "opencode"].includes(client)', 'const fixedPath = !!suite')
        replace(bridge, '...(fixedPath !== "0"', '...(process.env.EVAL_FOCUS ? ["-e", "EVAL_FOCUS=1"] : []), ...(fixedPath !== "0"')
        replace(root/"workload.py", 'prompt + VERIFY + STATUS, 1', 'prompt + (' + repr(HINT) + ' if __import__("os").environ.get("EVAL_FOCUS") else "") + VERIFY + STATUS, 1')
        replace(root/"cli-worker.py", 'answer = final_text(out, client, events) if metrics["answer"] else ""',
                'answer = final_text(out, client, events) if metrics["answer"] and client in ("next", "opencode") else ""')
        if reproduce:
            shutil.copyfile(HERE/"reproduce.ts",root/"reproduce.ts")
            replace(bridge, "let applied = 0", """import { passedLauncher, reproduceHint } from "./reproduce"
let triggered: number | null = null
let applied = 0""")
            replace(bridge, "const last = body.messages?.at(-1)", """if (!permit && triggered === null && passedLauncher(body.messages)) {
      triggered = requests + 1
      if (process.env.EVAL_REPRODUCE) body.messages.push({role:"user", content:reproduceHint})
    }
    const last = body.messages?.at(-1)""")
            replace(bridge, "{ verified, intervention,", "{ verified, triggered, intervention,")
        if rule_test:
            import rule
            rule.configure(root)
            if comparison == "reads":
                shutil.copyfile(HERE/"read-profile.ts",root/"read-profile.ts")
                replace(bridge, 'import { requestProfile }', 'import { readProfile } from "./read-profile"\nimport { requestProfile }')
                replace(bridge, 'profiles.push(requestProfile(payload))',
                        'profiles.push({...requestProfile(payload), observation:readProfile(payload)})')
            if comparison == "dsh":
                replace(bridge, '&& ["next", "opencode"].includes(client)\n  ? []', '&& client === "dsh"\n  ? []')
                replace(root/"cli-worker.py", 'answer = final_text(out, client, events) if metrics["answer"] and client in ("next", "opencode") else ""',
                        'answer = events[-1]["text"].strip() if metrics["answer"] else ""')
            if comparison in ("extended", "reads"):
                replace(bridge, "requestLimit > 32", "requestLimit > 48")
                replace(bridge, "Expected request limit 1..32", "Expected request limit 1..48")
        if caps or reproduce or rule_test:
            replace(bridge, "maxTokens === 1536 ? 60000 : 120000", "120000")
        meta = dict(next=sha(binary), opencode=sha(oc), rg=sha(rg), image=base, reported_model_build="DeepSeek V4.1 Flash 1214",
                    source=OLD, hint="" if caps or reproduce or rule_test else HINT, evaluator={f.name:sha(f) for f in root.iterdir()})
        env = {k:v for k,v in os.environ.items() if not k.startswith(("CROAKCODE_", "CROAK_EVAL_", "EVAL_"))}
        env.update(CROAK_EVAL_OPENCODE_ORIGIN=os.environ["CROAK_EVAL_OPENCODE_ORIGIN"], EVAL_RG=str(rg),
                   CROAK_EVAL_OPENCODE_BIN=str(oc), CROAK_EVAL_IMAGE=base, CROAK_EVAL_WORKLOAD="repository",
                   CROAK_EVAL_PROFILE="1", CROAK_EVAL_FIXED_PATH="A", CROAK_EVAL_THINKING="off", CROAKCODE_TURN_BUDGET_MS="0",
                   CROAKCODE_MAX_TOOL_ROUNDS="32")
        if rule_test:
            limit = 48 if comparison in ("extended", "reads") else 32
            env["CROAK_EVAL_REQUEST_LIMIT"] = str(limit)
            clients = ORDER if comparison in ("extended", "reads") else ("opencode" if comparison else "next",)*4
            if comparison == "dsh":
                clients = ("dsh",)*4
                meta.update(dsh=image("croak-dsh-eval:ready"))
            meta.update(order=["plain"]*4 if comparison in ("extended", "reads") else rule.ORDER,
                        clients=clients, request_limit=limit, request_timeout_ms=120000, preflight=rule.preflight(root), widths=[40,48,63])
        if caps:
            meta.update(caps=[1536,4096], request_timeout_ms=120000)
        if reproduce:
            meta.update(order=["base","hint","hint","base"], request_timeout_ms=120000,
                        intervention=(HERE/"reproduce.ts").read_text().split('"')[1])
        if external:
            env["CROAK_EVAL_CODEX_BIN"] = os.environ["CROAK_EVAL_CODEX_BIN"]
            meta.update(codex=sha(Path(env["CROAK_EVAL_CODEX_BIN"])), dsh=image("croak-dsh-eval:ready"))
        (folder/"manifest.json").write_text(json.dumps(meta, indent=2)+"\n")
        if not rule_test:
            clients = ("codex","dsh") if external else ORDER + ORDER[2:] + ORDER[:2]
        if reproduce:
            clients = ("next",)*4
        for i, client in enumerate(clients, 1):
            focus = not external and i in (3,4,5,6)
            options = env.copy()
            if rule_test:
                options["CROAK_EVAL_WORKLOAD"] = meta["order"][i-1]
            elif reproduce:
                if meta["order"][i-1] == "hint":
                    options["EVAL_REPRODUCE"] = "1"
            elif caps:
                options["CROAK_EVAL_MAX_TOKENS"] = "4096" if focus else "1536"
            elif focus:
                options["EVAL_FOCUS"] = "1"
            if client == "dsh":
                options["CROAK_EVAL_IMAGE"] = meta["dsh"]
            cmd = ["bun", str(bridge), client] + ([str(binary.resolve())] if client=="next" else [])
            key = f"{i}-{client}-{'focus' if focus else 'base'}"
            if caps:
                key = f"{i}-{client}-{options['CROAK_EVAL_MAX_TOKENS']}"
            if reproduce or rule_test:
                key = f"{i}-{client}-{meta['order'][i-1]}"
            trial = subprocess.run(cmd, text=True, env=options, stdout=subprocess.PIPE)
            if not trial.stdout and external:
                print(key, "no report", flush=True)
                continue
            data = json.loads(trial.stdout)
            (folder/(key+".json")).write_text(trial.stdout)
            print(key, data["passed"], data["requests"], data["report"]["outcome"], flush=True)
            if not external and (trial.returncode != int(not data["passed"]) or not data["requests"]
                                 or data["requests"] != len(data["profiles"]) or data["report"]["sandbox_error"]):
                raise ValueError(key)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("binary", type=Path)
    cli.add_argument("folder", type=Path)
    mode = cli.add_mutually_exclusive_group()
    mode.add_argument("--external", action="store_true")
    mode.add_argument("--caps", action="store_true", help="compare 1536 and 4096 without the focus hint")
    mode.add_argument("--reproduce", action="store_true")
    mode.add_argument("--rule", action="store_true")
    mode.add_argument("--compare-rule", choices=("opencode","extended","dsh","reads"))
    args = cli.parse_args()
    run(args.binary, args.folder, args.external, args.caps, args.reproduce, args.rule, args.compare_rule)
