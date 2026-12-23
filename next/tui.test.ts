import { afterEach, describe, expect, test } from "bun:test"
import { chmodSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { PassThrough } from "node:stream"
import { allowOsc52, clipboardPlan, createTui } from "./tui"
import { defaultKeybinds, resolveTheme, type TuiConfig } from "./tui-config"
import type { LoadedTuiPlugins, TuiPluginStateBinding } from "./tui-plugins"
import type { Session, SessionChoiceKind, SessionChoices } from "./session"

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

type FakeSession = Session & {
  lines: string[]
  interrupts: number
  aborts: number
  cycles: Array<1 | -1>
  switched: string[]
  opened: string[]
  autoApproveCalls: boolean[]
  images: Array<{ mime: string; data: string; size: number; filename?: string }>
  choiceSets: Partial<Record<SessionChoiceKind, SessionChoices>>
  reverted: number[]
}

function fakeSession(): FakeSession {
  const lines: string[] = []
  const images: FakeSession["images"] = []
  const s = {
    lines,
    images,
    cycles: [] as Array<1 | -1>,
    switched: [] as string[],
    opened: [] as string[],
    autoApproveCalls: [] as boolean[],
    interrupts: 0,
    aborts: 0,
    choiceSets: {} as Partial<Record<SessionChoiceKind, SessionChoices>>,
    reverted: [] as number[],
    handleLine(line: string) {
      lines.push(line)
      images.length = 0
      return Promise.resolve()
    },
    choices(kind: SessionChoiceKind) {
      return Promise.resolve(s.choiceSets[kind] ?? { items: [] })
    },
    switchProject(id: string) {
      s.switched.push(id)
      return Promise.resolve(true)
    },
    openSession(id: string) {
      s.opened.push(id)
      return Promise.resolve(true)
    },
    setAutoApprove(value: boolean) {
      s.autoApproveCalls.push(value)
    },
    historyView(id: string) {
      return `세션: ${id}\n\n사용자: 안녕`
    },
    turns() {
      return [
        { turn: 1, text: "첫 질문" },
        { turn: 2, text: "둘째 질문" },
      ]
    },
    revertTo(turn: number) {
      s.reverted.push(turn)
      return true
    },
    lastAssistantText() {
      return "마지막 assistant 응답"
    },
    transcriptText() {
      return "# t1\n\n**Session ID:** ses_test\n\n---\n\n## User\n\n안녕\n\n---\n\n## Assistant\n\n마지막 assistant 응답\n"
    },
    tasks() {
      return []
    },
    taskView(id: string) {
      return `태스크: ${id}\n상태: completed`
    },
    cancelTask() {
      return true
    },
    interrupt() {
      s.interrupts += 1
      return Promise.resolve()
    },
    abort() {
      s.aborts += 1
    },
    cycleAgent(direction: 1 | -1 = 1) {
      s.cycles.push(direction)
    },
    attach(next: FakeSession["images"]) {
      images.push(...next)
    },
    attachments() {
      return [...images]
    },
  } as unknown as FakeSession
  return s
}

// ANSI 출력 스트림을 격자로 재구성한다. 전체 프레임([H[2J)와 부분
// 재그리기(상태줄/입력 줄, 절대 커서 이동 + 줄 지우기)를 모두 반영해 최종 화면을
// 돌려준다. CJK·전각 문자는 두 칸을 차지한다고 본다.
function charWidth(ch: string): number {
  const code = ch.codePointAt(0) ?? 0
  if (code < 0x20) return 0
  if (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe4f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6)
  ) {
    return 2
  }
  return 1
}

function renderScreen(stream: string, width: number, height: number): string {
  const grid: string[][] = Array.from({ length: height }, () => Array.from({ length: width }, () => " "))
  let row = 0
  let col = 0
  const clearLine = () => {
    if (row >= 0 && row < height) grid[row] = Array.from({ length: width }, () => " ")
  }
  const clearScreen = () => {
    for (let r = 0; r < height; r++) grid[r] = Array.from({ length: width }, () => " ")
  }
  let i = 0
  while (i < stream.length) {
    const ch = stream[i] as string
    if (ch === "\x1b") {
      const rest = stream.slice(i)
      const osc = /^\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/.exec(rest)
      if (osc) {
        i += osc[0].length
        continue
      }
      const csi = /^\x1b\[([0-9;?]*) ?([A-Za-z])/.exec(rest)
      if (csi) {
        const params = csi[1] as string
        const cmd = csi[2] as string
        i += csi[0].length
        if (cmd === "H" || cmd === "f") {
          const parts = params.split(";")
          const r = parts[0] ? Number.parseInt(parts[0], 10) : 1
          const c = parts[1] ? Number.parseInt(parts[1], 10) : 1
          row = Math.max(0, Math.min(height - 1, (Number.isFinite(r) ? r : 1) - 1))
          col = Math.max(0, Math.min(width - 1, (Number.isFinite(c) ? c : 1) - 1))
        } else if (cmd === "J") {
          if (params === "2" || params === "") clearScreen()
          row = 0
          col = 0
        } else if (cmd === "K") {
          if (params === "2" || params === "") clearLine()
        } else if (cmd === "A") {
          row = Math.max(0, row - (params ? Number.parseInt(params, 10) : 1))
        } else if (cmd === "B") {
          row = Math.min(height - 1, row + (params ? Number.parseInt(params, 10) : 1))
        } else if (cmd === "C") {
          col = Math.min(width - 1, col + (params ? Number.parseInt(params, 10) : 1))
        } else if (cmd === "D") {
          col = Math.max(0, col - (params ? Number.parseInt(params, 10) : 1))
        }
        // SGR(m)·커서 숨김/표시(l/h·?25l 등) 등은 무시한다.
        continue
      }
      i += 1
      continue
    }
    if (ch === "\r") {
      col = 0
      i += 1
      continue
    }
    if (ch === "\n") {
      row = Math.min(height - 1, row + 1)
      i += 1
      continue
    }
    if (ch === "\b") {
      col = Math.max(0, col - 1)
      i += 1
      continue
    }
    const w = charWidth(ch)
    if (w > 0 && row >= 0 && row < height && col < width) {
      grid[row][col] = ch
      if (w === 2 && col + 1 < width) grid[row][col + 1] = ""
    }
    col += w
    i += 1
  }
  return grid.map((cells) => cells.join("")).join("\n")
}

type Harness = {
  tui: ReturnType<typeof createTui>
  session: FakeSession
  send: (data: string) => void
  screen: () => string
  frame: (width?: number, height?: number) => string
  raw: () => string
  resize: (width: number, height: number) => void
  dispose: () => void
}

function harness(
  options: {
    stashFile?: string
    readClipboard?: () => { mime: string; data: string; size: number; filename?: string } | null
    writeClipboard?: (text: string) => void
    config?: TuiConfig
    listFiles?: () => string[]
    choices?: Partial<Record<SessionChoiceKind, SessionChoices>>
    color?: boolean
    plugins?: LoadedTuiPlugins
    width?: number
    height?: number
    cwd?: string
    launchpad?: boolean
    autoApprove?: boolean
    model?: string
    agent?: string
    sessionId?: string
    remote?: boolean
    historyLines?: string[]
  } = {},
): Harness {
  const stdin = new PassThrough()
  const chunks: string[] = []
  const out = new PassThrough()
  const stashFile = options.stashFile ?? join(tmpdir(), `croak-tui-stash-${randomUUID()}.jsonl`)
  let viewWidth = options.width ?? 40
  let viewHeight = options.height ?? 10
  ;(out as unknown as { columns: number }).columns = viewWidth
  ;(out as unknown as { rows: number }).rows = viewHeight
  out.on("data", (b: Buffer) => chunks.push(b.toString("utf8")))
  const tui = createTui(
    stdin as unknown as NodeJS.ReadStream,
    out as unknown as NodeJS.WriteStream,
    {
      name: "t1",
      inbound: "hold",
      activity: "idle",
      peers: 1,
      cwd: options.cwd,
      model: options.model,
      agent: options.agent,
      sessionId: options.sessionId,
    },
    {
      stashFile,
      readClipboard: options.readClipboard,
      writeClipboard: options.writeClipboard,
      listFiles: options.listFiles,
      color: options.color,
      config: { autocomplete: true, ...(options.config ?? { theme: "opencode", keybinds: defaultKeybinds(), language: "ko" }) },
      plugins: options.plugins,
      launchpad: options.launchpad ?? false,
      autoApprove: options.autoApprove,
    },
  )
  const session = fakeSession()
  if (options.historyLines) session.historyLines = () => [...options.historyLines!]
  if (options.remote) {
    delete (session as { choices?: unknown }).choices
    delete (session as { tuiState?: unknown }).tuiState
  }
  Object.assign(session.choiceSets, options.choices ?? {})
  tui.start(session)
  return {
    tui,
    session,
    send: (data: string) => stdin.write(Buffer.from(data, "utf8")),
    // 전체 출력을 이어붙여 렌더 상태를 검사한다(ANSI 포함).
    screen: () => chunks.join(""),
    // 마지막 프레임만 잘라 스크롤 위치를 검사한다. 상태줄만 다시 그린 경우도
    // 한 프레임으로 보고 이어 붙인다(줄 지우기 이스케이프는 떼어 낸다).
    frame: (width = viewWidth, height = viewHeight) => {
      // 전체 스트림을 재생해 마지막 화면을 만든다. 스크롤처럼 일부 행만 다시
      // 그리는 갱신도 반영된다.
      return renderScreen(chunks.join(""), width, height)
    },
    resize: (width: number, height: number) => {
      viewWidth = width
      viewHeight = height
      ;(out as unknown as { columns: number }).columns = width
      ;(out as unknown as { rows: number }).rows = height
      out.emit("resize")
    },
    // 마지막 전체 프레임부터의 날것 출력(색·반전·커서 이동 등 이스케이프 포함).
    // 이스케이프 시퀀스 자체를 검사할 때 쓴다. 줄 지우기([2K)는 떼어 낸다.
    raw: () => {
      const all = chunks.join("")
      const from = all.lastIndexOf("\x1b[H\x1b[2J")
      return (from >= 0 ? all.slice(from) : all).replace(/\x1b\[2K/g, "")
    },
    dispose: () => {
      tui.close()
      stdin.end()
      rmSync(stashFile, { force: true })
    },
  }
}

let open: Harness | null = null
afterEach(() => {
  open?.dispose()
  open = null
})

describe("tui 입력 편집", () => {
  test("Enter 로 제출하고 입력줄이 비워진다", async () => {
    open = harness()
    open.send("hello\r")
    await sleep(10)
    expect(open.session.lines).toEqual(["hello"])
  })

  test("사용자 입력은 > 표식과 다른 배경으로, AI 답변은 ● 표식으로 보여 준다", async () => {
    open = harness({ width: 60, height: 12, color: true })
    open.tui.writeLine("(사용자) hello")
    open.tui.writeLine("(나) answer")
    await sleep(30)
    const frame = open.frame()
    expect(frame).toContain("> hello")
    expect(frame).toContain("● answer")
    expect(open.raw()).toContain("\x1b[48;5;236m")
    expect(frame).not.toContain("▌")
    expect(frame).not.toContain("│ hello")
  })

  test("텍스트 없이 이미지만 대기 중이면 Enter로 전송한다", async () => {
    open = harness()
    open.session.attach([{ mime: "image/png", data: "AA==", size: 1, filename: "only.png" }])
    open.send("\r")
    await sleep(30)
    expect(open.session.lines).toEqual([""])
    expect(open.frame()).toContain("[이미지]")
  })

  test("이미지 경로를 붙여넣으면 프롬프트 대신 /image로 첨부한다", async () => {
    open = harness()
    open.send("C:\\Users\\hjkim\\Pictures\\chart.png\r")
    await sleep(30)
    expect(open.session.lines).toEqual(['/image "/mnt/c/Users/hjkim/Pictures/chart.png"'])
    expect(open.frame()).not.toContain("C:\\Users")
  })

  test("/image 명령은 이미지 경로 자동 첨부로 가로채지 않는다", async () => {
    open = harness()
    open.send("/image clip.png\r")
    await sleep(30)
    expect(open.session.lines).toEqual(["/image clip.png"])
  })

  test("제출한 프롬프트를 로그에 남긴다", async () => {
    open = harness()
    open.send("hello\r")
    await sleep(30)
    expect(open.frame()).toContain("> hello")
  })

  test("@ 파일 멘션은 후보를 보여주고 Tab 으로 경로를 삽입한다", async () => {
    open = harness({ listFiles: () => ["README.md", "src/app.ts", "src/index.ts"] })
    open.send("@in")
    await sleep(30)
    expect(open.frame()).toContain("@src/index.ts")
    expect(open.frame()).not.toContain("@src/app.ts")
    open.send("\t")
    await sleep(30)
    expect(open.frame()).toContain("┃ @src/index.ts ")
    open.send("\r")
    await sleep(30)
    expect(open.session.lines).toEqual(["@src/index.ts "])
  })

  test("@ 파일 멘션은 제출할 때 파일 내용을 프롬프트에 첨부한다", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "croak-tui-mention-"))
    try {
      writeFileSync(join(cwd, "note.ts"), "export const answer = 42\n")
      open = harness({ cwd, listFiles: () => ["note.ts"] })
      open.send("@note.ts 이 파일을 봐\r")
      await sleep(30)
      const sent = open.session.lines.join("\n")
      expect(sent).toContain("@note.ts 이 파일을 봐")
      expect(sent).toContain('<file path="note.ts">')
      expect(sent).toContain("export const answer = 42")
      expect(sent).toContain("</file>")
      expect(open.screen()).toContain("> @note.ts 이 파일을 봐")
      expect(open.screen()).not.toContain("export const answer = 42")
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  test("@ 파일 멘션은 작업 디렉터리 밖을 가리키는 심볼릭 링크를 첨부하지 않는다", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "croak-tui-mention-"))
    const outside = mkdtempSync(join(tmpdir(), "croak-tui-outside-"))
    try {
      writeFileSync(join(outside, "secret.txt"), "TOP-SECRET\n")
      symlinkSync(join(outside, "secret.txt"), join(cwd, "link.txt"))
      open = harness({ cwd, listFiles: () => ["link.txt"] })
      open.send("@link.txt 읽어\r")
      await sleep(30)
      const sent = open.session.lines.join("\n")
      expect(sent).toContain("@link.txt 읽어")
      expect(sent).not.toContain("TOP-SECRET")
      expect(sent).not.toContain('<file path="link.txt">')
    } finally {
      rmSync(cwd, { recursive: true, force: true })
      rmSync(outside, { recursive: true, force: true })
    }
  })

  test("@ 파일 멘션은 화살표로 선택하고 Enter 로 삽입한다", async () => {
    open = harness({ listFiles: () => ["src/app.ts", "src/index.ts"] })
    open.send("@")
    await sleep(30)
    open.send("\x1b[B")
    await sleep(30)
    open.send("\r")
    await sleep(30)
    open.send("\r")
    await sleep(30)
    expect(open.session.lines).toEqual(["@src/index.ts "])
  })

  test("@ 파일 멘션은 Esc 로 닫고 입력은 유지한다", async () => {
    open = harness({ listFiles: () => ["src/app.ts"] })
    open.send("@")
    await sleep(30)
    expect(open.frame()).toContain("@src/app.ts")
    open.send("\x1b")
    await sleep(30)
    expect(open.frame()).not.toContain("@src/app.ts")
    open.send("\r")
    await sleep(30)
    expect(open.session.lines).toEqual(["@"])
  })

  test("빈 줄은 제출하지 않는다", async () => {
    open = harness()
    open.send("\r")
    await sleep(10)
    expect(open.session.lines).toEqual([])
  })

  test("왼쪽 화살표 커서 이동 후 삽입", async () => {
    open = harness()
    open.send("ac")
    open.send("\x1b[D") // left
    open.send("b")
    open.send("\r")
    await sleep(10)
    expect(open.session.lines).toEqual(["abc"])
  })

  test("백스페이스는 커서 앞 문자를 지운다", async () => {
    open = harness()
    open.send("abc")
    open.send("\x1b[D\x1b[D") // 커서를 'b' 앞으로 (index 1)
    open.send("\x7f") // 백스페이스로 'a' 삭제
    open.send("\r")
    await sleep(10)
    expect(open.session.lines).toEqual(["bc"])
  })

  test("Delete(\\x1b[3~)는 커서 뒤 문자를 지운다", async () => {
    open = harness()
    open.send("abc")
    open.send("\x1b[D\x1b[D") // 커서 b 앞
    open.send("\x1b[3~") // 'b' 삭제
    open.send("\r")
    await sleep(10)
    expect(open.session.lines).toEqual(["ac"])
  })

  test("Home/End 로 이동", async () => {
    open = harness()
    open.send("bc")
    open.send("\x1b[H") // home
    open.send("a")
    open.send("\x1b[F") // end
    open.send("d")
    open.send("\r")
    await sleep(10)
    expect(open.session.lines).toEqual(["abcd"])
  })

  test("입력만 바뀌면 입력 줄만 다시 그려 커서가 위로 점프하지 않는다(한글 IME)", async () => {
    open = harness({ width: 80, height: 24 })
    await sleep(40)
    // 첫 글자는 홈을 닫아 전체 재그리기가 일어난다.
    open.send("가")
    await sleep(40)
    const before = open.raw()
    // 두 번째 글자부터는 입력 줄 전용 재그리기여야 한다: 전체 화면 지우기 없이,
    // 커서를 1;1(좌상단)로 옮기지 않는다.
    open.send("나")
    await sleep(40)
    const all = open.screen()
    const delta = all.slice(all.lastIndexOf(before) + before.length)
    expect(delta).not.toContain("\x1b[H") // 홈으로 커서를 옮기지 않는다
    expect(delta).not.toContain("\x1b[2J") // 전체 화면을 지우지 않는다
    // 입력 내용 줄(24행 중 22행 = height-2)을 다시 그린다. 커서도 같은 줄로 간다.
    expect(delta).toMatch(/\x1b\[21;1H/)
    // "가나"(폭 4) 뒤 커서: 텍스트 시작 3열 + 4 = 7열.
    expect(delta).toMatch(/\x1b\[21;7H/)
    // 캐럿은 소프트웨어 역상 블록이 아니라 터미널 하드웨어 커서로 그린다.
    expect(delta).not.toContain("\x1b[7m")
    expect(open.frame()).toContain("┃ 가나")
  })

  test("Enter 직후 도착한 조합 글자도 제출에 포함된다(IME 플러시)", async () => {
    open = harness({ width: 80, height: 24 })
    await sleep(40)
    open.send("가")
    await sleep(10)
    // Enter 와 마지막 조합 글자가 거의 동시에 도착하는 상황을 흉내낸다.
    // 두 번의 setTimeout 으로 제출을 미루므로 뒤따른 글자까지 반영된다.
    open.send("\r")
    open.send("나")
    await sleep(40)
    expect(open.session.lines).toContain("가나")
  })

  test("입력 캐럿은 터미널 하드웨어 커서(깜빡이는 세로 막대)로 표시된다", async () => {
    open = harness({ width: 80, height: 24 })
    await sleep(40)
    open.send("ab") // 첫 글자에서 홈이 닫혀 전체 재그리기
    await sleep(40)
    open.send("\x1b[D") // 왼쪽: 커서가 a 와 b 사이
    await sleep(40)
    const raw = open.raw()
    // 소프트웨어 역상 블록은 더 이상 쓰지 않는다(입력 줄에 b 를 감싼 7m 없음).
    expect(raw).not.toContain("a\x1b[7mb")
    expect(raw.slice(raw.lastIndexOf("\x1b[21;1H"))).not.toContain("\x1b[7m")
    // 캐럿은 하드웨어 커서로 그린다: 보이고 + 깜빡이는 세로 막대(DECSCUSR 5).
    expect(open.screen()).toContain("\x1b[?25h")
    expect(open.screen()).toContain("\x1b[5 q")
    // 하드웨어 커서 위치도 커서 칸과 같은 열이어야 한다(텍스트 3열 + 1 = 4열).
    expect(raw.trimEnd()).toMatch(/\x1b\[21;4H(?:\x1b\[\?2026l)?$/)
  })

  test("위/아래 화살표로 히스토리 탐색", async () => {
    open = harness()
    open.send("first\r")
    await sleep(10)
    open.send("second\r")
    await sleep(10)
    open.send("\x1b[A") // up -> second
    open.send("\r")
    await sleep(10)
    open.send("\x1b[A\x1b[A") // up up -> first
    open.send("\r")
    await sleep(10)
    expect(open.session.lines).toEqual(["first", "second", "second", "first"])
  })

  test("Ctrl+U 로 줄 전체 삭제", async () => {
    open = harness()
    open.send("garbage")
    open.send("\x15")
    open.send("\r")
    await sleep(10)
    expect(open.session.lines).toEqual([])
  })

  test("Ctrl+Q 는 화면을 닫고 Ctrl+C 는 아무 동작도 하지 않는다", async () => {
    open = harness()
    open.send("\x03")
    await sleep(10)
    expect(open.session.aborts).toBe(0)
    expect(open.session.interrupts).toBe(0)

    open = harness()
    open.send("\x11")
    await sleep(10)
    expect(open.session.interrupts).toBe(1)
  })

  test("부분 이스케이프 시퀀스가 청크로 나뉘어도 처리된다", async () => {
    open = harness()
    open.send("ac")
    open.send("\x1b") // 시퀀스 시작만 도착
    await sleep(5)
    open.send("[D") // 나머지 도착 -> left
    open.send("b\r")
    await sleep(10)
    expect(open.session.lines).toEqual(["abc"])
  })
})

describe("tui 줄바꿈", () => {
  // AI 표식(● )으로 시작하는 로그와 두 칸 들여쓴 이어짐 줄만 뽑는다.
  const marked = (frame: string): string[] => {
    const rows = frame.split("\n")
    const start = rows.findIndex((row) => row.startsWith("● "))
    if (start < 0) return []
    const out: string[] = []
    for (let i = start; i < rows.length; i++) {
      const row = rows[i] ?? ""
      if (i === start) {
        out.push(row.slice(2).replace(/\s+$/, ""))
        continue
      }
      if (!row.startsWith("  ") || row.trim().length === 0) break
      out.push(row.slice(2).replace(/\s+$/, ""))
    }
    return out
  }

  test("긴 대화 줄을 본문 폭에 맞춰 여러 줄로 감싼다", async () => {
    open = harness({ width: 40, height: 12 })
    const long = "가나다라마바사아자차카타파하".repeat(4)
    open.tui.writeLine("(나) " + long)
    await sleep(30)
    const rows = marked(open.frame())
    expect(rows.length).toBeGreaterThanOrEqual(3)
    // 각 줄은 본문 폭(40 - 역할 표식 2칸 = 38칸)을 넘지 않고, 이어 붙이면 원문이 된다.
    expect(rows.every((row) => row.length <= 19)).toBe(true)
    expect(rows.join("")).toBe(long)
  })

  test("공백이 있으면 단어 경계에서 끊고 공백을 잃지 않는다", async () => {
    open = harness({ width: 40, height: 12 })
    const words = "alpha beta gamma delta epsilon zeta eta theta"
    open.tui.writeLine("(나) " + words)
    await sleep(30)
    const rows = marked(open.frame())
    expect(rows.length).toBeGreaterThanOrEqual(2)
    expect(rows.every((row) => !row.startsWith(" ") && row.length <= 38)).toBe(true)
    expect(rows.join(" ")).toBe(words)
  })

  test("터미널 가로 폭이 바뀌면 긴 로그가 즉시 다시 감싸진다", async () => {
    open = harness({ width: 100, height: 12 })
    const long = "가나다라마바사아자차카타파하".repeat(4)
    open.tui.writeLine("(나) " + long)
    await sleep(30)
    expect(marked(open.frame(100, 12))).toHaveLength(2)

    open.resize(40, 12)
    await sleep(50)
    const narrow = marked(open.frame(40, 12))
    expect(narrow).toHaveLength(3)
    expect(narrow.join("")).toBe(long)

    open.resize(100, 12)
    await sleep(50)
    const wide = marked(open.frame(100, 12))
    expect(wide).toHaveLength(2)
    expect(wide.join("")).toBe(long)
  })
})

describe("tui markdown", () => {
  test("여러 줄 응답을 각각 로그 줄로 나눈다", async () => {
    open = harness()
    open.tui.writeLine("첫 줄\n둘째 줄")
    await sleep(30)
    const frame = open.frame()
    expect(frame).toContain("첫 줄")
    expect(frame).toContain("둘째 줄")
  })

  test("제목·굵게·인라인 코드 기호를 렌더링한다", async () => {
    open = harness()
    open.tui.writeLine("(나) ## 제목 **굵게** `코드`")
    await sleep(30)
    const frame = open.frame()
    expect(frame).toContain("● 제목 굵게 코드")
    expect(frame).not.toContain("**")
    expect(frame).not.toContain("`")
  })

  test("코드 펜스 안은 마크다운 기호를 건드리지 않는다", async () => {
    open = harness()
    open.tui.writeLine("```ts")
    open.tui.writeLine("const s = \"**그대로**\" // 주석")
    open.tui.writeLine("```")
    await sleep(30)
    const frame = open.frame()
    expect(frame).toContain('const s = "**그대로**" // 주석')
  })

  test.each([false, true])("답변 표 헤더 구분선은 들여쓰기와 스크롤바까지 한 줄에 들어간다 (색상 %s)", async color => {
    open = harness({ width: 40, height: 12, color })
    open.tui.writeLine("(나) | 이름 | 결과 |\n| --- | --- |\n| 한글 | 완료 |")
    await sleep(40)
    const ruleWidth = () => {
      const line = open!.raw().split("\r\n").find(row => row.includes("────"))!
      return Bun.stringWidth(line)
    }
    expect(ruleWidth()).toBe(40)
    for (let i = 0; i < 12; i++) open.tui.writeLine("이전 내용")
    open.tui.writeLine("(나) | 이름 | 결과 |\n| --- | --- |\n| 한글 | 완료 |")
    await sleep(40)
    expect(ruleWidth()).toBe(40)
  })

  test("표 구분선 아래 한글 두 번째 칸에서 드래그해도 같은 글자가 강조되고 화면은 밀리지 않는다", async () => {
    const copied: string[] = []
    open = harness({ width: 40, height: 12, writeClipboard: text => copied.push(text) })
    for (let i = 0; i < 12; i++) open.tui.writeLine("이전 내용")
    open.tui.writeLine("(나) | 이름 | 결과 |\n| --- | --- |\n| 한글 | 완료 |\n아래 문장")
    await sleep(40)
    const before = open.frame().split("\n")
    const row = before.findIndex(line => line.includes("한글"))
    expect(before[row - 1]).toContain("────")
    const drag = (code: number, col: number, event: string) => open!.send(`\x1b[<${code};${col};${row + 1}${event}`)
    drag(0, 4, "M")
    drag(32, 6, "M")
    await sleep(40)
    expect(open.raw()).toContain("\x1b[7m한글\x1b[27m")
    expect(open.frame().split("\n")[row]).toBe(before[row])
    drag(0, 6, "m")
    await sleep(40)
    expect(copied).toEqual(["한글"])
    expect(open.frame().split("\n")[row]).toBe(before[row])
    expect(open.frame()).toContain("복사 완료")
  })

  test("마크다운 표는 셀 구분선을 유지하고 헤더를 강조한다", async () => {
    open = harness({ color: true, width: 60 })
    open.tui.writeLine("| 이름 | 값 |\n| --- | --- |\n| 알파 | **베타** |")
    await sleep(30)
    const frame = open.raw()
    expect(frame).toContain("이름 │ 값")
    expect(frame).toContain("알파 │")
    expect(frame).toContain("베타")
    expect(frame).not.toContain("---")
    expect(frame).toContain("\x1b[1m\x1b[38;5;81m이름 │ 값")
  })

  test("색상 모드에서 코드 키워드·문자열·주석을 강조한다", async () => {
    open = harness({ color: true })
    open.tui.writeLine("```ts")
    open.tui.writeLine('const s = "hi" // c')
    open.tui.writeLine("```")
    await sleep(30)
    const frame = open.raw()
    expect(frame).toContain("\x1b[38;5;81mconst")
    expect(frame).toContain('\x1b[38;5;114m"hi"')
    expect(frame).toContain("\x1b[38;5;244m// c")
  })
})

describe("tui stash", () => {
  test("Ctrl+S 로 입력을 보관하고 Ctrl+P 로 복원한다", async () => {
    open = harness()
    open.send("보관할 메시지")
    open.send("\x13") // Ctrl+S
    await sleep(10)
    open.send("\r")
    await sleep(10)
    expect(open.session.lines).toEqual([])

    open.send("\x10") // Ctrl+P
    open.send("\r")
    await sleep(10)
    expect(open.session.lines).toEqual(["보관할 메시지"])
  })

  test("Ctrl+O 로 stash 목록을 뷰어에 보여준다", async () => {
    open = harness()
    open.send("첫 번째")
    open.send("\x13")
    open.send("두 번째")
    open.send("\x13")
    open.send("\x0f") // Ctrl+O
    await sleep(30)
    const screen = open.screen()
    expect(screen).toContain("Stash (2)")
    expect(screen).toContain("[1] 첫 번째")
    open.send("q")
  })

  test("stash 는 JSONL 파일에 저장된다", async () => {
    const stashFile = join(tmpdir(), `croak-tui-stash-${randomUUID()}.jsonl`)
    open = harness({ stashFile })
    open.send("파일에 저장")
    open.send("\x13")
    await sleep(10)
    expect(readFileSync(stashFile, "utf8")).toContain('"input":"파일에 저장"')
  })
})

describe("tui $EDITOR", () => {
  test("Ctrl+X 로 외부 편집 결과를 입력줄에 넣는다", async () => {
    const script = join(tmpdir(), `croak-tui-editor-${randomUUID()}.sh`)
    writeFileSync(script, "#!/bin/sh\nprintf 'edited line\\nsecond line\\n' > \"$1\"\n")
    chmodSync(script, 0o755)
    const previous = process.env.EDITOR
    process.env.EDITOR = script
    try {
      open = harness()
      open.send("초기 입력")
      open.send("\x18") // Ctrl+X
      for (let i = 0; i < 100 && !open.screen().includes("edited line"); i++) await sleep(10)
      expect(open.screen()).toContain("edited line")
      open.send("\r")
      await sleep(20)
      expect(open.session.lines).toEqual(["edited line\nsecond line"])
    } finally {
      if (previous === undefined) delete process.env.EDITOR
      else process.env.EDITOR = previous
      rmSync(script, { force: true })
    }
  })
})

describe("tui 이미지 첨부", () => {
  test("Ctrl+V 는 클립보드 이미지를 세션에 붙이고 개수를 보여준다", async () => {
    const image = { mime: "image/png", data: "AAAA", size: 3, filename: "clipboard" }
    open = harness({ readClipboard: () => image })
    open.send("\x16") // Ctrl+V
    await sleep(30)
    expect(open.session.images).toEqual([image])
    // 40칸에서는 안내 문장도 본문 폭에 맞춰 감싸이므로 줄 사이를 이어 붙여 확인한다.
    const frame = open.frame().split("\n").map((row) => row.trimEnd()).join(" ")
    expect(frame).toContain("[이미지 첨부] clipboard (image/png, 3 B)")
    expect(frame).toContain("대기 1")
  })

  test("클립보드에 이미지가 없으면 안내만 남긴다", async () => {
    open = harness({ readClipboard: () => null })
    open.send("\x16")
    await sleep(30)
    expect(open.session.images).toEqual([])
    expect(open.screen()).toContain("클립보드에 이미지가 없다")
  })

  test("메시지를 보내면 fake 세션의 대기 첨부가 비워진다", async () => {
    const image = { mime: "image/png", data: "AAAA", size: 3, filename: "clipboard" }
    open = harness({ readClipboard: () => image })
    open.send("\x16")
    open.send("설명해줘\r")
    await sleep(30)
    expect(open.session.lines).toEqual(["설명해줘"])
    expect(open.session.images).toEqual([])
  })
})

describe("tui 상태/뷰어", () => {
  test("세션은 탭 제목에 표시하고 모델·추론 수준은 입력창 아래에 둔다", async () => {
    open = harness({ width: 120, height: 24, cwd: "/tmp/proj" })
    open.tui.setStatus({ title: "작업", activity: "busy", model: "croak-small", defaultReasoning: "low" })
    await sleep(30)
    expect(open.screen()).toContain("\x1b]0;🐸 croakcode · 작업 · proj · 요청 중\x1b\\")
    const rows = open.frame().split("\n")
    expect(rows[0]?.trim()).toBe("")
    expect(rows.at(-2)).toContain("croak-small/low(기본)")
    expect(rows.at(-2)).not.toContain("┃")
    expect(rows.at(-3)?.trimEnd()).toBe("┃")
    expect(open.raw().split("\r\n").find((row) => row.includes("croak-small/low"))).not.toContain("\x1b[48;5;")
  })

  test("openViewer 로 전체화면 뷰어를 열고 q 로 닫는다", async () => {
    open = harness()
    open.tui.openViewer("보낸이: a1", "첫줄\n둘째줄")
    await sleep(30)
    let screen = open.screen()
    expect(screen).toContain("첫줄")
    expect(screen).toContain("둘째줄")
    open.send("q")
    await sleep(30)
    // 뷰어를 닫으면 입력줄 프롬프트가 다시 보인다.
    screen = open.screen()
    expect(screen.lastIndexOf("┃")).toBeGreaterThan(-1)
  })
})

describe("tui 메시지 복사", () => {
  test("/copy 는 기본으로 세션 트랜스크립트를 복사한다", async () => {
    const copied: string[] = []
    open = harness({ writeClipboard: (text) => copied.push(text) })
    open.send("/copy\r")
    await sleep(30)
    expect(copied).toHaveLength(1)
    expect(copied[0]).toContain("# t1")
    expect(copied[0]).toContain("## Assistant")
    expect(open.screen()).toContain("세션 트랜스크립트를 클립보드에 복사했다")
    expect(open.session.lines).toEqual([])
  })

  test("/copy last 는 마지막 assistant 메시지만 복사한다", async () => {
    const copied: string[] = []
    open = harness({ writeClipboard: (text) => copied.push(text), width: 80 })
    open.send("/copy last\r")
    await sleep(30)
    expect(copied).toEqual(["마지막 assistant 응답"])
    expect(open.screen()).toContain("마지막 assistant 메시지를 클립보드에 복사했다")
    expect(open.session.lines).toEqual([])
  })

  test("/copy all 은 트랜스크립트를 복사하고 잘못된 인자는 사용법을 보여준다", async () => {
    const copied: string[] = []
    open = harness({ writeClipboard: (text) => copied.push(text) })
    open.send("/copy all\r")
    await sleep(30)
    expect(copied).toHaveLength(1)
    expect(copied[0]).toContain("## User")

    open.send("/copy nope\r")
    await sleep(30)
    expect(copied).toHaveLength(1)
    expect(open.screen()).toContain("사용법: /copy [last|all]")
    expect(open.session.lines).toEqual([])
  })

  test("messages_copy 키바인드는 마지막 assistant 메시지를 복사한다", async () => {
    const copied: string[] = []
    open = harness({
      writeClipboard: (text) => copied.push(text),
      config: { theme: "opencode", keybinds: { ...defaultKeybinds(), messages_copy: "ctrl+y" } },
    })
    open.send("\x19")
    await sleep(30)
    expect(copied).toEqual(["마지막 assistant 응답"])
    expect(open.session.lines).toEqual([])
  })
})

describe("tui 설정", () => {
  test("프롬프트 단축키 Alt+1은 커서에 텍스트를 넣고 바로 보내지 않는다", async () => {
    open = harness({
      config: {
        theme: "opencode",
        keybinds: defaultKeybinds(),
        promptShortcuts: { "alt+1": "진행해" },
      },
    })
    open.send("\x1b1")
    await sleep(10)
    expect(open.session.lines).toEqual([])
    open.send(" 확인")
    open.send("\r")
    await sleep(10)
    expect(open.session.lines).toEqual(["진행해 확인"])
  })

  test("프롬프트 단축키가 있어도 예약된 Ctrl+S 동작은 유지된다", async () => {
    open = harness({
      config: {
        theme: "opencode",
        keybinds: defaultKeybinds(),
        promptShortcuts: { "ctrl+s": "진행해" },
      },
    })
    open.send("보관할 메시지")
    open.send("\x13")
    open.send("\x15")
    await sleep(10)
    open.send("\r")
    await sleep(10)
    expect(open.session.lines).toEqual([])
    open.send("\x10") // Ctrl+P로 stash 복원
    open.send("\r")
    await sleep(10)
    expect(open.session.lines).toEqual(["보관할 메시지"])
  })

  test("tui.json 키바인드가 기본 키를 대체한다", async () => {
    open = harness({
      config: {
        theme: "opencode",
        keybinds: { ...defaultKeybinds(), stash_save: "ctrl+x", stash_pop: "ctrl+y" },
      },
    })
    open.send("보관할 메시지")
    open.send("\x13") // 기본 Ctrl+S 는 더 이상 저장하지 않는다
    open.send("\x15") // 입력을 지운다
    await sleep(10)
    open.send("\r")
    await sleep(10)
    expect(open.session.lines).toEqual([])

    open.send("보관할 메시지")
    open.send("\x18") // Ctrl+X 로 저장
    open.send("\r")
    await sleep(10)
    expect(open.session.lines).toEqual([])

    open.send("\x19") // Ctrl+Y 로 복원
    open.send("\r")
    await sleep(10)
    expect(open.session.lines).toEqual(["보관할 메시지"])
  })

  test("세션 공유 키바인드는 /share·/unshare 명령을 보낸다", async () => {
    open = harness({
      config: {
        theme: "opencode",
        keybinds: { ...defaultKeybinds(), session_share: "ctrl+x", session_unshare: "ctrl+y" },
      },
    })
    open.send("\x18")
    await sleep(10)
    open.send("\x19")
    await sleep(10)
    expect(open.session.lines).toEqual(["/share", "/unshare"])
  })

  test("작업 요약 줄을 클릭하면 그 블록만 접고 펼친다", async () => {
    open = harness({ width: 60, height: 16 })
    open.tui.writeLine("(작업: Worked for 4s | 11:45)")
    open.tui.writeLine("(작업 본문) 생각하던 내용")
    await sleep(30)
    let rows = open.frame().split("\n")
    const y = rows.findIndex((row) => row.startsWith("▸ 작업 시간")) + 1
    expect(y).toBeGreaterThan(0)
    expect(open.frame()).not.toContain("생각하던 내용")

    open.send(`\x1b[<0;2;${y}M`)
    open.send(`\x1b[<0;2;${y}m`)
    await sleep(30)
    rows = open.frame().split("\n")
    expect(open.frame()).toContain("▾ 작업 시간 4s | 11:45")
    expect(open.frame()).toContain("생각하던 내용")

    open.send(`\x1b[<0;2;${y}M`)
    open.send(`\x1b[<0;2;${y}m`)
    await sleep(30)
    expect(open.frame()).toContain("▸ 작업 시간 4s | 11:45")
    expect(open.frame()).not.toContain("생각하던 내용")
  })

  test("Worked for를 닫으면 펼치기 전 스크롤 위치로 돌아간다", async () => {
    open = harness({ width: 40, height: 10 })
    for (let i = 1; i <= 8; i++) open.tui.writeLine(`before ${i}`)
    open.tui.writeLine("(작업: Worked for 4s | 11:45)")
    open.tui.writeLine("(작업 본문) thinking")
    open.tui.writeLine("(나) answer")
    for (let i = 1; i <= 8; i++) open.tui.writeLine(`after ${i}`)
    await sleep(30)
    let rows: string[] = []
    let y = 0
    for (let i = 0; i < 6 && y === 0; i++) {
      open.send("\x1b[5~")
      await sleep(20)
      rows = open.frame().split("\n")
      y = rows.findIndex((row) => row.startsWith("▸ 작업 시간")) + 1
    }
    expect(y).toBeGreaterThan(0)
    const before = open.frame()
    open.send(`\x1b[<0;2;${y}M`)
    open.send(`\x1b[<0;2;${y}m`)
    await sleep(30)
    expect(open.frame()).toContain("thinking")
    rows = open.frame().split("\n")
    y = rows.findIndex((row) => row.startsWith("▾ 작업 시간")) + 1
    expect(y).toBeGreaterThan(0)
    open.send(`\x1b[<0;2;${y}M`)
    open.send(`\x1b[<0;2;${y}m`)
    await sleep(30)
    expect(open.frame()).toBe(before)
  })

  test("display_thinking 키바인드는 작업 내역을 접고 펼친다", async () => {
    open = harness({
      config: { theme: "opencode", keybinds: { ...defaultKeybinds(), display_thinking: "ctrl+t" } },
    })
    open.tui.writeLine("(작업: Worked for 4s | 11:45)")
    open.tui.writeLine("(작업 본문) 생각하던 내용")
    await sleep(30)
    expect(open.frame()).toContain("▸ 작업 시간 4s | 11:45")
    expect(open.frame()).not.toContain("생각하던 내용")
    open.send("\x14")
    await sleep(30)
    expect(open.session.lines).toEqual([])
    expect(open.frame()).toContain("▾ 작업 시간 4s | 11:45")
    expect(open.frame()).toContain("생각하던 내용")
  })

  test("Tab 은 자동완성 제안이 없으면 에이전트 역할도 바꾸지 않고 탭 문자도 넣지 않는다", async () => {
    open = harness()
    open.send("\t")
    open.send("x")
    open.send("\r")
    await sleep(10)
    expect(open.session.cycles).toEqual([])
    expect(open.session.lines).toEqual(["x"])
  })

  test("Tab 은 열린 멘션 제안을 수락하고 에이전트 역할은 바꾸지 않는다", async () => {
    open = harness({ listFiles: () => ["src/index.ts"] })
    open.send("@in")
    await sleep(30)
    open.send("\t")
    await sleep(30)
    expect(open.frame()).toContain("┃ @src/index.ts ")
    expect(open.session.cycles).toEqual([])
  })

  test("agent_cycle 키바인드를 지정하면 그 키로 역할을 바꾼다", async () => {
    open = harness({
      config: { theme: "opencode", keybinds: { ...defaultKeybinds(), agent_cycle: "ctrl+alt+a" } },
    })
    open.send("\x1b\x01")
    await sleep(10)
    expect(open.session.cycles).toEqual([1])
    expect(open.session.lines).toEqual([])
  })

  test("agentCycle=false 면 지정한 agent_cycle 키도 역할을 바꾸지 않는다", async () => {
    open = harness({
      config: { theme: "opencode", keybinds: { ...defaultKeybinds(), agent_cycle: "ctrl+alt+a" }, agentCycle: false },
    })
    open.send("\x1b\x01")
    await sleep(10)
    expect(open.session.cycles).toEqual([])
  })

  test("completion_accept 키바인드를 none 으로 두면 Tab 은 사이드바를 토글한다", async () => {
    open = harness({
      config: { theme: "opencode", keybinds: { ...defaultKeybinds(), completion_accept: "none" } },
    })
    open.send("\t")
    await sleep(30)
    expect(open.frame()).toContain("tab 닫기")
    open.send("\tx")
    open.send("\r")
    await sleep(10)
    expect(open.session.cycles).toEqual([])
    expect(open.session.lines).toEqual(["x"])
  })

  test("which-key 닫기 키는 패널 밖에서 일반 입력을 먹지 않는다", async () => {
    open = harness()
    open.send("q")
    await sleep(20)
    expect(open.frame()).toContain("┃ q")
    open.send("\r")
    await sleep(10)
    expect(open.session.lines).toEqual(["q"])
  })

  test("which-key 패널은 설정된 키바인드를 보여주고 q 로 닫힌다", async () => {
    open = harness()
    open.send("\x1b\x0b") // Ctrl+Alt+K
    await sleep(30)
    let frame = open.frame()
    expect(frame).toContain("which-key")
    expect(frame).toContain("세션을 중단하고")
    expect(frame).toContain("ctrl+q")
    expect(frame).toContain("ctrl+alt+k 닫기")

    open.send("q")
    await sleep(30)
    frame = open.frame()
    expect(frame).not.toContain("which-key")
    expect(frame).toContain("┃ ")
  })

  test("뷰어 닫기 키도 설정으로 바꿀 수 있다", async () => {
    open = harness({
      config: { theme: "opencode", keybinds: { ...defaultKeybinds(), viewer_close: "x" } },
    })
    open.tui.openViewer("보낸이: a1", "내용")
    await sleep(30)
    open.send("q")
    await sleep(30)
    expect(open.screen()).toContain("내용")
    open.send("x")
    await sleep(30)
    expect(open.screen().lastIndexOf("┃")).toBeGreaterThan(-1)
  })
})

describe("tui 사이드바", () => {
  const status = {
    name: "s-1234",
    title: "맥락 제목",
    sessionId: "s-1234",
    agent: "orchestrator",
    cwd: "/work/project",
    model: "croak",
    reasoning: "low",
    inbound: "hold",
    peers: 2,
    thinking: "hide" as const,
    usage: { input: 1200, output: 300, reasoning: 100, cache: { read: 200, write: 0 } },
    contextLimit: 20_000,
    cost: 0.00756,
    mcp: [
      { name: "demo", state: "connected" as const, tools: 1 },
      { name: "dead", state: "failed" as const, tools: 0 },
    ],
    files: [
      { file: "src/a.ts", additions: 3, deletions: 1 },
      { file: "note.txt", additions: 1, deletions: 0 },
    ],
    todos: { done: 1, total: 3 },
    todoItems: [
      { status: "completed", content: "끝난 일" },
      { status: "in_progress", content: "하는 일" },
      { status: "pending", content: "남은 일" },
    ],
  }

  test("Tab 으로 사이드바를 열어 기존 croakcode 처럼 구역·에이전트·수정 파일을 보여준다", async () => {
    open = harness({ width: 100, height: 42 })
    open.tui.setStatus(status)
    await sleep(30)
    expect(open.frame()).not.toContain("SESSION")

    open.send("\t") // Tab
    await sleep(30)
    const frame = open.frame()
    expect(frame).toContain("맥락 제목")
    expect(frame).toContain("s-1234")
    expect(frame).toContain("SESSION")
    expect(frame).toContain("Model")
    expect(frame).toContain("croak/low")
    expect(frame).toContain("Agent")
    expect(frame).toContain("orchestrator")
    expect(frame).toContain("thinking hide")
    expect(frame).toContain("CONTEXT")
    expect(frame).toContain("1,500 tokens")
    expect(frame).toContain("8% used")
    expect(frame).toContain("$0.01 spent")
    expect(frame).toContain("MCP")
    expect(frame).toContain("demo Connected (1)")
    expect(frame).toContain("dead Failed")
    expect(frame).toContain("LSP")
    expect(frame).toContain("LSPs will activate")
    expect(frame).toContain("TODO")
    expect(frame).toContain("1/3 done")
    expect(frame).toContain("[x] 끝난 일")
    expect(frame).toContain("[~] 하는 일")
    expect(frame).toContain("[ ] 남은 일")
    expect(frame).toContain("MODIFIED FILES")
    expect(frame).toContain("src/a.ts +3 -1")
    expect(frame).toContain("note.txt +1")
    expect(frame).toContain("CroakCode 0.7.18")
    expect(frame).toContain("tab 닫기")
    expect(frame).toContain("│")
  })

  test("사이드바는 연결된 LSP 서버를 보여준다", async () => {
    open = harness({ width: 100, height: 36 })
    open.tui.setStatus({
      ...status,
      lsp: [{ id: "typescript", root: ".", status: "connected" }],
    })
    open.send("\t")
    await sleep(30)
    const frame = open.frame()
    expect(frame).toContain("LSP")
    expect(frame).toContain("typescript .")
    expect(frame).not.toContain("LSPs will activate as files are read")
  })

  test("다시 누르면 사이드바를 닫는다", async () => {
    open = harness({ width: 100, height: 31 })
    open.send("\t")
    await sleep(30)
    expect(open.frame()).toContain("SESSION")
    open.send("\t")
    await sleep(30)
    expect(open.frame()).not.toContain("SESSION")
  })

  test("사이드바 회색 글자는 DIM 없이 밝은 색으로 그려 잘 읽힌다", async () => {
    open = harness({ width: 100, height: 31, color: true })
    open.tui.setStatus(status)
    open.send("\t")
    await sleep(30)
    const rows = open.raw().split("\r\n").filter((row) => row.includes("\x1b[48;5;236m"))
    expect(rows.length).toBeGreaterThan(0)
    // muted(회색) 줄은 DIM 없이 밝은 barText 로 그리고, 굵은 헤더는 barName(흰색)을 쓴다.
    const muted = rows.find((row) => row.includes("orchestrator"))
    expect(muted).toBeDefined()
    expect(muted).toContain("\x1b[38;5;252m")
    expect(muted).not.toContain("\x1b[2m")
  })

  test("열린 사이드바는 상태 변경을 즉시 반영한다", async () => {
    open = harness({ width: 100, height: 31 })
    open.tui.setStatus(status)
    open.send("\t")
    await sleep(30)
    expect(open.frame()).toContain("  orchestrator")

    open.tui.setStatus({ agent: "planner", thinking: "show", todos: { done: 2, total: 3 } })
    await sleep(30)
    const frame = open.frame()
    expect(frame).toContain("  planner")
    expect(frame).toContain("thinking show")
    expect(frame).toContain("2/3 done")
  })

  test("사이드바 위에서 휠을 굴리면 사이드바만 스크롤한다", async () => {
    open = harness({ width: 100, height: 22 })
    open.tui.setStatus(status)
    open.send("\t")
    await sleep(30)
    expect(open.frame()).toContain("MCP")
    expect(open.frame()).not.toContain("LSPs will activate as files are read")

    open.send("\x1b[<65;1;10M") // 왼쪽 패널 위 휠 다운
    await sleep(20)
    open.send("\x1b[<65;1;10M")
    await sleep(30)
    expect(open.frame()).toContain("LSPs will activate as files are read")
  })

  test("사이드바 토글 키는 설정으로 바꿀 수 있다", async () => {
    open = harness({
      width: 100,
      height: 31,
      config: { theme: "opencode", keybinds: { ...defaultKeybinds(), sidebar_toggle: "ctrl+g" } },
    })
    open.send("\t") // 기본 Tab 은 더 이상 열지 않는다(사이드바 키가 ctrl+g로 바뀜)
    await sleep(30)
    expect(open.frame()).not.toContain("SESSION")
    open.send("\x07") // Ctrl+G
    await sleep(30)
    expect(open.frame()).toContain("SESSION")
  })
})

describe("tui 색상", () => {
  const prev = { FORCE_COLOR: process.env.FORCE_COLOR, NO_COLOR: process.env.NO_COLOR }
  afterEach(() => {
    if (prev.FORCE_COLOR === undefined) delete process.env.FORCE_COLOR
    else process.env.FORCE_COLOR = prev.FORCE_COLOR
    if (prev.NO_COLOR === undefined) delete process.env.NO_COLOR
    else process.env.NO_COLOR = prev.NO_COLOR
  })

  test("FORCE_COLOR 면 입력창에 테마 배경색이 들어간다", async () => {
    process.env.FORCE_COLOR = "1"
    delete process.env.NO_COLOR
    open = harness()
    await sleep(30)
    expect(open.screen()).toContain(`\x1b[48;5;${resolveTheme("opencode").inputBg}m`)
  })

  test("NO_COLOR 면 색상 코드가 없다", async () => {
    process.env.FORCE_COLOR = "1"
    process.env.NO_COLOR = "1"
    open = harness()
    await sleep(30)
    const screen = open.screen()
    expect(screen).not.toContain(`\x1b[48;5;${resolveTheme("opencode").barBg}m`)
    expect(screen).not.toContain("\x1b[38;5;")
  })

  test("diff 뷰어는 추가/삭제/헤더 색상으로 렌더링된다", async () => {
    process.env.FORCE_COLOR = "1"
    delete process.env.NO_COLOR
    open = harness()
    open.tui.openViewer(
      "diff (staged)",
      ["diff --git a/a.txt b/a.txt", "@@ -1 +1 @@", "+추가", "-삭제"].join("\n"),
    )
    await sleep(30)
    const screen = open.screen()
    expect(screen).toContain("\x1b[38;5;114m+추가\x1b[0m")
    expect(screen).toContain("\x1b[38;5;203m-삭제\x1b[0m")
    expect(screen).toContain("\x1b[38;5;81m@@ -1 +1 @@\x1b[0m")
  })

  test("설정한 테마의 색상으로 렌더링된다", async () => {
    process.env.FORCE_COLOR = "1"
    delete process.env.NO_COLOR
    open = harness({ config: { theme: "nord", keybinds: defaultKeybinds() } })
    open.tui.writeDiff(["+new", "-old"].join("\n"))
    await sleep(30)
    const theme = resolveTheme("nord")
    const screen = open.screen()
    expect(screen).toContain(`\x1b[38;5;${theme.diffAdd}m+new\x1b[0m`)
    expect(screen).toContain(`\x1b[38;5;${theme.diffDel}m-old\x1b[0m`)
    expect(screen).toContain(`\x1b[48;5;${theme.inputBg}m`)
  })

  test("writeDiff 로 들어온 도구 diff 도 색상으로 렌더링된다", async () => {
    process.env.FORCE_COLOR = "1"
    delete process.env.NO_COLOR
    open = harness()
    open.tui.writeDiff(
      ["--- a/file.txt", "+++ b/file.txt", "@@ -1,2 +1,2 @@", " keep", "-old", "+new"].join("\n"),
    )
    await sleep(30)
    const screen = open.screen()
    expect(screen).toContain("\x1b[38;5;114m+new\x1b[0m")
    expect(screen).toContain("\x1b[38;5;203m-old\x1b[0m")
    expect(screen).toContain("\x1b[38;5;81m@@ -1,2 +1,2 @@\x1b[0m")
  })
})

describe("tui 마우스/로그 스크롤", () => {
  test("마우스 캡처를 켜고 끈다", async () => {
    open = harness()
    await sleep(20)
    expect(open.screen()).toContain("\x1b[?1000h")
    expect(open.screen()).toContain("\x1b[?1002h")
    expect(open.screen()).toContain("\x1b[?1006h")
    open.dispose()
    open = null
    const disabled = harness({ config: { theme: "opencode", keybinds: defaultKeybinds(), mouse: false } })
    await sleep(20)
    expect(disabled.screen()).not.toContain("\x1b[?1000h")
    disabled.dispose()
  })

  test("드래그로 선택한 텍스트를 복사하고 선택 영역을 반전 표시한다", async () => {
    const copied: string[] = []
    open = harness({ writeClipboard: (text) => copied.push(text) })
    open.tui.writeLine("hello world")
    await sleep(30)

    open.send("\x1b[<0;1;2M") // 첫 로그 줄
    open.send("\x1b[<32;5;2M") // 5열까지 드래그
    await sleep(30)
    expect(open.raw()).toContain("\x1b[7mhello\x1b[27m world")

    open.send("\x1b[<0;5;2m") // 놓기
    await sleep(30)
    expect(copied).toEqual(["hello"])
    expect(open.frame()).toContain("복사 완료: 5자")
    // 복사 뒤에도 선택 영역은 남아 복사한 범위를 보여 준다.
    expect(open.raw()).toContain("\x1b[7mhello\x1b[27m world")
    open.send("x")
    await sleep(30)
    expect(open.raw()).not.toContain("\x1b[7mhello\x1b[27m world")
  })

  test("드래그 중 새 응답이 와도 처음 잡은 줄을 복사한다", async () => {
    const copied: string[] = []
    open = harness({ writeClipboard: (text) => copied.push(text), width: 40, height: 10 })
    for (let i = 1; i <= 20; i++) open.tui.writeLine(`line ${i}`)
    await sleep(30)
    expect(open.frame()).toContain("line 20")

    open.send("\x1b[<0;1;2M") // 현재 화면 2행 시작
    open.send("\x1b[<32;5;2M") // 5열까지 드래그
    for (let i = 1; i <= 5; i++) open.tui.writeLine(`new ${i}`)
    open.tui.setTurnPreview?.({ text: "streaming answer", reasoning: "" })
    await sleep(30)
    open.send("\x1b[<0;5;2m")
    await sleep(40)

    expect(copied[0]?.startsWith("line")).toBe(true)
    expect(open.frame()).toContain("streaming answer")
  })

  test("클립보드 복사에 실패하면 안내하고 대화 로그는 건드리지 않는다", async () => {
    open = harness({ writeClipboard: () => false })
    open.tui.writeLine("hello world")
    await sleep(30)
    open.send("\x1b[<0;1;2M")
    open.send("\x1b[<32;5;2M")
    open.send("\x1b[<0;5;2m")
    await sleep(30)
    expect(open.frame()).toContain("클립보드에 복사하지 못했다")
  })

  test("WSL은 clip.exe에 UTF-16LE로 쓰고 OSC 52를 끈다", () => {
    const env = { WSL_DISTRO_NAME: "Ubuntu", DISPLAY: ":0", TERM: "xterm-256color" } as NodeJS.ProcessEnv
    const plan = clipboardPlan(env, "linux", (path) => path.includes("clip.exe"))
    expect(plan[0]).toEqual({ command: "win32yank.exe", args: ["-i"] })
    expect(plan[1]).toEqual({ command: "/mnt/c/Windows/System32/clip.exe", args: [], utf16le: true })
    expect(plan.some((command) => command.command === "xclip")).toBe(true)
    expect(allowOsc52(env)).toBe(false)
    expect(allowOsc52({ ...env, CROAKCODE_OSC52: "1" } as NodeJS.ProcessEnv)).toBe(true)
  })

  test("일반 터미널은 OSC 52를 허용하고 WT_SESSION은 막는다", () => {
    expect(allowOsc52({ TERM: "xterm-256color", TERM_PROGRAM: "iTerm.app" } as NodeJS.ProcessEnv)).toBe(true)
    expect(allowOsc52({ TERM: "xterm-256color", WT_SESSION: "1" } as NodeJS.ProcessEnv)).toBe(false)
    expect(allowOsc52({ TERM: "xterm-256color", CROAKCODE_OSC52: "0" } as NodeJS.ProcessEnv)).toBe(false)
  })

  test("스크롤은 입력창을 유지하면서 최신 위치 힌트를 갱신한다", async () => {
    open = harness({ width: 40, height: 10 })
    for (let i = 1; i <= 20; i++) open.tui.writeLine(`line ${i}`)
    await sleep(30)
    const before = open.screen()
    open.send("\x1b[5~")
    await sleep(30)
    const delta = open.screen().slice(open.screen().lastIndexOf(before) + before.length)
    expect(delta).not.toContain("┃")
    expect(delta).toContain("최신에서")
    expect(delta).not.toContain("새 메시지")
    open.send("\x1b[F")
    await sleep(30)
    expect(open.frame()).not.toContain("최신에서")
  })

  test("대화창 단순 클릭은 화면과 스크롤을 바꾸지 않는다", async () => {
    open = harness({ width: 40, height: 10 })
    for (let i = 1; i <= 20; i++) open.tui.writeLine(`line ${i}`)
    await sleep(30)
    const before = open.frame()
    open.send("\x1b[<0;5;5M")
    open.send("\x1b[<0;5;5m")
    await sleep(30)
    expect(open.frame()).toBe(before)
  })

  test("응답이 쌓여도 입력창 위치가 한 줄씩 밀리지 않는다", async () => {
    open = harness({ width: 80, height: 24 })
    open.tui.setStatus({ activity: "busy", phase: "responding" })
    for (let i = 1; i <= 6; i++) {
      open.tui.writeLine(`stream line ${i}`)
      await sleep(20)
      const rows = open.frame().split("\n")
      const content = rows.findIndex((row) => row.startsWith("┃ ") && row.includes("메시지를 입력"))
      expect(content).toBe(20)
    }
  })

  test("로그가 화면을 넘으면 오른쪽에 스크롤바를 그린다", async () => {
    open = harness({ width: 40, height: 10 })
    for (let i = 1; i <= 20; i++) open.tui.writeLine(`line ${i}`)
    await sleep(30)
    const rows = open.frame().split("\n")
    expect(rows.some((row) => row.endsWith("█"))).toBe(true)
    expect(rows.some((row) => row.endsWith("│"))).toBe(true)
  })

  test("휠 업으로 로그를 위로 스크롤하고 새 로그가 와도 위치를 유지한다", async () => {
    open = harness()
    for (let i = 1; i <= 20; i++) open.tui.writeLine(`line ${String(i).padStart(2, "0")}`)
    await sleep(30)
    expect(open.frame()).toContain("line 20")

    open.send("\x1b[<64;1;1M") // 휠 업
    await sleep(30)
    expect(open.frame()).toContain("line 13")
    expect(open.frame()).not.toContain("line 20")

    open.tui.writeLine("new line")
    await sleep(30)
    expect(open.frame()).toContain("line 13")
    expect(open.frame()).not.toContain("new line")
  })

  test("왼쪽 버튼을 누른 채 휠로 여러 화면을 넘겨 처음 잡은 줄까지 복사한다", async () => {
    const copied: string[] = []
    open = harness({ writeClipboard: text => copied.push(text) })
    const lines = Array.from({ length: 35 }, (_, i) => `row-${String(i + 1).padStart(2, "0")}`)
    for (const line of lines) open.tui.writeLine(line)
    await sleep(40)
    const anchor = open.frame().split("\n")[2]!.slice(0, 6)
    open.send("\x1b[<0;6;3M")
    open.send("\x1b[<32;1;2M")
    for (let i = 0; i < 4; i++) open.send("\x1b[<64;1;2M")
    open.tui.writeLine("new while dragging")
    await sleep(40)
    const first = lines.indexOf(anchor) - 13
    expect(open.frame().split("\n")[1]).toContain(lines[first]!)
    expect(open.frame()).not.toContain(anchor)
    expect(copied).toEqual([])
    open.send("\x1b[<0;1;2m")
    expect(copied).toEqual([lines.slice(first, first + 14).join("\n")])
  })

  test.each(["up", "down"])("경계에 드래그를 유지하면 자동 스크롤하고 내부로 돌아오면 멈춘다 %s", async direction => {
    const copied: string[] = []
    open = harness({ writeClipboard: text => copied.push(text) })
    const lines = Array.from({ length: 50 }, (_, i) => `row-${String(i + 1).padStart(2, "0")}`)
    for (const line of lines) open.tui.writeLine(line)
    await sleep(40)
    for (let i = 0; i < 6; i++) open.send("\x1b[<64;1;2M")
    await sleep(40)
    const up = direction === "up"
    const anchor = lines.indexOf(open.frame().split("\n")[2]!.slice(0, 6))
    expect(anchor).toBeGreaterThan(10)
    open.send(`\x1b[<0;${up ? 6 : 1};3M`)
    open.send(up ? "\x1b[<32;1;1M" : "\x1b[<32;6;10M")
    await sleep(250)
    open.send(up ? "\x1b[<32;1;3M" : "\x1b[<32;6;3M")
    await sleep(40)
    const visible = open.frame().split("\n")[2]!.slice(0, 6)
    const end = lines.indexOf(visible)
    expect((end - anchor) * (up ? -1 : 1)).toBeGreaterThanOrEqual(2)
    await sleep(120)
    expect(open.frame().split("\n")[2]).toContain(visible)
    open.send(up ? "\x1b[<0;1;3m" : "\x1b[<0;6;3m")
    expect(copied).toEqual([lines.slice(Math.min(anchor, end), Math.max(anchor, end) + 1).join("\n")])
  })

  test("경계에서 버튼을 놓거나 리사이즈하면 자동 스크롤이 끝난다", async () => {
    const copied: string[] = []
    open = harness({ writeClipboard: text => copied.push(text) })
    for (let i = 1; i <= 40; i++) open.tui.writeLine(`row-${i}`)
    await sleep(40)
    open.send("\x1b[<0;6;3M\x1b[<32;1;1M")
    await sleep(130)
    open.send("\x1b[<0;1;1m")
    await sleep(40)
    const first = open.frame().split("\n")[0]
    await sleep(130)
    expect(open.frame().split("\n")[0]).toBe(first)
    expect(copied).toHaveLength(1)
    open.send("\x1b[<0;6;3M\x1b[<32;1;1M")
    open.resize(44, 12)
    await sleep(140)
    open.send("\x1b[<0;1;1m")
    expect(copied).toHaveLength(1)
  })

  test("선택한 뒤 휠을 굴려도 선택을 유지한 채 로그를 스크롤한다", async () => {
    const copied: string[] = []
    open = harness({ width: 40, height: 10, writeClipboard: (text) => copied.push(text) })
    for (let i = 1; i <= 20; i++) open.tui.writeLine(`line ${String(i).padStart(2, "0")}`)
    await sleep(30)
    expect(open.frame()).toContain("line 20")

    const selected = open.frame().split("\n")[1]!.slice(0, 7)
    const highlight = `\x1b[7m${selected}\x1b[27m`
    // 마지막 부분 갱신만 검사한다. 과거 프레임이나 공통 접두사로 통과하면 안 된다.
    const scroll = async (button: number) => {
      const before = open!.screen().length
      open!.send(`\x1b[<${button};1;1M`)
      await sleep(40)
      return open!.screen().slice(before)
    }
    open.send("\x1b[<0;1;2M\x1b[<32;7;2M\x1b[<0;7;2m")
    await sleep(40)
    expect(copied).toEqual([selected])
    expect(open.raw()).toContain(highlight)
    const moved = await scroll(64)
    expect(open.frame()).not.toContain("line 20")
    expect(moved).toContain(highlight)
    expect(moved.match(/\x1b\[7mline \d+/g)).toEqual([highlight.split("\x1b[27m")[0]!])
    expect(await scroll(64)).not.toContain("\x1b[7mline ")
    expect(await scroll(65)).toContain(highlight)
    expect(copied).toEqual([selected])
  })

  test("여러 화면을 역방향으로 선택하면 스크롤로 다시 보이는 중간 줄도 강조한다", async () => {
    const copied: string[] = []
    open = harness({ writeClipboard: text => copied.push(text) })
    for (let i = 1; i <= 40; i++) open.tui.writeLine(`row-${i}`)
    await sleep(40)
    open.send("\x1b[<0;6;3M\x1b[<32;1;2M" + "\x1b[<64;1;2M".repeat(5) + "\x1b[<0;1;2m")
    await sleep(40)
    const before = open.screen().length
    open.send("\x1b[<65;1;2M".repeat(2))
    await sleep(40)
    const visible = open.frame().split("\n").filter(row => row.startsWith("row-"))
    expect(visible.length).toBeGreaterThan(3)
    for (const row of visible) {
      const label = row.slice(0, 6)
      expect(copied[0]).toContain(label)
      expect(open.screen().slice(before)).toContain(`\x1b[7m${label}`)
    }
  })

  test("본문에서 선택이 끝나는 위치의 선과 블록 문자를 보존한다", async () => {
    const copied: string[] = []
    open = harness({ width: 40, height: 10, writeClipboard: (text) => copied.push(text) })
    for (let i = 0; i < 20; i++) open.tui.writeLine("alpha│█omega")
    await sleep(30)
    const row = open.frame().split("\n")[1]!
    const start = row.indexOf("alpha") + 1
    expect(start).toBeGreaterThan(0)
    open.send(`\x1b[<0;${start};2M`)
    open.send(`\x1b[<32;${start + 6};2M`)
    open.send(`\x1b[<0;${start + 6};2m`)
    await sleep(30)
    expect(copied).toEqual(["alpha│█"])
  })

  test("대화창을 복사할 때 오른쪽 스크롤바 선은 포함하지 않는다", async () => {
    const copied: string[] = []
    open = harness({ width: 40, height: 10, writeClipboard: (text) => copied.push(text) })
    for (let i = 1; i <= 20; i++) open.tui.writeLine(`alpha ${i}`)
    open.tui.writeLine("beta one")
    open.tui.writeLine("beta two")
    await sleep(30)
    // 로그가 화면을 넘어 오른쪽 스크롤바(│/█)가 그려진 상태를 확인한다.
    const rows = open.frame().split("\n")
    expect(rows.some((row) => row.endsWith("│") || row.endsWith("█"))).toBe(true)

    // 두 줄을 가로질러 선택하고 복사한다.
    open.send("\x1b[<0;1;2M")
    open.send("\x1b[<32;6;3M")
    open.send("\x1b[<0;6;3m")
    await sleep(30)
    expect(copied).toHaveLength(1)
    expect(copied[0]).not.toContain("│")
    expect(copied[0]).not.toContain("█")
  })

  test("답변 중 상태 변경 슬래시 명령은 입력을 유지하고 거부한다", async () => {
    open = harness({ width: 80, height: 24 })
    open.tui.setStatus({ activity: "busy", phase: "responding" })
    open.send("/compact\r")
    await sleep(30)
    expect(open.session.lines).toEqual([])
    expect(open.frame()).toContain("/compact")
    expect(open.frame()).toContain("답변이 끝난 뒤 실행할 수 있다")
  })

  test("Alt+S 는 현재 답변을 중단하고 입력을 바로 보낸다", async () => {
    open = harness({ width: 80, height: 24 })
    open.tui.setStatus({ activity: "busy", phase: "responding" })
    open.send("바로 보내기")
    open.send("\x1bs")
    await sleep(20)
    open.tui.setStatus({ activity: "idle" })
    await sleep(100)
    expect(open.session.interrupts).toBe(1)
    expect(open.session.lines).toEqual(["바로 보내기"])
  })

  test("autocomplete false여도 슬래시 명령 메뉴는 열고 파일·Tab 제안은 숨긴다", async () => {
    open = harness({
      width: 80,
      height: 24,
      config: { theme: "opencode", keybinds: defaultKeybinds(), language: "ko", autocomplete: false },
      listFiles: () => ["foo.ts"],
    })
    open.send("/")
    await sleep(30)
    expect(open.frame()).toMatch(/전체 \d+개/)
    expect(open.frame()).toContain("/model")
    open.send("\t")
    await sleep(30)
    expect(open.frame()).toContain("┃ /")

    open.send("\x15")
    open.send("@")
    await sleep(30)
    expect(open.frame()).not.toContain("foo.ts")

    open.send("\x15")
    open.tui.setSuggestion?.("create-mr")
    await sleep(30)
    expect(open.frame()).not.toContain("MR을 올려줘")
  })

  test("대기 중인 프롬프트 수를 입력 힌트에 표시한다", async () => {
    open = harness({ width: 80, height: 24 })
    open.tui.setQueued?.(2)
    await sleep(30)
    expect(open.frame()).toContain("대기 2개")
    open.tui.setQueued?.(0)
    await sleep(30)
    expect(open.frame()).not.toContain("대기 2개")
  })

  test("스트리밍 중 입력해도 전체 화면을 다시 그리지 않는다", async () => {
    open = harness({ width: 80, height: 24 })
    open.tui.setStatus({ activity: "busy", phase: "responding" })
    open.tui.setTurnPreview?.({ text: "stream before", reasoning: "" })
    await sleep(40)
    const before = open.screen().length

    open.send("a")
    open.tui.setTurnPreview?.({ text: "stream before\nstream after", reasoning: "" })
    await sleep(50)
    const output = open.screen().slice(before)
    expect(output).not.toContain("\x1b[2J")
    expect(open.frame()).toContain("stream after")
    expect(open.frame().split("\n").some((row) => row.includes("┃ a"))).toBe(true)
  })

  test("스트리밍 중 위로 스크롤해도 현재 답변이 보이고 새 조각에 앵커가 밀리지 않는다", async () => {
    open = harness({ width: 60, height: 24 })
    for (let i = 1; i <= 12; i++) open.tui.writeLine(`old line ${i}`)
    await sleep(30)
    const preview = Array.from({ length: 20 }, (_, i) => `stream ${i + 1}`).join("\n")
    open.tui.setTurnPreview?.({ text: preview, reasoning: "" })
    await sleep(30)
    expect(open.frame()).toContain("stream 20")

    open.send("\x1b[<64;1;1M") // 휠 업
    await sleep(30)
    const rows = open.frame().split("\n")
    const topStream = rows.find((row) => row.includes("stream "))
    expect(topStream).toBeDefined()
    const marker = topStream?.match(/stream \d+/)?.[0] ?? ""

    open.tui.setTurnPreview?.({ text: `${preview}\nstream 21\nstream 22`, reasoning: "" })
    await sleep(30)
    expect(open.frame()).toContain(marker)
  })

  test("PgUp/PgDn 키로도 로그를 스크롤한다", async () => {
    open = harness()
    for (let i = 1; i <= 20; i++) open.tui.writeLine(`line ${String(i).padStart(2, "0")}`)
    await sleep(30)
    open.send("\x1b[5~") // PageUp
    await sleep(30)
    expect(open.frame()).toContain("line 09")
    expect(open.frame()).not.toContain("line 20")
    open.send("\x1b[6~") // PageDown
    await sleep(30)
    expect(open.frame()).toContain("line 20")
  })

  test("뷰어에서 휠 다운으로 스크롤한다", async () => {
    open = harness()
    const lines = Array.from({ length: 20 }, (_, i) => `line ${String(i + 1).padStart(2, "0")}`)
    open.tui.openViewer("viewer", lines.join("\n"))
    await sleep(30)
    expect(open.frame()).toContain("line 01")
    open.send("\x1b[<65;1;1M") // 휠 다운
    await sleep(30)
    expect(open.frame()).toContain("line 04")
    expect(open.frame()).not.toContain("line 01")
  })

  test("청크로 나뉜 마우스 시퀀스를 처리한다", async () => {
    open = harness()
    for (let i = 1; i <= 20; i++) open.tui.writeLine(`line ${String(i).padStart(2, "0")}`)
    await sleep(30)
    open.send("\x1b[<6")
    await sleep(5)
    open.send("4;1;1M")
    await sleep(30)
    expect(open.frame()).toContain("line 13")
    // 마우스 시퀀스가 입력줄에 문자로 들어가지 않는다.
    open.send("\r")
    await sleep(10)
    expect(open.session.lines).toEqual([])
  })
})

describe("tui 대화상자", () => {
  test("/agents 는 역할 목록을 열고 선택을 세션 명령으로 보낸다", async () => {
    open = harness({
      choices: {
        agents: {
          items: [
            { value: "build", label: "build", description: "구현", current: true },
            { value: "plan", label: "plan", description: "계획" },
          ],
        },
      },
    })
    open.send("/agents\r")
    await sleep(30)
    const frame = open.frame()
    expect(frame).toContain("에이전트")
    expect(frame).toContain("* build")
    expect(frame).toContain("> * build")
    open.send("j")
    await sleep(30)
    open.send("\r")
    await sleep(30)
    expect(open.session.lines).toEqual(["/agents plan"])
  })

  test("/model 대화상자는 현재 모델을 표시하고 선택한 모델을 적용한다", async () => {
    open = harness({
      choices: {
        models: {
          items: [
            { value: "croak-small", label: "croak-small", description: "작은 모델", current: true },
            { value: "croak-fast", label: "croak-fast", description: "빠른 모델" },
          ],
          note: "캐시 목록",
        },
      },
    })
    open.send("/model\r")
    await sleep(30)
    expect(open.frame()).toContain("캐시 목록")
    open.send("\x1b[B")
    await sleep(20)
    open.send("\r")
    await sleep(30)
    expect(open.session.lines).toEqual(["/model croak-fast"])
  })

  test("/croak view 는 croak 기록을 뷰어로 연다", async () => {
    open = harness()
    open.session.croakView = () => "(crk_1234) 완료 · 질문\n  beta [답변]: 답변"
    open.send("/croak view\r")
    await sleep(30)
    const frame = open.frame()
    expect(frame).toContain("croak")
    expect(frame).toContain("crk_1234")
    expect(frame).toContain("beta [답변]")
    expect(open.session.lines).toEqual([])
  })

  test("/skills 는 선택한 스킬을 입력줄에 넣는다", async () => {
    open = harness({
      choices: {
        skills: {
          items: [{ value: "review", label: "review", description: "리뷰 스킬" }],
          note: "선택하면 입력줄에 /이름을 넣는다.",
        },
      },
    })
    open.send("/skills\r")
    await sleep(30)
    open.send("\r")
    await sleep(30)
    expect(open.frame()).toContain("┃ /review ")
    expect(open.session.lines).toEqual([])
    open.send("\r")
    await sleep(30)
    expect(open.session.lines).toEqual(["/review "])
  })

  test("/theme 대화상자는 테마를 바꾸고 esc 로 닫는다", async () => {
    open = harness()
    open.send("/theme\r")
    await sleep(30)
    expect(open.frame()).toContain("테마")
    open.send("j")
    await sleep(20)
    open.send("\r")
    await sleep(30)
    expect(open.frame()).toContain("테마: tokyonight (이 세션에만 적용)")
    open.send("/theme\r")
    await sleep(30)
    open.send("\x1b")
    await sleep(30)
    expect(open.frame()).not.toContain("q/esc 닫기")
  })

  test("/mcp 대화상자는 선택한 서버를 다시 연결한다", async () => {
    open = harness({
      choices: {
        mcp: {
          items: [{ value: "main", label: "main", description: "stdio, 도구 2", current: true }],
        },
      },
    })
    open.send("/mcp\r")
    await sleep(30)
    open.send("\r")
    await sleep(30)
    expect(open.session.lines).toEqual(["/mcp reconnect main"])
  })

  test("/tasks 대화상자는 선택한 태스크의 상태를 연다", async () => {
    open = harness({
      choices: {
        tasks: {
          items: [{ value: "tsk_1", label: "tsk_1 · explorer", description: "completed · 조사" }],
        },
      },
    })
    open.send("/tasks\r")
    await sleep(30)
    expect(open.frame()).toContain("tsk_1 · explorer")
    open.send("\r")
    await sleep(30)
    expect(open.frame()).toContain("태스크: tsk_1")
    expect(open.session.lines).toEqual([])
  })

  test("Shift+Tab으로 자동 승인을 켜면 대기 승인과 새 승인을 즉시 허용한다", async () => {
    open = harness({ width: 100, height: 30 })
    const first = open.tui.approve({
      kind: "tool",
      tool: "write",
      title: "첫 승인",
      detail: "write · a.txt",
      patterns: ["a.txt"],
      prompt: "첫 승인",
    })
    await sleep(30)
    expect(open.frame()).toContain("첫 승인")

    open.send("\x1b[Z")
    expect(await first).toBe("once")
    await sleep(30)
    expect(open.session.autoApproveCalls).toEqual([true])
    expect(open.frame()).toContain("자동 승인 ·")

    const second = await open.tui.approve({
      kind: "tool",
      tool: "read",
      title: "둘째 승인",
      detail: "read · b.txt",
      patterns: ["b.txt"],
      prompt: "둘째 승인",
    })
    expect(second).toBe("once")
    expect(open.frame()).not.toContain("둘째 승인")

    open.send("\x1b[Z")
    await sleep(30)
    expect(open.session.autoApproveCalls).toEqual([true, false])
    expect(open.frame()).not.toContain("자동 승인 ·")

    const third = open.tui.approve({
      kind: "tool",
      tool: "read",
      title: "셋째 승인",
      detail: "read · c.txt",
      patterns: ["c.txt"],
      prompt: "셋째 승인",
    })
    await sleep(30)
    expect(open.frame()).toContain("셋째 승인")
    open.send("n")
    expect(await third).toBe("deny")
  })

  test("자동 승인 옵션으로 시작하면 상태줄에 표시하고 승인을 묻지 않는다", async () => {
    open = harness({ width: 100, height: 30, autoApprove: true })
    await sleep(30)
    expect(open.frame()).toContain("자동 승인 ·")
    const decision = await open.tui.approve({
      kind: "shell",
      tool: "shell",
      title: "셸 승인",
      detail: '"bun" "test"',
      patterns: ["bun test"],
      prompt: "셸 승인",
    })
    expect(decision).toBe("once")
    expect(open.frame()).not.toContain("셸 승인")
  })

  test("승인 대화상자는 기본 거부 선택과 y/a/n 단축키를 제공한다", async () => {
    open = harness()
    const decision = open.tui.approve({
      kind: "tool",
      tool: "write",
      title: "도구 실행 승인",
      detail: "write · a.txt",
      patterns: ["a.txt"],
      prompt: "도구 'write' 실행을 승인할까?",
    })
    await sleep(30)
    const frame = open.frame()
    expect(frame).toContain("도구 실행 승인 — write · a.txt")
    expect(frame).toContain("한 번 허용 (y)")
    expect(frame).toContain("이 세션에서 항상 허용 (a)")
    expect(frame).toMatch(/>\s+거부 \(n\)/)
    open.send("y")
    expect(await decision).toBe("once")
    await sleep(30)
    expect(open.frame()).not.toContain("한 번 허용")
  })

  test("승인 대화상자는 프로젝트·워크스페이스·전역 deny 규칙 선택을 제공한다", async () => {
    open = harness()
    const decision = open.tui.approve({
      kind: "tool",
      tool: "read",
      title: "거부 규칙 승인",
      detail: "read · secret.txt",
      patterns: ["secret.txt"],
      rule: { permission: "read", patterns: ["secret.txt"] },
      workspace: { id: "1", name: "app", directory: "/tmp/app" },
      prompt: "거부 규칙 승인",
    })
    await sleep(30)
    const frame = open.frame()
    expect(frame).toContain("이 프로젝트에서 항상 거부")
    expect(frame).toContain("이 워크스페이스에서 항상 거부")
    expect(frame).toContain("모든 프로젝트에서 항상 거부")
    open.send("\x1b[A")
    open.send("\x1b[A")
    open.send("\x1b[A")
    open.send("\r")
    expect(await decision).toBe("always-deny-project")
  })

  test("/permissions 대화상자는 규칙을 지우고 deny 추가 입력을 채운다", async () => {
    open = harness({
      choices: {
        permissions: {
          items: [
            { value: "remove:3", label: "#3 [프로젝트] read secret.txt", description: "거부 규칙 · 선택하면 지운다", current: true },
            { value: "add-deny", label: "+ deny 규칙 추가", description: "입력줄에 /permissions deny 를 채운다" },
          ],
        },
      },
    })
    open.send("/permissions\r")
    await sleep(30)
    expect(open.frame()).toContain("#3 [프로젝트] read secret.txt")
    open.send("\r")
    await sleep(30)
    expect(open.session.lines).toEqual(["/permissions remove 3"])

    open.send("/permissions\r")
    await sleep(30)
    open.send("\x1b[B")
    open.send("\r")
    await sleep(30)
    expect(open.frame()).toContain("/permissions deny ")
  })

  test("승인 대화상자는 프로젝트 전체 허용 선택을 제공한다", async () => {
    open = harness()
    const decision = open.tui.approve({
      kind: "tool",
      tool: "read",
      title: "프로젝트 승인",
      detail: "read · a.txt",
      patterns: ["a.txt"],
      rule: { permission: "read", patterns: ["a.txt"] },
      prompt: "프로젝트 승인",
    })
    await sleep(30)
    expect(open.frame()).toContain("이 프로젝트에서 항상 허용 (p)")
    open.send("p")
    expect(await decision).toBe("always-project")
  })

  test("승인 대화상자는 전역 허용 선택을 제공한다", async () => {
    open = harness()
    const decision = open.tui.approve({
      kind: "tool",
      tool: "read",
      title: "전역 승인",
      detail: "read · a.txt",
      patterns: ["a.txt"],
      rule: { permission: "read", patterns: ["a.txt"] },
      prompt: "전역 승인",
    })
    await sleep(30)
    expect(open.frame()).toContain("모든 프로젝트에서 항상 허용 (g)")
    open.send("g")
    expect(await decision).toBe("always-global")
  })

  test("승인 대화상자는 워크스페이스 범위 허용 선택을 제공한다", async () => {
    open = harness()
    const decision = open.tui.approve({
      kind: "tool",
      tool: "read",
      title: "워크스페이스 승인",
      detail: "read · a.txt",
      patterns: ["a.txt"],
      rule: { permission: "read", patterns: ["a.txt"] },
      workspace: { id: "wrk_1", name: "app", directory: "/tmp/app" },
      prompt: "워크스페이스 승인",
    })
    await sleep(30)
    expect(open.frame()).toContain("이 워크스페이스에서만 항상 허용 (w)")
    open.send("w")
    expect(await decision).toBe("always-workspace")
  })

  test("승인 대화상자는 요청을 큐에 두고 하나씩 처리한다", async () => {
    open = harness()
    const first = open.tui.approve({
      kind: "tool",
      tool: "read",
      title: "첫 승인",
      detail: "read · a.txt",
      patterns: ["a.txt"],
      prompt: "첫 승인",
    })
    const second = open.tui.approve({
      kind: "shell",
      tool: "shell",
      title: "둘째 승인",
      detail: '"bun" "test"',
      patterns: ["bun test"],
      prompt: "둘째 승인",
    })
    await sleep(30)
    expect(open.frame()).toContain("첫 승인")
    expect(open.frame()).not.toContain("둘째 승인")
    open.send("n")
    expect(await first).toBe("deny")
    await sleep(30)
    expect(open.frame()).toContain("둘째 승인")
    open.send("a")
    expect(await second).toBe("always")
  })

  test("승인 대화상자는 세션 전체 허용을 제공하지 않을 수 있고 esc 는 거부한다", async () => {
    open = harness()
    const decision = open.tui.approve({
      kind: "authority",
      tool: "shell",
      title: "위임 권한 승인",
      detail: "shell · grant_capability",
      patterns: ["shell"],
      allowAlways: false,
      prompt: "위임 권한 승인",
    })
    await sleep(30)
    expect(open.frame()).toContain("위임 권한 승인")
    expect(open.frame()).not.toContain("이 세션에서 항상 허용")
    expect(open.frame()).not.toContain("이 프로젝트에서 항상 허용")
    expect(open.frame()).not.toContain("모든 프로젝트에서 항상 허용")
    open.send("\x1b")
    expect(await decision).toBe("deny")
    await sleep(30)
    expect(open.frame()).not.toContain("위임 권한 승인")
  })

  test("/palette 는 명령 목록을 열고 선택한 명령을 입력줄에 넣는다", async () => {
    open = harness()
    open.send("/palette\r")
    await sleep(30)
    expect(open.frame()).toContain("명령 팔레트")
    expect(open.frame()).toContain("/model — 모델을 고른다")
    for (let i = 0; i < 11; i++) {
      open.send("j")
      await sleep(10)
    }
    open.send("\r")
    await sleep(30)
    expect(open.frame()).toContain("┃ /help")
    expect(open.session.lines).toEqual([])
    open.send("\r")
    await sleep(30)
    expect(open.session.lines).toEqual(["/help"])
  })

  test("/revert 는 사용자 턴 목록을 열고 선택한 턴으로 되돌린다", async () => {
    open = harness()
    open.send("/revert\r")
    await sleep(30)
    expect(open.frame()).toContain("메시지 되돌리기")
    expect(open.frame()).toContain("턴 2: 둘째 질문")
    open.send("j")
    await sleep(10)
    open.send("\r")
    await sleep(30)
    expect(open.session.reverted).toEqual([1])
    expect(open.frame()).toContain("턴 1 이후를 되돌렸다")
  })

  test("/providers 대화상자는 게이트 로그인을 시작한다", async () => {
    open = harness({
      choices: {
        providers: {
          items: [
            { value: "litellm-head", label: "litellm-head", description: "게이트 로그인 필요" },
            { value: "custom", label: "custom", description: "자격 증명 없음" },
          ],
          note: "litellm-head를 고르면 게이트 로그인을 시작한다.",
        },
      },
    })
    open.send("/providers\r")
    await sleep(30)
    expect(open.frame()).toContain("공급자")
    expect(open.frame()).toContain("litellm-head — 게이트 로그인 필요")
    open.send("\r")
    await sleep(30)
    expect(open.session.lines).toEqual(["/login"])
  })

  test("/login 은 확인 코드 입력 모드로 바꾸고 코드를 로그인 교환에 보낸다", async () => {
    open = harness()
    open.send("/login\r")
    await sleep(30)
    expect(open.session.lines).toEqual(["/login"])
    expect(open.frame()).toContain("확인 코드 입력")

    open.send("ABCD-1234\r")
    await sleep(30)
    expect(open.session.lines).toEqual(["/login", "/login ABCD-1234"])
    expect(open.frame()).toContain("확인 코드를 제출했다.")
    // 코드 자체는 화면 로그에 남기지 않는다.
    expect(open.frame()).not.toContain("ABCD-1234")
  })

  test("/login 코드 모드에서도 /login <코드> 접두사를 받아들인다", async () => {
    open = harness()
    open.send("/login\r")
    await sleep(30)
    open.send("/login EFGH-5678\r")
    await sleep(30)
    expect(open.session.lines).toEqual(["/login", "/login EFGH-5678"])
  })

  test("/login 코드 입력은 Esc 로 취소하고 다음 입력은 일반 대화로 보낸다", async () => {
    open = harness()
    open.send("/login\r")
    await sleep(30)
    open.send("\x1b")
    await sleep(120)
    expect(open.frame()).toContain("로그인 코드 입력을 취소했다.")
    open.send("hello\r")
    await sleep(30)
    expect(open.session.lines).toEqual(["/login", "hello"])
  })

  test("/login <코드> 직접 입력은 코드 모드를 거치지 않는다", async () => {
    open = harness()
    open.send("/login ABCD\r")
    await sleep(30)
    expect(open.session.lines).toEqual(["/login ABCD"])
    expect(open.frame()).not.toContain("확인 코드 입력")
  })

  test("/providers 에서 게이트를 고르면 로그인 코드 입력 모드로 들어간다", async () => {
    open = harness()
    open.session.choiceSets.providers = {
      items: [{ label: "litellm-head", value: "litellm-head", current: true }],
    }
    open.send("/providers\r")
    await sleep(30)
    open.send("\r")
    await sleep(30)
    expect(open.session.lines).toEqual(["/login"])
    expect(open.frame()).toContain("확인 코드 입력")
  })

  test("여유 레이아웃은 로그인 코드 입력 박스를 보여 준다", async () => {
    open = harness({ width: 100, height: 24 })
    open.send("/login\r")
    await sleep(30)
    expect(open.frame()).toContain("  로그인 코드")
    expect(open.frame()).toContain("브라우저에 표시된 확인 코드")
  })

  test("응답 뒤 다음 행동 제안을 입력창에 보여 주고 Tab으로 수락한다", async () => {
    open = harness({ width: 80, height: 24 })
    open.tui.setSuggestion!("create-mr")
    await sleep(30)
    expect(open.frame()).toContain("⇥ MR을 올려줘")
    expect(open.frame()).toContain("Tab 제안 수락")
    open.send("\t")
    await sleep(30)
    expect(open.frame()).toContain("┃ MR을 올려줘")
    expect(open.frame()).not.toContain("⇥ MR을 올려줘")
  })

  test("이어가는 세션은 시작할 때 이전 대화를 로그에 보여 준다", async () => {
    open = harness({
      width: 100,
      height: 24,
      historyLines: ["(사용자) 이전 질문", "(나) 이전 답변"],
    })
    await sleep(30)
    const screen = open.frame()
    expect(screen).toContain("이전 질문")
    expect(screen).toContain("이전 답변")
    expect(screen).not.toContain("based on opencode")
  })

  test("질문 대화상자는 선택지를 보여 주고 Enter로 답한다", async () => {
    open = harness({ width: 80, height: 24 })
    const answer = open.tui.askQuestion!({
      question: {
        question: "진행할까?",
        header: "확인",
        options: [{ label: "예" }, { label: "아니오" }],
        multiple: false,
        custom: true,
      },
      index: 0,
      total: 1,
    })
    await sleep(30)
    expect(open.frame()).toContain("[질문 1/1] 확인")
    expect(open.frame()).toContain("1. 예")
    open.send("\r")
    await expect(answer).resolves.toBe("예")
    await sleep(30)
    expect(open.frame()).not.toContain("[질문 1/1]")
  })

  test("질문 대화상자에서 직접 입력을 고르면 입력 줄에서 답한다", async () => {
    open = harness({ width: 80, height: 24 })
    const answer = open.tui.askQuestion!({
      question: {
        question: "이름은?",
        options: [{ label: "기본" }],
        multiple: false,
        custom: true,
      },
      index: 0,
      total: 1,
    })
    await sleep(30)
    // 선택지 1개 다음의 '직접 입력'으로 이동해 입력 모드를 연다.
    open.send("\x1b[B\r")
    await sleep(30)
    expect(open.frame()).toContain("답변:")
    open.send("새 이름\r")
    await expect(answer).resolves.toBe("새 이름")
  })

  test("/sessions 대화상자는 선택한 세션을 읽기 전용 뷰어로 연다", async () => {
    open = harness({
      choices: {
        sessions: {
          items: [
            { value: "ses_one", label: "첫 세션", description: "completed · 메시지 2개", current: true },
          ],
          note: "선택하면 그 세션의 대화를 읽기 전용으로 연다.",
        },
      },
    })
    open.send("/sessions\r")
    await sleep(30)
    expect(open.frame()).toContain("첫 세션")
    open.send("\r")
    await sleep(30)
    expect(open.frame()).toContain("세션 ses_one")
    expect(open.frame()).toContain("사용자: 안녕")
  })

  test("/projects 대화상자는 선택한 프로젝트로 전환한다", async () => {
    open = harness({
      choices: {
        projects: {
          items: [
            { value: "prj_one", label: "croakcode", description: "/work/croakcode", current: true },
            { value: "prj_two", label: "other", description: "/work/other" },
          ],
          note: "선택하면 그 프로젝트의 작업 디렉터리에서 새 세션을 시작한다.",
        },
      },
    })
    open.send("/projects\r")
    await sleep(30)
    expect(open.frame()).toContain("croakcode — /work/croakcode")
    open.send("j")
    await sleep(10)
    open.send("\r")
    await sleep(30)
    expect(open.session.switched).toEqual(["prj_two"])
  })

  test("compaction 단계는 진행 줄과 탭 제목에 즉시 표시한다", async () => {
    open = harness({ width: 80, height: 24 })
    open.tui.setStatus({ activity: "busy", phase: "compacting" })
    await sleep(30)
    expect(open.frame()).toContain("대화 압축 중")
    expect(open.screen()).toContain("대화 압축 중")
  })

  test("/status는 세션 설정과 실제 사용량을 표기한다", async () => {
    open = harness({ width: 100, height: 34, sessionId: "ses_status", cwd: "/tmp/project", model: "croak" })
    open.tui.setStatus({
      defaultReasoning: "medium",
      contextLimit: 1000,
      configSources: ["/tmp/project/croakcode.json"],
      usage: { input: 100, output: 25, reasoning: 5, cache: { read: 20, write: 0 } },
    })
    open.send("/status\r")
    await sleep(35)
    const screen = open.frame()
    expect(screen).toContain("세션 상태")
    expect(screen).toContain("세션 ID  ses_status")
    expect(screen).toContain("추론 수준  medium (기본)")
    expect(screen).toContain("컨텍스트 사용량  125 / 1,000 (13%)")
    expect(screen).toContain("남은 컨텍스트  875")
    expect(screen).toContain("설정 출처  /tmp/project/croakcode.json")
    expect(open.session.lines).toEqual([])
  })

  test("ctrl+g 는 명령 팔레트를 연다", async () => {
    open = harness()
    open.send("\x07")
    await sleep(30)
    expect(open.frame()).toContain("명령 팔레트")
    expect(open.frame()).toContain("/model — 모델을 고른다")
  })
})

describe("tui 플러그인", () => {
  const plugins = (calls: string[]): LoadedTuiPlugins => ({
    commands: [
      {
        name: "demo.ping",
        slashName: "ping",
        run: (args: string) => {
          calls.push(args)
        },
      },
    ],
    slots: [{ order: 0, slots: { sidebar_content: () => ["플러그인 슬롯 내용"] } }],
    files: ["demo.mjs"],
    errors: [],
    skipped: [],
    emitEvent: () => {},
    bindState: () => {},
    dispose: async () => {},
  })

  test("슬래시 명령은 세션이 아니라 플러그인이 처리한다", async () => {
    const calls: string[] = []
    open = harness({ plugins: plugins(calls) })
    open.send("/ping hello\r")
    await sleep(20)
    expect(calls).toEqual(["hello"])
    expect(open.session.lines).toEqual([])
  })

  test("세션이 처리하는 이름은 플러그인이 가로채지 않는다", async () => {
    const calls: string[] = []
    open = harness({
      plugins: {
        ...plugins(calls),
        commands: [{ name: "croak.login", slashName: "login", run: (args) => calls.push(args) }],
      },
    })
    open.send("/login\r")
    await sleep(20)
    expect(calls).toEqual([])
    expect(open.session.lines).toEqual(["/login"])
  })

  test("sidebar_content 슬롯을 사이드바에 렌더한다", async () => {
    const calls: string[] = []
    open = harness({ plugins: plugins(calls), width: 80, height: 40 })
    open.send("\t")
    await sleep(30)
    expect(open.frame()).toContain("Plugins")
    expect(open.frame()).toContain("플러그인 슬롯 내용")
  })

  test("sidebar_content 슬롯은 세션마다 한 번만 평가한다", async () => {
    let calls = 0
    open = harness({
      width: 80,
      height: 40,
      plugins: {
        ...plugins([]),
        slots: [
          {
            order: 0,
            slots: {
              sidebar_content: () => {
                calls += 1
                return ["한 번만"]
              },
            },
          },
        ],
      },
    })
    open.send("\t")
    await sleep(30)
    expect(calls).toBe(1)
    open.send("ab")
    await sleep(30)
    expect(calls).toBe(1)
  })

  test("start 는 현재 세션 상태를 플러그인에 연결한다", () => {
    let bound: TuiPluginStateBinding | null | undefined
    const opened = harness({
      plugins: {
        ...plugins([]),
        bindState: (binding) => {
          bound = binding
        },
      },
    })
    open = opened
    expect(bound?.sessionID).toBe(opened.session.id)
    expect(bound?.status?.()).toBe("idle")
    expect(bound?.messages?.()).toEqual([])
  })
})

describe("tui P0 orientation", () => {
  test("런치패드는 모델·에이전트·최근 세션과 단축키를 보여 준다", async () => {
    open = harness({
      launchpad: true,
      width: 80,
      height: 14,
      model: "croak-small",
      agent: "reviewer",
      sessionId: "ses_home",
      choices: {
        sessions: {
          items: [
            { label: "최근 작업 A", value: "ses_a" },
            { label: "최근 작업 B", value: "ses_b" },
          ],
        },
      },
    })
    await sleep(40)
    const screen = open.frame()
    expect(screen).toContain(" croakcode")
    expect(screen).toContain("모델 croak-small · 에이전트 reviewer")
    expect(screen).toContain("세션 ses_home")
    expect(screen).toContain("최근 작업 A · 최근 작업 B")
    expect(screen).toContain("? 단축키 · / 명령 · @ 파일")
    open.send("h")
    await sleep(30)
    // 입력 중에는 홈을 유지하고, 제출해야 사라진다.
    expect(open.frame()).toContain("▄▀▀▄▄▀▀▄")
    expect(open.frame()).toContain(" croakcode")
    open.send("\r")
    await sleep(30)
    expect(open.frame()).not.toContain(" croakcode")
    expect(open.frame()).not.toContain("▄▀▀▄▄▀▀▄")
  })

  test("큰 글꼴로 80칸 미만이어도 런치패드에 개구리를 보여 준다", async () => {
    open = harness({ launchpad: true, width: 51, height: 30 })
    await sleep(40)
    const screen = open.frame()
    expect(screen).toContain("▄▀▀▄▄▀▀▄")
    expect(screen).toContain("█ ▀  ▀ █")
    expect(screen).toContain(" croakcode")
    expect(screen).toContain("모델")
    // 밀도 입력줄(> )은 그대로 쓴다.
    expect(screen).not.toContain("╭─ 입력 ")
    open.send("h")
    await sleep(30)
    expect(open.frame()).toContain("▄▀▀▄▄▀▀▄")
  })

  test("런치패드에서 최근 세션을 골라 Enter로 이어서 연다", async () => {
    open = harness({
      launchpad: true,
      width: 100,
      height: 30,
      sessionId: "ses_now",
      choices: {
        sessions: {
          items: [
            { value: "ses_now", label: "지금 세션", current: true },
            { value: "ses_a", label: "이전 대화 A" },
            { value: "ses_b", label: "이전 대화 B" },
          ],
        },
      },
    })
    await sleep(40)
    // 현재 세션은 숨기고 첫 항목은 선택 전 표식(›)으로 그린다.
    let screen = open.frame()
    expect(screen).toContain("› 이전 대화 A")
    expect(screen).not.toContain("지금 세션")

    open.send("\x1b[B")
    await sleep(30)
    screen = open.frame()
    expect(screen).toContain("❯ 이전 대화 A")
    expect(screen).toContain("↑/↓ 최근 세션 · Enter 이어가기")

    open.send("\r")
    await sleep(30)
    expect(open.session.opened).toEqual(["ses_a"])
  })

  test("런치패드 최근 세션 선택은 Esc와 입력으로 풀린다", async () => {
    open = harness({
      launchpad: true,
      width: 100,
      height: 30,
      choices: {
        sessions: { items: [{ value: "ses_a", label: "이전 대화 A" }] },
      },
    })
    await sleep(40)
    open.send("\x1b[B")
    await sleep(30)
    expect(open.frame()).toContain("❯ 이전 대화 A")

    open.send("\x1b")
    await sleep(120)
    expect(open.frame()).toContain("› 이전 대화 A")

    open.send("\x1b[B")
    await sleep(30)
    expect(open.frame()).toContain("❯ 이전 대화 A")
    open.send("h")
    await sleep(30)
    expect(open.frame()).toContain("› 이전 대화 A")
    expect(open.frame()).toContain("┃ h")
  })

  test("/language로 바꾼 뒤 / 명령 메뉴도 새 언어로 보여 준다", async () => {
    open = harness()
    open.send("/language en\r")
    await sleep(30)
    open.send("/")
    await sleep(30)
    expect(open.frame()).toContain("Choose a model")
    expect(open.frame()).not.toContain("모델과 추론 수준")
  })

  test("language: en이면 홈·입력 힌트를 영어로 보여 준다", async () => {
    open = harness({
      launchpad: true,
      width: 100,
      height: 30,
      config: { theme: "opencode", keybinds: defaultKeybinds(), language: "en" },
    })
    await sleep(40)
    const frame = open.frame()
    expect(frame).toContain("Model")
    expect(frame).toContain("Agent")
    expect(frame).toContain("Enter send")
    expect(frame).not.toContain("모델")
    open.send("/language ko\r")
    await sleep(30)
    expect(open.frame()).toContain("모델")
  })

  test("넓은 터미널은 기존 croakcode 홈(개구리·라벨 카드·입력 박스)을 보여 준다", async () => {
    open = harness({
      launchpad: true,
      width: 100,
      height: 30,
      model: "croak",
      agent: "orchestrator",
      sessionId: "ses_wide",
      cwd: "/tmp/project",
    })
    await sleep(40)
    const screen = open.frame()
    expect(screen).toContain("▄▀▀▄▄▀▀▄")
    expect(screen).toContain("█ ▀  ▀ █")
    expect(screen).toContain("모델        croak")
    expect(screen).toContain("에이전트      orchestrator")
    expect(screen).toContain("디렉터리      /tmp/project")
    expect(screen).toContain("세션        ses_wide")
    expect(screen).toContain("based on opencode")
    expect(screen).toContain("┃ 코드베이스의 TODO 하나를 고쳐 줘")
    expect(screen).toContain("  /tmp/project · croak/기본 · orchestrator")
    open.send("hi")
    await sleep(30)
    // 입력 중에는 홈이 남아 있고, 제출하면 대화 로그로 바뀐다.
    expect(open.frame()).toContain("▄▀▀▄▄▀▀▄")
    expect(open.frame()).toContain("┃ hi")
    open.send("\r")
    await sleep(30)
    expect(open.frame()).not.toContain("▄▀▀▄▄▀▀▄")
    expect(open.frame()).toContain("> hi")
  })

  test("좁은 화면에서도 작업 요약과 croakcode 입력창을 그린다", async () => {
    open = harness({ width: 40, height: 8, model: "croak" })
    open.tui.writeLine("(작업: Worked for 4s | 11:45)")
    open.tui.writeLine("(나) 응답")
    await sleep(30)
    const screen = open.frame()
    expect(screen).toContain("▸ 작업 시간 4s | 11:45")
    expect(screen).toContain("┃ ")
  })

  test("진행 상태는 로그를 스크롤해도 입력창 위에 남는다", async () => {
    open = harness({ width: 60, height: 16 })
    for (let i = 1; i <= 20; i++) open.tui.writeLine(`line ${i}`)
    open.tui.setStatus({ activity: "busy", phase: "responding" })
    await sleep(30)
    expect(open.frame()).toContain("● 응답 중 ·")
    open.send("\x1b[5~")
    await sleep(30)
    expect(open.frame()).toContain("● 응답 중 ·")
    expect(open.frame()).not.toContain("line 20")
  })

  test("좁은 밀도 레이아웃에서도 힌트 줄에 모델·시각·상태를 보여 준다", async () => {
    open = harness({ width: 40, height: 10, model: "croak" })
    open.tui.setStatus({ reasoning: "high", activity: "busy", phase: "tool" })
    await sleep(30)
    const meta = open.frame().split("\n").at(-2) ?? ""
    expect(meta).toMatch(/croak\/high.*\d+:\d{2}\.\d{3}s · ● 도구/)
  })

  test("입력창이 좁아도 오른쪽 시각·상태는 남긴다", async () => {
    open = harness({
      width: 80,
      height: 30,
      agent: "very-long-orchestrator-agent",
      model: "very-long-model-name",
      config: { theme: "opencode", keybinds: defaultKeybinds(), language: "ko", sidebar: true },
    })
    open.tui.setStatus({ reasoning: "high", activity: "busy", phase: "tool" })
    await sleep(30)
    const meta = open.frame().split("\n").at(-2)
    expect(meta).toMatch(/\d+:\d{2}\.\d{3}s · ● 도구/)
  })

  test("입력창 아래에 모델·추론강도·시간·상태를 보여 준다", async () => {
    open = harness({ width: 100, height: 24, model: "croak", agent: "orchestrator" })
    open.tui.setStatus({ reasoning: "high", activity: "busy", phase: "tool" })
    await sleep(30)
    const meta = open.frame().split("\n").at(-2)
    expect(meta).toContain("croak/high · orchestrator")
    expect(meta).toMatch(/\d+:\d{2}\.\d{3}s · ● 도구/)
  })

  test("여유 레이아웃의 입력·힌트·커서가 한 프레임 안에 들어간다", async () => {
    open = harness({ launchpad: true, width: 80, height: 24 })
    await sleep(40)
    const frame = open.raw().slice(0, open.raw().lastIndexOf("\x1b["))
    const stripped = frame.replace(/\x1b\[[0-9;?]* ?[A-Za-z]/g, "")
    // 상단 테두리 · 입력 · 힌트 세 줄이 마지막 세 줄을 차지해야 한다.
    expect(stripped).toContain("┃ 코드베이스의 TODO 하나를 고쳐 줘")
    expect(stripped).toContain("코드베이스의 TODO 하나를 고쳐 줘")
    expect(stripped).toContain("  Enter 전송 · / 명령")
    // 커서는 입력 줄(위에서 두 번째)로 옮겨야 한다. 프레임 끝 커서 이동이 그 줄을 가리킨다.
    // 빈 입력이면 placeholder 첫 글자(코) 위에 캐럿이 놓이므로 열은 3이다.
    expect(open.raw().trimEnd()).toMatch(/\x1b\[21;3H$/)
    // 캐럿은 소프트웨어 역상 블록이 아니라 하드웨어 커서(깜빡이는 세로 막대)로 그린다.
    expect(open.screen()).toContain("\x1b[?25h")
    expect(open.screen()).toContain("\x1b[5 q")
    expect(open.raw()).not.toContain("\x1b[7m코")
  })

  test("이어지는 출력 줄에도 세로 표식을 유지한다", async () => {
    open = harness({ width: 40, height: 10 })
    open.tui.writeLine("(나) 답\n이어지는 둘째 줄")
    open.tui.writeLine("(도구) 실행\n도구 출력 둘째 줄")
    await sleep(30)
    const screen = open.frame()
    expect(screen).toContain("● 답")
    expect(screen).toContain("  이어지는 둘째 줄")
    expect(screen).toContain("· 도구 출력 둘째 줄")
  })

  test("좁은 터미널은 기존 밀도 레이아웃을 유지한다", async () => {
    open = harness({ launchpad: true, width: 40, height: 10 })
    await sleep(30)
    const screen = open.frame()
    expect(screen).toContain("┃ ")
    expect(screen).not.toContain("╭─")
    expect(screen).not.toContain("▄▀▀▄▄▀▀▄")
  })

  test("대화 메시지 사이와 본문 위아래에 빈 줄을 둔다", async () => {
    open = harness({ width: 60, height: 16 })
    open.tui.writeLine("(사용자) 첫 질문")
    open.tui.writeLine("(나) 첫 답")
    open.tui.writeLine("(사용자) 둘째 질문")
    await sleep(30)
    const rows = open.frame().split("\n")
    const first = rows.findIndex((row) => row.startsWith("> 첫 질문"))
    const answer = rows.findIndex((row) => row.startsWith("● 첫 답"))
    const second = rows.findIndex((row) => row.startsWith("> 둘째 질문"))
    expect(first).toBeGreaterThan(0)
    expect(answer).toBeGreaterThan(first + 1)
    expect(second).toBeGreaterThan(answer + 1)
  })

  test("역할 라벨은 숨기고 세로 표식만 붙인다", async () => {
    open = harness()
    open.tui.writeLine("(사용자) 질문")
    open.tui.writeLine("(나) 답")
    await sleep(30)
    const screen = open.frame()
    expect(screen).toContain("> 질문")
    expect(screen).toContain("● 답")
    expect(screen).not.toContain("(사용자)")
    expect(screen).not.toContain("(나)")
  })

  test("시스템 안내는 대화 로그를 채우지 않고 /logs에 남긴다", async () => {
    open = harness({ launchpad: true, width: 100, height: 30 })
    open.tui.writeLine("세션 시작: t1 (ses_home) 수신 규칙: hold 에이전트: croak")
    open.tui.writeLine("(플러그인 오류) /tmp/plugin.tsx: Cannot find package '@opentui/solid'")
    await sleep(30)
    let screen = open.frame()
    // 홈은 유지되고, 오류는 대화 로그가 아니라 입력줄 안내로만 보인다.
    expect(screen).toContain("based on opencode")
    expect(screen).toContain("! (플러그인 오류)")
    expect(screen).not.toContain("세션 시작:")

    open.send("/logs\r")
    await sleep(40)
    expect(open.session.lines).toEqual([])
    screen = open.frame()
    expect(screen).toContain("시스템 로그 (2)")
    expect(screen).toContain("세션 시작:")
    expect(screen).toContain("Cannot find package")

    // 뷰어를 닫고 대화를 시작하면 시스템 안내가 대화 로그에 섞이지 않는다.
    open.send("\x1b")
    await sleep(200)
    expect(open.frame()).not.toContain("시스템 로그")
    open.send("hi\r")
    await sleep(40)
    expect(open.session.lines).toEqual(["hi"])
    screen = open.frame()
    expect(screen).not.toContain("Cannot find package")
    expect(screen).not.toContain("세션 시작:")
  })

  test("로그인 안내는 입력줄에 잠깐 보이고 코드 제출 뒤 사라진다", async () => {
    open = harness({ width: 100, height: 30 })
    open.tui.writeLine("브라우저에서 로그인하세요. 화면에 나온 확인 코드를 입력줄에 입력하라.")
    await sleep(30)
    expect(open.frame()).toContain("브라우저에서 로그인하세요")
    open.send("ABCD-1234\r")
    await sleep(30)
    expect(open.session.lines).toEqual(["ABCD-1234"])
    expect(open.frame()).not.toContain("브라우저에서 로그인하세요")
  })

  test("세션 시작 로그만 있으면 런치패드를 유지하고 다른 로그가 오면 숨긴다", async () => {
    open = harness({ launchpad: true, width: 80, height: 14 })
    open.tui.writeLine("세션 시작: t1 (ses_home) 수신 규칙: hold 에이전트: croak")
    await sleep(30)
    expect(open.frame()).toContain(" croakcode")
    open.tui.writeLine("(시스템) 알림")
    await sleep(30)
    expect(open.frame()).not.toContain(" croakcode")
    expect(open.frame()).toContain("· 알림")
  })

  test("/ 입력은 인라인 명령 메뉴를 열고 Tab·Enter 로 실행한다", async () => {
    open = harness()
    open.send("/mod")
    await sleep(30)
    expect(open.frame()).toContain("/model")
    expect(open.frame()).toContain("모델을 고른다")
    open.send("\t")
    await sleep(30)
    expect(open.frame()).toContain("┃ /model ")
    open.send("\r")
    await sleep(40)
    expect(open.frame()).toContain("모델")
    expect(open.session.lines).toEqual([])
  })

  test("/만 입력하면 전체 명령 메뉴를 스크롤해 고를 수 있다", async () => {
    open = harness({ width: 80, height: 24 })
    open.send("/")
    await sleep(30)
    expect(open.frame()).toMatch(/전체 \d+개/)
    expect(open.frame()).toContain("/model")
    for (let i = 0; i < 30; i++) {
      open.send("\x1b[B")
      await sleep(5)
    }
    await sleep(30)
    expect(open.frame()).toContain("/permissions")
  })

  test("부분 갱신은 대화창과 메타에 같은 단계와 밀리초를 표시한다", async () => {
    open = harness({ width: 100, height: 24 })
    open.tui.setStatus({ activity: "busy", phase: "requesting" })
    await sleep(60)
    await sleep(60)
    open.tui.setStatus({ phase: "responding" })
    await sleep(70)
    const rows = open.frame().split("\n")
    const progress = rows.find((row) => row.startsWith(" ● 응답 중"))
    const timer = progress?.match(/\d+:\d{2}\.\d{3}s/)?.[0]
    expect(timer).toBeDefined()
    expect(rows.at(-2)).toContain(`${timer} · ● 응답 중`)
    expect(open.frame()).not.toContain("요청 중")
    open.tui.setStatus({ phase: "tool", phaseDetail: "read" })
    await sleep(60)
    expect(open.frame()).toContain("도구 실행 중 · read")
    open.tui.setStatus({ activity: "idle", turnElapsedMs: 1800 })
    await sleep(30)
    expect(open.frame()).toContain("0:01.800s · ○ 완료")
    expect(open.frame()).not.toContain("도구 실행 중")

    for (const [turnOutcome, label] of [
      ["tool_round_limit", "도구 한도"], ["cancelled", "취소됨"], ["timeout", "시간 초과"], ["error", "오류"],
    ] as const) {
      open.tui.setStatus({ activity: "busy", phase: "requesting", turnStartedAt: Date.now() })
      open.tui.setStatus({ activity: "idle", turnElapsedMs: 1800, turnOutcome })
      await sleep(30)
      expect(open.frame()).toContain(`0:01.800s · ○ ${label}`)
      expect(open.frame()).not.toContain("○ 완료")
    }
  })

  test("홈에서 휠과 Page Up을 반복해도 새 메시지나 스크롤 위치를 표시하지 않는다", async () => {
    open = harness({ launchpad: true, width: 100, height: 30 })
    await sleep(30)
    open.send("\x1b[5~\x1b[5~\x1b[<64;50;10M")
    await sleep(30)
    expect(open.frame()).toContain("based on opencode")
    expect(open.frame()).not.toContain("새 메시지")
    expect(open.frame()).not.toContain("최신에서")
  })

  test("긴 입력과 여러 줄 붙여넣기를 모두 보여 주고 Enter 한 번으로 보낸다", async () => {
    open = harness({ width: 45, height: 24 })
    const message = "x".repeat(76) + "마지막"
    open.send("\x1b[200~" + message + "\r\n둘째 줄\x1b[201~")
    await sleep(45)
    expect(open.frame()).toContain("마지막")
    expect(open.frame()).toContain("┃ 둘째 줄")
    expect(open.session.lines).toEqual([])
    open.send("\x1b\r셋째 줄\r")
    await sleep(60)
    expect(open.session.lines).toEqual([message + "\n둘째 줄\n셋째 줄"])
  })

  test("응답 대기와 추론 수신을 구분하고 진행 중인 작업만 펼친다", async () => {
    open = harness({ width: 100, height: 20,
      config: { theme: "opencode", keybinds: { ...defaultKeybinds(), display_thinking: "ctrl+t" } } })
    open.tui.setStatus({ activity: "busy", phase: "requesting" })
    await sleep(40)
    expect(open.frame()).toContain("모델 응답을 기다리고 있습니다")
    open.tui.setStatus({ phase: "reasoning" })
    open.tui.setTurnPreview?.({ text: "", reasoning: "샘플본문" })
    await sleep(40)
    expect(open.frame()).toContain("추론 데이터 4자 수신")
    expect(open.frame()).not.toContain("샘플본문")
    open.send("\x14")
    await sleep(45)
    expect(open.frame()).toContain("샘플본문")
    open.tui.setStatus({ activity: "idle" })
    await sleep(40)
    expect(open.frame()).not.toContain("샘플본문")
  })

  test("스트리밍 응답을 한 번만 그린 뒤 확정 응답으로 바꾼다", async () => {
    open = harness({ width: 80, height: 20 })
    open.tui.setStatus({ activity: "busy", phase: "responding" })
    open.tui.setTurnPreview?.({ text: "부분 답변", reasoning: "접힌 추론" })
    await sleep(35)
    expect(open.frame()).toContain("● 부분 답변")
    expect(open.frame()).not.toContain("접힌 추론")
    open.tui.setTurnPreview?.(null)
    open.tui.writeLine("(나) 확정 답변")
    await sleep(35)
    expect(open.frame()).toContain("● 확정 답변")
    expect(open.frame()).not.toContain("부분 답변")
  })

  test("abort 가 없는 원격 세션에서 Esc 를 눌러도 예외 없이 무시한다", async () => {
    open = harness({ remote: true })
    open.tui.setStatus({ activity: "busy" })
    open.send("\x1b")
    await sleep(60)
    expect(open.frame()).not.toContain("진행 중인 요청을 취소했다")
  })

  test("choices/tuiState 가 없는 원격 세션에서도 시작 안내가 예외를 내지 않는다", () => {
    expect(() => {
      open = harness({ remote: true, launchpad: true })
    }).not.toThrow()
    expect(open.frame()).not.toContain(" 최근 ")
  })

  test("슬래시 메뉴는 접두사만 맞추고 /ls 같은 실제 명령을 가로채지 않는다", async () => {
    open = harness()
    open.send("/ls")
    await sleep(30)
    expect(open.frame()).not.toContain("/skills")
    open.send("\r")
    await sleep(30)
    expect(open.session.lines).toEqual(["/ls"])
  })

  test("busy 중 Esc 는 요청을 중단한다", async () => {
    open = harness()
    open.tui.setStatus({ activity: "busy" })
    open.send("\x1b")
    await sleep(60)
    expect(open.session.aborts).toBe(1)
  })

  test("입력이 비었을 때 Esc 는 슬래시 메뉴만 닫고 요청은 중단하지 않는다", async () => {
    open = harness()
    open.send("/mod")
    await sleep(30)
    expect(open.frame()).toContain("/model")
    open.send("\x1b")
    await sleep(60)
    expect(open.frame()).not.toContain("/model")
    expect(open.session.aborts).toBe(0)
  })
})

test("진행 중 스트림 수신이 멎으면 경과 시간과 수신 대기를 구분한다", async () => {
  const open = harness({ width: 100, height: 20 })
  const now = Date.now
  try {
    open.tui.setStatus({ activity: "busy", phase: "reasoning" })
    open.tui.setTurnPreview?.({ text: "", reasoning: "a" })
    Date.now = () => now() + 301000
    await sleep(100)
    expect(open.frame()).toContain("수신 대기 301초")
    open.tui.setTurnPreview?.({ text: "", reasoning: "ab" })
    await sleep(100)
    expect(open.frame()).not.toContain("수신 대기")
    expect(open.frame()).toContain("추론 데이터 2자 수신")
  } finally {
    Date.now = now
    open.tui.close()
  }
})
