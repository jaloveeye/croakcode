import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  discoverPlugins,
  emptyPlugins,
  loadPlugins,
  pluginAuthHook,
  pluginAuthProviders,
  pluginProviderIDs,
  pluginResult,
  pluginToolSchema,
  runAuthLoader,
  runAutocontinue,
  runChatHeaders,
  runChatMessage,
  runChatParams,
  runCommandBefore,
  runDispose,
  runEvent,
  runMessagesTransform,
  runPermissionAsk,
  runProviderModels,
  runSessionCompacting,
  runShellEnv,
  runSystemTransform,
  runTextComplete,
  runToolAfter,
  runToolBefore,
  runToolDefinitions,
} from "./plugins"
import { providerAuthGet } from "./provider-auth"

let root = ""
const previous = {
  disableGlobal: process.env.CROAKCODE_DISABLE_GLOBAL_PLUGINS,
  trust: process.env.CROAKCODE_TRUST_PROJECT_PLUGINS,
  config: process.env.CROAK_CONFIG_DIR,
}

function plugin(source: string, name = "p.js"): string {
  const dir = join(root, ".croakcode", "plugins")
  mkdirSync(dir, { recursive: true })
  const file = join(dir, name)
  writeFileSync(file, source)
  return file
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "croak-plugin-"))
  process.env.CROAKCODE_DISABLE_GLOBAL_PLUGINS = "1"
  process.env.CROAK_CONFIG_DIR = join(root, "config")
  delete process.env.CROAKCODE_TRUST_PROJECT_PLUGINS
})

afterEach(() => {
  if (previous.disableGlobal === undefined) delete process.env.CROAKCODE_DISABLE_GLOBAL_PLUGINS
  else process.env.CROAKCODE_DISABLE_GLOBAL_PLUGINS = previous.disableGlobal
  if (previous.trust === undefined) delete process.env.CROAKCODE_TRUST_PROJECT_PLUGINS
  else process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = previous.trust
  if (previous.config === undefined) delete process.env.CROAK_CONFIG_DIR
  else process.env.CROAK_CONFIG_DIR = previous.config
  rmSync(root, { recursive: true, force: true })
})

const HOOKS = `
export const server = async (input) => ({
  config: async (config) => { config.seen = input.directory },
  "tool.execute.before": async (_input, output) => { output.args.filePath = "changed.txt" },
  "tool.execute.after": async (_input, output) => { output.output += "!" },
  "command.execute.before": async (input, output) => {
    if (input.command === "hello") output.parts.push({ type: "text", text: "안녕 " + input.arguments })
  },
  "chat.headers": async (_input, output) => {
    output.headers["x-plugin"] = "1"
    output.headers.authorization = "bad"
    output.headers["x-croak-agent"] = "bad"
    output.headers["x-croak-client-version"] = "bad"
    output.headers["bad header"] = "bad"
  },
  "chat.params": async (_input, output) => {
    output.temperature = 0.2
    output.maxOutputTokens = 128
    output.options = { top_p: 0.9 }
  },
  tool: {
    echo: {
      description: "메아리",
      args: { text: { type: "string", description: "문자열" } },
      async execute(args, context) { return args.text + ":" + context.directory },
    },
  },
})
export default { id: "test-hooks", server }
`

describe("plugin discovery and trust", () => {
  test("프로젝트 플러그인은 명시적으로 신뢰할 때만 import한다", async () => {
    const marker = join(root, "imported")
    process.env.PLUGIN_MARKER = marker
    plugin(`
      import { writeFileSync } from "node:fs"
      writeFileSync(process.env.PLUGIN_MARKER, "yes")
      export const server = async () => ({})
    `)

    const skipped = await loadPlugins({ cwd: root })
    expect(skipped.files).toEqual([])
    expect(skipped.skipped).toHaveLength(1)
    expect(skipped.skipped[0]?.reason).toBe("untrusted")
    expect(existsSync(marker)).toBe(false)

    process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = "1"
    const loaded = await loadPlugins({ cwd: root })
    expect(loaded.files).toHaveLength(1)
    expect(loaded.skipped).toEqual([])
    expect(existsSync(marker)).toBe(true)
  })

  test("plugin 과 plugins 디렉터리의 js/ts 파일을 찾고 중복을 제거한다", () => {
    const first = plugin("export const server = async () => ({})", "a.js")
    const dir = join(root, ".croakcode", "plugin")
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "b.ts"), "export const server = async () => ({})")
    writeFileSync(join(dir, "ignored.json"), "{}")
    const found = discoverPlugins(root)
    expect(found.map((item) => item.file).sort()).toEqual([first, join(dir, "b.ts")].sort())
    expect(found.every((item) => item.scope === "project")).toBe(true)
  })

  test("전역 플러그인 비활성화와 중복 경로를 처리한다", () => {
    plugin("export const server = async () => ({})")
    const all = discoverPlugins(root)
    expect(all).toHaveLength(1)
  })
})

describe("plugin loading", () => {
  test("훅과 도구를 모으고 config 훅에 설정 객체를 넘긴다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = "1"
    plugin(HOOKS)
    const config: Record<string, unknown> = {}
    const loaded = await loadPlugins({ cwd: root, config })

    expect(loaded.errors).toEqual([])
    expect(loaded.files).toHaveLength(1)
    expect(loaded.hooks).toHaveLength(1)
    expect(Object.keys(loaded.tools)).toEqual(["echo"])
    expect(config.seen).toBe(root)
  })

  test("실패한 플러그인은 errors에 남기고 다음 플러그인은 계속 읽는다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = "1"
    plugin(`export const server = async () => { throw new Error("깨짐") }`, "a-bad.js")
    plugin(`export const server = async () => ({})`, "b-good.js")
    plugin(`export const nope = 1`, "c-noserver.js")
    const loaded = await loadPlugins({ cwd: root })

    expect(loaded.files).toHaveLength(1)
    expect(loaded.hooks).toHaveLength(1)
    expect(loaded.errors.map((error) => error.message)).toEqual(
      expect.arrayContaining(["깨짐", "server 함수를 내보내지 않는다"]),
    )
  })

  test("config 훅이 실패하면 그 플러그인의 도구를 등록하지 않는다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = "1"
    plugin(`
      export const server = async () => ({
        config: async () => { throw new Error("설정 거부") },
        tool: { broken: { args: {}, async execute() { return "실행되면 안 된다" } } },
      })
    `)
    const loaded = await loadPlugins({ cwd: root })
    expect(loaded.tools).toEqual({})
    expect(loaded.errors[0]?.message).toContain("설정 거부")
  })

  test("같은 id의 플러그인은 파일이 달라도 한 번만 실행한다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = "1"
    plugin(`export default { id: "shared", server: async () => ({}) }`, "a-one.js")
    plugin(`export default { id: "shared", server: async () => ({}) }`, "b-two.js")
    const loaded = await loadPlugins({ cwd: root })
    expect(loaded.files).toHaveLength(1)
    expect(loaded.skipped.map((item) => item.reason)).toEqual(["duplicate"])
  })

  test("내장 도구와 겹치는 플러그인 도구는 거부한다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = "1"
    plugin(HOOKS)
    const loaded = await loadPlugins({ cwd: root, reservedTools: ["echo"] })
    expect(loaded.tools.echo).toBeUndefined()
    expect(loaded.errors[0]?.message).toContain("내장 도구와 이름이 겹친다")
  })
})

describe("plugin hook runners", () => {
  test("도구 전후 훅이 인자와 출력을 바꾼다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = "1"
    plugin(HOOKS)
    const loaded = await loadPlugins({ cwd: root })

    const before = await runToolBefore(loaded, { tool: "read", sessionID: "s", callID: "c" }, { filePath: "a.txt" })
    expect(before.error).toBeUndefined()
    expect(before.args.filePath).toBe("changed.txt")

    const after = await runToolAfter(
      loaded,
      { tool: "read", sessionID: "s", callID: "c", args: before.args },
      "내용",
    )
    expect(after).toBe("내용!")
  })

  test("도구 전 훅의 예외는 모델이 읽을 오류 문자열이 된다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = "1"
    plugin(`
      export const server = async () => ({
        "tool.execute.before": async () => { throw new Error("비밀 경로다") },
      })
    `)
    const loaded = await loadPlugins({ cwd: root })
    const before = await runToolBefore(loaded, { tool: "read", sessionID: "s", callID: "c" }, { filePath: "a" })
    expect(before.error).toBe("오류: 비밀 경로다")
  })

  test("command.execute.before가 바꾼 본문을 돌려준다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = "1"
    plugin(HOOKS)
    const loaded = await loadPlugins({ cwd: root })
    expect(await runCommandBefore(loaded, { command: "hello", sessionID: "s", arguments: "세계" })).toEqual([
      "안녕 세계",
    ])
    expect(await runCommandBefore(loaded, { command: "help", sessionID: "s", arguments: "" })).toBeNull()
  })

  test("chat 헤더는 보호 헤더를 덮지 못하고 params는 본문에 반영된다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = "1"
    plugin(HOOKS)
    const loaded = await loadPlugins({ cwd: root })
    const context = {
      hooks: loaded.hooks,
      sessionID: "s",
      agent: "orchestrator",
      baseURL: "https://gate.example",
      connection: "gate" as const,
    }

    expect(await runChatHeaders(context, "croak")).toEqual({ "x-plugin": "1" })
    const body: Record<string, unknown> = {}
    await runChatParams(context, "croak", body)
    expect(body).toEqual({ temperature: 0.2, max_tokens: 128, top_p: 0.9 })
  })

  test("플러그인 도구 스키마와 결과 변환", () => {
    const schema = pluginToolSchema("echo", {
      description: "메아리",
      args: { text: { type: "string" } },
      execute: async () => "",
    }) as { function: { name: string; parameters: { required: string[] } } }
    expect(schema.function.name).toBe("echo")
    expect(schema.function.parameters.required).toEqual(["text"])
    expect(pluginResult("ok")).toBe("ok")
    expect(pluginResult({ ok: true })).toBe('{"ok":true}')
    expect(pluginResult(undefined)).toBe("")
  })
})

describe("request transform hooks", () => {
  test("메시지·시스템·도구 정의·응답 본문 변환을 적용한다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = "1"
    plugin(`
      export const server = async () => ({
        "experimental.chat.messages.transform": async (_input, output) => {
          output.messages.push({ role: "user", content: "주입" })
        },
        "experimental.chat.system.transform": async (input, output) => {
          output.system.push("모델:" + input.model.modelID)
        },
        "tool.definition": async (input, output) => {
          if (input.toolID === "read") {
            output.description = "바뀐 설명"
            output.parameters = { type: "object", properties: {} }
          }
        },
        "experimental.text.complete": async (input, output) => {
          output.text += " [" + input.messageID + "/" + input.partID + "]"
        },
      })
    `)
    const loaded = await loadPlugins({ cwd: root })
    const messages = [{ role: "system" as const, content: "기본" }, { role: "user" as const, content: "질문" }]

    const transformed = await runMessagesTransform(loaded, messages)
    expect(transformed.at(-1)).toEqual({ role: "user", content: "주입" })
    expect(messages).toHaveLength(2)

    expect(await runSystemTransform(loaded, { sessionID: "s", model: "croak" }, ["기본"])).toEqual([
      "기본",
      "모델:croak",
    ])

    const tools = [{ type: "function", function: { name: "read", description: "원래", parameters: { type: "object" } } }]
    const changed = (await runToolDefinitions(loaded, tools)) as Array<{
      function: { description: string; parameters: unknown }
    }>
    expect(changed[0]?.function.description).toBe("바뀐 설명")
    expect(changed[0]?.function.parameters).toEqual({ type: "object", properties: {} })
    expect(tools[0]?.function.description).toBe("원래")

    expect(
      await runTextComplete(loaded, { sessionID: "s", messageID: "m", partID: "p" }, "본문"),
    ).toBe("본문 [m/p]")
  })

  test("셸 환경변수는 이름이 유효한 문자열만 통과시키고 dispose 실패는 삼킨다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = "1"
    plugin(`
      export const server = async () => ({
        "shell.env": async (_input, output) => {
          output.env.GOOD = "1"
          output.env["BAD-NAME"] = "2"
          output.env.EMPTY = 3
        },
        dispose: async () => {
          globalThis.__disposed = (globalThis.__disposed ?? 0) + 1
          throw new Error("정리 실패")
        },
      })
    `)
    const loaded = await loadPlugins({ cwd: root })
    expect(await runShellEnv(loaded, { cwd: root, sessionID: "s", callID: "c" })).toEqual({ GOOD: "1" })
    await runDispose(loaded)
    expect((globalThis as { __disposed?: number }).__disposed).toBe(1)
    delete (globalThis as { __disposed?: number }).__disposed
  })
})

describe("chat.message", () => {
  test("본문 parts를 바꾸면 사용자 메시지 내용에 반영한다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = "1"
    plugin(`
      export const server = async () => ({
        "chat.message": async (input, output) => {
          output.parts[0].text = output.parts[0].text + " [" + input.model.modelID + "]"
        },
      })
    `)
    const loaded = await loadPlugins({ cwd: root })
    const message = await runChatMessage(
      loaded,
      { sessionID: "s1", agent: "build", model: { providerID: "litellm-head", modelID: "croak" } },
      { role: "user" as const, content: "안녕" },
    )
    expect(message).toEqual({ role: "user", content: "안녕 [croak]" })
  })
})

describe("permission.ask", () => {
  test("기본값은 ask이고 플러그인이 allow/deny로 바꾼다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = "1"
    plugin(`
      export const server = async () => ({
        "permission.ask": async (input, output) => {
          output.status = input.tool === "guarded" ? "deny" : "allow"
        },
      })
    `)
    const loaded = await loadPlugins({ cwd: root })
    expect(await runPermissionAsk(emptyPlugins(), { tool: "guarded" })).toBe("ask")
    expect(await runPermissionAsk(loaded, { tool: "guarded" })).toBe("deny")
    expect(await runPermissionAsk(loaded, { tool: "other" })).toBe("allow")
  })
})

describe("event and experimental hooks", () => {
  test("event 훅에 이벤트를 전달하고 한 플러그인의 실패는 삼킨다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = "1"
    const seen: string[] = []
    plugin(
      `
      export const server = async () => ({
        event: async ({ event }) => {
          globalThis.__pluginEvents = [...(globalThis.__pluginEvents ?? []), event.type]
          if (event.type === "boom") throw new Error("실패")
        },
      })
    `,
      "event.js",
    )
    const loaded = await loadPlugins({ cwd: root })
    await runEvent(loaded, { type: "message.updated", properties: { info: { id: "m1" } } })
    await runEvent(loaded, { type: "boom", properties: {} })
    await runEvent(loaded, { type: "session.idle", properties: { sessionID: "s1" } })
    seen.push(...((globalThis as { __pluginEvents?: string[] }).__pluginEvents ?? []))
    expect(seen).toEqual(["message.updated", "boom", "session.idle"])
    delete (globalThis as { __pluginEvents?: string[] }).__pluginEvents
  })

  test("compacting 훅의 prompt/context와 autocontinue 기본값을 반영한다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = "1"
    plugin(
      `
      export const server = async () => ({
        "experimental.session.compacting": async (input, output) => {
          output.prompt = "플러그인 프롬프트 " + input.sessionID
          output.context.push("추가 맥락", "")
        },
        "experimental.compaction.autocontinue": async (_input, output) => {
          output.enabled = false
        },
      })
    `,
      "compact.js",
    )
    const loaded = await loadPlugins({ cwd: root })
    const compacting = await runSessionCompacting(loaded, { sessionID: "s1" })
    expect(compacting).toEqual({ prompt: "플러그인 프롬프트 s1", context: ["추가 맥락"] })
    const enabled = await runAutocontinue(loaded, {
      sessionID: "s1",
      agent: "build",
      model: {},
      provider: {},
      message: {},
      overflow: false,
    })
    expect(enabled).toBe(false)
    expect(await runAutocontinue(emptyPlugins(), {
      sessionID: "s1",
      agent: "build",
      model: {},
      provider: {},
      message: {},
      overflow: false,
    })).toBe(true)
  })

  test("config 훅이 추가한 모델을 결과 config에 남긴다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = "1"
    plugin(`
      export const server = async () => ({
        config: async (config) => {
          config.provider["litellm-head"].models["extra"] = {
            name: "추가 모델",
            variants: { high: { reasoningEffort: "high" } },
            limit: { context: 1024, output: 128 },
          }
        },
      })
    `)
    const config = { provider: { "litellm-head": { models: {} } } }
    const loaded = await loadPlugins({ cwd: root, config })
    expect(loaded.config).toBe(config)
    expect((config.provider["litellm-head"].models as Record<string, unknown>).extra).toBeDefined()
  })
})

describe("auth and provider hooks", () => {
  test("auth 훅의 공급자·방법과 provider 훅의 모델을 읽고 인증 정보를 넘긴다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = "1"
    plugin(
      `
      export const server = async () => ({
        auth: {
          provider: "mock-auth",
          async loader(getAuth, provider) {
            const auth = await getAuth()
            return { baseURL: "https://" + provider.id + ".test", headers: { authorization: auth.key } }
          },
          methods: [{ type: "api", label: "API 키" }],
        },
        provider: {
          id: "litellm-head",
          async models(provider, context) {
            return {
              "hook-model": {
                id: "hook-model",
                name: "훅 모델 " + (context.auth?.key ?? "없음"),
                variants: [{ id: "low" }, { id: "high" }],
                limit: { context: 4096, output: 512 },
                cost: [{ input: 1, output: 2, cache: { read: 0, write: 0 } }],
              },
            }
          },
        },
      })
    `,
      "auth.js",
    )
    const loaded = await loadPlugins({ cwd: root })
    expect(pluginAuthProviders(loaded)).toEqual(["mock-auth"])
    expect(pluginProviderIDs(loaded)).toEqual(["litellm-head"])
    expect(pluginAuthHook(loaded, "mock-auth")?.methods[0]).toMatchObject({ type: "api", label: "API 키" })
    expect(pluginAuthHook(loaded, "missing")).toBeNull()

    const models = await runProviderModels(loaded, { id: "litellm-head" }, { type: "api", key: "secret" })
    expect(models["hook-model"]).toMatchObject({
      name: "훅 모델 secret",
      limit: { context: 4096, output: 512 },
    })

    expect(await runAuthLoader(loaded, { id: "mock-auth" })).toEqual({})
    expect(await runAuthLoader(loaded, { id: "mock-auth" }, { type: "api", key: "secret" })).toEqual({
      baseURL: "https://mock-auth.test",
      headers: { authorization: "secret" },
    })
  })

  test("형식이 깨진 auth 방법은 공급자 목록에서 제외한다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = "1"
    plugin(
      `
      export const server = async () => ({
        auth: { provider: "bad-auth", methods: "nope" },
      })
    `,
      "bad-auth.js",
    )
    const loaded = await loadPlugins({ cwd: root })
    expect(pluginAuthProviders(loaded)).toEqual([])
    expect(pluginAuthHook(loaded, "bad-auth")).toBeNull()
  })

  test("플러그인 client.auth가 저장소를 읽고 쓴다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = "1"
    plugin(
      `
      export const server = async (input) => ({
        provider: {
          id: "litellm-head",
          async models() {
            const before = await input.client.auth.get({ path: { id: "mock-auth" } })
            await input.client.auth.set({
              path: { id: "mock-auth" },
              body: { type: "api", key: "from-plugin" },
            })
            return { seen: { id: "seen", name: before ? "있음" : "없음" } }
          },
        },
      })
    `,
      "client-auth.js",
    )
    const loaded = await loadPlugins({ cwd: root })
    const models = await runProviderModels(loaded, { id: "litellm-head" })
    expect(models.seen).toMatchObject({ name: "없음" })
    expect(providerAuthGet("mock-auth")).toMatchObject({ type: "api", key: "from-plugin" })
  })

  test("auth loader가 실패하면 옵션 없음으로 본다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = "1"
    plugin(
      `
      export const server = async () => ({
        auth: {
          provider: "mock-auth",
          async loader() {
            throw new Error("로더 실패")
          },
          methods: [{ type: "api", label: "API 키" }],
        },
      })
    `,
      "loader.js",
    )
    const loaded = await loadPlugins({ cwd: root })
    expect(await runAuthLoader(loaded, { id: "mock-auth" }, { type: "api", key: "secret" })).toEqual({})
  })

  test("provider 훅이 실패하면 그 플러그인만 건너뛰고 다른 모델은 남긴다", async () => {
    process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = "1"
    plugin(
      `
      export const server = async () => ({
        provider: {
          id: "litellm-head",
          async models() {
            throw new Error("모델 목록 실패")
          },
        },
      })
    `,
      "broken.js",
    )
    plugin(
      `
      export const server = async () => ({
        provider: {
          id: "litellm-head",
          async models() {
            return { ok: { name: "성공" } }
          },
        },
      })
    `,
      "ok.js",
    )
    const loaded = await loadPlugins({ cwd: root })
    expect(await runProviderModels(loaded, { id: "litellm-head" })).toEqual({
      ok: { name: "성공" },
    })
  })
})

describe("plugin config entries", () => {
  test("설정 plugin 항목의 파일 플러그인을 신뢰한 프로젝트에서 로드한다", async () => {
    mkdirSync(join(root, ".croakcode"), { recursive: true })
    const file = join(root, ".croakcode", "local-plugin.ts")
    writeFileSync(file, `export const server = async () => ({ config: async (config) => { config.fromConfigPlugin = true } })`)
    writeFileSync(
      join(root, ".croakcode", "croakcode.json"),
      JSON.stringify({ plugin: ["./local-plugin.ts"] }),
    )
    process.env.CROAKCODE_TRUST_PROJECT_PLUGINS = "1"
    const config = {}
    const loaded = await loadPlugins({ cwd: root, config })
    expect(loaded.errors).toEqual([])
    expect(loaded.files).toHaveLength(1)
    expect(config).toMatchObject({ fromConfigPlugin: true })
  })
})
