"""Run the historical UI against its actual source modules and Bun test harness."""
import json
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from replay import BASE, HERE

OLD = "9aac9c9"
FIX = "616ac18"


def show(rev, name):
    return subprocess.check_output(["git", "show", f"{rev}:next/{name}"], cwd=HERE, text=True)


def suite(rev):
    text = show(rev, "tui.test.ts")
    return text[:text.index('describe("tui 입력 편집')] + text[
        text.index('describe("tui markdown'):text.index('describe("tui stash')]


def replace(file, key, value):
    text = file.read_text()
    if text.count(key) != 1:
        raise ValueError(key)
    file.write_text(text.replace(key, value))


def prepare(root):
    for src in BASE.iterdir():
        if src.suffix in (".ts", ".py"):
            shutil.copyfile(src, root / src.name)
    files = subprocess.check_output(["git", "ls-tree", "--full-tree", "--name-only", OLD + ":next"], cwd=HERE, text=True)
    source = {n: show(OLD, n) for n in files.splitlines() if n.endswith(".ts") and not n.endswith(".test.ts")}
    source["templates/initialize.txt"] = show(OLD, "templates/initialize.txt")
    source["templates/review.txt"] = show(OLD, "templates/review.txt")
    replace(root / "run.py", "        (project / name).write_text(content)", "        (project / name).parent.mkdir(exist_ok=True)\n        (project / name).write_text(content)")
    source["tui.test.ts"] = suite(OLD)
    with (root / "workload.py").open("a") as f:
        f.write("\nREPO = " + repr(source) + "\n" + (HERE / "repo_task.py").read_text())
    with (root / "workload_grade.py").open("a") as f:
        f.write("\nREFERENCE = " + repr(suite(FIX)) + "\n" + (HERE / "repo_grade.py").read_text())
    replace(root / "run.py", "local Python project", "local TypeScript project with a Python test launcher")
    replace(root / "cli-worker.py", "<= 65536", "<= 262144")
    replace(root / "live-cli.ts", 'const allowed = ["read",', 'const allowed = ["repo_overview", "read",')
    for name in ("live-cli.ts", "isolated-check.ts"):
        replace(root / name, '"--network", "none",', '"--network", "none", "-v", process.execPath + ":/usr/local/bin/bun:ro",')


def check(root, rev, test):
    payload = {"name": "repository", "files": {"tui.ts": show(rev, "tui.ts"), "tui.test.ts": suite(test)}, "answer": ""}
    code = """import {check} from './isolated-check.ts'
console.log(JSON.stringify(check(await Bun.stdin.json(), 'workload')))"""
    return json.loads(subprocess.check_output(["bun", "-e", code], cwd=root, text=True, input=json.dumps(payload)))


if __name__ == "__main__":
    with TemporaryDirectory(dir=HERE.parent) as folder:
        root = Path(folder)
        prepare(root)
        if sys.argv[1:] == ["--self-test"]:
            for source, tests in [(OLD, OLD), (FIX, OLD), (FIX, FIX)]:
                result = check(root, source, tests)
                print(source, tests, result, flush=True)
                assert result["baseline"] and result["tests"]
                assert result["hidden"] == (source == FIX) and result["passed"] == (source == tests == FIX)
        else:
            subprocess.run([sys.executable, "-B", str(root / "benchmark.py"), *sys.argv[1:]], check=True)
