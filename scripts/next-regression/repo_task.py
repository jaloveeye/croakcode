TASKS = ("repository",)
LAUNCH = r'''import subprocess
import unittest

class Screen(unittest.TestCase):
    def test_ui(self):
        proc = subprocess.run(["bun", "test", "./tui.test.ts"], capture_output=True, text=True, timeout=15)
        self.assertEqual(proc.returncode, 0, (proc.stdout + proc.stderr)[-4000:])
'''


def task(name):
    assert name == "repository"
    prompt = ("대화창에서 답변에 표가 있으면 헤더 아래 구분선이 줄바꿈되면서 그 아래를 클릭하거나 드래그할 때 "
              "위치가 밀려. 한글 두 번째 칸에서 드래그를 시작해도 첫 글자 전체가 강조돼야 하고, 복사 완료 "
              "안내가 떠도 대화가 위아래로 움직이면 안 돼. 원인을 찾아 수정하고 기존 테스트 파일에 "
              "회귀 테스트를 추가해. 기존 테스트는 보존하고 관련 없는 파일은 수정하지 마. "
              "제공된 Python 실행기가 Bun 테스트를 실행해.")
    return {**REPO, "test_screen.py": LAUNCH}, ("tui.ts", "tui.test.ts"), prompt + VERIFY + STATUS, 1
