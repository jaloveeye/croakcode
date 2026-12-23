import unittest
from range_summary import summarize


class Coverage(unittest.TestCase):
    def test_overlap(self):
        def read(file, lo, hi):
            return dict(kind="read", file=file, start=lo, end=hi)
        groups = [[], [read("tui.ts", 1, 10)], [read("tui.ts", 6, 15), read("tui.test.ts", 1, 10)],
                  [read("tui.ts", 2, 3)], [dict(kind="edit"), read("tui.ts", 1, 10)], [read("tui.ts", 1, 50)]]
        data = dict(profiles=[dict(actions=batch, observed=batch) for batch in groups], requests=6,
                    judge=None, selected="test", passed=False, limitReached=False, usage=dict(reported=0),
                    report=dict(timeout=False, first_change=None, scope=False))
        row, _ = summarize(data, 1)
        self.assertEqual((row["reads"], row["lines"], row["overlap"], row["unique"]), (4, 32, 7, 25))
        self.assertEqual((row["first_edit_proposal"], row["tui_unique"]), (4, 15))


if __name__ == "__main__":
    unittest.main()
