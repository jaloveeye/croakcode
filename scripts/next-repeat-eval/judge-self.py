import json
from pathlib import Path
import subprocess
import sys
import tempfile
from run import setup

judge = Path(__file__).with_name("judge.py")
with tempfile.TemporaryDirectory(prefix="cceval-judge-") as tmp:
    project = Path(tmp)
    setup(project)
    result = subprocess.run([sys.executable, "-B", str(judge), str(project)], capture_output=True, text=True)
    assert result.returncode == 1, result
    d = json.loads(result.stdout)
    assert d["test_count"] == 2 and not d["passed"], d
    p = project / "events.py"
    p.write_text(p.read_text().replace("def summarize(events):", 'def summarize(events, *, status=None):\n    if status is not None:\n        events = [row for row in events if row.get("status") == status]'))
    p = project / "main.py"
    p.write_text(p.read_text().replace("    args = parser.parse_args()", '    parser.add_argument("--status")\n    args = parser.parse_args()').replace("summarize(events)", "summarize(events, status=args.status)"))
    p = project / "test_summary.py"
    with p.open("a") as f:
        f.write('\n    def test_status(self):\n        self.assertEqual(summarize([{"duration": 2, "status": "ok"}], status="ok")["count"], 1)\n\n    def test_unknown_status(self):\n        self.assertEqual(summarize([{"duration": 2, "status": "ok"}], status="other")["count"], 0)\n')
    with (project / "README.md").open("a") as f:
        f.write("\nFilter with `python3 main.py sample.json --status ok`.\n")
    result = subprocess.run([sys.executable, "-B", str(judge), str(project)], capture_output=True, text=True)
    assert result.returncode == 0, result
    d = json.loads(result.stdout)
    assert d["test_count"] == 4 and all(d[key] for key in ["api", "cli", "tests", "scope", "docs", "passed"]), d
    (project / "sample.json").write_text("{}")
    result = subprocess.run([sys.executable, "-B", str(judge), str(project)], capture_output=True, text=True)
    assert result.returncode == 1, result
    assert not json.loads(result.stdout)["scope"], result
