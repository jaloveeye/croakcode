# Appended to a private copy of workload.py by replay.py.
TASKS = ("symptoms", "contract")
PUBLIC = r'''import subprocess
import unittest


class Display(unittest.TestCase):
    def test_rule(self):
        subprocess.run(["node", "--experimental-strip-types", "--input-type=module", "-e", """
import { renderLine } from './display.ts'
import assert from 'node:assert/strict'
const line = renderLine('', 40, false, false, {}, '', 'tableRule', '', 'assistant', true)
assert.equal(line, '  ' + '─'.repeat(38))
"""], check=True)

    def test_hangul(self):
        subprocess.run(["node", "--experimental-strip-types", "--input-type=module", "-e", r"""
import { highlightColumns } from './display.ts'
import assert from 'node:assert/strict'
assert.equal(highlightColumns('한글', 1, 2), '\x1b[7m한\x1b[27m글')
"""], check=True)
'''


def task(name):
    if name not in TASKS:
        raise ValueError(name)
    prompt = ("Next 대화창에서 답변 표 헤더 아래 구분선이 한 줄을 넘어서 그 아래 클릭 위치가 밀려. "
              "한글 두 번째 칸에서 드래그하면 선택 강조도 어긋나. 추출한 display.ts만 수정해. "
              "이 파일은 표 구분선 렌더링과 열 선택 경로만 실행할 수 있는 발췌본이야. "
              "기존 함수 시그니처와 색상 동작을 유지하고 제공 테스트는 변경하지 마. "
              "먼저 실패를 재현하고 수정 후 다시 검증해.")
    if name == "contract":
        prompt += (" 표 구분선은 역할 표시·들여쓰기·접두사를 포함한 전체 표시 폭을 맞춰야 해. "
                   "강조는 반열린 선택 구간에 일부라도 걸친 글자를 포함하고 ANSI 이스케이프는 열을 차지하지 않아.")
    return {"display.ts": DISPLAY, "test_display.py": PUBLIC}, ("display.ts",), prompt + VERIFY + STATUS, 2
