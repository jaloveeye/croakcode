import unittest
from peer_paths import summarize, longest_cycle


def sequence(*batches):
    return {"trace": [
        {"request": i, "arguments": [], "results": [], "previous": [dict(kind="shell", category="test") if tool == "test"
                                     else dict(kind=tool) for tool in batch]}
        for i, batch in enumerate(batches, 2)
    ]}


class Ordering(unittest.TestCase):
    def test_repeats_require_identical_results(self):
        trace = [dict(request=i, previous=[dict(kind="grep")], arguments=[k], results=[k])
                 for i, k in enumerate("abcdeabcdeabcde", 1)]
        self.assertEqual(longest_cycle(trace), dict(start=1,end=15,length=15,period=5,repeats=3))
        trace[7]["results"] = ["different"]
        self.assertIsNone(longest_cycle(trace))

    def test_reedit_invalidates_prior_test(self):
        row = summarize(sequence(["edit"], ["test"], ["apply_patch"]))
        self.assertFalse(row["test_after_last_edit"])

    def test_parallel_not_ordered(self):
        self.assertFalse(summarize(sequence(["write", "test"]))["test_after_last_edit"])

    def test_later_batch(self):
        self.assertTrue(summarize(sequence(["write"], ["test"]))["test_after_last_edit"])

    def test_no_edit(self):
        self.assertIsNone(summarize(sequence(["test"]))["test_after_last_edit"])


if __name__ == "__main__":
    unittest.main()
