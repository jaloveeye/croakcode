"""Only bundled, trusted controls are executed by these tests."""
import tempfile
from pathlib import Path
import unittest

from benchmark import plan, score
from judge import check_scope
from run import setup
from workload import BASE, TASKS, task
from workload_grade import grade


class Workloads(unittest.TestCase):
    def project(self, name, changes=None):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        source, targets, _, _ = task(name)
        setup(root, source={**source, **(changes or {})})
        return root, source, targets

    def test_plan(self):
        order = list(plan(TASKS, 2))
        self.assertEqual(len(set(order)), 36)
        self.assertEqual(order[0][2], order[19][2])
        for name in TASKS:
            root, source, targets = self.project(name)
            self.assertEqual(check_scope(root, None, source, targets)[0], not targets)
            (root / "unexpected.txt").write_text("extra")
            self.assertFalse(check_scope(root, None, source, targets)[0])

    def test_json(self):
        for name, correct in [("understand", '{"subtotal":11,"return":14}'),
                              ("trace", '["app.py:checkout","order.py:invoice","prices.py:total"]')]:
            self.assertTrue(grade(None, name, correct)["passed"])
            self.assertFalse(grade(None, name, "[]")["answer_match"])
            self.assertFalse(grade(None, name, "answer " + correct)["valid_json"])

    def test_changes(self):
        solutions = {
            "bug": BASE["prices.py"],
            "feature": "def total(items, *, coupon=0):\n    return max(0,sum(r['price']*r.get('qty',1) for r in items)-coupon)\n",
            "refactor": "def line_total(row): return row['price']*row.get('qty',1)\ndef total(items): return sum(map(line_total,items))\n",
        }
        for name, solution in solutions.items():
            self.assertFalse(grade(self.project(name)[0], name, "")["passed"])
            root = self.project(name, {"prices.py": solution})[0]
            self.assertTrue(grade(root, name, "")["passed"])

    def test_mutations(self):
        for meaningful in (False, True):
            body = BASE["test_prices.py"]
            for i, (rows, value) in enumerate([([{"price": 3}], 3), ([{"price": 3, "qty": 0}], 0),
                                                ([{"price": 1}, {"price": 2}], 3)]):
                expr = f"total({rows})" if meaningful else str(value)
                body += f"\n    def test_{i}(self): self.assertEqual({expr}, {value})\n"
            root = self.project("tests", {"test_prices.py": body})[0]
            self.assertEqual(grade(root, "tests", "")["passed"], meaningful)

    def test_chain(self):
        root, source, targets = self.project("chain")
        self.assertFalse(grade(root, "chain", "")["passed"])
        for i, file in enumerate(targets, 1):
            body = source[file].replace("apply(x):", f"apply(x, *, trace=None):\n    if trace is not None: trace.append({i})")
            (root / file).write_text(body.replace(f"forward(x + {i})", f"forward(x + {i}, trace=trace)"))
        self.assertTrue(grade(root, "chain", "")["passed"])
        (root / "stage5.py").write_text(source["stage5.py"])
        self.assertFalse(grade(root, "chain", "")["passed"])

    def test_incomplete_and_repeated(self):
        report = dict(kind="next", scenario="bug", path_variant="A", sandbox_error=False, claim="RESULT=PASS",
                      scope=True, outcome="completed", exit=0, timeout=False, answer=True, tool_errors=0,
                      seconds=1, first_change=None, test_runs=[1])
        def batch(key):
            return dict(actions=[dict(tool="read", key=key)], results=[dict(key=key)])
        d = dict(report=report, profiles=[batch(k) for k in "abab"], requests=4, usage=dict(reported=0),
                 selected="fixture", passed=False, verified=True, judge={"passed": False}, limitReached=False,
                 thinking="off", requestLimit=32, maxTokens=1536)
        row = score(d, "bug", "next", "A")
        self.assertEqual((row["false_pass"], row["repeat_batches"], row["input"]), (1, 1, None))
        with self.assertRaises(ValueError):
            score(d, "bug", "next", "B")


if __name__ == "__main__":
    unittest.main()
