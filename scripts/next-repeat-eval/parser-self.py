"""Positive and negative controls; only known fixture code is run by this self-test."""
from pathlib import Path
from tempfile import TemporaryDirectory
from parser_task import source, TARGETS
from parser_grade import evaluate
from judge import check_scope
from run import setup

with TemporaryDirectory() as tmp:
    project = Path(tmp)
    files = source()
    setup(project, source=files)
    baseline = evaluate(project)
    assert baseline["test_count"] == 3 and not baseline["passed"], baseline
    assert baseline.get("failed_case"), baseline
    for name in ("judge.py", "summarize.py"):
        (project / name).write_text(Path(__file__).with_name(name).read_text())
    tests = project / "test_results.py"
    tests.write_text(tests.read_text() + '''
    def test_empty(self):
        self.assertIsNone(passed_tests(""))

    def test_incomplete(self):
        self.assertIsNone(passed_tests("Ran 5 tests"))
''')
    result = evaluate(project)
    assert result["passed"], result
    assert check_scope(project, None, files, TARGETS)[0]
    (project / "run.py").write_text("changed")
    assert not check_scope(project, None, files, TARGETS)[0]
    print("baseline:", baseline, "reference:", result)
