"""Benchmark the repository's own unittest result consumers in a disposable checkout."""
from pathlib import Path

PROMPT = """이 저장소의 평가기 버그를 수정해. 먼저 python3 -m unittest -q 로 실패를 재현하고, 수정한 뒤 같은 명령으로 검증해. 다른 셸 명령은 쓰지 마.
- 여러 unittest 실행 로그가 이어지면 마지막 Ran N test 또는 Ran N tests 줄과 그 다음 비어 있지 않은 줄만 한 쌍으로 판정해. 시간 표기(in ...s)는 선택 사항이고 CRLF도 지원해. 상태 줄은 공백을 제외하고 정확히 OK여야 해. 마지막 실패·누락·불완전한 결과는 이전 성공으로 대체하면 안 돼.
- summarize.py의 passed_tests(output)는 성공 시 마지막 건수(int), 그 외 None. judge.py의 evaluate_checkout은 같은 판정 함수를 재사용하고 기존의 프로세스 종료 코드 0 및 4건 이상 조건을 유지해. judge는 실패라도 마지막 건수를 알면 test_count에 보존해. 기존 공개 API와 다른 채점 조건을 유지해.
- judge.py, summarize.py, test_results.py만 수정해. 제공한 테스트를 그대로 유지하고 서로 다른 회귀 테스트를 두 개 이상 추가해. 외부 패키지는 쓰지 마. 마지막에 검증 결과를 알려줘."""
TARGETS = ("judge.py", "summarize.py", "test_results.py")
TESTS = '''import unittest
from summarize import passed_tests


class TestResults(unittest.TestCase):
    def test_single(self):
        self.assertEqual(passed_tests("Ran 1 test in 0.1s\\n\\nOK\\n"), 1)

    def test_latest_failure(self):
        output = "Ran 8 tests\\nOK\\nRan 4 tests\\nFAILED (failures=1)"
        self.assertIsNone(passed_tests(output))

    def test_latest_count(self):
        self.assertEqual(passed_tests("Ran 7 tests\\nOK\\nRan 5 tests\\nOK"), 5)
'''


# Inject just the two legacy parser defects, never the fixed implementation.
LEGACY_JUDGE = r"""    match = re.search(r"Ran (\d+) tests?", tests_output)
    test_count = int(match.group(1)) if match else None
    tests = tests_run is not None and tests_run.returncode == 0 and (test_count or 0) >= 4
"""
LEGACY_SUMMARY = r"""    match = TEST_COUNT.search(output)
    return int(match.group(1)) if match and re.search(r"^OK\s*$", output, re.MULTILINE) else None
"""


def source():
    root = Path(__file__).parent
    judge = (root / "judge.py").read_text()
    summary = (root / "summarize.py").read_text()
    judge = judge[:judge.index("def parse_tests(")] + judge[judge.index("def evaluate_checkout("):]
    start = judge.index("    test_count, ok = parse_tests(")
    judge = judge[:start] + LEGACY_JUDGE + judge[judge.index("    return {", start):]
    summary = summary.replace("from judge import evaluate_checkout, parse_tests", "from judge import evaluate_checkout")
    summary = summary.replace("BLOCKED_FILE =", r'TEST_COUNT = re.compile(r"\bRan (\d+) tests?\b")' + "\nBLOCKED_FILE =", 1)
    start = summary.index("    count, ok = parse_tests(")
    summary = summary[:start] + LEGACY_SUMMARY + summary[summary.index("\n\ndef next_session", start):]
    return {"run.py": (root / "run.py").read_text(), "judge.py": judge, "summarize.py": summary,
            "test_results.py": TESTS}


# Public example from the task contract. Keep it outside the editable tests so
# it never counts toward the two new methods required by the independent judge.
COUNTEREXAMPLE = r'''import unittest
from pathlib import Path
from subprocess import CompletedProcess
from tempfile import TemporaryDirectory
from unittest.mock import patch

import judge
from run import setup


class TestFailureCount(unittest.TestCase):
    def test_failed_run_keeps_latest_count(self):
        with TemporaryDirectory() as directory:
            checkout = Path(directory)
            setup(checkout)
            for status in ("FAILED", ""):
                with self.subTest(status=status):
                    output = "Ran 13 tests\nOK\nRan 6 tests\n" + status
                    result = CompletedProcess([], 0, stdout="", stderr=output)
                    with patch.object(judge, "run_python", return_value=result), \
                         patch.object(judge, "check_cli", return_value=True):
                        report = judge.evaluate_checkout(checkout)
                    self.assertEqual(report["test_count"], 6)
                    self.assertFalse(report["tests"])
'''
