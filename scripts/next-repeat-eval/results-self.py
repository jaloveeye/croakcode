"""Regression checks for the real, non-fixture evaluator."""
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from types import SimpleNamespace
from run import setup
from judge import evaluate_checkout
from summarize import passed_tests

with TemporaryDirectory() as tmp:
    project = Path(tmp)
    setup(project)
    for log, count, ok in [
        ("Ran 8 tests\nOK\nRan 4 tests\nFAILED (failures=1)", 4, False),
        ("Ran 6 tests\nOK\nRan 11 tests in 0.123s\r\n\r\n OK \r\n", 11, True),
        ("Ran 7 tests\nOK\nRan 1 test in 1.0s\n", 1, False),
        ("Ran 7 tests\nOK (skipped=1)", 7, False),
        ("Ran 4 tests\nFAILED\nOK", 4, False),
        ("Ran 0 tests\nOK", 0, True),
        ("Ran 1 test\nOK", 1, True),
        ("OK", None, False),
    ]:
        assert passed_tests(log) == (count if ok else None), log
        for code in (0, 1):
            process = SimpleNamespace(returncode=code, stdout="", stderr=log)
            with patch("judge.run_python", return_value=process), patch("judge.check_cli", return_value=True):
                report = evaluate_checkout(project)
            assert report["test_count"] == count, log
            assert report["tests"] == bool(ok and code == 0 and count >= 4), log
