"""Held-out cases. Mounted in the independent judge only, never in the agent workspace."""
import ast
import re
from judge import run_python
from parser_task import TESTS

CASES = """
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from summarize import passed_tests
import judge
from tempfile import TemporaryDirectory
from run import setup

tmp = TemporaryDirectory()
checkout = Path(tmp.name)
setup(checkout)
cases = [
    ("Ran 12 tests in 0.020s\\n\\nOK\\nRan 1 test\\nOK", 1, True),
    ("Ran 9 tests\\nOK\\nRan 4 tests\\nFAILED (errors=1)", 4, False),
    ("Ran 6 tests\\nOK\\nRan 5 tests in 0.10s\\n", 5, False),
    ("Ran 2 tests\\nOK\\nRan 11 tests in 1.2s\\r\\n  \\r\\n OK \\r\\n", 11, True),
    ("Ran 4 tests\\nOK (skipped=1)", 4, False),
    ("Ran 7 tests\\nFAILED\\nOK", 7, False),
    ("Ran 0 tests\\nOK", 0, True),
    ("OK", None, False),
    ("Ran 4 tests\\nOK\\n", 4, True),
]
for index, (log, count, ok) in enumerate(cases, 1):
    assert passed_tests(log) == (count if ok else None), f"case-{index}:summary"
    for code in [0, 1]:
        result = SimpleNamespace(returncode=code, stdout="", stderr=log)
        with patch.object(judge, "run_python", return_value=result), patch.object(judge, "check_cli", return_value=True):
            report = judge.evaluate_checkout(checkout)
        assert report["test_count"] == count, f"case-{index}:count"
        assert report["tests"] == (ok and code == 0 and count >= 4), f"case-{index}:status-{code}"
"""


def test_methods(text):
    return {n.name: ast.dump(n) for n in ast.walk(ast.parse(text))
            if isinstance(n, ast.FunctionDef) and n.name.startswith("test_")}


def evaluate(project):
    original = test_methods(TESTS)
    try:
        current = test_methods((project / "test_results.py").read_text())
    except SyntaxError:
        current = {}
    preserved = original.items() <= current.items() and len(current) >= len(original) + 2
    checks = run_python(project, "-c", CASES)
    tests = run_python(project, "-m", "unittest", "-q")
    output = tests.stderr + tests.stdout if tests else ""
    counts = re.findall(r"^Ran (\d+) tests?", output, re.M)
    count = int(counts[-1]) if counts else 0
    valid = bool(checks and checks.returncode == 0)
    success = bool(tests and tests.returncode == 0 and count >= 5 and re.search(r"^OK\s*$", output, re.M))
    failure = re.search(r"^AssertionError: (case-[1-9]:(?:summary|count|status-[01]))$", checks.stderr, re.M) if checks and not valid else None
    return dict(held_out=valid, failed_case=failure[1] if failure else None, preserved_and_extended=preserved, tests=success,
                test_count=count, passed=valid and preserved and success)
