"""Serve only exported pages in a separate, offline Chromium worker."""
from base64 import b64decode
from functools import partial
from hashlib import sha256
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import json
import os
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Thread
from urllib.parse import quote

from report_check import _ArtifactParser, check_http


def parse(data):
    parser = _ArtifactParser()
    parser.feed(data)
    parser.close()
    return parser.title(), " ".join(" ".join(parser.body_parts).split())


def check_pages(root, files, pages):
    for name, encoded in files.items():
        path = root / "site" / name
        if not path.resolve().is_relative_to(root / "site"):
            raise ValueError("Invalid report artifact path")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b64decode(encoded, validate=True))

    missing = set()

    class Handler(SimpleHTTPRequestHandler):
        def log_request(self, code="-", size="-"):
            if str(code) == "404" and self.path != "/favicon.ico":
                missing.add(self.path)

        def log_message(self, *_):
            pass

    results = []
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(Handler, directory=root / "site")) as server:
        listener = Thread(target=server.serve_forever, daemon=True)
        listener.start()
        try:
            for page in pages:
                missing.clear()
                url = f"http://127.0.0.1:{server.server_port}/" + quote(page)
                data = (root / "site" / page).read_bytes()
                initial_title, initial_body = parse(data.decode("utf-8", errors="replace"))
                try:
                    proc = subprocess.run(
                        ["node", "/eval/report_browser.mjs", str(root / f"chrome-{len(results)}"), url],
                        capture_output=True, text=True, errors="replace", timeout=20,
                        env=dict(os.environ, XDG_CONFIG_HOME=str(root / "config"), XDG_CACHE_HOME=str(root / "cache")),
                    )
                    rendered = json.loads(proc.stdout) if proc.returncode == 0 and proc.stdout.strip() else {}
                    error = proc.stderr.strip().splitlines()[-3:] if proc.returncode else []
                except subprocess.TimeoutExpired as exc:
                    stderr = (exc.stderr or b"").decode(errors="replace")
                    rendered, error = {}, ["Browser timed out", *stderr.strip().splitlines()[-4:]]
                title, body = rendered.get("title", ""), " ".join(rendered.get("body", "").split())
                results.append({
                    "path": page, "sha256": sha256(data).hexdigest(), "bytes": len(data),
                    "http_matches": check_http(url, data), "static_title": bool(initial_title),
                    "static_body": bool(initial_body), "browser_ok": bool(title and body),
                    "browser_error": error,
                    "title": title, "body_chars": len(body), "body_sample": body[:2600],
                    "missing_local_resources": len(missing),
                    "script_exceptions": rendered.get("exceptions"),
                })
        finally:
            server.shutdown()
            listener.join()
    return results


if __name__ == "__main__":
    data = json.load(sys.stdin)
    with TemporaryDirectory() as tmp:
        print(json.dumps(check_pages(Path(tmp), data["files"], data["pages"]), ensure_ascii=False))
