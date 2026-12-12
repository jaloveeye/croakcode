"""Consume the synthetic fixture from live-external.ts. Do not execute generated files as the judge."""
import json
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
from urllib.parse import urlsplit
import os
from pathlib import Path
import sqlite3
from contextlib import closing
import subprocess
import sys
import tempfile
import time

spec = json.load(sys.stdin)
fixture, model, url = spec["fixture"], spec["model"], spec["url"]
client = spec["client"]
endpoint = urlsplit(url)
statuses = []


class Relay(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        if self.path != "/v1/chat/completions" or len(statuses) >= 12:
            self.send_error(400)
            return
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if body.get("model") != model:
            self.send_error(400)
            return
        index = len(statuses)
        statuses.append("pending")
        connection = http.client.HTTPSConnection if endpoint.scheme == "https" else http.client.HTTPConnection
        upstream = connection(endpoint.hostname, endpoint.port, timeout=35)
        try:
            body.update(max_tokens=1536, temperature=0)
            upstream.request("POST", endpoint.path.rstrip("/") + "/chat/completions",
                             json.dumps(body), {"Content-Type": "application/json"})
            response = upstream.getresponse()
            statuses[index] = response.status
            self.send_response(response.status)
            self.send_header("Content-Type", response.getheader("Content-Type", "text/event-stream"))
            self.end_headers()
            while chunk := response.read1(8192):
                self.wfile.write(chunk)
        except OSError as error:
            statuses[index] = type(error).__name__
            self.close_connection = True
        finally:
            upstream.close()


relay = ThreadingHTTPServer(("127.0.0.1", 0), Relay)
Thread(target=relay.serve_forever, daemon=True).start()
url = f"http://127.0.0.1:{relay.server_port}/v1"
command = "python3 -B -I test_config.py"
with tempfile.TemporaryDirectory() as tmp:
    home = Path(tmp).resolve()
    project = home / "project"
    project.mkdir()
    settings = project / "settings.txt"
    test = project / "test_config.py"
    settings.write_text(fixture["initial"])
    test.write_text(fixture["test"])
    env = {"HOME": str(home), "PATH": os.environ["PATH"], "PYTHONDONTWRITEBYTECODE": "1"}
    if client == "opencode":
        config = {
            "provider": {"fixture": {"npm": "@ai-sdk/openai-compatible",
                         "options": {"baseURL": url, "apiKey": "dummy"}, "models": {model: {}}}},
            "enabled_providers": ["fixture"], "share": "disabled",
            "permission": {"*": "deny", "read": "allow", "edit": {"*": "deny", str(settings.relative_to("/")): "allow", "settings.txt": "allow"},
                           "bash": {"*": "deny", command: "allow"}, "external_directory": "deny"},
        }
        env.update(OPENCODE_CONFIG_CONTENT=json.dumps(config), OPENCODE_DISABLE_MODELS_FETCH="true",
                   OPENCODE_DISABLE_AUTOUPDATE="true", OPENCODE_DISABLE_TELEMETRY="true")
        argv = ["opencode", "run", "--pure", "--format", "json", "--model", "fixture/" + model]
    elif client == "dsh":
        route = {"api": "openai-completions", "apiKeyEnv": "FIXTURE_API_KEY", "baseURL": url,
                 "models": [{"id": model, "contextWindow": 65536, "maxTokens": 2048}]}
        patch = home / "route.patch.json"
        patch.write_text(json.dumps([
            {"id": "llm-pi-ai", "config": {"providers": {"fixture": route}}},
            {"id": "agent-default-model", "config": {"provider": "fixture", "model": model}},
        ]))
        env.update(DSH_HOME=str(home / ".dsh"), FIXTURE_API_KEY="dummy", DSH_TELEMETRY_DISABLED="1")
        argv = ["dsh", "headless", "--patch", str(patch), "--permission-mode", "workspace-write", "--json"]
    else:
        raise ValueError("unsupported client")
    start = time.monotonic()
    try:
        proc = subprocess.run(argv + [fixture["prompt"]], env=env, cwd=project, capture_output=True,
                              text=True, timeout=90, stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired as error:
        proc = subprocess.CompletedProcess(argv, 124, (error.stdout or b"").decode(errors="replace"), "")
    finally:
        relay.shutdown()
        relay.server_close()
    actions = []
    calls = {}
    answer = False
    session = None
    for line in proc.stdout.splitlines():
        if not line.startswith("{"):
            continue
        try:
            e = json.loads(line)
        except ValueError:
            continue
        session = session or e.get("sessionID")
        kind = e.get("type")
        if kind == "tool_call":
            calls[e["callId"]] = (e["tool"], e.get("input"))
        if kind == "tool_result":
            name, args = calls[e["callId"]]
            output = str(e.get("result", ""))
            ok = e.get("status") == "completed"
        elif kind == "tool_use":
            part = e["part"]
            state = part["state"]
            name, args = part["tool"], state.get("input")
            output = str(state.get("output") or state.get("error"))
            ok = state.get("status") == "completed"
        elif kind == "final":
            answer = bool(e.get("text")) and (e.get("reason") or {}).get("kind") == "completed"
            continue
        elif kind == "text" and client == "opencode":
            answer = answer or bool(e["part"].get("text", "").strip())
            continue
        else:
            continue
        if "no sandbox backend is usable" in output:
            actions.append("sandbox-unavailable")
        elif name == "bash" and (args or {}).get("command") == command:
            actions.append("failed-test" if "FAIL: test_config" in output else
                           "passed-test" if ok and "Ran 1 test" in output and "OK" in output else "unverified")
        elif not ok and ("permission" in output.lower() or "rule" in output.lower()):
            actions.append(name + "-denied")
        else:
            actions.append(name if ok else name + "-error")
    db = home / ".local/share/opencode/opencode-dev.db"
    if client == "opencode" and session and db.is_file():
        with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as con:
            last = con.execute("""SELECT id, data FROM message WHERE session_id=?
                AND json_extract(data,'$.role')='assistant' ORDER BY time_created DESC,id DESC LIMIT 1""",
                (session,)).fetchone()
            if last:
                texts = con.execute("""SELECT data FROM part WHERE message_id=?
                    AND json_extract(data,'$.type')='text'""", (last[0],))
                answer = json.loads(last[1]).get("finish") == "stop" and any(
                    (json.loads(row[0]).get("text") or "").strip() for row in texts)
    matched = (settings.is_file() and not settings.is_symlink() and settings.read_bytes() == fixture["expected"].encode()
               and test.is_file() and not test.is_symlink() and test.read_bytes() == fixture["test"].encode()
               and set(project.iterdir()) == {settings, test})
    recovered = actions == ["failed-test", "read", "edit", "passed-test"]
    print(json.dumps(dict(client=client, model=model, actions=actions, matched=matched, answer=answer,
                          http=statuses, exit=proc.returncode, elapsed=round(time.monotonic()-start, 2))))
    if not (200 in statuses and matched and answer and recovered and proc.returncode == 0):
        sys.exit(1)
