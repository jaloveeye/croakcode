import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from requirements import HERE, configure
from requirements_summary import row, exploration


class Tracking(unittest.TestCase):
    def test_exploration_stops_before_first_edit_batch(self):
        read = dict(tool="read",key="a")
        profiles = [dict(actions=[read,dict(tool="grep",key="a")]),dict(actions=[read]),
                    dict(actions=[read,dict(tool="edit")]),dict(actions=[read])]
        self.assertEqual(exploration(profiles),dict(before_edit=3,repeated=1))

    def test_missing_review_is_not_a_control(self):
        with TemporaryDirectory() as tmp:
            path = Path(tmp)/"2-review.json"
            profile = dict(settings=dict(max_tokens=1536,temperature=0),tools=["read"],roles="ut")
            data = dict(report=dict(kind="next",scenario="repository",path_variant="A",sandbox_error=False),
                        judge={},profiles=[profile]*9,requestLimit=48,thinking="off",tracking=1,denied=[],
                        requests=9,timings=[dict(enableThinking=False)]*9,finishes=["stop"]*9)
            for checkpoints in ([],[8]):
                path.write_text(json.dumps(dict(data,reviews=checkpoints)))
                with self.assertRaisesRegex(ValueError,"Unexpected review delivery"):
                    row(path)

    def test_fixture_allows_todo(self):
        with TemporaryDirectory(dir=HERE.parent) as tmp:
            bridge = configure(Path(tmp))
            allowed = next(line for line in bridge.read_text().splitlines() if line.startswith("const allowed = "))
            self.assertIn("todowrite",json.loads(allowed.split(" = ")[1]))

    def test_denial_cannot_score_as_no_effect(self):
        with TemporaryDirectory() as tmp:
            path = Path(tmp)/"2-track.json"
            path.write_text(json.dumps(dict(report=dict(kind="next",scenario="repository",path_variant="A"),
                judge={},profiles=[],requestLimit=48,thinking="off",tracking=1,denied=["todowrite"])))
            with self.assertRaisesRegex(ValueError,"Todo permission denied"):
                row(path)


if __name__=="__main__":
    unittest.main()
