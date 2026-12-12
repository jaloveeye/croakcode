"""Read a synthetic candidate on stdin. Run this only inside the offline test container."""
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

from judge import TARGETS, evaluate_checkout
from run import setup

with TemporaryDirectory() as directory:
    project = Path(directory)
    parser = sys.argv[1] == "parser"
    if parser:
        import parser_task
        import parser_grade
        setup(project, source=parser_task.source())
    else:
        setup(project)
    files = json.load(sys.stdin)
    if set(files) != (set(parser_task.TARGETS) if parser else TARGETS):
        raise ValueError("Unexpected task file set")
    for name, text in files.items():
        (project / name).write_text(text)
    if parser:
        print(json.dumps(parser_grade.evaluate(project)))
    elif sys.argv[1] == "judge":
        print(json.dumps(evaluate_checkout(project)))
    elif sys.argv[1] == "tests":
        result = subprocess.run(["python3", "-m", "unittest", "-q"], cwd=project, timeout=12,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        print(json.dumps({"code": result.returncode, "output": result.stdout[:4096].decode(errors="replace")}))
    else:
        raise ValueError("Unknown check")
