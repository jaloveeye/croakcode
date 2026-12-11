#!/usr/bin/env python3
"""다음 보고서 산출물과 실행 이벤트를 독립적으로 검증한다.

표준 라이브러리만 사용한다. 렌더링 결과를 주장하지 않고, 정적 HTML 구조와
이벤트 스트림, 선택적 HTTP 응답만 확인한다.
"""

import argparse
import http.client
import json
import sys
from html.parser import HTMLParser
from urllib.parse import urlsplit

MAX_ARTIFACT_BYTES = 8 * 1024 * 1024
MAX_LINE_BYTES = 1024 * 1024
MAX_HTTP_BYTES = 8 * 1024 * 1024
HTTP_TIMEOUT = 3.0

KNOWN_OUTCOMES = {
    "completed",
    "tool_round_limit",
    "cancelled",
    "timeout",
    "error",
}

TERMINAL_TYPES = {"done", "error"}

# 본문 안에서 중첩될 때만 건너뛰는 비표시 요소.
# meta/link/base 같은 빈 요소는 상태를 바꾸지 않는다.
SKIP_TAGS = {"script", "style", "template", "noscript"}


class _ArtifactParser(HTMLParser):
    """제목과 표시 본문 텍스트를 수집한다."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.title_parts = []
        self.body_parts = []
        self._in_title = False
        self._in_body = False
        self._skip_depth = 0

    def handle_starttag(self, tag, attrs):
        tag = tag.lower()
        if tag == "title":
            self._in_title = True
            return
        if tag == "body":
            self._in_body = True
            return
        if self._in_body and tag in SKIP_TAGS:
            self._skip_depth += 1

    def handle_endtag(self, tag):
        tag = tag.lower()
        if tag == "title":
            self._in_title = False
            return
        if tag == "body":
            self._in_body = False
            return
        if tag in SKIP_TAGS and self._skip_depth > 0:
            self._skip_depth -= 1

    def handle_data(self, data):
        if self._in_title:
            self.title_parts.append(data)
            return
        if self._skip_depth > 0:
            return
        if self._in_body:
            self.body_parts.append(data)

    def title(self):
        return "".join(self.title_parts).strip()

    def has_body_text(self):
        return bool("".join(self.body_parts).strip())


def _read_artifact(path):
    """산출물 바이트를 한 번만 읽는다. 실패하면 None을 돌려준다."""
    try:
        with open(path, "rb") as handle:
            data = handle.read(MAX_ARTIFACT_BYTES + 1)
    except OSError:
        return None
    if len(data) > MAX_ARTIFACT_BYTES:
        return None
    return data


def check_artifact(data):
    """산출물 HTML을 독립적으로 검사한다. 렌더링을 주장하지 않는다."""
    if data is None:
        return False
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        return False
    parser = _ArtifactParser()
    try:
        parser.feed(text)
        parser.close()
    except Exception:
        return False
    if not parser.title():
        return False
    if not parser.has_body_text():
        return False
    return True


def _read_last_event(path):
    """NDJSON을 증분 파싱해 마지막 레코드만 돌려준다. 실패하면 None."""
    last = None
    try:
        with open(path, "rb") as handle:
            while True:
                raw = handle.readline(MAX_LINE_BYTES + 1)
                if not raw:
                    break
                if len(raw) > MAX_LINE_BYTES:
                    return None
                line = raw.strip()
                if not line:
                    continue
                try:
                    record = json.loads(line.decode("utf-8"))
                except (UnicodeDecodeError, ValueError, RecursionError):
                    return None
                if not isinstance(record, dict):
                    return None
                last = record
    except OSError:
        return None
    return last


def check_events(path):
    """마지막 이벤트가 종료 이벤트일 때만 결과를 확정한다."""
    last = _read_last_event(path)
    if last is None:
        return None, False
    last_type = last.get("type")
    if not isinstance(last_type, str) or last_type not in TERMINAL_TYPES:
        return None, False
    outcome = last.get("turnOutcome")
    if not isinstance(outcome, str):
        # 구버전 레코드는 status를 쓸 수 있다.
        legacy = last.get("status")
        outcome = legacy if isinstance(legacy, str) else None
    if outcome not in KNOWN_OUTCOMES:
        return None, False
    if last_type == "error" and outcome == "completed":
        return None, False
    answer = False
    if last_type == "done":
        text = last.get("text")
        if isinstance(text, str) and text.strip():
            answer = True
        elif last.get("answerPresent") is True:
            answer = True
    return outcome, answer


def _loopback_host(host):
    return host in ("127.0.0.1", "::1")


def check_http(url, expected):
    """루프백 HTTP 응답이 기대 본문과 정확히 일치하는지 확인한다."""
    try:
        parts = urlsplit(url)
    except ValueError:
        return False
    if parts.scheme != "http":
        return False
    if parts.username is not None or parts.password is not None:
        return False
    host = parts.hostname
    if host is None or not _loopback_host(host):
        return False
    try:
        port = parts.port
    except ValueError:
        return False
    if port is None:
        port = 80
    path = parts.path or "/"
    if parts.query:
        path = path + "?" + parts.query
    connection = http.client.HTTPConnection(host, port, timeout=HTTP_TIMEOUT)
    try:
        connection.request("GET", path)
        response = connection.getresponse()
        if response.status != 200:
            return False
        body = response.read(MAX_HTTP_BYTES + 1)
    except (OSError, ValueError, UnicodeError, http.client.HTTPException):
        return False
    finally:
        connection.close()
    if len(body) > MAX_HTTP_BYTES:
        return False
    return body == expected


def main(argv=None):
    parser = argparse.ArgumentParser(add_help=True)
    parser.add_argument("--artifact", required=True)
    parser.add_argument("--events", required=True)
    parser.add_argument("--http-url", default=None)
    args = parser.parse_args(argv)

    artifact_bytes = _read_artifact(args.artifact)
    artifact_ok = check_artifact(artifact_bytes)
    outcome, answer_ok = check_events(args.events)

    http_ok = None
    if args.http_url is not None:
        if artifact_bytes is None:
            http_ok = False
        else:
            http_ok = check_http(args.http_url, artifact_bytes)

    result = {
        "artifact": artifact_ok,
        "turnOutcome": outcome,
        "answer": answer_ok,
        "http": http_ok,
    }
    sys.stdout.write(json.dumps(result, separators=(",", ":")) + "\n")

    success = (
        artifact_ok
        and answer_ok
        and outcome == "completed"
        and (http_ok is None or http_ok is True)
    )
    return 0 if success else 1


if __name__ == "__main__":
    sys.exit(main())
