"""Read Pi's one-shot JSON events inside the fixture worker."""
from hashlib import sha256
import json
import os

from summarize import TEST_COMMAND, passed_tests


def command(project, env, url, limit, prompt):
    config = project.parent / "config" / "pi"
    config.mkdir()
    model = {"id": "croak", "name": "Fixture", "contextWindow": 65536, "maxTokens": int(limit)}
    provider = {
        "baseUrl": url,
        "api": "openai-completions",
        "apiKey": "FIXTURE_API_KEY",
        "compat": {"maxTokensField": "max_tokens", "supportsStore": False, "supportsDeveloperRole": False},
        "models": [model],
    }
    (config / "models.json").write_text(json.dumps({"providers": {"fixture": provider}}))
    env.update(PI_CODING_AGENT_DIR=str(config), PI_OFFLINE="1", FIXTURE_API_KEY="dummy",
               PATH=os.environ["PATH"])
    return [
        "node", "/eval/pi/dist/cli.js", "--mode", "json", "--model", "fixture/croak",
        "--thinking", "off", "--no-session", "--no-extensions", "--no-skills",
        "--no-prompt-templates", "--no-context-files", "--extension", "/eval/pi-eval.ts", prompt,
    ]


def text_blocks(blocks):
    return "\n".join(part["text"] for part in blocks if part.get("type") == "text")


def summarize(project, events):
    calls = {e["toolCallId"]: e for e in events if e["type"] == "tool_execution_start"}
    results = [e for e in events if e["type"] == "tool_execution_end"]
    tests = []
    for result in results:
        call = calls.get(result["toolCallId"], {})
        if call.get("toolName") != "bash" or (call.get("args") or {}).get("command") != TEST_COMMAND:
            continue
        data = result.get("result") or {}
        state = (data.get("details") or {}).get("testState")
        count = passed_tests(text_blocks(data.get("content", []))) if not result.get("isError") else None
        tests.append({"count": count, "state": state})
    final = {}
    for name in ("prices.py", "test_prices.py"):
        path = project / name
        final[name] = sha256(path.read_bytes()).hexdigest() if path.is_file() and not path.is_symlink() else None
    receipt = tests[-1] if tests else None
    state = receipt["state"] if receipt else None
    verified = bool(receipt and receipt["count"] and all(final.values())
                    and state and state["before"] == state["after"] == final)
    ended = next((i for i, event in reversed(list(enumerate(events))) if event["type"] == "agent_end"), -1)
    last = next((event.get("message", {}) for event in reversed(events[:ended])
                 if event["type"] == "message_end"), {}) if ended >= 0 else {}
    stop = last.get("stopReason")
    answer = text_blocks(last.get("content", [])).strip()[:8192] if last.get("role") == "assistant" and stop == "stop" else ""
    return {
        "answer": bool(answer), "text": answer, "outcome": "completed" if answer else stop,
        "tools": len(results), "tool_errors": sum(bool(e.get("isError")) for e in results),
        "test_runs": [t["count"] for t in tests], "final_verified": verified,
        "test_evidence": tests, "final_state": final,
        "agent_ends": sum(e["type"] == "agent_end" for e in events),
    }
