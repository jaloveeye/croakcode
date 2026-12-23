"""Run a pinned TUI regression without changing the v1 baseline or its manifest."""
import json
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory

HERE = Path(__file__).resolve().parent
BASE = HERE.parent / "next-repeat-eval"


def extract(ref):
    text = subprocess.check_output(["git", "show", ref + ":next/tui.ts"], cwd=HERE, text=True)
    pieces = []
    for key in ["ESC", "REVERSE", "REVERSE_OFF", "RESET", "DIM", "FG"]:
        pieces.append(next(line for line in text.splitlines() if line.startswith("const " + key + " =")))
    for name in ["charWidth", "truncate", "displayWidth", "renderLine", "highlightColumns"]:
        start = text.index("\nfunction " + name + "(") + 1
        pieces.append(text[start:text.index("\n}", start) + 2])
    return "\n\n".join(pieces) + "\n\nexport { renderLine, highlightColumns }\n"


def prepare(folder):
    for src in BASE.iterdir():
        if src.suffix in (".ts", ".py"):
            shutil.copyfile(src, folder / src.name)
    with (folder / "workload.py").open("a") as f:
        f.write("\nDISPLAY = " + repr(extract("9aac9c9")) + "\n" + (HERE / "public.py").read_text())
    with (folder / "workload_grade.py").open("a") as f:
        f.write("\n" + (HERE / "private.py").read_text())


if __name__ == "__main__":
    with TemporaryDirectory(dir=HERE.parent) as tmp:
        root = Path(tmp)
        prepare(root)
        if "--overview" in sys.argv:
            sys.argv.remove("--overview")
            # Only this disposable evaluation gate changes. Do not modify the v1 scripts.
            bridge = root / "live-cli.ts"
            text = bridge.read_text()
            key = 'const allowed = ["read",'
            if text.count(key) != 1:
                raise RuntimeError("Check the current evaluation allowlist")
            bridge.write_text(text.replace(key, 'const allowed = ["repo_overview", "read",'))
        if sys.argv[1:] == ["--self-test"]:
            for rev, expected in [("9aac9c9", False), ("616ac18", True)]:
                payload = {"name": "symptoms", "files": {"display.ts": extract(rev)}, "answer": ""}
                code = """import {check} from './isolated-check.ts'
console.log(JSON.stringify(check(await Bun.stdin.json(), 'workload')))"""
                result = json.loads(subprocess.check_output(["bun", "-e", code], cwd=root, text=True,
                                                            input=json.dumps(payload)))
                print(rev, result)
                assert result["tests"] == result["held_out"] == result["passed"] == expected
        else:
            subprocess.run([sys.executable, "-B", str(root / "benchmark.py"), *sys.argv[1:]], check=True)
