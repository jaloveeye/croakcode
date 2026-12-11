import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  EDITOR_ACTIONS,
  defaultKeybinds,
  defaultTuiConfig,
  hexTo256,
  keyFromSequence,
  loadThemeFiles,
  loadTuiConfig,
  matchAction,
  parseKeybind,
  parseTuiConfig,
  resolveTheme,
  stripJsonComments,
  themeColorsFromJson,
} from "./tui-config"

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function configFile(body: string): string {
  const dir = mkdtempSync(join(tmpdir(), "croak-tui-config-"))
  dirs.push(dir)
  const file = join(dir, "tui.json")
  writeFileSync(file, body)
  return file
}

describe("tui-config 테마", () => {
  test("내장 테마를 고르고 색상 override를 적용한다", () => {
    const theme = resolveTheme("gruvbox", { diffAdd: 120, barBg: 999 })
    expect(theme.name).toBe("gruvbox")
    expect(theme.diffAdd).toBe(120)
    expect(theme.barBg).toBe(235)
    expect(theme.diffDel).not.toBe(resolveTheme("opencode").diffDel)
  })

  test("알 수 없는 테마는 opencode로 돌아간다", () => {
    expect(resolveTheme("missing").name).toBe("opencode")
  })
})

describe("tui-config 키바인드", () => {
  test("키 표기를 정규화하고 여러 키를 나눈다", () => {
    expect(parseKeybind("Ctrl+S, alt+x")).toEqual(["ctrl+s", "alt+x"])
    expect(parseKeybind("esc")).toEqual(["escape"])
    expect(parseKeybind("alt+ctrl+k")).toEqual(["ctrl+alt+k"])
    expect(parseKeybind("none")).toEqual([])
  })

  test("터미널 시퀀스를 설정 키로 바꾼다", () => {
    expect(keyFromSequence("\x13")).toBe("ctrl+s")
    expect(keyFromSequence("\x1b[D")).toBe("left")
    expect(keyFromSequence("\x1b[5~")).toBe("pageup")
    expect(keyFromSequence("\x1bx")).toBe("alt+x")
    expect(keyFromSequence("\x1b\x0b")).toBe("ctrl+alt+k")
    expect(keyFromSequence("\r")).toBe("enter")
    expect(keyFromSequence("A")).toBe("shift+a")
    expect(keyFromSequence(" ")).toBe("space")
  })

  test("설정한 키가 기본 키를 대체한다", () => {
    const bindings = { ...defaultKeybinds(), stash_save: "ctrl+x", app_exit: "none" }
    expect(matchAction("ctrl+x", bindings)).toBe("stash_save")
    expect(matchAction("ctrl+s", bindings)).toBeUndefined()
    expect(matchAction("ctrl+c", bindings, EDITOR_ACTIONS)).toBeUndefined()
  })

  test("알 수 없는 키바인드는 무시하고 기본값을 유지한다", () => {
    const config = parseTuiConfig({ keybinds: { stash_save: "ctrl+x", no_such_action: "ctrl+y" } })
    expect(config.keybinds.stash_save).toBe("ctrl+x")
    expect(config.keybinds.stash_pop).toBe("ctrl+p")
    expect(config.keybinds.input_editor).toBe("ctrl+x")
    expect("no_such_action" in config.keybinds).toBe(false)
  })

  test("Tab 은 자동완성 수락이고 에이전트 역할 전환은 기본 미바인딩이다", () => {
    expect(defaultKeybinds().completion_accept).toBe("tab")
    expect(defaultKeybinds().agent_cycle).toBe("none")
    expect(parseTuiConfig({}).agentCycle).toBe(true)
    expect(parseTuiConfig({ agentCycle: false }).agentCycle).toBe(false)
    expect(parseTuiConfig({ keybinds: { agent_cycle: "ctrl+alt+a" } }).keybinds.agent_cycle).toBe("ctrl+alt+a")
    expect(parseTuiConfig({ keybinds: { completion_accept: "none" } }).keybinds.completion_accept).toBe("none")
    expect(parseTuiConfig({ language: "en" }).language).toBe("en")
    expect(parseTuiConfig({ language: "korean" }).language).toBe("ko")
    expect(parseTuiConfig({ language: "de" }).language).toBeUndefined()
  })
})

describe("tui-config 파일", () => {
  test("JSON 주석을 허용하고 theme/colors/keybinds를 읽는다", () => {
    const file = configFile(`{
      // TUI 설정
      "theme": { "name": "nord", "colors": { "diffAdd": 120 } },
      "keybinds": { "stash_save": "ctrl+x" }
    }`)
    const config = loadTuiConfig(file)
    expect(config.theme).toBe("nord")
    expect(config.colors?.diffAdd).toBe(120)
    expect(config.keybinds.stash_save).toBe("ctrl+x")
  })

  test("깨진 파일은 기본값으로 처리한다", () => {
    const file = configFile("{")
    const config = loadTuiConfig(file)
    expect(config.theme).toBe("opencode")
    expect(config.keybinds.app_exit).toBe("ctrl+q")
  })

  test("문자열 안의 //는 주석으로 지우지 않는다", () => {
    expect(stripJsonComments('{"url":"https://example.com"}')).toBe('{"url":"https://example.com"}')
  })
})

describe("tui-config 사용자 테마", () => {
  test("hex 색을 가장 가까운 256색으로 바꾼다", () => {
    expect(hexTo256("#000000")).toBe(16)
    expect(hexTo256("#fff")).toBe(231)
    expect(hexTo256("#ff0000")).toBe(196)
    expect(hexTo256("#00ff00")).toBe(46)
    expect(hexTo256("not-a-color")).toBeUndefined()
  })

  test("업스트림 defs/theme 형식과 dark/light 변형을 읽는다", () => {
    const raw = {
      defs: { darkBg: "#000000", darkText: "#ffffff", accent: "#ff0000" },
      theme: {
        background: "darkBg",
        text: "darkText",
        primary: "accent",
        diffAdded: "accent",
        diffRemoved: { dark: "#000000", light: "#ffffff" },
      },
    }
    const dark = themeColorsFromJson(raw, "dark")
    expect(dark?.barBg).toBe(16)
    expect(dark?.barName).toBe(231)
    expect(dark?.title).toBe(196)
    expect(dark?.diffAdd).toBe(196)
    expect(dark?.diffDel).toBe(16)

    const light = themeColorsFromJson(raw, "light")
    expect(light?.diffDel).toBe(231)
  })

  test("themes/*.json 을 읽고 같은 이름의 내장 테마를 덮어쓴다", () => {
    const dir = mkdtempSync(join(tmpdir(), "croak-tui-themes-"))
    dirs.push(dir)
    writeFileSync(join(dir, "custom.json"), JSON.stringify({ colors: { barBg: 1, diffAdd: 2 } }))
    writeFileSync(join(dir, "opencode.json"), JSON.stringify({ colors: { barBg: 3 } }))

    const themes = loadThemeFiles([dir])
    expect(themes.custom?.barBg).toBe(1)
    expect(themes.custom?.diffAdd).toBe(2)
    expect(resolveTheme("custom", undefined, themes).name).toBe("custom")
    expect(resolveTheme("custom", undefined, themes).barBg).toBe(1)
    expect(resolveTheme("opencode", undefined, themes).barBg).toBe(3)
  })

  test("깨진 테마 파일은 건너뛴다", () => {
    const dir = mkdtempSync(join(tmpdir(), "croak-tui-themes-"))
    dirs.push(dir)
    writeFileSync(join(dir, "broken.json"), "{")
    writeFileSync(join(dir, "empty.json"), "{}")
    expect(loadThemeFiles([dir])).toEqual({})
  })

  test("tui.json 옆 themes 디렉터리를 자동으로 읽는다", () => {
    const dir = mkdtempSync(join(tmpdir(), "croak-tui-config-"))
    dirs.push(dir)
    mkdirSync(join(dir, "themes"))
    writeFileSync(join(dir, "themes", "croak-test-theme.json"), JSON.stringify({ colors: { barBg: 5 } }))
    const file = join(dir, "tui.json")
    writeFileSync(file, JSON.stringify({ theme: "croak-test-theme" }))

    const prev = process.env.CROAKCODE_TUI_CONFIG
    process.env.CROAKCODE_TUI_CONFIG = file
    try {
      const config = loadTuiConfig(file)
      expect(config.theme).toBe("croak-test-theme")
      expect(config.themes["croak-test-theme"]?.barBg).toBe(5)
    } finally {
      if (prev === undefined) delete process.env.CROAKCODE_TUI_CONFIG
      else process.env.CROAKCODE_TUI_CONFIG = prev
    }
  })

  test("mode 와 mouse 설정을 읽는다", () => {
    const config = parseTuiConfig({ mode: "light", mouse: false })
    expect(config.mode).toBe("light")
    expect(config.mouse).toBe(false)
  })
})


test("autocomplete는 기본 false이고 설정으로 켤 수 있다", () => {
  expect(defaultTuiConfig().autocomplete).toBe(false)
  expect(parseTuiConfig({ autocomplete: true }).autocomplete).toBe(true)
  expect(parseTuiConfig({ autocomplete: false }).autocomplete).toBe(false)
})

describe("프롬프트 단축키 설정", () => {
  test("프롬프트 단축키는 기본값이 없다", () => {
    expect(defaultTuiConfig().promptShortcuts).toBeUndefined()
    expect(parseTuiConfig({}).promptShortcuts).toBeUndefined()
  })

  test("프롬프트 단축키 키를 정규화해 읽는다", () => {
    const config = parseTuiConfig({
      promptShortcuts: { "Alt+1": "진행해", "ctrl+Shift+A": "검증해", "opt+2": "확인" },
    })
    expect(config.promptShortcuts).toEqual({ "alt+1": "진행해", "alt+2": "확인" })
  })

  test("프롬프트 단축키로 쓸 수 없는 키는 버린다", () => {
    const config = parseTuiConfig({
      promptShortcuts: {
        a: "맨키",
        none: "없음",
        "alt+enter": "엔터",
        "ctrl+1": "숫자",
        "shift+a": "시프트",
        "alt+1": "진행해",
      },
    })
    expect(config.promptShortcuts).toEqual({ "alt+1": "진행해" })
  })

  test("프롬프트 단축키 텍스트가 잘못되면 버린다", () => {
    const config = parseTuiConfig({
      promptShortcuts: {
        "alt+1": "",
        "alt+2": "   ",
        "alt+3": 42,
        "alt+4": "줄\u0000바꿈",
        "alt+5": "가".repeat(4097),
        "alt+6": "진행해\r\n검증해",
        "alt+7": "탭\t허용",
      },
    })
    expect(config.promptShortcuts).toEqual({ "alt+6": "진행해\n검증해", "alt+7": "탭\t허용" })
  })
})
