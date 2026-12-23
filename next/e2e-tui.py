#!/usr/bin/env python3
"""TUI 통합 E2E: 두 세션을 실제 PTY 로 띄워 전송/수신/보류/뷰어/종료를 검증한다.

Linux 전용(pty). 외부 의존성 없음. 실패 시 0 이 아닌 코드로 종료한다.

사용:
    python3 next/e2e-tui.py            # dist 바이너리 자동 빌드
    python3 next/e2e-tui.py --bin PATH  # 이미 빌드된 바이너리 사용
"""
import base64
import fcntl
import json
import os
import pty
import re
import select
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import termios
import time
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ANSI = re.compile(r"\x1b(?:\[[0-9;?]* ?[A-Za-z]|\][^\x07\x1b]*(?:\x07|\x1b\\))")
TITLE = re.compile(r"\x1b\]0;([^\x1b\x07]*)\x1b\\")

failures = []


def check(name, cond, detail=""):
    mark = "PASS" if cond else "FAIL"
    print(f"  [{mark}] {name}" + (f" — {detail}" if not cond and detail else ""))
    if not cond:
        failures.append(name)


def strip(data: str) -> str:
    return ANSI.sub("", data)


class Session:
    def __init__(self, bin_path, env, name, cwd=None, args=None):
        self.name = name
        self.pid, self.fd = pty.fork()
        if self.pid == 0:
            if cwd:
                os.chdir(cwd)
            command = [bin_path] + (args if args is not None else ["session", "--name", name, "--tui"])
            try:
                os.execvpe(bin_path, command, env)
            except Exception:
                os._exit(3)
        self.buf = ""
        # 기본 80x24 보다 넓게 잡아 세션 id 가 헤더에서 잘리지 않게 한다.
        fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 120, 0, 0))

    def read(self, secs=0.5):
        end = time.time() + secs
        chunk = ""
        while time.time() < end:
            r, _, _ = select.select([self.fd], [], [], 0.1)
            if r:
                try:
                    chunk += os.read(self.fd, 65536).decode("utf-8", "replace")
                except OSError:
                    break
        self.buf += chunk
        return chunk

    def send(self, text):
        os.write(self.fd, text.encode("utf-8"))

    def screen(self):
        return strip(self.buf)

    def wait_exit(self, secs=3.0):
        end = time.time() + secs
        while time.time() < end:
            wpid, status = os.waitpid(self.pid, os.WNOHANG)
            if wpid == self.pid:
                return os.waitstatus_to_exitcode(status)
            time.sleep(0.05)
        return None

    def kill(self):
        try:
            os.kill(self.pid, 9)
        except ProcessLookupError:
            pass


def main():
    if not sys.platform.startswith("linux"):
        print("이 테스트는 Linux(pty) 전용이다.")
        return 0

    bin_path = None
    if "--bin" in sys.argv:
        bin_path = sys.argv[sys.argv.index("--bin") + 1]
    if not bin_path:
        tmp = tempfile.mkdtemp(prefix="croak-e2e-")
        bin_path = os.path.join(tmp, "croakcode-next")
        print("빌드:", bin_path)
        code = subprocess.call(
            ["bun", "build", "--compile", os.path.join(ROOT, "next", "cli.ts"), "--outfile", bin_path],
            cwd=ROOT,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        if code != 0:
            print("빌드 실패")
            return 1
    # 세션은 작업 디렉터리로 chdir 한 뒤 exec 하므로 절대 경로여야 한다.
    bin_path = os.path.abspath(bin_path)

    base = tempfile.mkdtemp(prefix="croak-e2e-run-")
    env = {
        "PATH": "/usr/bin:/bin:/usr/local/bin",
        "HOME": os.path.join(base, "home"),
        "XDG_DATA_HOME": os.path.join(base, "data"),
        "XDG_CONFIG_HOME": os.path.join(base, "config"),
        "XDG_CACHE_HOME": os.path.join(base, "cache"),
        "XDG_RUNTIME_DIR": os.path.join(base, "run"),
        "TERM": "xterm-256color",
        "FORCE_COLOR": "1",
    }
    for k in ("HOME", "XDG_DATA_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_RUNTIME_DIR"):
        os.makedirs(env[k], exist_ok=True)
    env["CROAKCODE_TUI_CONFIG"] = os.path.join(base, "tui.json")
    with open(env["CROAKCODE_TUI_CONFIG"], "w", encoding="utf-8") as f:
        json.dump({"promptShortcuts": {"alt+1": "진행해"}}, f)

    work = os.path.join(base, "work")
    os.makedirs(os.path.join(work, "src", "deep"), exist_ok=True)
    version = subprocess.check_output([bin_path, "--version"], cwd=work, env=env, text=True, timeout=5).strip()
    with open(os.path.join(work, "a.ts"), "w") as f:
        f.write("const a = 1\n// Needle here\n")
    with open(os.path.join(work, "src", "deep", "d.ts"), "w") as f:
        f.write("needle deep\n")
    with open(os.path.join(work, ".env"), "w") as f:
        f.write("SECRET=needle\n")
    git = shutil.which("git")
    if git:
        subprocess.call([git, "init", "-q"], cwd=work)
        subprocess.call([git, "add", "a.ts"], cwd=work)

    # TUI Ctrl+V 경로를 검증하기 위해 wl-paste 대역을 PATH 앞에 둔다.
    png = base64.b64decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
    )
    clip_png = os.path.join(base, "clip.png")
    with open(clip_png, "wb") as f:
        f.write(png)
    with open(os.path.join(work, "clip.png"), "wb") as f:
        f.write(png)
    bin_dir = os.path.join(base, "bin")
    os.makedirs(bin_dir, exist_ok=True)
    wl_paste = os.path.join(bin_dir, "wl-paste")
    with open(wl_paste, "w") as f:
        f.write('#!/bin/sh\ncat "$CROAK_E2E_PNG"\n')
    os.chmod(wl_paste, 0o755)
    env["PATH"] = bin_dir + ":" + env["PATH"]
    env["CROAK_E2E_PNG"] = clip_png

    alpha = beta = attach = default = None
    server = None
    try:
        print("[0] 인자 없이 실행해 기본 TUI 진입")
        default = Session(bin_path, env, "default", work, args=[])
        time.sleep(1.2)
        default.read(0.3)
        default_screen = default.screen()
        # 탭 제목은 화면 밖 제어 시퀀스이므로 화면 문자열과 따로 검사한다.
        check("무인자 실행 시 TUI", "session-" in default_screen or "Enter 전송" in default_screen, default_screen[-200:])
        # 옛 croakcode 홈: 개구리 로고 + 라벨 카드 + 입력 박스.
        check("홈 개구리 로고", "▄▀▀▄▄▀▀▄" in default_screen, default_screen[-600:])
        check("홈 라벨 카드", "based on opencode" in default_screen, default_screen[-600:])
        check("홈 입력창", "┃" in default_screen and "Enter 전송" in default_screen, default_screen[-400:])
        default.send("\x1b[5~\x1b[<64;40;10M")
        default.read(0.3)
        check("빈 홈에서 스크롤 위치가 표시되지 않는다", "새 메시지" not in default.screen() and "최신에서" not in default.screen())
        default.send("/quit\r")
        default.wait_exit()
        default.read(0.3)
        check(
            "종료 시 resume 명령 안내",
            re.search(r"세션을 다시 열려면: croakcode resume --session ses_[0-9a-z-]+", strip(default.buf)) is not None,
            default.buf[-300:],
        )

        print("[1] 두 TUI 세션 시작")
        alpha = Session(bin_path, env, "alpha", work)
        time.sleep(0.5)
        alpha.read(0.2)
        beta = Session(bin_path, env, "beta", work)
        time.sleep(1.2)
        alpha.read(0.3)
        beta.read(0.3)

        check("alpha 탭 제목", any("croakcode · alpha · work" in title for title in TITLE.findall(alpha.buf)))
        beta.send("/status\r")
        beta.read(0.5)
        screen_beta = beta.screen()
        check("beta /status에서 연결된 세션 수 확인", "연결된 세션  2" in screen_beta, screen_beta[-1200:])
        check("/status 버전과 승인 정책", f"버전  {version}" in screen_beta and "승인  정책에 따라 요청" in screen_beta)
        beta.send("q")
        beta.read(0.3)
        check("입력창 배경색 적용", "\x1b[48;5;235m" in beta.buf)

        print("[1b] alpha 사이드바")
        alpha.send("\t")  # Tab
        time.sleep(0.4)
        alpha.read(0.3)
        side = alpha.screen()
        check("사이드바 세션 섹션", "SESSION" in side, side[-300:])
        check("사이드바 모델 섹션", "Model" in side, side[-300:])
        check("사이드바 문맥 섹션", "CONTEXT" in side and "0 tokens" in side and "0% used" in side, side[-300:])
        check("사이드바 LSP 섹션", "LSP" in side and "LSPs will activate" in side, side[-300:])
        # 좁은 사이드바는 개발 빌드의 접미사를 자를 수 있다. 전체 버전은 /status에서 검사한다.
        check("사이드바 하단 버전", f"CroakCode {version.partition('-')[0]}" in side, side[-300:])
        check("사이드바 닫기 힌트", "tab 닫기" in side, side[-300:])
        alpha.send("\t")
        time.sleep(0.3)
        alpha.read(0.2)

        print("[2] alpha -> beta 전송")
        alpha.send("/send beta 한글 메시지 전체 뷰어 확인\r")
        time.sleep(0.6)
        alpha.read(0.3)
        beta.read(0.6)
        check("beta 수신(보류)", "한글 메시지 전체 뷰어 확인" in beta.screen(), beta.screen()[-300:])

        print("[3] beta /held 확인")
        beta.send("/held\r")
        time.sleep(0.4)
        beta.read(0.4)
        check("beta /held 목록", "한글 메시지 전체 뷰어 확인" in beta.screen())

        print("[3b] beta /held find")
        beta.send("/held find 뷰어\r")
        time.sleep(0.3)
        beta.read(0.3)
        check("beta /held find 검색", "한글 메시지 전체 뷰어 확인" in beta.screen())

        print("[4] beta /view 전체화면 뷰어")
        beta.send("/view\r")
        time.sleep(0.5)
        beta.read(0.4)
        vscreen = beta.screen()
        check("뷰어 헤더(보낸이)", "보낸이: alpha" in vscreen, vscreen[-300:])
        check("뷰어 본문", "한글 메시지 전체 뷰어 확인" in vscreen)
        check("뷰어 힌트", "닫기" in vscreen)
        beta.send("q")
        time.sleep(0.2)
        beta.read(0.2)

        print("[4b] beta 읽기 전용 탐색(/ls /find /grep)")
        beta.send("/ls\r")
        time.sleep(0.3)
        ls_chunk = strip(beta.read(0.3))
        check("beta /ls 디렉터리 표식", "src/" in beta.screen(), ls_chunk[-300:])
        check("beta /ls 비밀 파일 숨김", ".env" not in ls_chunk, ls_chunk[-300:])
        beta.send("/find **/*.ts\r")
        time.sleep(0.4)
        beta.read(0.3)
        check("beta /find 중첩 파일", "src/deep/d.ts" in beta.screen())
        beta.send("/grep needle **/*.ts\r")
        time.sleep(0.4)
        beta.read(0.3)
        check("beta /grep 파일:줄:내용", "a.ts:2: // Needle here" in beta.screen())

        print("[4b-2] 실제 PTY에서 버튼을 누른 채 스크롤하고 선택 복사")
        for i in range(90):
            open(os.path.join(work, f"item-{i:02}.txt"), "w").close()
        beta.send("/ls\r")
        beta.read(0.7)
        beta.send("\x1b[<0;12;20M\x1b[<32;1;1M")
        beta.read(0.5)
        beta.send("\x1b[<64;1;4M")
        beta.read(0.4)
        beta.send("\x1b[<0;1;4m")
        beta.read(0.4)
        # PTY reads may split a frame. Compare the top row of complete redraws.
        tops = [int(n) for n in re.findall(r"\x1b\[1;1H\x1b\[2K[^\n]*?item-(\d\d)", beta.buf)]
        check("드래그 경계에서 연속 이동", len(tops) >= 3 and tops[-2] < tops[0], tops)
        check("누른 채 휠로 3줄 이동", len(tops) >= 2 and tops[-2] - tops[-1] == 3, tops)
        clip = re.search(r"\x1b\]52;c;([A-Za-z0-9+/=]+)\x07", beta.buf)
        copied = base64.b64decode(clip[1]).decode() if clip else ""
        numbers = [int(n) for n in re.findall(r"item-(\d\d)", copied)]
        check("여러 줄을 빠짐없이 OSC 52로 복사", len(numbers) >= 20 and
              numbers == list(range(numbers[0], numbers[-1]+1)), numbers)

        # Only inspect the redraw after release and wheel movement, not the old drag frames.
        beta.send("\x1b[<64;1;4M")
        moved = beta.read(0.5)
        highlighted = []
        for row in moved.split("\x1b[2K"):
            if "\x1b[7m" in row:
                highlighted.extend(int(n) for n in re.findall(r"item-(\d\d)", strip(row)))
        check("선택 완료 후 휠로 이동해도 복사한 항목만 반전 표시",
              bool(numbers) and highlighted == numbers, (highlighted, numbers))

        print("[4c] beta diff 뷰어")
        if git:
            beta.send("/diff --staged\r")
            time.sleep(0.5)
            beta.read(0.4)
            diff_screen = beta.screen()
            check("diff 뷰어 헤더", "diff (staged)" in diff_screen, diff_screen[-300:])
            check("diff 뷰어 추가 줄", "+const a = 1" in diff_screen)
            beta.send("q")
            time.sleep(0.2)
            beta.read(0.2)
        else:
            print("  [SKIP] git 이 없어 diff 뷰어 확인 생략")

        print("[4d] beta 프롬프트 stash")
        beta.send("임시 보관 텍스트")
        beta.send("\x13")  # Ctrl+S
        time.sleep(0.2)
        beta.read(0.2)
        beta.send("\x0f")  # Ctrl+O
        time.sleep(0.4)
        beta.read(0.3)
        stash_screen = beta.screen()
        check("stash 뷰어 헤더", "Stash (1)" in stash_screen, stash_screen[-300:])
        check("stash 뷰어 내용", "임시 보관 텍스트" in stash_screen)
        beta.send("q")
        time.sleep(0.2)
        beta.send("\x10")  # Ctrl+P
        beta.send("\x15")  # Ctrl+U
        time.sleep(0.2)
        beta.read(0.2)

        print("[4e] beta 프롬프트 단축키")
        beta.send("\x1b1")
        check("Alt+1 문구 입력", "진행해" in strip(beta.read(0.4)))
        beta.send(" 확인")
        check("단축키 문구 편집", "진행해 확인" in strip(beta.read(0.4)))
        beta.send("\x15")  # Ctrl+U로 입력 정리
        beta.read(0.2)

        print("[4f] beta 이미지 첨부")
        beta.send("/image clip.png\r")
        time.sleep(0.4)
        beta.read(0.3)
        image_screen = beta.screen()
        check("이미지 첨부 안내", "이미지 첨부: clip.png (image/png" in image_screen, image_screen[-300:])
        check("이미지 대기 수 표시", "대기 1/" in image_screen)
        beta.send("/image list\r")
        time.sleep(0.3)
        beta.read(0.3)
        check("이미지 목록", "[1] clip.png (image/png" in beta.screen())
        beta.send("\x16")  # Ctrl+V -> 가짜 wl-paste
        time.sleep(0.4)
        beta.read(0.3)
        ctrlv_screen = beta.screen()
        check("Ctrl+V 클립보드 이미지", "[이미지 첨부] clipboard (image/png" in ctrlv_screen)
        check(
            "Ctrl+V 대기 수 2",
            "clipboard (image/png, 70 B) · 대기 2" in ctrlv_screen,
            re.sub(r"\x1b\[[0-9;?]* ?[A-Za-z]", "", ctrlv_screen)[-700:],
        )
        beta.send("/image clear\r")
        time.sleep(0.3)
        beta.read(0.3)
        check("이미지 전체 지움", "첨부한 이미지 2개를 지웠다" in beta.screen())

        print("[5] 정상 종료(/quit)")
        alpha.send("/quit\r")
        beta.send("/quit\r")
        code_a = alpha.wait_exit()
        code_b = beta.wait_exit()
        check("alpha exit 0", code_a == 0, f"code={code_a}")
        check("beta exit 0", code_b == 0, f"code={code_b}")

        print("[6] attach 원격 TUI")
        sock = socket.socket()
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
        sock.close()
        server = subprocess.Popen(
            [bin_path, "serve", "--port", str(port)],
            cwd=work,
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        time.sleep(0.8)
        if server.poll() is not None:
            out = server.stdout.read() if server.stdout else ""
            err = server.stderr.read() if server.stderr else ""
            check("serve 시작", False, (out + err)[-300:])
        else:
            url = f"http://127.0.0.1:{port}"
            request = urllib.request.Request(
                url + "/session",
                data=json.dumps({"cwd": work}).encode("utf-8"),
                headers={"content-type": "application/json"},
                method="POST",
            )
            session_id = json.load(urllib.request.urlopen(request, timeout=3))["id"]
            attach = Session(
                bin_path,
                env,
                "attach",
                work,
                args=["attach", url, "--session", session_id, "--tui"],
            )
            time.sleep(1.0)
            attach.read(0.4)
            attach_screen = attach.screen()
            check("attach 세션 헤더", "세션에 연결됨: " in attach_screen and session_id in attach_screen, attach_screen[-300:])
            attach.send("/todos\r")
            time.sleep(0.4)
            attach.read(0.4)
            check("attach /todos", "할 일이 없다." in attach.screen(), attach.screen()[-300:])
            attach.send("/help\r")
            time.sleep(0.4)
            attach.read(0.4)
            check("attach /help", "원격 세션 명령:" in attach.screen(), attach.screen()[-300:])
            attach.send("/quit\r")
            code_attach = attach.wait_exit()
            check("attach exit 0", code_attach == 0, f"code={code_attach}")
    finally:
        for s in (alpha, beta, attach, default):
            if s:
                s.kill()
        if server:
            server.terminate()
            try:
                server.wait(timeout=3)
            except subprocess.TimeoutExpired:
                server.kill()
        shutil.rmtree(base, ignore_errors=True)

    print()
    if failures:
        print(f"실패 {len(failures)}건: {', '.join(failures)}")
        return 1
    print("모든 TUI E2E 통과")
    return 0


if __name__ == "__main__":
    sys.exit(main())
