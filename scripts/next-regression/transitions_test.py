import unittest
from transitions import KEY, summarize


def sample(*steps):
    profiles = [dict(actions=[dict(tool=t,key=KEY) for t in batch]) for batch in steps]
    return dict(profiles=profiles,finishes=["tool_calls"]*len(steps),report=dict(first_change=None,
                test_runs=[1 for batch in steps if "shell" in batch]),judge=dict(added=False),passed=False)


class TransitionTests(unittest.TestCase):
    def test_edit_attempt_without_change(self):
        r = summarize(sample(["read","grep"],["edit"]))
        self.assertIsNone(r["changed"])
        self.assertEqual((r["lookup_before"],r["first_attempt"]),(1,2))

    def test_same_batch_not_later(self):
        r = summarize(sample(["edit"],["edit","shell"]))
        self.assertTrue(r["test_after_first"] and r["same_as_last"])
        self.assertFalse(r["test_after_last"])

    def test_baseline_only(self):
        r = summarize(sample(["shell"],["read"]))
        self.assertTrue(r["test_pass"])
        self.assertIsNone(r["test_after_first"])

    def test_refuse_unaligned_checks(self):
        data = sample(["edit"],["shell"])
        data["report"]["test_runs"]=[]
        with self.assertRaises(ValueError):
            summarize(data)


if __name__=="__main__":
    unittest.main()
