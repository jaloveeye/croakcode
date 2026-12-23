import unittest
from change_state_summary import score, KEY


class ChangeStateTests(unittest.TestCase):
    def setUp(self):
        profile = dict(settings=dict(temperature=0,max_tokens=1536),history="h",actions=[])
        self.data = dict(fork=dict(at=1,changed=["tui.ts"],fileHash="a"),requests=3,
            report=dict(rounds=[32],timeout=False,sandbox_error=False,test_runs=[1],changed=["tui.ts"],
                        outcome="completed"),judge=dict(symptoms={},tests=True,added=False,catches=False,probes={}),
            limitReached=False,tracking=1,states=[dict(changed=[]),dict(fileHash="a"),dict(fileHash="a")],
            profiles=[profile,dict(profile,actions=[dict(tool="shell",key=KEY)])],
            timings=[dict(hints=["변경 후 검사 안내"],enableThinking=False,input=10,output=1,ms=5)]*2,
            finishes=["tool_calls","stop"],selected="fixture",passed=False)

    def test_only_live_suffix_counts(self):
        result=score(self.data,2,"state")
        self.assertEqual((result["requests"],result["checks"],result["input_tokens"]),(2,"1=ok",20))
        for key in ["profiles","timings","finishes"]:
            self.data[key]=[self.data[key][0]]+self.data[key]
        self.assertEqual(score(self.data,1,"hint")["input_tokens"],20)

    def test_initial_check_is_not_a_recheck(self):
        self.data["states"][0] = dict(changed=["tui.ts"],fileHash="a")
        self.data["profiles"].reverse()
        result = score(self.data,2,"evidence")
        self.assertEqual(result["checks"],"")
        self.data["report"]["test_runs"]=[None]
        with self.assertRaisesRegex(ValueError,"Unverified starting check"):
            score(self.data,2,"evidence")

    def test_reject_wrong_state(self):
        self.data["states"][1]["fileHash"]="b"
        with self.assertRaisesRegex(ValueError,"Invalid fork"):
            score(self.data,2,"state")

    def test_check_not_in_continuation(self):
        self.data["report"]["test_runs"]=[1,1]
        with self.assertRaisesRegex(ValueError,"Cannot align"):
            score(self.data,2,"state")


if __name__=="__main__":
    unittest.main()
