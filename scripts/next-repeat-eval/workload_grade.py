"""Offline-only acceptance checks. Never import candidate modules in the orchestrator."""
import json
from judge import evaluate_checkout, parse_tests, run_python
from parser_grade import evaluate, test_methods
from workload import BASE, READ_ONLY, task

PRICES = """
import prices
from copy import deepcopy
rows = [{'price': 4, 'qty': 0}, {'price': 11}, {'price': 7, 'qty': 3}]
before = deepcopy(rows)
assert prices.total([]) == 0
assert prices.total(rows) == 32
assert prices.total([{'price': 23, 'qty': 0}]) == 0
assert rows == before
"""
EXTRA = {
    "bug": "",
    "feature": """
assert prices.total(rows, coupon=7) == 25
assert prices.total(rows, coupon=88) == 0
assert prices.total([], coupon=1) == 0
assert rows == before
try:
    prices.total(rows, 1)
except TypeError:
    pass
else:
    raise AssertionError()
""",
    "refactor": """
from unittest.mock import patch
assert [prices.line_total(row) for row in rows] == [0, 11, 21]
with patch.object(prices, 'line_total', return_value=9) as spy:
    assert prices.total(rows) == 27
    assert [c.args[0] for c in spy.call_args_list] == rows
assert rows == before
""",
}
CHAIN = """
from importlib import import_module
from inspect import signature, Parameter
from pipeline import run
from unittest.mock import patch
assert run(12) == 48
for i in range(1, 9):
    apply = import_module('stage'+str(i)).apply
    param = signature(apply).parameters['trace']
    assert param.kind == Parameter.KEYWORD_ONLY and param.default is None
    if i < 8:
        with patch.object(import_module('stage'+str(i)), 'forward', return_value=100) as spy:
            probe = []
            assert apply(2, trace=probe) == 100
            spy.assert_called_once_with(2 + i, trace=probe)
            assert probe == [i] and spy.call_args.kwargs['trace'] is probe
    for x in (-10, 61):
        trace = ['start']
        assert apply(x, trace=trace) == apply(x) == x + sum(range(i, 9))
        assert trace == ['start', *range(i, 9)]
"""


def grade(project, name, answer):
    if name in READ_ONLY:
        expected = {"return": 14, "subtotal": 11} if name == "understand" else [
            "app.py:checkout", "order.py:invoice", "prices.py:total"]
        try:
            actual = json.loads(answer)
            valid = json.dumps(actual, sort_keys=True) == json.dumps(expected, sort_keys=True)
        except (ValueError, RecursionError):
            return {"passed": False, "valid_json": False, "answer_match": None}
        return {"passed": valid, "valid_json": True, "answer_match": valid}
    if name == "multi-file":
        return evaluate_checkout(project)
    if name == "parser":
        return evaluate(project)
    result = run_python(project, "-m", "unittest", "-q")
    count, ok = parse_tests(result.stderr + result.stdout if result else "")
    checks = {"tests": bool(result and not result.returncode and ok and (count or 0) >= task(name)[3])}
    if name == "tests":
        try:
            methods = test_methods((project / "test_prices.py").read_text())
        except SyntaxError:
            methods = {}
        checks["preserved"] = test_methods(BASE["test_prices.py"]).items() <= methods.items()
        for key, expr in {"missing": "sum(r['price'] * r.get('qty', 0) for r in items)",
                          "zero": "sum(r['price'] * (r.get('qty') or 1) for r in items)",
                          "accumulate": "sum(r['price'] * r.get('qty', 1) for r in items[:1])"}.items():
            (project / "prices.py").write_text("def total(items):\n    return " + expr + "\n")
            mutant = run_python(project, "-m", "unittest", "-q")
            checks[key] = bool(mutant and mutant.returncode == 1 and "FAIL:" in mutant.stderr)
    else:
        hidden = run_python(project, "-c", CHAIN if name == "chain" else PRICES + EXTRA[name])
        checks["held_out"] = bool(hidden and hidden.returncode == 0)
    return dict(checks, test_count=count, passed=all(checks.values()))
