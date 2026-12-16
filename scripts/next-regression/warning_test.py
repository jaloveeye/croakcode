import unittest
from warning_summary import score, KEY


def fixture():
    profiles=[dict(actions=[],settings=dict(temperature=0,max_tokens=1536),history="h",tools=["edit"])]
    for name in ("edit","read","shell","read"):
        profiles.append(dict(profiles[0],actions=[dict(tool=name,key=KEY)]))
    return dict(fork=dict(at=28,changed=["tui.ts"],fileHash="a"),report=dict(rounds=[32],timeout=False,
        sandbox_error=False,test_runs=[1,1],outcome="tool_round_limit"),requests=33,tracking=1,
        states=[dict(fileHash="a")]*29+[dict(fileHash="b")]*4,warnings=[8,4],profiles=profiles,
        timings=[dict(hints=[] if j else ["진행 안내"],enableThinking=False,input=10,output=2,ms=5) for j in range(5)],
        finishes=["tool_calls"]*4+["stop"],judge=dict(symptoms={},added=False,tests=True,catches=False),
        selected="fixture",limitReached=False,passed=False)


class WarningTest(unittest.TestCase):
    def test_recheck(self):
        result=score(fixture(),2,"early")
        self.assertEqual((result["changed"],result["checks"],result["verified"]),("29","31",True))

    def test_same_batch_not_separate(self):
        data=fixture()
        data["states"][31:]=[dict(fileHash="new")]*2
        self.assertFalse(score(data,2,"early")["rechecked"])

    def test_reject_duplicate_notice(self):
        data=fixture()
        data["timings"][3]["hints"]=["진행 안내"]
        with self.assertRaisesRegex(ValueError,"notice"):
            score(data,2,"early")

    def test_reject_truncated(self):
        data=fixture()
        data["finishes"][1]="length"
        with self.assertRaisesRegex(ValueError,"truncated"):
            score(data,2,"early")
