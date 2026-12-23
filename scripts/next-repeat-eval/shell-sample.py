"""Measure output variation in fresh copies of the unmodified parser fixture."""
import hashlib
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory

from parser_task import source
from run import setup


for trial in range(1, 11):
    with TemporaryDirectory() as root:
        project = Path(root) / "next-1" / "project"
        project.mkdir(parents=True)
        setup(project, source=source())
        result = subprocess.run(["python3", "-m", "unittest", "-q"], cwd=project,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=15)
        output = f"exit={result.returncode}\n{result.stdout.rstrip()}"
        elapsed = re.findall(r"^Ran 3 tests in ([0-9.]+s)$", output, re.M)
        if len(elapsed) != 1 or output.count(root) != 2 or not output.endswith("FAILED (failures=2)"):
            raise ValueError("Unexpected fixture output")
        stable = output.replace(root, "TMP")
        print(trial, elapsed[0], hashlib.sha256(stable.encode()).hexdigest()[:16])
