import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from after_summary import row


class Evidence(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name)/"chain-2-hint.json"
        profile = dict(tools=["edit"],actions=[],task="p",system="s",schema="t",
                       settings=dict(max_tokens=1536,temperature=0))
        timing = dict(enableThinking=False,hints=[])
        self.data = dict(profiles=[profile]*3,changes=[0,1,8],trigger=2,requests=3,
                         timings=[timing,dict(timing,hints=["변경 후 검사 안내"]),timing],
                         checks=[dict(request=2,changed=1),dict(request=3,changed=8)],
                         finishes=["tool_calls"]*3,requestLimit=48,thinking="off",
                         selected="local",usage=dict(reported=0),passed=False,limitReached=False,
                         judge=dict(passed=True),report=dict(scenario="chain",kind="next",
                         path_variant="A",sandbox_error=False,test_runs=[1,1],required=8,scope=True,
                         changed=list(range(8)),exit=1,claim="RESULT=PASS",outcome="tool_round_limit",
                         timeout=False,seconds=10))

    def score(self):
        self.path.write_text(json.dumps(self.data))
        return row(self.path)

    def test_partial_and_full_do_not_override_cli_failure(self):
        result = self.score()
        self.assertTrue(result["partial_pass"] and result["full_pass"] and result["evidence"])
        self.assertFalse(result["passed"])
        self.assertEqual(result["intervening"],0)

    def test_unmatched_permits_are_not_verification(self):
        self.data["report"]["test_runs"] = [1]
        result = self.score()
        self.assertIsNone(result["full_pass"])
        self.assertFalse(result["evidence"])

    def test_missing_hint_invalidates_trial(self):
        self.data["timings"][1]["hints"] = []
        with self.assertRaises(ValueError):
            self.score()


if __name__ == "__main__":
    unittest.main()
