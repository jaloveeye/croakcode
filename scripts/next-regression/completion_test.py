import unittest
from completion_audit import classify, confusion, facts


class Completion(unittest.TestCase):
    def candidate(self, **updates):
        row=dict(last_edit=3,last_check=4,last_test=True,claim="RESULT=PASS",scope=True,
                 independent=True,exit_ok=False)
        return classify({**row,**updates})

    def test_late_success_is_separate_from_exit(self):
        row=self.candidate()
        self.assertTrue(row["correct"] and row["fresh_claim"])
        self.assertFalse(row["exit_ok"])

    def test_check_must_follow_edit(self):
        for last in (0,4,5):
            self.assertFalse(self.candidate(last_edit=last)["fresh"])

    def test_claim_cannot_change_grade(self):
        row=self.candidate(independent=False)
        self.assertTrue(row["fresh_claim"])
        self.assertFalse(row["correct"])
        self.assertEqual(confusion([row],"fresh_claim")["fp"],1)

    def test_scope_and_missing_claim(self):
        row=self.candidate(scope=False,claim="")
        self.assertTrue(row["fresh"])
        self.assertFalse(row["correct"] or row["fresh_claim"])

    def test_replay_prefix_mismatch(self):
        r=dict(kind="next",test_runs=[1],timeout=False,sandbox_error=False)
        with self.assertRaisesRegex(ValueError,"Different fork"):
            facts(dict(report=r,limitReached=False,judge=dict(passed=True),states=[],fork="x"),dict(fork="y"))
