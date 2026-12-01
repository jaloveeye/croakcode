import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  EDITOR_ACTIONS,
  defaultKeybinds,
  keyFromSequence,
  loadTuiConfig,
  matchAction,
  parseKeybind,
  parseTuiConfig,
  resolveTheme,
  stripJsonComments,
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
    expect(parseKeybind("none")).toEqual([])
  })

  test("터미널 시퀀스를 설정 키로 바꾼다", () => {
    expect(keyFromSequence("\x13")).toBe("ctrl+s")
    expect(keyFromSequence("\x1b[D")).toBe("left")
    expect(keyFromSequence("\x1b[5~")).toBe("pageup")
    expect(keyFromSequence("\x1bx")).toBe("alt+x")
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
    expect("no_such_action" in config.keybinds).toBe(false)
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
    expect(config.keybinds.app_exit).toBe("ctrl+c")
  })

  test("문자열 안의 //는 주석으로 지우지 않는다", () => {
    expect(stripJsonComments('{"url":"https://example.com"}')).toBe('{"url":"https://example.com"}')
  })
})
