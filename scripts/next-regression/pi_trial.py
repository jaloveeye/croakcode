"""Connect Pi to the existing isolated bug workload and independent judge."""
import json
import os
from pathlib import Path
import shutil
import sys

from product_matrix import run
from repository import HERE, replace
from focus import sha


def configure(root):
    for name in ("pi_worker.py", "pi-eval.ts"):
        shutil.copyfile(HERE / name, root / name)
    bridge = root / "live-cli.ts"
    bridge.write_text(bridge.read_text()
                      .replace('["opencode", "dsh", "codex", "next"]', '["opencode", "dsh", "codex", "next", "pi"]')
                      .replace('["next", "opencode", "dsh", "codex"].includes(client)',
                               '["next", "opencode", "dsh", "codex", "pi"].includes(client)'))
    replace(bridge, '  ...(client === "dsh" ? ["--tmpfs",', '''  ...(client === "pi" ? [
    "-v", process.env.PI_EVAL_PACKAGE + ":/eval/pi:ro",
    "-v", import.meta.dir + "/pi_worker.py:/eval/pi_worker.py:ro",
    "-v", import.meta.dir + "/pi-eval.ts:/eval/pi-eval.ts:ro",
  ] : []),
  ...(client === "dsh" ? ["--tmpfs",''')
    replace(bridge, "      const verified = suite ?", """      const verified = client === "pi" ? report.final_verified : suite ?""")
    replace(bridge, "        verified && judge?.passed)", '''        verified && judge?.passed && (client !== "pi" || report.claim === "RESULT=PASS"))''')
    replace(bridge, '    const permit = route === "/v1/execution-permits"',
            '''    if (client === "pi" && (route !== "/v1/chat/completions" || body.model !== "croak" ||
        body.max_completion_tokens !== undefined || body.stream !== true))
      throw new Error("Pi did not use the configured fixture streaming route")
    const permit = route === "/v1/execution-permits"''')
    replace(root / "run.py", '    if kind == "dsh":', '''    if kind == "pi":
        from pi_worker import command
        tool = command(project, env, args.codex_url, os.environ["PI_EVAL_LIMIT"], args.prompt)
    elif kind == "dsh":''')
    replace(root / "run.py", '    if kind not in ("dsh", "codex"):', '    if kind not in ("dsh", "codex", "pi"):')
    worker = root / "cli-worker.py"
    replace(worker, '    if client == "next":\n        os.environ[', '''    if client == "pi":
        os.environ["PI_EVAL_LIMIT"] = limit
    if client == "next":
        os.environ[''')
    replace(worker, '    metrics = {"codex":', '''    if client == "pi":
        from pi_worker import summarize
        metrics = summarize(project, events)
    else:
        metrics = {"codex":''')
    replace(worker, '    report["errors"] =', '''    if client == "pi":
        report.update({k: metrics[k] for k in ("final_verified", "test_evidence", "final_state", "agent_ends")})
    report["errors"] =''')
    replace(worker, '        answer = final_text(out, client, events) if metrics["answer"] else ""',
            '        answer = metrics["text"] if client == "pi" else final_text(out, client, events) if metrics["answer"] else ""')


if __name__ == "__main__":
    binary, destination = map(Path, sys.argv[1:3])
    clients = sys.argv[3:] or ["pi", "next", "opencode"]
    if any(client not in ("pi", "next", "opencode") for client in clients):
        raise ValueError("Expected pi, next or opencode")
    entry = Path(shutil.which("pi")).resolve()
    package = entry.parent.parent
    info = json.loads((package / "package.json").read_text())
    os.environ["PI_EVAL_PACKAGE"] = str(package)
    run(binary, destination, clients, True, configure, ["bug"])
    manifest = destination / "manifest.json"
    metadata = json.loads(manifest.read_text())
    metadata["pi"] = {"package": info["name"], "version": info["version"], "entry": sha(entry)}
    manifest.write_text(json.dumps(metadata, indent=2) + "\n")
