"""Synthetic DSH headless events; no network or model required."""
from summarize import dsh_session

events = [
    dict(type="session", sessionId="s"),
    dict(type="status", phase="step_start"),
    dict(type="tool_call", tool="bash", callId="a", input={"command": "python3 -m unittest -q"}),
    dict(type="tool_result", callId="a", status="completed", result="Ran 4 tests in 0.01s\n\nOK"),
    dict(type="status", phase="step_end", usage={"inputTokens": 123}),
    dict(type="final", sessionId="s", reason={"kind": "completed"}, text="Done"),
]
m = dsh_session(None, events)
assert m["test_runs"] == [4] and m["answer"] and m["outcome"] == "completed"
assert len(m["rounds"]) == 1 and m["usage"][0]["input"] == 123
assert not dsh_session(None, events[:-1])["answer"]
assert not dsh_session(None, events + [{"type": "error"}])["answer"]
for key, value in [("callId", "b"), ("status", "error"), ("truncated", True), ("result", "FAILED")]:
    changed = events.copy()
    changed[3] = {**events[3], key: value}
    assert not any(dsh_session(None, changed)["test_runs"])
