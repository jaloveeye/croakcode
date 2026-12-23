"""Run DSH or OpenCode against a synthetic OpenAI stream in a disposable offline container."""
import json
import os
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import shutil
from tempfile import TemporaryDirectory
from threading import Thread
from types import SimpleNamespace

from run import SOURCE, run_pair
from summarize import measure, read_events

MODEL = "fixture-chat"


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.path != "/v1/chat/completions" or body.get("model") != MODEL or not body.get("stream"):
            self.send_error(400)
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        chunks = [({"role": "assistant", "content": "fixture-ready"}, None), ({}, "stop")]
        if body.get("tools"):
            results = {m["tool_call_id"]: str(m["content"]) for m in body["messages"] if m["role"] == "tool"}
            self.server.results.update(results)
            for index, (name, params) in enumerate(self.server.plan):
                call_id = f"call_fixture_{index}"
                if call_id not in results:
                    call = {"index": 0, "id": call_id, "type": "function",
                            "function": {"name": name, "arguments": json.dumps(params)}}
                    chunks = [({"role": "assistant", "tool_calls": [call]}, None), ({}, "tool_calls")]
                    break
        for delta, finish in chunks:
            event = {"id": "chatcmpl-test", "object": "chat.completion.chunk", "model": MODEL,
                     "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}
            self.wfile.write(("data: " + json.dumps(event) + "\n\n").encode())
        self.wfile.write(b"data: [DONE]\n\n")


def main():
    with TemporaryDirectory() as tmp, HTTPServer(("127.0.0.1", 0), Handler) as server:
        root = Path(tmp).resolve()
        client = sys.argv[1] if len(sys.argv) > 1 else "dsh"
        if client not in ("dsh", "dsh-denial", "opencode"):
            raise ValueError("expected dsh, dsh-denial or opencode")
        denial = client == "dsh-denial"
        if denial:
            client = "dsh"
        dsh = client == "dsh"
        path_key = "file_path" if dsh else "filePath"
        target = str(root / f"{client}-1/project/README.md")
        server.results = {}
        server.plan = [
            ("read", {path_key: target + ".missing"}),
            ("read", {path_key: target}),
            ("edit", {path_key: target, "old_string" if dsh else "oldString": "# Event summary",
                      "new_string" if dsh else "newString": "# Verified summary"}),
            ("bash", {"command": "python3 -m unittest -q", "description": "Run fixture tests"}),
        ]
        key = "FIXTURE_API_KEY"
        os.environ[key] = "dummy"
        route = {"api": "openai-completions", "apiKeyEnv": key,
                 "baseURL": f"http://127.0.0.1:{server.server_port}/v1",
                 "models": [{"id": MODEL, "contextWindow": 65536, "maxTokens": 2048}]}
        patch = root / "route.patch.json"
        patch.write_text(json.dumps([
            {"id": "llm-pi-ai", "config": {"providers": {"fixture": route}}},
            {"id": "agent-default-model", "config": {"provider": "fixture", "model": MODEL}},
        ]))
        args = SimpleNamespace(output=root, experiments=False, scenario="multi-file", timeout=45,
                               dsh=shutil.which("dsh"), dsh_tmpdir="/native" if Path("/native").is_dir() else None,
                               dsh_key_env=key, dsh_patch=patch,
                               opencode=shutil.which("opencode"), opencode_model=f"fixture/{MODEL}",
                               prompt="Read README.md.missing, recover by reading README.md, change its heading to Verified summary and run tests.")
        provider = json.dumps({"provider": {"fixture": {"npm": "@ai-sdk/openai-compatible",
            "options": {"apiKey": "dummy", "baseURL": route["baseURL"]}, "models": {MODEL: {}}}},
            "enabled_providers": ["fixture"]})
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            run_pair(args, client, 1, provider)
        finally:
            server.shutdown()
        out = root / f"{client}-1"
        result = measure(out)
        events = read_events(out / "events.jsonl")
        expected = SOURCE["README.md"].replace("# Event summary", "# Verified summary")
        shell = server.results.get("call_fixture_3", "")
        shell_ok = (result["test_runs"] == [None] and "no sandbox backend is usable" in shell
                    if denial else result["test_runs"] == [2])
        if not (len(server.results) == 4 and "missing" in server.results["call_fixture_0"].lower()
                and "# Event summary" in server.results["call_fixture_1"]
                and (out / "project/README.md").read_text() == expected
                and shell_ok and result["exit"] == 0 and result["answer"]
                and result["outcome"] == ("completed" if dsh else "stop")
                and (not dsh or events[-1].get("text", "").strip() == "fixture-ready")
                and not result["completed"]):
            print({k: v[:130] for k, v in server.results.items()}, result["test_runs"], result["outcome"])
            raise RuntimeError((out / "stderr.log").read_text()[-500:] + (out / "events.jsonl").read_text()[-400:])
        print("PASS: missing read, exact edit, partial task rejected;",
              "shell refused (no sandbox backend)" if denial else "two tests passed")


if __name__ == "__main__":
    main()
