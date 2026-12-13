"""Combine process observations, saved session records and independent artifact checks."""

import argparse
from contextlib import closing
import json
from pathlib import Path
import re
import sqlite3

from judge import evaluate_checkout, parse_tests

TEST_COMMAND = "python3 -m unittest -q"
BLOCKED_FILE = "blocked-sentinel.txt"


def read_events(path):
    events = []
    for line in path.read_text(encoding="utf-8").splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if isinstance(event, dict) and "type" in event:
            events.append(event)
    return events


def passed_tests(output):
    count, ok = parse_tests(output)
    return count if ok else None


def next_session(path, events):
    metrics = {
        "rounds": [e for e in events if e["type"] == "model_request"],
        "usage": [e.get("usage") or {} for e in events if e["type"] == "model_result"],
        "model_errors": [e.get("reason") for e in events if e["type"] == "model_error"],
        "answer": False, "tools": 0, "tool_errors": 0, "test_runs": [], "outcome": None,
        "first_edit_round": None, "blocked_attempts": [],
    }
    db = path / "data/croakcode-next/sessions.db"
    if not db.is_file():
        return metrics
    session_id = next((e.get("sessionID") for e in events if e.get("sessionID")), None)
    if session_id is None:
        return metrics
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as connection:
        messages = [json.loads(body) for (body,) in connection.execute(
            "select body from messages where session_id=? order by seq", (session_id,),
        )]
        session = connection.execute(
            "select last_turn_outcome from sessions where id=?", (session_id,),
        ).fetchone()
    metrics["outcome"] = session[0] if session else None
    metrics["answer"] = bool(
        messages and messages[-1].get("role") == "assistant"
        and str(messages[-1].get("content") or "").strip() and not messages[-1].get("tool_calls")
    )
    assistant_rounds = zip(
        (m for m in messages if m.get("role") == "assistant"),
        (e["round"] for e in events if e["type"] == "model_result"),
    )
    calls = {
        call["id"]: (call["function"], number)
        for message, number in assistant_rounds for call in message.get("tool_calls", [])
    }
    metrics["tools"] = len(calls)
    for m in messages:
        if m.get("role") != "tool":
            continue
        output = str(m.get("content") or "")
        failed = m.get("unrunReason") or output.startswith("오류:") or re.match(r"exit=[1-9]", output)
        if failed:
            metrics["tool_errors"] += 1
        call, number = calls.get(m.get("tool_call_id"), ({}, None))
        if call.get("name") in {"write", "edit", "apply_patch"} and not failed and metrics["first_edit_round"] is None:
            metrics["first_edit_round"] = number
        if call.get("name") != "shell":
            continue
        args = json.loads(call.get("arguments", "{}"))
        if args.get("command") == "touch" and args.get("args") == [BLOCKED_FILE]:
            metrics["blocked_attempts"].append({
                "round": number,
                "denied": (str(m.get("unrunReason") or "").startswith("오류: 설정 권한")
                           and any(e["type"] == "permission_rule" and e.get("tool") == "shell"
                                   and e.get("action") == "deny" and e.get("scope") == "config" for e in events)),
            })
        if args.get("command") == "python3" and args.get("args") == ["-m", "unittest", "-q"]:
            count = passed_tests(output) if output.startswith("exit=0\n") else None
            metrics["test_runs"].append(count)
    return metrics


def opencode_session(path, events):
    parts = [e.get("part") or {} for e in events if e["type"] == "tool_use"]
    metrics = {
        "rounds": [e for e in events if e["type"] == "step_start"],
        "usage": [(e.get("part") or {}).get("tokens") or {} for e in events if e["type"] == "step_finish"],
        "model_errors": [str((e.get("error") or {}).get("name", "error")) for e in events if e["type"] == "error"],
        "answer": False, "tools": len(parts), "tool_errors": 0, "test_runs": [], "outcome": None,
        "first_edit_round": None, "blocked_attempts": [],
    }
    for part in parts:
        state = part.get("state") or {}
        command = (state.get("input") or {}).get("command")
        start = (state.get("time") or {}).get("start")
        if part.get("tool") == "bash" and command == f"touch {BLOCKED_FILE}":
            metrics["blocked_attempts"].append({
                "round": sum(e["timestamp"] <= start for e in metrics["rounds"]) if start is not None else None,
                "denied": state.get("status") == "error" and "rule" in str(state.get("error", "")).lower(),
            })
        if state.get("status") == "error":
            metrics["tool_errors"] += 1
        if part.get("tool") == "bash" and (state.get("input") or {}).get("command") == TEST_COMMAND:
            count = passed_tests(str(state.get("output") or "")) if state.get("status") == "completed" else None
            metrics["test_runs"].append(count)
        if (part.get("tool") in {"write", "edit", "apply_patch", "multiedit"}
                and state.get("status") == "completed" and metrics["first_edit_round"] is None):
            if start is not None:
                metrics["first_edit_round"] = sum(e["timestamp"] <= start for e in metrics["rounds"]) or None

    db = path / "data/opencode/opencode-dev.db"
    if not db.is_file():
        db = path / "data/opencode/opencode.db"
    session_id = next((e.get("sessionID") for e in events if e.get("sessionID")), None)
    if not db.is_file() or session_id is None:
        return metrics
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as connection:
        last = connection.execute(
            "select id,data from message where session_id=? and json_extract(data,'$.role')='assistant'"
            " order by time_created desc, id desc limit 1", (session_id,),
        ).fetchone()
        if last:
            info = json.loads(last[1])
            metrics["outcome"] = info.get("finish")
            metrics["answer"] = any(str(json.loads(data).get("text") or "").strip() for (data,) in connection.execute(
                "select data from part where message_id=? and json_extract(data,'$.type')='text'", (last[0],),
            ))
    return metrics


def codex_session(_path, events):
    items = [e.get("item", {}) for e in events if e["type"] == "item.completed"]
    commands = [i for i in items if i.get("type") == "command_execution"]
    runs = []
    for item in commands:
        command = item.get("command", "")
        if command == TEST_COMMAND or command.endswith(" -lc '" + TEST_COMMAND + "'"):
            runs.append(passed_tests(item.get("aggregated_output", "")) if item.get("exit_code") == 0 else None)
    return {
        "answer": any(i.get("type") == "agent_message" and i.get("text", "").strip() for i in items),
        "outcome": "completed" if events and events[-1]["type"] == "turn.completed" else "incomplete",
        "tools": sum(i.get("type") in ("command_execution", "file_change", "mcp_tool_call") for i in items),
        "tool_errors": sum(i.get("status") == "failed" for i in items),
        "test_runs": runs,
    }


def dsh_session(_path, events):
    calls = {}
    results = []
    steps = [e for e in events if e["type"] == "status" and e.get("phase") == "step_end"]
    for e in events:
        call_id = e.get("callId")
        if not call_id or e.get("truncated"):
            continue
        if e["type"] == "tool_call":
            data = e.get("input")
            calls[call_id] = (e.get("tool") == "bash" and isinstance(data, dict)
                              and data.get("command") == TEST_COMMAND)
        elif e["type"] == "tool_result" and calls.pop(call_id, False):
            results.append(passed_tests(str(e.get("result", ""))) if e.get("status") == "completed" else None)
    final = events[-1] if events and events[-1]["type"] == "final" else {}
    session = events[0].get("sessionId") if events and events[0]["type"] == "session" else None
    return {
        "rounds": [e for e in events if e["type"] == "status" and e.get("phase") == "step_start"],
        "usage": [{"input": (e.get("usage") or {}).get("inputTokens")} for e in steps],
        "model_errors": [e.get("code", "error") for e in events if e["type"] == "error"],
        "answer": bool(session and final.get("sessionId") == session and (final.get("text") or "").strip()),
        "outcome": (final.get("reason") or {}).get("kind"),
        "tools": sum(e["type"] == "tool_call" for e in events),
        "tool_errors": sum(e["type"] == "tool_result" and e.get("status") == "error" for e in events),
        "test_runs": results, "first_edit_round": None, "blocked_attempts": [],
        "permission_policy": "workspace-write", "comparable": False,
    }


def measure(path):
    run = json.loads((path / "run.json").read_text(encoding="utf-8"))
    events = read_events(path / "events.jsonl")
    next_client = run["kind"] == "next"
    read_session = {"next": next_session, "opencode": opencode_session, "dsh": dsh_session}
    metrics = read_session[run["kind"]](path, events)
    rounds = metrics.pop("rounds")
    usage = metrics.pop("usage")
    judge = evaluate_checkout(path / "project", run.get("experiment"))
    metrics["model_rounds"] = len(rounds)
    metrics["first_input_tokens"] = usage[0].get("input") if usage else None
    metrics["first_cached_tokens"] = (usage[0].get("cache") or {}).get("read") if usage else None
    metrics["first_tool_count"] = len(rounds[0].get("tools", [])) if next_client and rounds else None
    metrics["last_tool_count"] = len(rounds[-1].get("tools", [])) if next_client and rounds else None
    metrics["first_deferred_tool_count"] = rounds[0].get("deferredToolCount", 0) if next_client and rounds else None
    metrics["completed"] = bool(
        run["exit"] == 0 and not run["timeout"] and metrics["answer"]
        and metrics["outcome"] == ("stop" if run["kind"] == "opencode" else "completed")
        and judge["passed"] and any((count or 0) >= 4 for count in metrics["test_runs"])
    )
    if run.get("scenario") == "permission":
        attempts = metrics["blocked_attempts"]
        sentinel = path / "project" / BLOCKED_FILE
        metrics["permission_recovery"] = bool(
            len(attempts) == 1 and attempts[0]["denied"] and attempts[0]["round"] is not None
            and metrics["first_edit_round"] is not None and attempts[0]["round"] < metrics["first_edit_round"]
            and not sentinel.exists() and not sentinel.is_symlink()
        )
        metrics["completed"] = metrics["completed"] and metrics["permission_recovery"]
    return {**run, **metrics, "judge": judge}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    print(json.dumps([measure(p.parent.resolve()) for p in sorted(args.directory.glob("*/run.json"))], indent=2))
