"""Disposable offline Docker worker. Relay only inference and signed permit requests on stdio."""
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import re
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from threading import Lock, Thread
from types import SimpleNamespace

from judge import TARGETS, check_scope
from run import run_pair, PROMPT, SOURCE
import parser_task
from summarize import codex_session, read_events, next_session, dsh_session, opencode_session

client, public_key, scenario, limit, budget_ms = sys.argv[1:]
parser = scenario == "parser"
source = parser_task.source() if parser else SOURCE
if parser and os.environ.pop("CROAK_EVAL_COUNTEREXAMPLE", "") == "1":
    source["test_public_contract.py"] = parser_task.COUNTEREXAMPLE
targets = parser_task.TARGETS if parser else TARGETS
suite = os.environ.pop("CROAK_EVAL_WORKLOAD", "")
prompt = parser_task.PROMPT if parser else PROMPT
if suite:
    from workload import final_text, task
    source, targets, prompt, minimum = task(suite)
    scenario = suite
lock = Lock()
channel = os.fdopen(os.dup(0))
os.dup2(os.open(os.devnull, os.O_RDONLY), 0)


def send(obj):
    print(json.dumps(obj), file=sys.__stdout__, flush=True)


def task_files(project):
    if project.resolve() != project.absolute():
        return {}
    return {name: (project/name).read_text() for name in targets
            if (project/name).is_file() and not (project/name).is_symlink() and (project/name).stat().st_size <= 65536}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def authenticated(self):
        return client != "next" or self.headers.get("Authorization") == "Bearer dummy"

    def do_GET(self):
        if not self.authenticated():
            return self.send_error(401)
        if self.path != "/v1/croak/models":
            return self.send_error(404)
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps({"models": [{"id": "croak", "display": "fixture",
            "levels": ["none", "low"], "default": "none",
            "limits": {"context": 65536, "output": int(limit)}}]}).encode())

    def do_POST(self):
        if not self.authenticated():
            return self.send_error(401)
        routes = ("/v1/responses",) if client == "codex" else ("/v1/chat/completions", "/v1/execution-permits")
        if self.path not in routes:
            return self.send_error(404)
        if self.path.endswith("permits") and client != "next":
            return self.send_error(403)
        length = int(self.headers.get("Content-Length", 0))
        if not 0 < length <= 1048576:
            return self.send_error(400)
        body = json.loads(self.rfile.read(length))
        with lock:
            packet = {"route": self.path, "body": body}
            if review_enabled and self.path == "/v1/chat/completions":
                last = (body.get("messages") or [{}])[-1]
                if last.get("role") == "user" and "[croakcode 검증 안내]" in str(last.get("content")):
                    packet["snapshot"] = {"task": parser_task.PROMPT, "files": task_files(output / "next-1" / "project")}
            send(packet)
            reply = json.loads(channel.readline())
        self.send_response(reply["status"])
        self.send_header("Content-Type", reply["type"])
        self.end_headers()
        self.wfile.write(reply["data"].encode())


with TemporaryDirectory() as tmp, ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
    Thread(target=server.serve_forever, daemon=True).start()
    root = Path(tmp)
    review_enabled = parser and client == "next" and os.environ.pop("CROAK_EVAL_INDEPENDENT_REVIEW", "") == "1"
    url = f"http://127.0.0.1:{server.server_port}"
    os.environ.update(HOME=tmp, CROAK_CONFIG_DIR=tmp, CROAK_AUTH_URL=url, LITELLM_BASE_URL=url,
                      FIXTURE_API_KEY="dummy", OPENCODE_DISABLE_AUTOUPDATE="true")
    if client == "next":
        os.environ["CROAKCODE_TURN_BUDGET_MS"] = budget_ms
    expiry = (datetime.now(timezone.utc) + timedelta(hours=1)).isoformat()
    (root / "session.json").write_text(json.dumps({
        "access_token": "dummy", "auth_url": url, "user": {"username": "fixture"},
        "access_expires_at": expiry, "session_expires_at": expiry,
        "execution_permits": {"required": True, "public_key": public_key, "url": url + "/v1/execution-permits"},
    }))
    route = {"api": "openai-completions", "apiKeyEnv": "FIXTURE_API_KEY", "baseURL": url + "/v1",
             "models": [{"id": "croak", "contextWindow": 65536, "maxTokens": int(limit)}]}
    patch = root / "route.patch.json"
    patch.write_text(json.dumps([
        {"id": "llm-pi-ai", "config": {"providers": {"fixture": route}}},
        {"id": "agent-default-model", "config": {"provider": "fixture", "model": "croak"}},
    ]))
    provider = json.dumps({"provider": {"fixture": {"npm": "@ai-sdk/openai-compatible",
        "options": {"apiKey": "dummy", "baseURL": url + "/v1"}, "models": {"croak": {}}}},
        "enabled_providers": ["fixture"]})
    # Only the evaluation workspace changes. Keep credentials and HOME in the private temporary directory.
    variant = os.environ.pop("CROAK_EVAL_FIXED_PATH", "0")
    if variant == "1":
        variant = "A"
    fixed = variant != "0"
    names = {"A": "tmpalfaabcd", "B": "tmpbetaabcd", "C": "tmpzetaabcd"}
    output = Path("/tmp") / names[variant] if fixed else root
    if fixed:
        output.mkdir(mode=0o700)
    args = SimpleNamespace(codex_url=url + "/v1", output=output, experiments=False, scenario=scenario, source=source, timeout=180,
                           dsh="dsh", dsh_tmpdir="/native", dsh_key_env="FIXTURE_API_KEY", dsh_patch=patch,
                           opencode="opencode", opencode_model="fixture/croak",
                           next="/eval/croakcode", prompt=prompt)
    sys.stdout = sys.stderr
    if fixed:
        args.fixed_label = "next-1"  # Same traceback paths as the existing Next controls.
    run_pair(args, client, 1, provider)
    server.shutdown()
    out = output / ("next-1" if fixed else client + "-1")
    project = out / "project"
    events = read_events(out / "events.jsonl")
    metrics = {"codex": codex_session, "next": next_session, "dsh": dsh_session, "opencode": opencode_session}[client](out, events)
    if client == "opencode" and not metrics["outcome"]:
        print("OpenCode DB:", [p.name for p in out.rglob("*.db")], file=sys.stderr)
    scope, changed, extras = check_scope(project, None, source, targets)
    files = task_files(project)
    report = json.loads((out / "run.json").read_text())
    report.update({k: metrics[k] for k in ("outcome", "answer", "tools", "tool_errors", "test_runs")})
    report["errors"] = [str(e.get("error") or e.get("reason"))[:160] for e in events
                        if e.get("type") in ("error", "model_error")][-3:]
    if fixed:
        report["fixed_path"] = True
        report["path_variant"] = variant
    report.update(scope=scope, changed=changed, extras=extras,
                  sandbox_error=any(re.search(r"no sandbox backend is usable|bwrap:|sandbox setup failed|failed to create new namespace", str(e), re.I) for e in events))
    if report["exit"]:
        print((out / "stderr.log").read_text()[:700], file=sys.stderr)
    answer = ""
    if suite:
        answer = final_text(out, client, events) if metrics["answer"] else ""
        status = answer.splitlines()[-1].strip() if answer else ""
        report.update(minimum=minimum, required=len(targets),
                      claim=status if status in ("RESULT=PASS", "RESULT=FAIL") else None)
    send({"report": report, "files": files, "answer": answer if suite and not minimum else ""})
