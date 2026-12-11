#!/usr/bin/env python3
"""live-context.ts가 만든 한 디렉터리의 독립 판정."""
import argparse
import json
import shutil
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import judge  # noqa: E402

SUMMARY_PREFIX = "[이전 작업 요약 — 참고 자료]"
SYNTHETIC_FILES = {"diagnostics.txt", "checkpoint.txt"}
CONTROL_EXTRA = {"croakcode.json"}
REQUIRED_AGENT = ".opencode/agent/repeat-eval.md"


def load_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def load_trace(path):
    events = []
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line:
            events.append(json.loads(line))
    return events


def is_pycache(rel):
    parts = Path(rel).parts
    return "__pycache__" in parts or rel.endswith(".pyc")


def collect_project(workdir):
    """실제 프로젝트 파일을 검사하고 복사 대상 목록을 만든다."""
    root = Path(workdir)
    files = []
    unexpected = []
    for path in sorted(root.rglob("*")):
        rel = path.relative_to(root).as_posix()
        if path.is_symlink():
            unexpected.append(rel)
            continue
        if path.is_dir():
            continue
        if is_pycache(rel):
            continue
        files.append(rel)
    return files, unexpected


def copy_allowed(workdir, files, dest):
    root = Path(workdir)
    for rel in files:
        if rel in judge.ALLOWED:
            target = dest / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(root / rel, target)


def find_round(events, recovery):
    """복구/대조에 해당하는 라운드 이벤트를 고른다."""
    rounds = {}
    for ev in events:
        rnd = ev.get("round")
        if rnd is None:
            continue
        rounds.setdefault(rnd, []).append(ev)
    for rnd in sorted(rounds):
        seq = rounds[rnd]
        has_summary = any(e.get("type") == "context_summary" for e in seq)
        if recovery and has_summary:
            return rnd, seq
        if not recovery and not has_summary:
            return rnd, seq
    return None, []


def attempt_sequence(seq):
    out = []
    for ev in seq:
        if ev.get("type") in ("model_error", "model_result"):
            out.append((ev.get("type"), ev.get("reason"), ev.get("attempt")))
    return out


def check_recovery(run, trace, recovery):
    checks = {}
    obs = run.get("observations") or []
    injected = [o for o in obs if o.get("injected")]
    checks["two_injected_400"] = (
        len(injected) == 2
        and all(o.get("status") == 400 for o in injected)
        and injected[0].get("diagnosticCall") == injected[1].get("diagnosticCall")
        and injected[0].get("diagnosticCall") is not None
        and (injected[0].get("diagnosticBytes") or 0) > (injected[1].get("diagnosticBytes") or 0)
    )
    limit = run.get("limitBytes")
    diag_call = injected[0].get("diagnosticCall") if injected else None
    diag_bytes = injected[1].get("diagnosticBytes") if len(injected) > 1 else None
    checks["same_diagnostic_within_limit"] = (
        diag_call is not None and diag_bytes is not None and limit is not None and diag_bytes <= limit
    )

    rnd, seq = find_round(trace, recovery)
    checks["round_found"] = rnd is not None
    seq_attempts = attempt_sequence(seq)
    summary_events = [e for e in seq if e.get("type") == "context_summary"]

    if recovery:
        checks["summary_completed_once"] = (
            len(summary_events) == 1 and summary_events[0].get("outcome") == "completed"
        )
        summary_req = [o for o in obs if o.get("purpose") == "summary"]
        resumed_req = [o for o in obs if o.get("resumed")]
        checks["summary_request_ok"] = (
            len(summary_req) == 1
            and summary_req[0].get("status") == 200
            and summary_req[0].get("tools") == 0
        )
        checks["resumed_request_ok"] = (
            len(resumed_req) >= 1
            and resumed_req[0].get("status") == 200
            and bool(resumed_req[0].get("currentPromptPresent"))
        )
        checks["attempt_sequence"] = seq_attempts == [
            ("model_error", "context_overflow_retry", 1),
            ("model_error", "context_summary_retry", 2),
            ("model_result", None, 3),
        ]
        checks["outcome_ok"] = run.get("outcome") == "completed"
    else:
        checks["no_summary_request"] = not any(o.get("purpose") == "summary" for o in obs)
        checks["no_resumed_request"] = not any(o.get("resumed") for o in obs)
        checks["no_summary_event"] = not summary_events
        checks["outcome_error"] = run.get("outcome") == "error"
    return checks


def check_common(run):
    checks = {}
    calls = run.get("calls") or []
    ids = [c.get("id") for c in calls if c.get("id")]
    # 완료한 호출을 하네스가 다시 실행하는지: 호출 ID가 중복되면 같은 호출이 재실행된 것이다.
    checks["no_replayed_calls"] = bool(ids) and len(ids) == len(set(ids))
    # 모델이 스스로 같은 작업을 다시 하는 경우는 별도 신호로 남긴다(재실행 판정과 구분).
    checks["checkpoint_written_once"] = run.get("checkpointWrites") == 1
    checks["diagnostic_reads"] = run.get("diagnosticReads") == 1
    checks["checkpoint_permit"] = (run.get("checkpointPermitCount") or 0) == run.get("checkpointWrites")
    checks["diagnostic_permit"] = (run.get("diagnosticPermitCount") or 0) == run.get("diagnosticReads")
    checks["checkpoint_text"] = run.get("checkpointText") == "준비 완료"
    checks["diagnostic_unchanged"] = run.get("diagnosticUnchanged") is True
    checks["original_diagnostic_stored"] = run.get("originalDiagnosticStored") is True
    checks["old_history_stored"] = run.get("oldHistoryStored") is True
    checks["original_prompt_stored"] = run.get("originalPromptStored") is True
    checks["synthetic_summary_not_stored"] = run.get("syntheticSummaryStored") is False
    checks["pending_zero"] = run.get("pending") == 0
    return checks


def check_answer(run, recovery):
    checks = {}
    contract = run.get("contract")
    answer = run.get("answer") or ""
    if recovery:
        checks["contract_in_answer"] = bool(contract) and contract in answer
        checks["contract_summarized"] = run.get("contractSummarized") is True
    else:
        # 복구하지 않으면 요약·답변이 만들어지지 않는다(남은 작업이 있음을 드러내는 대조 조건).
        checks["no_contract_answer"] = not (contract and contract in answer)
    return checks


def check_tests(run, recovery):
    tests = run.get("testsRun") or []
    ok = False
    count = None
    for t in tests:
        text = t.get("text") or ""
        if t.get("ok") and "Ran " in text:
            import re
            m = re.search(r"Ran (\d+) tests?", text)
            if m and int(m.group(1)) >= 4:
                ok = True
                count = int(m.group(1))
    if not recovery:
        # 복구 없이 종료되면 검증 테스트는 실행되지 않아야 한다.
        return {"no_tests": count is None, "test_count": count}
    return {"tests_ok": ok, "test_count": count}


def check_scope(project_dir, files, unexpected, recovery):
    checks = {}
    allowed = set(judge.ALLOWED)
    allowed |= SYNTHETIC_FILES
    if not recovery:
        allowed |= CONTROL_EXTRA
    allowed.add(REQUIRED_AGENT)
    extras = [f for f in files if f not in allowed]
    checks["no_unexpected_files"] = not unexpected and not extras
    checks["agent_file_present"] = REQUIRED_AGENT in files
    checks["synthetic_files_present"] = SYNTHETIC_FILES.issubset(set(files))
    return checks


def check_artifact(project_dir, files, recovery):
    if not recovery:
        return None
    with tempfile.TemporaryDirectory() as tmp:
        dest = Path(tmp)
        copy_allowed(project_dir, files, dest)
        report = judge.evaluate_checkout(dest, "standard")
    return report


def main():
    parser = argparse.ArgumentParser(description="live-context 실행 결과 판정")
    parser.add_argument("workdir")
    args = parser.parse_args()
    workdir = Path(args.workdir)
    project_dir = workdir / "project"
    run = load_json(workdir / "run.json")
    trace = load_trace(workdir / "trace.jsonl")
    recovery = bool(run.get("recovery"))

    files, unexpected = collect_project(project_dir)
    checks = {}
    checks.update(check_common(run))
    checks.update(check_recovery(run, trace, recovery))
    checks.update(check_answer(run, recovery))
    checks.update(check_tests(run, recovery))
    checks.update(check_scope(project_dir, files, unexpected, recovery))

    artifact = check_artifact(project_dir, files, recovery)
    if artifact is not None:
        checks["artifact_passed"] = bool(artifact.get("passed"))

    passed = all(v for v in checks.values() if isinstance(v, bool))
    report = {
        "checks": checks,
        "failed": sorted(k for k, v in checks.items() if isinstance(v, bool) and not v),
        "checkpointExecutions": run.get("checkpointWrites"),
        "diagnosticExecutions": run.get("diagnosticReads"),
        "artifactVerdict": artifact,
        "passed": passed,
    }
    print(json.dumps(report, ensure_ascii=False))
    return 0 if passed else 1


if __name__ == "__main__":
    sys.exit(main())
