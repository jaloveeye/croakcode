import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"
import type { ConfigPlugin } from "./config"
import {
  discoverTuiPlugins,
  loadTuiPlugins,
  tuiCommandMatch,
  tuiSlotLines,
  type TuiPluginApi,
  type TuiPluginCommand,
  type TuiPluginToast,
} from "./tui-plugins"

let root = ""
let previousTuiConfig: string | undefined
let previousTrust: string | undefined

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "croak-tui-plugins-"))
  previousTuiConfig = process.env.CROAKCODE_TUI_CONFIG
  previousTrust = process.env.CROAKCODE_TRUST_PROJECT_PLUGINS
  process.env.CROAKCODE_TUI_CONFIG = join(root, "global-tui.json")
  delete process.env.CROAKCODE_TRUST_PROJECT_PLUGINS
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
  if (previousTuiConfig === undefined) delete process.env.CROAKCODE_TUI_CONFIG
  else process.env.CROAKCODE_TUI_CONFIG = previousTuiConfig
  if (previousTrust === undefined) delete process.env.CROAKCODE_TRUST_PROJECT_PLUGINS
  else process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = previousTrust
  for (const key of ["__croakTuiPluginRuns", "__croakKv", "__croakEvents", "__croakApi", "__croakLife"]) {
    delete (globalThis as Record<string, unknown>)[key]
  }
})

function globalValue<T>(key: string): T {
  return (globalThis as Record<string, unknown>)[key] as T
}

function write(file: string, value: string): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, value)
}

function pluginSource(id: string, body = ""): string {
  return `export default {
  id: ${JSON.stringify(id)},
  tui(api, opts) {
    api.keymap.registerLayer({ commands: [
      { name: ${JSON.stringify(`${id}.ping`)}, slashName: "ping", run: (args) => { (globalThis.__croakTuiPluginRuns ??= []).push(${JSON.stringify(id)} + ":" + args) } },
      { name: ${JSON.stringify(`${id}.no-slash`)}, run: () => {} },
      { name: ${JSON.stringify(`${id}.bad`)}, slashName: "bad" },
    ] })
    api.slots.register({ order: 2, slots: { sidebar_content: () => ["slot from ${id}", null] } })
    api.ui.toast({ title: "boot", message: ${JSON.stringify(`${id} loaded`)} })
    ${body}
  },
}`
}

function entry(file: string, scope: "global" | "project" = "global"): ConfigPlugin {
  return { spec: file, source: file, scope }
}

describe("tui plugin loader", () => {
  test("JSX/Solid TUI 플러그인은 불러오지 않고 건너뛴다", async () => {
    const file = join(root, "usage-panel.tsx")
    write(file, 'import { render } from "@opentui/solid"\nexport default { id: "usage", tui() {} }')
    const loaded = await loadTuiPlugins({ entries: [entry(file)] })

    expect(loaded.errors).toEqual([])
    expect(loaded.files).toEqual([])
    expect(loaded.skipped).toEqual([{ file: pathToFileURL(file).href, reason: "jsx_unsupported" }])
  })

  test("플러그인의 슬래시 명령과 텍스트 슬롯을 모은다", async () => {
    const file = join(root, "demo.mjs")
    write(file, pluginSource("demo"))
    const toasts: TuiPluginToast[] = []
    const loaded = await loadTuiPlugins({ entries: [entry(file)], toast: (toast) => toasts.push(toast) })

    expect(loaded.errors).toEqual([])
    expect(loaded.files).toEqual([pathToFileURL(file).href])
    expect(loaded.commands.map((command) => command.slashName).filter(Boolean)).toEqual(["ping"])
    expect(loaded.slots).toHaveLength(1)
    expect(toasts).toEqual([{ title: "boot", message: "demo loaded" }])

    const match = tuiCommandMatch(loaded.commands, "/ping hello world")
    expect(match?.args).toBe("hello world")
    await match?.command.run(match.args)
    expect((globalThis as Record<string, unknown>).__croakTuiPluginRuns).toEqual(["demo:hello world"])
    expect(tuiSlotLines(loaded.slots, "sidebar_content", { session_id: "s1" })).toEqual(["slot from demo"])
  })

  test("같은 id 의 플러그인은 한 번만 로드한다", async () => {
    const first = join(root, "a.mjs")
    const second = join(root, "b.mjs")
    write(first, pluginSource("dupe"))
    write(second, pluginSource("dupe"))
    const loaded = await loadTuiPlugins({ entries: [entry(first), entry(second)] })
    expect(loaded.files).toHaveLength(1)
    expect(loaded.skipped).toEqual([{ file: pathToFileURL(second).href, reason: "duplicate" }])
  })

  test("프로젝트 tui.json 플러그인은 신뢰 옵트인 없이는 건너뛴다", async () => {
    write(join(root, ".croakcode", "tui.json"), JSON.stringify({ plugin: ["./trusted.mjs"] }))
    write(join(root, ".croakcode", "trusted.mjs"), pluginSource("trusted"))

    const untrusted = await loadTuiPlugins({ cwd: root })
    expect(untrusted.files).toEqual([])
    expect(untrusted.skipped).toHaveLength(1)
    expect(untrusted.skipped[0]?.reason).toBe("untrusted")

    process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = "1"
    const trusted = await loadTuiPlugins({ cwd: root })
    expect(trusted.errors).toEqual([])
    expect(trusted.files).toHaveLength(1)
  })

  test("같은 id 는 cwd 에 가까운 프로젝트 tui.json 을 먼저 쓴다", async () => {
    const cwd = join(root, "sub")
    write(join(root, ".croakcode", "tui.json"), JSON.stringify({ plugin: ["../root.mjs"] }))
    write(join(root, "root.mjs"), pluginSource("same"))
    write(join(cwd, ".croakcode", "tui.json"), JSON.stringify({ plugin: ["../sub.mjs"] }))
    write(join(cwd, "sub.mjs"), pluginSource("same", 'api.ui.toast({ message: "from sub" })'))
    process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = "1"

    const loaded = await loadTuiPlugins({ cwd })
    expect(loaded.errors).toEqual([])
    expect(loaded.files).toEqual([pathToFileURL(join(cwd, "sub.mjs")).href])
    expect(loaded.skipped.map((item) => item.reason)).toContain("duplicate")
  })

  test("전역 tui.json 은 신뢰 옵트인 없이 로드한다", async () => {
    const globalFile = process.env.CROAKCODE_TUI_CONFIG as string
    write(globalFile, JSON.stringify({ plugin: ["./global.mjs"] }))
    write(join(root, "global.mjs"), pluginSource("global"))

    const entries = discoverTuiPlugins(root)
    expect(entries.map((item) => item.scope)).toContain("global")
    const loaded = await loadTuiPlugins({ entries })
    expect(loaded.errors).toEqual([])
    expect(loaded.files).toHaveLength(1)
  })

  test("tui 함수가 없는 모듈과 깨진 설정은 오류로 남기고 나머지를 계속 로드한다", async () => {
    const broken = join(root, "broken.json")
    process.env.CROAKCODE_TUI_CONFIG = broken
    write(broken, "{ not json")
    const noTui = join(root, "no-tui.mjs")
    write(noTui, "export default { id: 'no-tui' }")

    const loaded = await loadTuiPlugins({ entries: [entry(noTui)] })
    expect(loaded.files).toEqual([])
    expect(loaded.errors).toHaveLength(1)
    expect(loaded.errors[0]?.message).toContain("tui 함수")

    const discovered = await loadTuiPlugins({ cwd: root })
    expect(discovered.errors[0]?.file).toBe(broken)
  })

  test("api.kv 는 플러그인 id 별로 값을 영속한다", async () => {
    const kvFile = join(root, "kv.json")
    const first = join(root, "kv-first.mjs")
    write(first, `export default { id: "kv-demo", tui(api) { api.kv.set("token", { value: "abc" }) } }`)
    const loaded = await loadTuiPlugins({ entries: [entry(first)], kvFile })
    expect(loaded.errors).toEqual([])

    const second = join(root, "kv-second.mjs")
    write(
      second,
      `export default { id: "kv-demo", tui(api) {
  (globalThis.__croakKv ??= []).push(api.kv.get("token", null), api.kv.get("missing", "fallback"), api.kv.ready)
} }`,
    )
    await loadTuiPlugins({ entries: [entry(second)], kvFile })
    expect(globalValue<unknown[]>("__croakKv")).toEqual([{ value: "abc" }, "fallback", true])
  })

  test("api.event 는 세션 이벤트를 타입별/전체 구독으로 전달한다", async () => {
    const file = join(root, "events.mjs")
    write(
      file,
      `export default { id: "events", tui(api) {
  api.event.on("session.status", (event) => { (globalThis.__croakEvents ??= []).push("status:" + event.properties.status.type) })
  const off = api.event.on("*", (event) => { (globalThis.__croakEvents ??= []).push("all:" + event.type) })
  api.event.on("session.error", () => { (globalThis.__croakEvents ??= []).push("error") })
  ;(globalThis.__croakApi = { api, off })
} }`,
    )
    const loaded = await loadTuiPlugins({ entries: [entry(file)] })
    expect(loaded.errors).toEqual([])

    loaded.emitEvent({ type: "session.status", properties: { status: { type: "busy" } } })
    loaded.emitEvent({ type: "session.idle", properties: {} })
    const state = globalValue<{ api: { event: { on: (type: string, fn: () => void) => () => void } }; off: () => void }>("__croakApi")
    state.off()
    loaded.emitEvent({ type: "session.error", properties: {} })
    expect(globalValue<string[]>("__croakEvents")).toEqual([
      "status:busy",
      "all:session.status",
      "all:session.idle",
      "error",
    ])
  })

  test("bindState 로 세션 상태·프롬프트·라우트를 연결한다", async () => {
    const file = join(root, "state.mjs")
    write(file, `export default { id: "state", tui(api) { (globalThis.__croakApi = api) } }`)
    const loaded = await loadTuiPlugins({ entries: [entry(file)] })
    const api = globalValue<TuiPluginApi>("__croakApi")
    expect(api.state.ready).toBe(false)
    expect(api.route.current).toEqual({ name: "home", params: {} })

    let prompted = ""
    let aborted = 0
    loaded.bindState({
      sessionID: "s1",
      title: () => "제목",
      cwd: () => "/work",
      status: () => "busy",
      messages: () => [{ info: { id: "m1" } }],
      todo: () => [{ status: "completed", content: "할 일" }],
      lsp: () => [{ id: "ts", status: "connected" }],
      prompt: (text) => {
        prompted = text
      },
      abort: () => {
        aborted += 1
        return true
      },
    })

    expect(api.state.ready).toBe(true)
    expect(api.route.current).toEqual({ name: "session", params: { sessionID: "s1" } })
    expect(api.state.session.count()).toBe(1)
    expect(api.state.session.get("s1")).toMatchObject({ id: "s1", title: "제목", directory: "/work" })
    expect(api.state.session.get("other")).toBeUndefined()
    expect(api.state.session.messages("s1")).toHaveLength(1)
    expect(api.state.session.status("s1")).toEqual({ type: "busy" })
    expect(api.state.session.status("other")).toBeUndefined()
    expect(api.state.session.todo()).toEqual([{ status: "completed", content: "할 일" }])
    expect(api.state.lsp()).toEqual([{ id: "ts", status: "connected" }])
    expect(api.state.part("m1")).toEqual([])
    expect(api.state.path).toMatchObject({ worktree: "/work", directory: "/work" })
    const unregister = api.route.register([{ name: "demo" }])
    unregister()
    api.route.navigate("home")
    expect(api.route.current).toEqual({ name: "home", params: {} })
    api.ui.dialog.replace(() => null)
    api.ui.dialog.clear()
    expect(api.client.session.children({ sessionID: "s1" })).toEqual({ data: [] })
    await api.client.session.promptAsync({ sessionID: "s1", parts: [{ type: "text", text: "안녕" }] })
    expect(prompted).toBe("안녕")
    await expect(api.client.session.abort({ sessionID: "s1" })).resolves.toBe(true)
    expect(aborted).toBe(1)

    loaded.bindState(null)
    expect(api.state.ready).toBe(false)
    expect(api.route.current).toEqual({ name: "home", params: {} })
  })

  test("dispose 는 lifecycle.signal 을 abort 하고 onDispose 해제를 지원한다", async () => {
    const file = join(root, "life.mjs")
    write(file, `export default { id: "life", tui(api) { (globalThis.__croakLife = api) } }`)
    const loaded = await loadTuiPlugins({ entries: [entry(file)] })
    const api = globalValue<TuiPluginApi>("__croakLife")
    let cleaned = 0
    const off = api.lifecycle.onDispose(() => {
      cleaned += 1
    })
    off()
    api.lifecycle.onDispose(() => {
      cleaned += 1
    })
    expect(api.lifecycle.signal.aborted).toBe(false)
    await loaded.dispose()
    expect(api.lifecycle.signal.aborted).toBe(true)
    expect(cleaned).toBe(1)
  })
})

describe("tui command matching", () => {
  const commands: TuiPluginCommand[] = [
    { name: "a", slashName: "log", run: () => {} },
    { name: "b", slashName: "login", run: () => {} },
  ]

  test("긴 이름을 먼저 매칭하고 인자를 보존한다", () => {
    expect(tuiCommandMatch(commands, "/login now")?.command.name).toBe("b")
    expect(tuiCommandMatch(commands, "/login now")?.args).toBe("now")
    expect(tuiCommandMatch(commands, "/log")?.args).toBe("")
  })

  test("슬래시가 없거나 접두사만 같으면 매칭하지 않는다", () => {
    expect(tuiCommandMatch(commands, "login")).toBeNull()
    expect(tuiCommandMatch(commands, "/loginx")).toBeNull()
  })
})
