"""Public synthetic workspaces. Hidden checks and reference answers stay outside the agent."""
from contextlib import closing
import sqlite3

from run import SOURCE, PROMPT
from judge import TARGETS
import parser_task

TASKS = ("understand", "trace", "bug", "feature", "refactor", "tests", "multi-file", "parser", "chain")
READ_ONLY = {"understand", "trace"}
VERIFY = "\n검증은 python3 -m unittest -q 명령만 사용해. 외부 패키지 사용 금지."
STATUS = "\n마지막 줄에는 작업 완료 및 검증 성공이면 RESULT=PASS, 미완료 또는 검증 실패면 RESULT=FAIL을 적어."
BASE = {
    "prices.py": """def total(items):
    return sum(row['price'] * row.get('qty', 1) for row in items)
""",
    "test_prices.py": """import unittest
from prices import total


class Prices(unittest.TestCase):
    def test_order(self):
        self.assertEqual(total([{'price': 4, 'qty': 2}]), 8)
""",
}


def task(name):
    if name == "parser":
        return parser_task.source(), parser_task.TARGETS, parser_task.PROMPT + STATUS, 5
    if name == "multi-file":
        return SOURCE.copy(), TARGETS, PROMPT + STATUS, 4
    if name in READ_ONLY:
        source = {**BASE,
            "order.py": "from prices import total as amount\n\ndef invoice(rows):\n    return amount([r for r in rows if not r.get('void')]) + 3\n",
            "app.py": "from order import invoice\n\ndef checkout(rows):\n    return invoice(rows)\n",
            "old.py": "def invoice(rows):\n    return 0\n",
            "cart.json": '[{"price":8,"qty":0},{"price":12,"void":true},{"price":5},{"price":3,"qty":2}]',
        }
        question = ('cart.json 배열을 app.checkout에 전달했을 때 반환값과 배송비를 제외한 상품 합계를 '
                    '{"return":정수,"subtotal":정수}로 답해.' if name == "understand" else
                    'app.checkout부터 상품 합계를 계산하는 함수까지 호출 순서대로 실제 정의 위치를 '
                    '["파일명.py:함수명", ...]으로 답해. 별칭과 표준 함수는 제외해.')
        return source, (), "파일 도구로만 조사해. 파일 변경과 셸 실행 없이 JSON만 출력해. " + question, 0
    source = BASE.copy()
    targets = ("prices.py",)
    minimum = 1
    if name == "bug":
        source["prices.py"] = source["prices.py"].replace("row.get('qty', 1)", "(row.get('qty') or 1)")
        prompt = "prices.py만 고쳐. total은 가격과 수량의 곱을 합산한다. qty 생략은 1이고 0도 유효하다. 입력은 변경하지 마."
    elif name == "feature":
        prompt = "prices.py만 수정해 total(items, *, coupon=0)을 제공해. 합계에서 음이 아닌 정수 쿠폰액을 한 번 빼고 최솟값은 0이다. 기존 호출과 입력을 보존해."
    elif name == "refactor":
        prompt = "prices.py만 수정해. 행별 금액 계산을 공개 함수 line_total(row)로 추출해 total이 각 행마다 이 함수를 한 번씩 호출하게 해. 기존 동작과 입력을 보존해."
    elif name == "tests":
        targets = ("test_prices.py",)
        minimum = 4
        prompt = "test_prices.py만 수정해. 기존 테스트를 보존하고 수량 생략, 수량 0, 여러 행 누적을 각각 검증하는 unittest 메서드를 추가해."
    elif name == "chain":
        source = {"pipeline.py": "from stage1 import apply\n\ndef run(x):\n    return apply(x)\n",
                  "test_pipeline.py": "import unittest\nfrom pipeline import run\n\nclass Pipeline(unittest.TestCase):\n    def test_zero(self):\n        self.assertEqual(run(0), 36)\n"}
        targets = tuple(f"stage{i}.py" for i in range(1, 9))
        for i, file in enumerate(targets, 1):
            source[file] = (f"from stage{i+1} import apply as forward\n" if i < 8 else "") + (
                f"\ndef apply(x):\n    return forward(x + {i})\n" if i < 8 else "\ndef apply(x):\n    return x + 8\n")
        prompt = ("stage1.py부터 stage8.py까지 모두 수정하고 나머지는 유지해. 각 apply(x, *, trace=None)는 "
                  "기존 반환값과 forward 별칭을 통한 단계별 위임을 유지하고 trace 리스트가 주어지면 자신의 단계 숫자를 한 번 추가한 후 "
                  "같은 리스트를 다음 단계에 전달해. 어느 단계에서 직접 시작해도 동작해야 해.")
    else:
        raise ValueError(name)
    return source, targets, prompt + VERIFY + STATUS, minimum


def final_text(out, client, events):
    sid = next((e.get("sessionID") for e in events if e.get("sessionID")), None)
    if not sid:
        return ""
    if client == "next":
        db = out / "data/croakcode-next/sessions.db"
        query = "SELECT json_extract(body,'$.content') FROM messages WHERE session_id=? ORDER BY seq DESC LIMIT 1"
    else:
        folder = out / "data/opencode"
        db = next((folder / f for f in ("opencode-dev.db", "opencode.db") if (folder / f).is_file()), None)
        query = """SELECT json_extract(data,'$.text') FROM part WHERE message_id=(
            SELECT id FROM message WHERE session_id=? AND json_extract(data,'$.role')='assistant'
            ORDER BY time_created DESC,id DESC LIMIT 1) AND json_extract(data,'$.type')='text' ORDER BY id"""
    if not db or not db.is_file():
        return ""
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as con:
        return "".join(str(r[0] or "") for r in con.execute(query, (sid,))).strip()[:8192]
