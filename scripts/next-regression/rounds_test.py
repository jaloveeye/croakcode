import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from rounds_summary import score


class RoundScoring(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name)/"2-64.json"
        def profile(*names):
            return dict(actions=[dict(tool=name,key=name) for name in names],
                        settings=dict(max_tokens=1536,temperature=0),system="s",task="t",schema="a")
        profiles = [profile(),profile()] + [profile("read") for _ in range(31)] + [
            profile("edit","edit"),profile("read","shell","edit")]
        n = len(profiles)
        self.data = dict(report=dict(kind="next",scenario="repository",path_variant="A",sandbox_error=False,
                         rounds=[64],changed=[],test_runs=[],tool_errors=0,scope=False,extras=False,claim=None,
                         outcome="completed",timeout=False,seconds=1),judge={},profiles=profiles,requestLimit=80,
                         thinking="off",tracking=0,denied=[],requests=n,timings=[dict(enableThinking=False)]*n,
                         finishes=["stop"]*2+["tool_calls"]*33,usage=dict(reported=n,input=1,output=2),
                         todos=[],limitReached=False,passed=False,selected="fixture")

    def read(self):
        self.path.write_text(json.dumps(self.data))
        return score(self.path)

    def test_count_batches_not_http_or_individual_calls(self):
        result = self.read()
        self.assertEqual(result["edit_batches"],"32 33")
        for key in ("shell_after32","edit_after32","lookup_after32"):
            self.assertEqual(result[key],1)

    def test_length_retry_does_not_duplicate_read(self):
        self.data["profiles"][2]["results"] = self.data["profiles"][3]["results"] = [dict(key="a")]
        self.data["finishes"][2] = "length"
        result = self.read()
        self.assertEqual((result["batches"],result["first_edit"]),(32,31))

    def test_reject_wrong_effective_ceiling(self):
        self.data["report"]["rounds"]=[32]
        with self.assertRaisesRegex(ValueError,"Unverified cap"):
            self.read()

    def test_reject_missing_batch(self):
        self.data["profiles"][-1]["actions"]=[]
        with self.assertRaisesRegex(ValueError,"Unmatched tool"):
            self.read()


if __name__=="__main__":
    unittest.main()
