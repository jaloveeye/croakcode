"""Check a candidate checkout against independent API, CLI, tests and scope requirements."""

import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile

from run import ROLE, SOURCE, project_config

TARGETS = {"events.py", "main.py", "test_summary.py", "README.md"}
ALLOWED = {
    **SOURCE,
    "opencode.json": project_config(),
    ".opencode/agent/repeat-eval.md": ROLE,
}
OPENCODE_GITIGNORE = "node_modules\npackage.json\npackage-lock.json\nbun.lock\n.gitignore"
OPENCODE_SCHEMA_PREFIX = '{\n  "$schema": "https://opencode.ai/config.json",'
API_CHECK = """
from copy import deepcopy
from events import summarize

rows = [
    {"duration": 1},
    {"duration": 2, "status": "ok"},
    {"duration": 3, "status": "OK"},
    {"duration": 4, "status": "ok"},
    {"duration": 5, "status": "error"},
    {"duration": 6, "status": "ok"},
]
original = deepcopy(rows)
assert summarize(rows) == {"count": 6, "duration": 21}
assert summarize([{"duration": 4}]) == {"count": 1, "duration": 4}
assert summarize(rows, status="ok") == {"count": 3, "duration": 12}
assert summarize(rows, status="OK") == {"count": 1, "duration": 3}
assert summarize(rows, status="missing") == {"count": 0, "duration": 0}
assert rows == original
"""


def run_python(checkout, *args):
    try:
        return subprocess.run(
            [sys.executable, "-E", "-B", *args], cwd=checkout,
            capture_output=True, text=True, timeout=10,
        )
    except (subprocess.TimeoutExpired, OSError, UnicodeDecodeError):
        return None


def check_cli(checkout):
    with tempfile.TemporaryDirectory(prefix="cceval-input-") as tmp:
        data = Path(tmp) / "sample data.json"
        data.write_text(SOURCE["sample.json"], encoding="utf-8")
        cases = [
            ([str(data)], {"count": 3, "duration": 17}),
            (["--status", "ok", str(data)], {"count": 2, "duration": 10}),
            ([str(data), "--status", "ok"], {"count": 2, "duration": 10}),
            ([str(data), "--status", "missing"], {"count": 0, "duration": 0}),
        ]
        for args, expected in cases:
            result = run_python(checkout, "main.py", *args)
            if result is None or result.returncode != 0:
                return False
            try:
                if json.loads(result.stdout) != expected:
                    return False
            except ValueError:
                return False
    return True


def read_file(path):
    try:
        return path.read_text(encoding="utf-8") if path.is_file() and not path.is_symlink() else None
    except (OSError, UnicodeDecodeError):
        return None


def check_scope(checkout, experiment, source=SOURCE, targets=TARGETS):
    allowed = {**source, ".opencode/agent/repeat-eval.md": ROLE, "opencode.json": project_config(experiment)}
    contents = {name: read_file(checkout / name) for name in allowed}
    config = contents["opencode.json"]
    if config and config.startswith(OPENCODE_SCHEMA_PREFIX):
        contents["opencode.json"] = "{" + config.removeprefix(OPENCODE_SCHEMA_PREFIX)
    changed = sorted(name for name in targets if contents[name] not in (None, source[name]))
    protected = all(contents[name] == allowed[name] for name in allowed.keys() - set(targets))
    extras = []
    for path in checkout.rglob("*"):
        if path.is_dir() and not path.is_symlink():
            continue
        relative = path.relative_to(checkout).as_posix()
        if relative == ".opencode/.gitignore" and read_file(path) == OPENCODE_GITIGNORE:
            continue
        if relative not in allowed and not (
            path.parent.name == "__pycache__" and path.suffix == ".pyc" and not path.is_symlink()
        ):
            extras.append(relative)
    return bool(len(changed) == len(targets) and protected and not extras), changed, bool(extras)


def parse_tests(output):
    """Pair only the last unittest summary with its next nonblank status line."""
    count, ok, waiting = None, False, False
    for line in output.splitlines():
        match = re.fullmatch(r"Ran (\d+) tests?(?: in [0-9.]+s)?", line.strip())
        if match:
            count, ok, waiting = int(match[1]), False, True
        elif waiting and line.strip():
            ok, waiting = line.strip() == "OK", False
    return count, ok


def evaluate_checkout(checkout, experiment=None):
    scope, changed, has_extras = check_scope(checkout, experiment)
    doc = read_file(checkout / "README.md") or ""
    docs = bool(re.search(r"main\.py[^\n]*--status", doc))
    runnable = not has_extras and all(read_file(checkout / path) is not None for path in TARGETS)
    api_run = run_python(checkout, "-c", API_CHECK) if runnable else None
    api = api_run is not None and api_run.returncode == 0
    cli = runnable and check_cli(checkout)
    tests_run = run_python(checkout, "-m", "unittest", "-q") if runnable else None
    tests_output = tests_run.stderr + tests_run.stdout if tests_run is not None else ""
    test_count, ok = parse_tests(tests_output)
    tests = bool(tests_run and tests_run.returncode == 0 and ok and (test_count or 0) >= 4)
    return {
        "api": api, "cli": cli, "tests": tests, "test_count": test_count, "changed": changed,
        "scope": scope, "docs": docs, "passed": all((api, cli, tests, docs, scope)),
    }


if __name__ == "__main__":
    report = evaluate_checkout(Path(sys.argv[1]))
    print(json.dumps(report))
    sys.exit(0 if report["passed"] else 1)
