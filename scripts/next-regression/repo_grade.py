def grade(project, name, answer):
    from workload import REPO
    import subprocess
    import re
    def run():
        try:
            result = subprocess.run(["bun", "test", "./tui.test.ts"], cwd=project, timeout=10,
                                    capture_output=True, text=True)
        except subprocess.TimeoutExpired:
            return False, 0, False
        count = re.search(r"(\d+) pass\b", result.stderr)
        return result.returncode == 0, int(count[1]) if count else 0, bool(re.search(r"[1-9]\d* fail\b", result.stderr))
    current = project / "tui.test.ts"
    original = REPO["tui.test.ts"]
    candidate = current.read_text()
    tests, count, _ = run()
    current.write_text(REFERENCE)
    hidden, _, _ = run()
    current.write_text(candidate)
    (project / "tui.ts").write_text(REPO["tui.ts"])
    _, _, catches = run()
    current.write_text(original)
    baseline, old_count, _ = run()
    preserved = all(line.strip() in candidate for line in original.splitlines() if line.strip())
    added = count > old_count
    return dict(tests=tests, hidden=hidden, catches=catches, added=added, preserved=preserved,
                baseline=baseline, passed=tests and hidden and catches and preserved and added and baseline)
