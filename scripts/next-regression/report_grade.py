"""Rerender exported report pages in a separate offline container."""
import json
import os
from pathlib import Path
import subprocess
import sys


HERE = Path(__file__).resolve().parent


def render(bundle, pages):
    if not pages:
        return []
    script = HERE / "report_browser.py"
    check = HERE.parent / "evaluate-next-report.py"
    image = os.environ.get("REPORT_EVAL_IMAGE", "croak-report-eval:20261218")
    result = subprocess.run([
        "docker", "run", "--rm", "-i", "--network", "none", "--read-only", "--user", "node",
        "--tmpfs", "/tmp:rw,nosuid,nodev,size=256m", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
        "--pids-limit", "512", "--memory", "1g", "--cpus", "2",
        "-v", f"{script}:/eval/report_browser.py:ro", "-v", f"{check}:/eval/report_check.py:ro",
        "-v", f"{HERE / 'report_browser.mjs'}:/eval/report_browser.mjs:ro",
        image, "timeout", "160", "python3", "-B", "/eval/report_browser.py",
    ], input=json.dumps({"files": bundle["files"], "pages": pages}), capture_output=True,
        text=True, timeout=180)
    if result.returncode:
        raise RuntimeError(result.stderr[-2000:])
    return json.loads(result.stdout)


def grade(folder):
    manifest = json.loads((folder / "manifest.json").read_text())
    results = []
    for client in manifest["clients"]:
        result = json.loads((folder / f"{client}-report.json").read_text())
        bundle = json.loads((folder / f"{client}-artifact.json").read_text())
        report = result["report"]
        pages = render(bundle, report["pages"])
        results.append(dict(client=client, model=result["selected"],
                            reply=bool(bundle["answer"].strip()) and not report.get("syntheticReply"),
                            requests=result["requests"], usage=result["usage"], request_limit=result["requestLimit"],
                            max_output_tokens=result["maxTokens"],
                            thinking=result["thinking"], wall_seconds=report["seconds"],
                            timeout=report["timeout"], request_limit_reached=result["limitReached"],
                            first_html=report["first_html"], outcome=report["outcome"], exit=report["exit"],
                            tool_calls=report["tools"], tool_errors=report["tool_errors"],
                            modified_sources=report["modified_sources"],
                            clarification_requests=report["clarificationRequests"],
                            observed_verification=report["observedVerification"],
                            peer_draft=report.get("peerDraft"),
                            draft_factorial=report.get("draftFactorial"),
                            reply_has_local_url=bool(report["local_links"]), pages=pages))
    return {"manifest": manifest, "results": results}


if __name__ == "__main__":
    print(json.dumps(grade(Path(sys.argv[1])), ensure_ascii=False, indent=2))
