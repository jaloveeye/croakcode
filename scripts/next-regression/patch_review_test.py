import unittest
from patch_review import candidates, messages, excerpts, FIX, show
from patch_review_summary import score


class Review(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pairs=candidates()

    def test_same_tests_different_implementation(self):
        self.assertEqual(len(self.pairs),10)
        for k in ("toast","rule","select"):
            full=self.pairs["full_"+k]
            self.assertEqual(full[1],self.pairs[k][1])
            self.assertNotEqual(full[0],self.pairs[k][0])
            self.assertEqual(full[0],show(FIX,"tui.ts"))

    def test_only_candidate_context_is_appended(self):
        for pair in self.pairs.values():
            before=messages(pair)
            after=messages(pair,True)
            self.assertEqual(before[0],after[0])
            self.assertEqual(after[1]["content"],before[1]["content"]+excerpts(pair[0]))
            for fragment in excerpts(pair[0]).split("발췌\n")[1].split("\n...\n"):
                self.assertIn(fragment,pair[0])
            self.assertNotIn(FIX,after[1]["content"])

    def test_abstention_and_invalid_are_not_correct(self):
        grade=dict(passed=False,symptoms=dict(rule=False,coordinate=False,toast=True,select=True))
        for labels in (None,dict(verdict="unsure")):
            row=score(1,"x",grade,dict(selected="a",labels=labels,finish="stop"))
            self.assertFalse(row["correct"])
            self.assertFalse(row["exact"])

    def test_distinguish_overall_and_item_correctness(self):
        grade=dict(passed=False,symptoms=dict(rule=False,coordinate=False,toast=True,select=True))
        labels=dict(verdict="reject",rule="no",coordinate="yes",toast="yes",select="yes")
        row=score(1,"x",grade,dict(selected="a",labels=labels,finish="stop"))
        self.assertTrue(row["correct"])
        self.assertEqual(row["errors"],"coordinate")
