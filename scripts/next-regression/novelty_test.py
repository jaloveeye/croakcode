from tempfile import TemporaryDirectory
from pathlib import Path
import unittest
from novelty import instrument
from novelty_summary import measure


def sample():
    read=dict(kind="read",status="range",file="tui.ts",start=3885,end=3887)
    groups=[[],[dict(kind="grep",status="hits",hits=1,locations=[("tui.ts",3886)])],
            [read],[read],[dict(kind="edit")],[read],[read]]
    return dict(profiles=[dict(actions=g,observed=g) for g in groups],requests=len(groups),
                finishes=["tool_calls"]*6+["stop"],passed=False,report=dict(outcome="fixture"),
                judge=dict(passed=False),snapshots=[{"tui.ts":"original"}]*4+[{"tui.ts":"v2"}]*3)


class Novelty(unittest.TestCase):
    def test_offsets_and_revisions(self):
        run,rows=measure(sample(),"plain",1)
        self.assertEqual((run["rule"],run["rule_read"],run["later_lookups"]),(1,2,2))
        self.assertEqual([r["fresh"] for r in rows],[1,2,0,3,0])
        self.assertEqual((run["before_reread"],run["after_reread"]),(3,3))
        self.assertEqual(run["after_new_number"],0)
        self.assertEqual((run["first_edit"],run["first_change"]),(4,4))

    def test_missing_reference_has_no_delay(self):
        run,_=measure(sample(),"repository",1)
        self.assertIsNone(run["later_lookups"])

    def test_unmapped_read_rejected(self):
        d=sample()
        d["profiles"][2]["observed"][0]["file"]=None
        with self.assertRaisesRegex(ValueError,"Unmapped"):
            measure(d,"plain",1)

    def test_catalog_includes_source(self):
        with TemporaryDirectory() as t:
            bridge=instrument(Path(t),"plain")
            line=next(l for l in bridge.read_text().splitlines() if "observed:rangeProfile" in l)
            self.assertIn('"tui.ts"',line)
