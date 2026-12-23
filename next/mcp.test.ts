import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"
import {
  addMcpServer,
  beginMcpAuth,
  connectMcp,
  listMcpAuth,
  loadMcpConfig,
  McpError,
  mcpAuthStatus,
  mcpAuthSummary,
  mcpToolSchema,
  removeMcpAuth,
  type McpConfig,
} from "./mcp"

const dirs: string[] = []
const saved: Record<string, string | undefined> = {}

function saveEnv(name: string): void {
  saved[name] = process.env[name]
}

function restoreEnv(name: string): void {
  if (saved[name] === undefined) delete process.env[name]
  else process.env[name] = saved[name]
}

beforeEach(() => {
  for (const name of [
    "CROAKCODE_DISABLE_GLOBAL_MCP",
    "CROAKCODE_TRUST_PROJECT_MCP",
    "CROAKCODE_MCP_CONFIG",
    "CROAK_CONFIG_DIR",
    "HOME",
  ]) {
    saveEnv(name)
  }
  process.env.CROAKCODE_DISABLE_GLOBAL_MCP = "1"
  delete process.env.CROAKCODE_TRUST_PROJECT_MCP
  delete process.env.CROAKCODE_MCP_CONFIG
  delete process.env.CROAK_CONFIG_DIR
})

afterEach(() => {
  for (const name of Object.keys(saved)) restoreEnv(name)
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "croak-mcp-"))
  dirs.push(dir)
  return dir
}

function writeConfig(dir: string, value: unknown, relative = join(".croakcode", "mcp.json")): string {
  const file = join(dir, relative)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(value, null, 2))
  return file
}

function fakeServer(dir: string): string {
  const file = join(dir, "fake-mcp.mjs")
  writeFileSync(
    file,
    `
import { writeFileSync } from "node:fs"
import { createInterface } from "node:readline"

function send(message) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n")
}

const rl = createInterface({ input: process.stdin })
rl.on("line", (line) => {
  if (!line.trim()) return
  const message = JSON.parse(line)
  if (!message.method) {
    if (message.id === 1000 && process.env.FAKE_MCP_ROOTS_OUT) {
      writeFileSync(process.env.FAKE_MCP_ROOTS_OUT, JSON.stringify(message))
    }
    if (message.id === 2000 && process.env.FAKE_MCP_SAMPLE_OUT) {
      writeFileSync(process.env.FAKE_MCP_SAMPLE_OUT, JSON.stringify(message))
    }
    return
  }
  if (message.method === "initialize") {
    if (process.env.FAKE_MCP_INIT_OUT) writeFileSync(process.env.FAKE_MCP_INIT_OUT, JSON.stringify(message))
    send({ id: message.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } } })
    return
  }
  if (message.method === "notifications/roots/list_changed") {
    if (process.env.FAKE_MCP_ROOTS_NOTIFY_OUT) writeFileSync(process.env.FAKE_MCP_ROOTS_NOTIFY_OUT, JSON.stringify(message))
    return
  }
  if (message.method === "notifications/initialized") {
    if (process.env.FAKE_MCP_ROOTS_OUT) send({ id: 1000, method: "roots/list" })
    if (process.env.FAKE_MCP_SAMPLE_OUT) {
      send({
        id: 2000,
        method: "sampling/createMessage",
        params: {
          messages: [{ role: "user", content: { type: "text", text: "샘플 부탁" } }],
          systemPrompt: "짧게 답하라",
          maxTokens: 64,
        },
      })
    }
    return
  }
  if (message.method === "tools/list") {
    if (process.env.FAKE_MCP_NO_TOOLS) {
      send({ id: message.id, error: { code: -32601, message: "method not found" } })
      return
    }
    if (message.params && message.params.cursor === "page2") {
      send({ id: message.id, result: { tools: [{ name: "echo2", description: "두 번째", inputSchema: { type: "object", properties: { text: { type: "string" } } } }] } })
      return
    }
    send({ id: message.id, result: { tools: [
      { name: "echo", description: "메아리", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } },
      { name: "fail", description: "실패", inputSchema: { type: "object", properties: {} } },
      { name: "bad.name", description: "점 이름", inputSchema: { type: "object", properties: {} } },
      ...(process.env.FAKE_MCP_HUGE ? [{ name: "huge", description: "가".repeat(20000), inputSchema: { type: "object", properties: { q: { type: "string", description: "가".repeat(20000) } } } }] : []),
    ], nextCursor: "page2" } })
    return
  }
  if (message.method === "resources/list") {
    send({ id: message.id, result: { resources: [
      { uri: "file:///a.txt", name: "a.txt", description: "첫 파일", mimeType: "text/plain" },
      { uri: "file:///b.bin", name: "b.bin", mimeType: "application/octet-stream" },
    ] } })
    return
  }
  if (message.method === "resources/read") {
    if (message.params.uri === "file:///b.bin") {
      send({ id: message.id, result: { contents: [{ uri: "file:///b.bin", mimeType: "application/octet-stream", blob: "AAEC" }] } })
      return
    }
    send({ id: message.id, result: { contents: [{ uri: message.params.uri, mimeType: "text/plain", text: "리소스 내용" }] } })
    return
  }
  if (message.method === "prompts/list") {
    send({ id: message.id, result: { prompts: [
      { name: "review", description: "리뷰 프롬프트", arguments: [{ name: "path", description: "경로", required: true }] },
    ] } })
    return
  }
  if (message.method === "prompts/get") {
    send({ id: message.id, result: { description: "리뷰", messages: [
      { role: "user", content: { type: "text", text: "리뷰: " + (message.params.arguments?.path ?? "") } },
    ] } })
    return
  }
  if (message.method === "tools/call") {
    if (message.params.name === "echo") {
      process.stdout.write("null\\n123\\n")
      // 진행 중인 요청과 같은 id를 가진 서버 요청도 응답으로 오인하면 안 된다.
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, method: "roots/list" }) + "\\n")
      send({ id: message.id, result: { content: [{ type: "text", text: (process.env.FAKE_MCP_PREFIX || "") + "echo:" + message.params.arguments.text }] } })
      return
    }
    if (message.params.name === "echo2") {
      process.stdout.write(JSON.stringify([
        { jsonrpc: "2.0", id: 999, result: { content: [{ type: "text", text: "무시" }] } },
        { jsonrpc: "2.0", id: String(message.id), result: { content: [{ type: "text", text: "echo2" }] } },
      ]) + "\\n")
      return
    }
    if (message.params.name === "bad.name") {
      send({ id: message.id, result: { content: [{ type: "text", text: "dot" }] } })
      return
    }
    send({ id: message.id, result: { isError: true, content: [{ type: "text", text: "실패했다" }] } })
    return
  }
  if (message.id !== undefined) send({ id: message.id, error: { code: -32601, message: "unknown" } })
})
rl.on("close", () => process.exit(0))
`,
  )
  return file
}

function localConfig(dir: string, server: string, environment?: Record<string, string>): McpConfig {
  return {
    servers: {
      fake: {
        type: "local",
        command: [process.execPath, server],
        ...(environment ? { environment } : {}),
        timeout: 5000,
      },
    },
    files: [],
    skipped: [],
    errors: [],
  }
}

describe("mcp config", () => {
  test("프로젝트 설정은 신뢰 옵트인 없이는 건너뛴다", () => {
    const dir = tempDir()
    writeConfig(dir, { servers: { fake: { type: "local", command: ["node", "server.js"] } } })
    const config = loadMcpConfig(dir)
    expect(config.servers).toEqual({})
    expect(config.files).toEqual([])
    expect(config.skipped).toHaveLength(1)
    expect(config.skipped[0]?.reason).toBe("untrusted")
  })

  test("신뢰한 프로젝트 설정에서 local/remote/enabled:false 를 읽는다", () => {
    process.env.CROAKCODE_TRUST_PROJECT_MCP = "1"
    const dir = tempDir()
    const file = writeConfig(dir, {
      mcp: {
        local: { type: "local", command: ["node", "server.js"], env: { A: "B" }, timeout: 2000 },
        remote: { type: "remote", url: "https://example.com/mcp", headers: { "x-test": "1" } },
        off: { enabled: false },
      },
    })
    const config = loadMcpConfig(dir)
    expect(config.files).toEqual([file])
    expect(config.skipped).toEqual([])
    expect(config.errors).toEqual([])
    expect(config.servers.local).toMatchObject({
      type: "local",
      command: ["node", "server.js"],
      environment: { A: "B" },
      timeout: 2000,
    })
    expect(config.servers.remote).toMatchObject({
      type: "remote",
      url: "https://example.com/mcp",
      headers: { "x-test": "1" },
    })
    expect(config.servers.off).toBeUndefined()
  })

  test("명시 설정은 신뢰하고 enabled:false 로 앞선 서버를 끈다", () => {
    process.env.CROAKCODE_TRUST_PROJECT_MCP = "1"
    const dir = tempDir()
    writeConfig(dir, { servers: { fake: { type: "local", command: ["node", "a.js"] } } })
    const explicit = writeConfig(dir, { servers: { fake: { enabled: false } } }, "extra.json")
    process.env.CROAKCODE_MCP_CONFIG = explicit
    const config = loadMcpConfig(dir)
    expect(config.files).toContain(explicit)
    expect(config.servers.fake).toBeUndefined()
  })

  test("IPv4-mapped IPv6 루프백 HTTP는 허용하고 외부 매핑은 거부한다", () => {
    process.env.CROAKCODE_TRUST_PROJECT_MCP = "1"
    const dir = tempDir()
    writeConfig(dir, {
      servers: {
        mapped: { type: "remote", url: "http://[::ffff:7f00:1]:7777/mcp" },
        external: { type: "remote", url: "http://[::ffff:808:808]:7777/mcp" },
      },
    })
    const config = loadMcpConfig(dir)
    expect(config.servers.mapped).toMatchObject({ type: "remote", url: "http://[::ffff:7f00:1]:7777/mcp" })
    expect(config.servers.external).toBeUndefined()
    expect(config.errors).toHaveLength(1)
  })

  test("사설 IPv4의 http는 allowInsecureHttp와 oauth:false를 함께 적을 때만 허용한다", () => {
    process.env.CROAKCODE_TRUST_PROJECT_MCP = "1"
    const dir = tempDir()
    const hosts = ["10.0.0.5", "172.16.0.201", "172.31.255.1", "192.168.1.2"]
    const servers: Record<string, unknown> = {}
    for (const host of hosts) {
      servers[`ok-${host}`] = {
        type: "remote",
        url: `http://${host}:7777/mcp`,
        allowInsecureHttp: true,
        oauth: false,
      }
      servers[`missing-${host}`] = { type: "remote", url: `http://${host}:7777/mcp`, oauth: false }
      servers[`false-${host}`] = {
        type: "remote",
        url: `http://${host}:7777/mcp`,
        allowInsecureHttp: false,
        oauth: false,
      }
      servers[`string-${host}`] = {
        type: "remote",
        url: `http://${host}:7777/mcp`,
        allowInsecureHttp: "true",
        oauth: false,
      }
      servers[`no-oauth-${host}`] = {
        type: "remote",
        url: `http://${host}:7777/mcp`,
        allowInsecureHttp: true,
      }
      servers[`object-oauth-${host}`] = {
        type: "remote",
        url: `http://${host}:7777/mcp`,
        allowInsecureHttp: true,
        oauth: { clientId: "id" },
      }
    }
    writeConfig(dir, { servers })
    const config = loadMcpConfig(dir)
    for (const host of hosts) {
      expect(config.servers[`ok-${host}`]).toMatchObject({
        type: "remote",
        url: `http://${host}:7777/mcp`,
        allowInsecureHttp: true,
        oauth: false,
      })
      expect(config.servers[`missing-${host}`]).toBeUndefined()
      expect(config.servers[`false-${host}`]).toBeUndefined()
      expect(config.servers[`string-${host}`]).toBeUndefined()
      expect(config.servers[`no-oauth-${host}`]).toBeUndefined()
      expect(config.servers[`object-oauth-${host}`]).toBeUndefined()
    }
    expect(config.errors).toHaveLength(hosts.length * 5)
  })

  test("allowInsecureHttp를 적어도 사설 IPv4가 아닌 http는 거부한다", () => {
    process.env.CROAKCODE_TRUST_PROJECT_MCP = "1"
    const dir = tempDir()
    const hosts = [
      "8.8.8.8",
      "172.15.0.1",
      "172.32.0.1",
      "169.254.1.1",
      "100.64.0.1",
      "internal.example",
      "[fd00::1]",
    ]
    const servers: Record<string, unknown> = {}
    for (const host of hosts) {
      servers[host] = {
        type: "remote",
        url: `http://${host}:7777/mcp`,
        allowInsecureHttp: true,
        oauth: false,
      }
    }
    writeConfig(dir, { servers })
    const config = loadMcpConfig(dir)
    for (const host of hosts) {
      expect(config.servers[host]).toBeUndefined()
    }
    expect(config.errors).toHaveLength(hosts.length)
  })

  test("CROAKCODE_DISABLE_GLOBAL_MCP=1 이면 전역 경로를 상향 탐색에서 제외한다", () => {
    const dir = tempDir()
    const globalDir = join(dir, ".croakcode")
    process.env.CROAK_CONFIG_DIR = globalDir
    process.env.CROAKCODE_TRUST_PROJECT_MCP = "1"
    mkdirSync(globalDir, { recursive: true })
    writeFileSync(
      join(globalDir, "mcp.json"),
      JSON.stringify({ mcpServers: { leaked: { type: "remote", url: "https://example.com/mcp" } } }),
    )
    const config = loadMcpConfig(dir)
    expect(config.servers).toEqual({})
    expect(config.skipped).toEqual([])
    expect(config.files).toEqual([])
  })

  test("상위 탐색은 repo root 에서 멈추고 world-writable 프로젝트 경로는 거부한다", () => {
    process.env.CROAKCODE_TRUST_PROJECT_MCP = "1"
    const base = tempDir()
    const repo = join(base, "repo")
    const nested = join(repo, "pkg", "deep")
    mkdirSync(join(repo, ".git"), { recursive: true })
    mkdirSync(nested, { recursive: true })
    const inside = writeConfig(repo, {
      servers: { inside: { type: "remote", url: "https://example.com/inside" } },
    })
    writeConfig(base, { servers: { outside: { type: "remote", url: "https://example.com/outside" } } })

    const scoped = loadMcpConfig(nested)
    expect(scoped.files).toEqual([inside])
    expect(Object.keys(scoped.servers)).toEqual(["inside"])

    chmodSync(dirname(inside), 0o777)
    const unsafe = loadMcpConfig(nested)
    expect(unsafe.servers).toEqual({})
    expect(unsafe.skipped).toContainEqual({ file: inside, reason: "unsafe" })
  })

  test("잘못된 URL·심볼릭 링크·JSON 은 파일/항목 오류로 모은다", () => {
    process.env.CROAKCODE_TRUST_PROJECT_MCP = "1"
    const dir = tempDir()
    writeConfig(dir, {
      servers: {
        cleartext: { type: "remote", url: "http://example.com/mcp" },
        lookalike: { type: "remote", url: "http://127.evil.example/mcp" },
        badTimeout: { type: "local", command: ["node", "a.js"], timeout: 10 },
      },
    })
    const config = loadMcpConfig(dir)
    expect(config.servers).toEqual({})
    expect(config.errors.length).toBe(3)

    const link = join(dir, "link.json")
    symlinkSync(join(dir, ".croakcode", "mcp.json"), link)
    process.env.CROAKCODE_MCP_CONFIG = link
    const linked = loadMcpConfig(dir)
    expect(linked.errors.some((error) => error.message.includes("일반 파일"))).toBe(true)

    const broken = join(dir, "broken.json")
    writeFileSync(broken, "{")
    process.env.CROAKCODE_MCP_CONFIG = broken
    const invalid = loadMcpConfig(dir)
    expect(invalid.errors.some((error) => error.message.includes("JSON"))).toBe(true)
  })
})

describe("mcp config write", () => {
  test("전역 설정에 서버를 더하고 같은 이름은 --force 없이는 거부한다", () => {
    const dir = tempDir()
    process.env.CROAK_CONFIG_DIR = dir
    const local = addMcpServer({
      name: "fs",
      server: { type: "local", command: ["node", "server.mjs"], environment: { TOKEN: "abc" }, timeout: 3000 },
      global: true,
    })
    expect(local).toEqual({ file: join(dir, "mcp.json"), mode: "add" })
    let document = JSON.parse(readFileSync(local.file, "utf8")) as any
    expect(document).toEqual({
      mcpServers: {
        fs: { type: "local", command: ["node", "server.mjs"], environment: { TOKEN: "abc" }, timeout: 3000 },
      },
    })

    try {
      addMcpServer({ name: "fs", server: { type: "local", command: ["node", "next.mjs"] }, global: true })
      throw new Error("expected duplicate failure")
    } catch (error) {
      expect(error).toBeInstanceOf(McpError)
      expect((error as McpError).code).toBe("config_exists")
    }

    const remote = addMcpServer({
      name: "remote",
      server: {
        type: "remote",
        url: "https://example.com/mcp",
        headers: { Authorization: "Bearer x" },
        oauth: { clientId: "id", scope: "read" },
      },
      global: true,
      force: true,
    })
    expect(remote.mode).toBe("add")
    document = JSON.parse(readFileSync(remote.file, "utf8")) as any
    expect(Object.keys(document.mcpServers)).toEqual(["fs", "remote"])
    expect(document.mcpServers.remote).toMatchObject({
      type: "remote",
      url: "https://example.com/mcp",
      oauth: { clientId: "id", scope: "read" },
    })

    const replaced = addMcpServer({
      name: "fs",
      server: { type: "local", command: ["node", "changed.mjs"] },
      global: true,
      force: true,
    })
    expect(replaced.mode).toBe("replace")
    document = JSON.parse(readFileSync(replaced.file, "utf8")) as any
    expect(document.mcpServers.fs.command).toEqual(["node", "changed.mjs"])
  })

  test("프로젝트 설정의 기존 래퍼와 항목을 보존한다", () => {
    const dir = tempDir()
    process.env.CROAKCODE_TRUST_PROJECT_MCP = "1"
    const file = writeConfig(dir, {
      mcp: { legacy: { type: "remote", url: "https://example.com/legacy" } },
    })
    const result = addMcpServer({
      name: "new",
      server: { type: "local", command: ["node", "new.mjs"] },
      cwd: dir,
    })
    expect(result.file).toBe(file)
    const document = JSON.parse(readFileSync(file, "utf8")) as any
    expect(Object.keys(document.mcp)).toEqual(["legacy", "new"])
    expect(loadMcpConfig(dir).servers.new).toMatchObject({ type: "local", command: ["node", "new.mjs"] })
  })

  test("오래된 인증 저장소 잠금은 회수하고 새 잠금을 남기지 않는다", () => {
    const dir = tempDir()
    process.env.CROAK_CONFIG_DIR = dir
    const lock = join(dir, "mcp-auth.json.lock")
    writeFileSync(lock, "stale\n")
    const old = new Date(Date.now() - 60_000)
    utimesSync(lock, old, old)
    removeMcpAuth("remote")
    expect(existsSync(lock)).toBe(false)
    expect(JSON.parse(readFileSync(join(dir, "mcp-auth.json"), "utf8"))).toEqual({ version: 1, servers: {} })
  })

  test("OAuth 저장 상태 요약은 토큰 원문을 노출하지 않는다", () => {
    const dir = tempDir()
    process.env.CROAK_CONFIG_DIR = dir
    const expiresAt = Math.floor(Date.now() / 1000) + 3600
    writeFileSync(
      join(dir, "mcp-auth.json"),
      JSON.stringify({
        version: 1,
        servers: {
          remote: {
            url: "https://example.com/mcp",
            client: { clientId: "client-1", clientSecret: "super-secret" },
            tokens: { accessToken: "access-secret", refreshToken: "refresh-secret", expiresAt, scope: "read" },
          },
          empty: { url: "https://example.com/empty" },
        },
      }),
    )
    const summary = mcpAuthSummary("remote")
    expect(summary).toMatchObject({
      name: "remote",
      url: "https://example.com/mcp",
      status: "authenticated",
      expiresAt,
      scope: "read",
      hasAccessToken: true,
      hasClient: true,
      hasRefreshToken: true,
    })
    expect(JSON.stringify(summary)).not.toContain("secret")
    expect(listMcpAuth().map((item) => item.name)).toEqual(["empty", "remote"])
    expect(listMcpAuth()[0]).toMatchObject({ hasAccessToken: false, hasClient: false, hasRefreshToken: false })
    expect(mcpAuthStatus("remote", "https://example.com/other")).toBe("not_authenticated")
  })
})

describe("mcp local", () => {
  test("stdio 서버에 붙어 도구 목록·페이지네이션·호출·오류를 처리한다", async () => {
    const dir = tempDir()
    const server = fakeServer(dir)
    const runtime = await connectMcp({ cwd: dir, config: localConfig(dir, server) })
    try {
      expect(runtime.servers).toHaveLength(1)
      expect(runtime.servers[0]).toMatchObject({ name: "fake", type: "local", state: "connected", tools: 4 })
      expect(runtime.tools.map((tool) => tool.exposedName)).toEqual(["fake_bad_name", "fake_echo", "fake_echo2", "fake_fail"])
      expect(runtime.servers[0]).toMatchObject({ resources: 2, prompts: 1 })
      expect(runtime.resources).toEqual([
        { server: "fake", name: "a.txt", uri: "file:///a.txt", description: "첫 파일", mimeType: "text/plain" },
        { server: "fake", name: "b.bin", uri: "file:///b.bin", description: "", mimeType: "application/octet-stream" },
      ])
      expect(runtime.prompts).toEqual([
        {
          server: "fake",
          name: "review",
          description: "리뷰 프롬프트",
          arguments: [{ name: "path", description: "경로", required: true }],
        },
      ])
      expect(await runtime.readResource("fake", "file:///a.txt")).toBe("리소스 내용")
      expect(await runtime.readResource("fake", "file:///b.bin")).toBe(
        "[바이너리 리소스: application/octet-stream, 3 bytes]",
      )
      expect(await runtime.getPrompt("fake", "review", { path: "src" })).toBe("리뷰: src")
      expect(await runtime.call("fake_echo", { text: "헬로" })).toBe("echo:헬로")
      expect(await runtime.call("fake_echo2", {})).toBe("echo2")
      expect(await runtime.call("fake_bad_name", {})).toBe("dot")
      expect(await runtime.call("fake_fail", {})).toContain("오류: 실패했다")
    } finally {
      await runtime.close()
    }
  })

  test("서버의 roots/list 요청에 cwd 루트를 돌려준다", async () => {
    const dir = tempDir()
    const server = fakeServer(dir)
    const rootsOut = join(dir, "roots-response.json")
    const initOut = join(dir, "initialize-request.json")
    const runtime = await connectMcp({
      cwd: dir,
      config: localConfig(dir, server, { FAKE_MCP_ROOTS_OUT: rootsOut, FAKE_MCP_INIT_OUT: initOut }),
    })
    try {
      const init = JSON.parse(readFileSync(initOut, "utf8")) as any
      expect(init.params.capabilities).toEqual({ roots: { listChanged: true } })
      let response: any
      for (let attempt = 0; attempt < 50; attempt++) {
        if (existsSync(rootsOut)) {
          response = JSON.parse(readFileSync(rootsOut, "utf8"))
          break
        }
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(response).toMatchObject({
        jsonrpc: "2.0",
        id: 1000,
        result: { roots: [{ uri: pathToFileURL(dir).href }] },
      })
      expect(response.result.roots[0].name).toBe(dir.split("/").pop())
    } finally {
      await runtime.close()
    }
  })

  test("roots가 바뀌면 연결된 서버에 list_changed 알림을 보낸다", async () => {
    const dir = tempDir()
    const server = fakeServer(dir)
    const notifyOut = join(dir, "roots-notify.json")
    const roots = [{ uri: pathToFileURL(dir).href, name: "root-one" }]
    const runtime = await connectMcp({
      cwd: dir,
      roots: () => roots,
      config: localConfig(dir, server, { FAKE_MCP_ROOTS_NOTIFY_OUT: notifyOut }),
    })
    try {
      roots.push({ uri: pathToFileURL(join(dir, "second")).href, name: "root-two" })
      await runtime.notifyRootsChanged()
      let message: any
      for (let attempt = 0; attempt < 50; attempt++) {
        if (existsSync(notifyOut)) {
          message = JSON.parse(readFileSync(notifyOut, "utf8"))
          break
        }
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(message).toEqual({ jsonrpc: "2.0", method: "notifications/roots/list_changed", params: {} })
      expect(runtime.errors).toEqual([])
    } finally {
      await runtime.close()
    }
  })

  test("서버의 sampling/createMessage 요청을 모델 콜백으로 처리한다", async () => {
    const dir = tempDir()
    const server = fakeServer(dir)
    const sampleOut = join(dir, "sample-response.json")
    const initOut = join(dir, "initialize-request.json")
    const seen: any[] = []
    const runtime = await connectMcp({
      cwd: dir,
      config: localConfig(dir, server, { FAKE_MCP_SAMPLE_OUT: sampleOut, FAKE_MCP_INIT_OUT: initOut }),
      sample: async (request) => {
        seen.push(request)
        return {
          role: "assistant",
          content: { type: "text", text: "샘플 응답" },
          model: "test-model",
          stopReason: "endTurn",
        }
      },
    })
    try {
      const init = JSON.parse(readFileSync(initOut, "utf8")) as any
      expect(init.params.capabilities).toEqual({ roots: { listChanged: true }, sampling: {} })
      let response: any
      for (let attempt = 0; attempt < 50; attempt++) {
        if (existsSync(sampleOut)) {
          response = JSON.parse(readFileSync(sampleOut, "utf8"))
          break
        }
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(response).toMatchObject({
        jsonrpc: "2.0",
        id: 2000,
        result: {
          role: "assistant",
          content: { type: "text", text: "샘플 응답" },
          model: "test-model",
          stopReason: "endTurn",
        },
      })
      expect(seen[0]).toMatchObject({
        messages: [{ role: "user", content: { type: "text", text: "샘플 부탁" } }],
        systemPrompt: "짧게 답하라",
        maxTokens: 64,
      })
    } finally {
      await runtime.close()
    }
  })

  test("환경 변수를 서버에 넘기고 내장 도구명과 겹치면 이름을 바꾼다", async () => {
    const dir = tempDir()
    const server = fakeServer(dir)
    const runtime = await connectMcp({
      cwd: dir,
      config: localConfig(dir, server, { FAKE_MCP_PREFIX: "env:" }),
      reservedTools: ["fake_echo"],
    })
    try {
      const echo = runtime.tools.find((tool) => tool.name === "echo")
      expect(echo?.exposedName).not.toBe("fake_echo")
      expect(await runtime.call(echo!.exposedName, { text: "값" })).toBe("env:echo:값")
    } finally {
      await runtime.close()
    }
  })

  test("도구가 없는 리소스/프롬프트 전용 서버도 연결한다", async () => {
    const dir = tempDir()
    const runtime = await connectMcp({
      cwd: dir,
      config: localConfig(dir, fakeServer(dir), { FAKE_MCP_NO_TOOLS: "1" }),
    })
    try {
      expect(runtime.servers[0]).toMatchObject({ name: "fake", state: "connected", tools: 0, resources: 2, prompts: 1 })
      expect(runtime.tools).toEqual([])
      expect(await runtime.readResource("fake", "file:///a.txt")).toBe("리소스 내용")
    } finally {
      await runtime.close()
    }
  })

  test("도구 설명과 입력 스키마 상한을 바이트 기준으로 적용한다", async () => {
    const dir = tempDir()
    const runtime = await connectMcp({
      cwd: dir,
      config: localConfig(dir, fakeServer(dir), { FAKE_MCP_HUGE: "1" }),
    })
    try {
      const huge = runtime.tools.find((tool) => tool.name === "huge")
      expect(huge).toBeDefined()
      expect(huge!.description.endsWith("…")).toBe(true)
      expect(Buffer.byteLength(huge!.description, "utf8")).toBeLessThanOrEqual(2 * 1024 + 3)
      expect(huge!.inputSchema).toEqual({ type: "object", properties: {}, additionalProperties: true })
    } finally {
      await runtime.close()
    }
  })

  test("서버별 연결 데드라인을 넘으면 해당 서버만 실패한다", async () => {
    const dir = tempDir()
    const script = join(dir, "hang-mcp.mjs")
    writeFileSync(
      script,
      `
import { createInterface } from "node:readline"
const rl = createInterface({ input: process.stdin })
rl.on("line", (line) => {
  const message = JSON.parse(line)
  if (message.method === "initialize") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "hang", version: "1" } } }) + "\\n")
  }
})
`,
    )
    const config: McpConfig = {
      servers: { hang: { type: "local", command: [process.execPath, script], timeout: 1000 } },
      files: [],
      skipped: [],
      errors: [],
    }
    const runtime = await connectMcp({ cwd: dir, config })
    try {
      expect(runtime.servers[0]).toMatchObject({ name: "hang", state: "failed" })
      expect(runtime.servers[0]?.error).toContain("시간 초과")
    } finally {
      await runtime.close()
    }
  })

  test("연결 실패는 다른 서버를 막지 않고 상태에 남는다", async () => {
    const dir = tempDir()
    const config: McpConfig = {
      servers: {
        missing: { type: "local", command: [join(dir, "does-not-exist")], timeout: 1000 },
        fake: { type: "local", command: [process.execPath, fakeServer(dir)], timeout: 5000 },
      },
      files: [],
      skipped: [],
      errors: [],
    }
    const runtime = await connectMcp({ cwd: dir, config })
    try {
      expect(runtime.servers.find((server) => server.name === "missing")?.state).toBe("failed")
      expect(runtime.servers.find((server) => server.name === "fake")?.state).toBe("connected")
      expect(runtime.tools.some((tool) => tool.exposedName === "fake_echo")).toBe(true)
    } finally {
      await runtime.close()
    }
  })
})

describe("mcp remote", () => {
  test("Streamable HTTP 의 JSON/SSE 응답과 세션 헤더를 처리한다", async () => {
    const seen: { session?: string; protocol?: string; method?: string }[] = []
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request) {
        if (request.method === "DELETE") return new Response(null, { status: 204 })
        const body = (await request.json()) as { id?: number; method?: string; params?: Record<string, unknown> }
        seen.push({
          session: request.headers.get("mcp-session-id") ?? undefined,
          protocol: request.headers.get("mcp-protocol-version") ?? undefined,
          method: body.method,
        })
        if (body.method === "initialize") {
          return Response.json(
            {
              jsonrpc: "2.0",
              id: body.id,
              result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "remote", version: "1" } },
            },
            { headers: { "mcp-session-id": "sess-1" } },
          )
        }
        if (body.method === "notifications/initialized") return new Response(null, { status: 202 })
        if (body.method === "tools/list") {
          const unrelated = { jsonrpc: "2.0", id: 999, error: { code: -32000, message: "무시해야 한다" } }
          const event = { jsonrpc: "2.0", id: String(body.id), result: { tools: [{ name: "echo", description: "원격 메아리", inputSchema: { type: "object", properties: { text: { type: "string" } } } }] } }
          // 마지막 이벤트에 빈 줄이 없고 id가 문자열이어도 결과를 받아야 한다.
          return new Response(`event: message\ndata: ${JSON.stringify(unrelated)}\n\nevent: message\ndata: ${JSON.stringify(event)}\n`, {
            headers: { "content-type": "text/event-stream" },
          })
        }
        if (body.method === "tools/call") {
          return Response.json({
            jsonrpc: "2.0",
            id: body.id,
            result: { content: [{ type: "text", text: `remote:${String(body.params?.arguments?.text ?? "")}` }] },
          })
        }
        return Response.json({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "unknown" } })
      },
    })
    const config: McpConfig = {
      servers: {
        remote: {
          type: "remote",
          url: `http://127.0.0.1:${server.port}/mcp`,
          headers: { "x-test": "1" },
          timeout: 5000,
        },
      },
      files: [],
      skipped: [],
      errors: [],
    }
    const runtime = await connectMcp({ config })
    try {
      expect(runtime.servers[0]).toMatchObject({ name: "remote", type: "remote", state: "connected", tools: 1 })
      expect(await runtime.call("remote_echo", { text: "값" })).toBe("remote:값")
      expect(seen.find((item) => item.method === "tools/list")?.session).toBe("sess-1")
      expect(seen.find((item) => item.method === "tools/list")?.protocol).toBe("2024-11-05")
    } finally {
      await runtime.close()
      server.stop(true)
    }
  })

  test("Streamable HTTP 응답 스트림의 roots/list·sampling 요청에 응답한다", async () => {
    let rootsResponse: any
    let sampleResponse: any
    let initCapabilities: any
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request) {
        if (request.method === "DELETE") return new Response(null, { status: 204 })
        const body = (await request.json()) as { id?: number | string; method?: string; params?: any }
        if (!body.method) {
          if (body.id === 888) rootsResponse = body
          if (body.id === 889) sampleResponse = body
          return new Response(null, { status: 202 })
        }
        if (body.method === "initialize") {
          initCapabilities = body.params.capabilities
          return Response.json({
            jsonrpc: "2.0",
            id: body.id,
            result: { protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "rooted", version: "1" } },
          })
        }
        if (body.method === "notifications/initialized") return new Response(null, { status: 202 })
        if (body.method === "tools/list") {
          const request = { jsonrpc: "2.0", id: 888, method: "roots/list" }
          const sampling = {
            jsonrpc: "2.0",
            id: 889,
            method: "sampling/createMessage",
            params: { messages: [{ role: "user", content: { type: "text", text: "원격 샘플" } }], maxTokens: 32 },
          }
          const result = { jsonrpc: "2.0", id: body.id, result: { tools: [] } }
          return new Response(
            `event: message\ndata: ${JSON.stringify(request)}\n\nevent: message\ndata: ${JSON.stringify(sampling)}\n\nevent: message\ndata: ${JSON.stringify(result)}\n\n`,
            { headers: { "content-type": "text/event-stream" } },
          )
        }
        return Response.json({ jsonrpc: "2.0", id: body.id, result: {} })
      },
    })
    const config: McpConfig = {
      servers: { rooted: { type: "remote", url: `http://127.0.0.1:${server.port}/mcp`, timeout: 5000 } },
      files: [],
      skipped: [],
      errors: [],
    }
    const runtime = await connectMcp({
      cwd: "/tmp/rooted",
      config,
      sample: async (request) => {
        const content = request.messages[0]?.content as { text?: string } | undefined
        return {
          role: "assistant",
          content: { type: "text", text: `원격:${content?.text ?? ""}` },
          model: "remote-model",
        }
      },
    })
    try {
      expect(initCapabilities).toEqual({ roots: { listChanged: true }, sampling: {} })
      for (let attempt = 0; attempt < 50 && (!rootsResponse || !sampleResponse); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(rootsResponse).toMatchObject({
        id: 888,
        result: { roots: [{ uri: "file:///tmp/rooted", name: "rooted" }] },
      })
      expect(sampleResponse).toMatchObject({
        id: 889,
        result: { role: "assistant", content: { type: "text", text: "원격:원격 샘플" }, model: "remote-model" },
      })
    } finally {
      await runtime.close()
      server.stop(true)
    }
  })

  test("HTTP 응답 본문 상한을 넘으면 연결을 실패시킨다", async () => {
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request) {
        const body = (await request.json()) as { id?: number; method?: string }
        if (body.method === "initialize") {
          return Response.json({
            jsonrpc: "2.0",
            id: body.id,
            result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "huge", version: "1" } },
          })
        }
        return Response.json({
          jsonrpc: "2.0",
          id: body.id,
          result: { tools: [], padding: "x".repeat(2 * 1024 * 1024) },
        })
      },
    })
    const config: McpConfig = {
      servers: { huge: { type: "remote", url: `http://127.0.0.1:${server.port}/mcp`, timeout: 5000 } },
      files: [],
      skipped: [],
      errors: [],
    }
    const runtime = await connectMcp({ config })
    try {
      expect(runtime.servers[0]?.state).toBe("failed")
      expect(runtime.servers[0]?.error).toContain("너무 크다")
    } finally {
      await runtime.close()
      server.stop(true)
    }
  })

  test("HTTP 오류는 서버 상태에 실패로 남는다", async () => {
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch() {
        return new Response("down", { status: 500 })
      },
    })
    const config: McpConfig = {
      servers: {
        broken: { type: "remote", url: `http://127.0.0.1:${server.port}/mcp`, timeout: 1000 },
      },
      files: [],
      skipped: [],
      errors: [],
    }
    const runtime = await connectMcp({ config })
    try {
      expect(runtime.servers[0]?.state).toBe("failed")
      expect(runtime.servers[0]?.error).toContain("500")
    } finally {
      await runtime.close()
      server.stop(true)
    }
  })
})

  test("레거시 SSE endpoint 가 오지 않으면 서버 타임아웃으로 실패한다", async () => {
    const encoder = new TextEncoder()
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(request) {
        if (request.method === "POST") return new Response("streamable not supported", { status: 405 })
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(encoder.encode(": waiting\n\n"))
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        )
      },
    })
    const config: McpConfig = {
      servers: {
        silent: { type: "remote", url: `http://127.0.0.1:${server.port}/mcp`, timeout: 500 },
      },
      files: [],
      skipped: [],
      errors: [],
    }
    const started = Date.now()
    const runtime = await connectMcp({ config })
    try {
      expect(Date.now() - started).toBeLessThan(3_000)
      expect(runtime.servers[0]).toMatchObject({ name: "silent", state: "failed" })
      expect(runtime.servers[0]?.error).toContain("시간 초과")
    } finally {
      await runtime.close()
      server.stop(true)
    }
  })

describe("mcp oauth", () => {
  test("OAuth 설정을 읽고 잘못된 값은 항목 오류로 모은다", () => {
    const dir = tempDir()
    process.env.CROAKCODE_TRUST_PROJECT_MCP = "1"
    writeConfig(dir, {
      servers: {
        remote: {
          type: "remote",
          url: "https://example.com/mcp",
          oauth: { clientId: "id", clientSecret: "sec", scope: "read write", callbackPort: 19999 },
        },
        off: { type: "remote", url: "https://example.com/off", oauth: false },
        any: { type: "remote", url: "https://example.com/any", oauth: {} },
        truthy: { type: "remote", url: "https://example.com/a", oauth: true },
        port: { type: "remote", url: "https://example.com/b", oauth: { callbackPort: 0 } },
        redirect: { type: "remote", url: "https://example.com/c", oauth: { redirectUri: "https://evil.example/cb" } },
      },
    })
    const config = loadMcpConfig(dir)
    expect(config.servers.remote).toMatchObject({
      oauth: { clientId: "id", clientSecret: "sec", scope: "read write", callbackPort: 19999 },
    })
    expect(config.servers.off?.oauth).toBe(false)
    expect(config.servers.any?.oauth).toEqual({})
    expect(config.errors).toHaveLength(3)
    expect(config.errors.map((error) => error.message).join("\n")).toContain("callbackPort")
    expect(config.errors.map((error) => error.message).join("\n")).toContain("redirectUri")
  })

  test("레거시 SSE 로 폴백해 endpoint 로 요청하고 스트림 응답을 받는다", async () => {
    const encoder = new TextEncoder()
    let stream: ReadableStreamDefaultController<Uint8Array> | undefined
    const paths: string[] = []
    let rootsResponse: any
    const write = (text: string) => stream?.enqueue(encoder.encode(text))
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request) {
        const url = new URL(request.url)
        if (request.method === "GET" && url.pathname === "/mcp") {
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              stream = controller
              controller.enqueue(encoder.encode("event: endpoint\ndata: /messages?session=abc\n\n"))
              // 오래 살아 있는 SSE 스트림의 keepalive 누적이 요청 상한으로 오인되지 않아야 한다.
              const keepalive = `: ${"x".repeat(64 * 1024)}\n\n`
              for (let i = 0; i < 65; i++) controller.enqueue(encoder.encode(keepalive))
            },
          })
          return new Response(body, { headers: { "content-type": "text/event-stream" } })
        }
        if (request.method === "POST" && url.pathname === "/mcp") {
          // Streamable HTTP 는 지원하지 않는다 → 클라이언트가 SSE 로 폴백해야 한다.
          return new Response("method not allowed", { status: 405 })
        }
        if (request.method === "POST" && url.pathname === "/messages") {
          paths.push(`${url.pathname}${url.search}`)
          const body = (await request.json()) as { id?: number; method?: string; params?: Record<string, any> }
          if (!body.method) {
            if (body.id === 777) rootsResponse = body
            return new Response(null, { status: 202 })
          }
          if (body.method === "notifications/initialized") {
            write(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 777, method: "roots/list" })}\n\n`)
            return new Response(null, { status: 202 })
          }
          if (body.method === "tools/call") {
            write(
              `event: message\ndata: ${JSON.stringify({
                jsonrpc: "2.0",
                id: body.id,
                result: { content: [{ type: "text", text: `sse:${String(body.params?.arguments?.text ?? "")}` }] },
              })}\n\n`,
            )
            return new Response(null, { status: 202 })
          }
          const result =
            body.method === "initialize"
              ? {
                  protocolVersion: "2024-11-05",
                  capabilities: { tools: {} },
                  serverInfo: { name: "sse", version: "1" },
                }
              : body.method === "tools/list"
                ? {
                    tools: [
                      {
                        name: "echo",
                        description: "레거시 메아리",
                        inputSchema: { type: "object", properties: { text: { type: "string" } } },
                      },
                    ],
                  }
                : undefined
          write(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: body.id, result })}\n\n`)
          return new Response(null, { status: 202 })
        }
        return new Response("not found", { status: 404 })
      },
    })
    const config: McpConfig = {
      servers: { legacy: { type: "remote", url: `http://127.0.0.1:${server.port}/mcp`, timeout: 5000 } },
      files: [],
      skipped: [],
      errors: [],
    }
    const runtime = await connectMcp({ config })
    try {
      expect(runtime.servers[0]).toMatchObject({ name: "legacy", type: "remote", state: "connected", tools: 1 })
      expect(await runtime.call("legacy_echo", { text: "값" })).toBe("sse:값")
      expect(paths.every((path) => path === "/messages?session=abc")).toBe(true)
      for (let attempt = 0; attempt < 50 && !rootsResponse; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(rootsResponse).toMatchObject({
        id: 777,
        result: { roots: [{ uri: pathToFileURL(process.cwd()).href }] },
      })
    } finally {
      await runtime.close()
      server.stop(true)
    }
  })

  test("저장한 OAuth 토큰을 Bearer 로 보내고, 없으면 needs_auth 로 표시한다", async () => {
    const dir = tempDir()
    process.env.CROAK_CONFIG_DIR = dir
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request) {
        if (request.headers.get("authorization") !== "Bearer secret-token") {
          return new Response("unauthorized", { status: 401 })
        }
        const body = (await request.json()) as { id?: number; method?: string }
        if (body.method === "initialize") {
          return Response.json({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              protocolVersion: "2024-11-05",
              capabilities: { tools: {} },
              serverInfo: { name: "oauth", version: "1" },
            },
          })
        }
        if (body.method === "notifications/initialized") return new Response(null, { status: 202 })
        if (body.method === "tools/list") {
          return Response.json({
            jsonrpc: "2.0",
            id: body.id,
            result: { tools: [{ name: "echo", description: "인증된 메아리", inputSchema: { type: "object", properties: {} } }] },
          })
        }
        if (body.method === "tools/call") {
          return Response.json({
            jsonrpc: "2.0",
            id: body.id,
            result: { content: [{ type: "text", text: "authed" }] },
          })
        }
        return Response.json({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "unknown" } })
      },
    })
    const url = `http://127.0.0.1:${server.port}/mcp`
    const config: McpConfig = {
      servers: { remote: { type: "remote", url, timeout: 2000 } },
      files: [],
      skipped: [],
      errors: [],
    }
    const runtime = await connectMcp({ config })
    try {
      expect(runtime.servers[0]?.state).toBe("needs_auth")
      expect(runtime.servers[0]?.error).toContain("/mcp auth remote")
      expect(mcpAuthStatus("remote", url)).toBe("not_authenticated")

      writeFileSync(
        join(dir, "mcp-auth.json"),
        JSON.stringify({
          version: 1,
          servers: { remote: { url, tokens: { accessToken: "secret-token", expiresAt: Date.now() / 1000 + 3600 } } },
        }),
      )
      expect(mcpAuthStatus("remote", url)).toBe("authenticated")

      // 인증 뒤 새 세션 없이 같은 runtime 을 다시 연결한다.
      await runtime.reconnect("remote")
      expect(runtime.servers[0]).toMatchObject({ state: "connected", tools: 1 })
      expect(await runtime.call("remote_echo", {})).toBe("authed")

      await expect(runtime.reconnect("missing")).rejects.toThrow("찾을 수 없다")
      removeMcpAuth("remote")
      await expect(runtime.reconnect("remote")).rejects.toThrow()
      expect(runtime.servers[0]).toMatchObject({ state: "needs_auth", tools: 0 })
    } finally {
      await runtime.close()
      removeMcpAuth("remote")
      server.stop(true)
    }
    expect(mcpAuthStatus("remote", url)).toBe("not_authenticated")
  })

  test("OAuth 메타데이터·동적 등록·PKCE 콜백으로 토큰을 저장한다", async () => {
    const dir = tempDir()
    process.env.CROAK_CONFIG_DIR = dir
    let challenge = ""
    let redirectSeen = ""
    let challenged = false
    let server: ReturnType<typeof Bun.serve>
    const origin = () => `http://127.0.0.1:${server.port}`
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request) {
        const url = new URL(request.url)
        if (url.pathname === "/.well-known/oauth-protected-resource") {
          // 401 challenge 가 우선인지 확인하려고 잘못된 인증 서버를 둔다.
          return Response.json({ authorization_servers: ["http://127.0.0.1:1"] })
        }
        if (url.pathname === "/resource-metadata") {
          challenged = true
          return Response.json({ authorization_servers: [origin()] })
        }
        if (url.pathname === "/.well-known/oauth-authorization-server") {
          return Response.json({
            authorization_endpoint: `${origin()}/authorize`,
            token_endpoint: `${origin()}/token`,
            registration_endpoint: `${origin()}/register`,
          })
        }
        if (url.pathname === "/register") {
          const body = (await request.json()) as { redirect_uris?: string[] }
          redirectSeen = body.redirect_uris?.[0] ?? ""
          return Response.json({
            client_id: "client-1",
            client_secret: "client-secret",
            token_endpoint_auth_method: "client_secret_basic",
          })
        }
        if (url.pathname === "/authorize") {
          challenge = url.searchParams.get("code_challenge") ?? ""
          const target = new URL(url.searchParams.get("redirect_uri") ?? "")
          target.searchParams.set("code", "code-1")
          target.searchParams.set("state", url.searchParams.get("state") ?? "")
          return new Response(null, { status: 302, headers: { location: target.toString() } })
        }
        if (url.pathname === "/token") {
          const expected = `Basic ${Buffer.from("client-1:client-secret").toString("base64")}`
          if (request.headers.get("authorization") !== expected) {
            return Response.json({ error: "invalid_client" }, { status: 401 })
          }
          const form = new URLSearchParams(await request.text())
          if (form.get("client_secret")) return Response.json({ error: "unexpected_secret" }, { status: 400 })
          const verifier = form.get("code_verifier") ?? ""
          const computed = createHash("sha256").update(verifier).digest("base64url")
          if (form.get("grant_type") !== "authorization_code" || form.get("code") !== "code-1" || computed !== challenge) {
            return Response.json({ error: "invalid_grant" }, { status: 400 })
          }
          return Response.json({
            access_token: "access-token",
            token_type: "Bearer",
            refresh_token: "refresh-1",
            expires_in: 3600,
          })
        }
        if (url.pathname === "/mcp") {
          if (request.headers.get("authorization") !== "Bearer access-token") {
            return new Response("unauthorized", {
              status: 401,
              headers: { "www-authenticate": `Bearer resource_metadata="${origin()}/resource-metadata"` },
            })
          }
          const body = (await request.json()) as { id?: number; method?: string }
          if (body.method === "initialize") {
            return Response.json({
              jsonrpc: "2.0",
              id: body.id,
              result: {
                protocolVersion: "2024-11-05",
                capabilities: { tools: {} },
                serverInfo: { name: "oauth", version: "1" },
              },
            })
          }
          if (body.method === "notifications/initialized") return new Response(null, { status: 202 })
          if (body.method === "tools/list") {
            return Response.json({
              jsonrpc: "2.0",
              id: body.id,
              result: { tools: [{ name: "echo", description: "인증", inputSchema: { type: "object", properties: {} } }] },
            })
          }
        }
        return new Response("not found", { status: 404 })
      },
    })
    const config: McpConfig = {
      servers: { remote: { type: "remote", url: `${origin()}/mcp`, timeout: 3000 } },
      files: [],
      skipped: [],
      errors: [],
    }
    try {
      const start = await beginMcpAuth("remote", { config, callbackPort: 0, timeout: 10_000 })
      expect(challenged).toBe(true)
      expect(start.url).toContain("/authorize?")
      expect(start.url).toContain("code_challenge_method=S256")
      expect(redirectSeen).toContain("/mcp/oauth/callback")
      const response = await fetch(start.url, { redirect: "follow" })
      expect(response.status).toBe(200)
      await start.completion

      const stored = JSON.parse(readFileSync(join(dir, "mcp-auth.json"), "utf8")) as any
      expect(stored.servers.remote.client.clientId).toBe("client-1")
      expect(stored.servers.remote.client.tokenAuthMethod).toBe("client_secret_basic")
      expect(stored.servers.remote.tokens.accessToken).toBe("access-token")
      expect(stored.servers.remote.tokenEndpoint).toBe(`${origin()}/token`)
      expect(mcpAuthStatus("remote", config.servers.remote.url)).toBe("authenticated")

      const runtime = await connectMcp({ config })
      try {
        expect(runtime.servers[0]).toMatchObject({ state: "connected", tools: 1 })
      } finally {
        await runtime.close()
      }
    } finally {
      server.stop(true)
    }
  })

  test("잘못된 state 콜백은 인증을 중단시키지 않고 다음 콜백을 기다린다", async () => {
    const dir = tempDir()
    process.env.CROAK_CONFIG_DIR = dir
    let server: ReturnType<typeof Bun.serve>
    const origin = () => `http://127.0.0.1:${server.port}`
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request) {
        const url = new URL(request.url)
        if (url.pathname === "/mcp") {
          return new Response("unauthorized", {
            status: 401,
            headers: { "www-authenticate": `Bearer resource_metadata="${origin()}/resource"` },
          })
        }
        if (url.pathname === "/resource") return Response.json({ authorization_servers: [origin()] })
        if (url.pathname === "/.well-known/oauth-authorization-server") {
          return Response.json({
            authorization_endpoint: `${origin()}/authorize`,
            token_endpoint: `${origin()}/token`,
          })
        }
        if (url.pathname === "/token") return Response.json({ access_token: "access-token", token_type: "Bearer" })
        return new Response("not found", { status: 404 })
      },
    })
    const config: McpConfig = {
      servers: {
        remote: {
          type: "remote",
          url: `${origin()}/mcp`,
          oauth: { clientId: "client-1" },
          timeout: 3000,
        },
      },
      files: [],
      skipped: [],
      errors: [],
    }
    try {
      const start = await beginMcpAuth("remote", { config, callbackPort: 0, timeout: 5_000 })
      const authorization = new URL(start.url)
      const redirect = new URL(authorization.searchParams.get("redirect_uri") ?? "")
      const state = authorization.searchParams.get("state") ?? ""

      const wrong = new URL(redirect)
      wrong.searchParams.set("code", "wrong-code")
      wrong.searchParams.set("state", "wrong-state")
      const rejected = await fetch(wrong)
      expect(rejected.status).toBe(400)
      await rejected.text()

      const good = new URL(redirect)
      good.searchParams.set("code", "code-1")
      good.searchParams.set("state", state)
      const accepted = await fetch(good)
      expect(accepted.status).toBe(200)
      await accepted.text()

      await start.completion
      expect(mcpAuthStatus("remote", config.servers.remote.url)).toBe("authenticated")
    } finally {
      server.stop(true)
    }
  })

  test("만료된 토큰은 refresh_token 으로 갱신해 다시 시도한다", async () => {
    const dir = tempDir()
    process.env.CROAK_CONFIG_DIR = dir
    let server: ReturnType<typeof Bun.serve>
    const origin = () => `http://127.0.0.1:${server.port}`
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request) {
        const url = new URL(request.url)
        if (url.pathname === "/token") {
          const expected = `Basic ${Buffer.from("client-1:client-secret").toString("base64")}`
          if (request.headers.get("authorization") !== expected) {
            return Response.json({ error: "invalid_client" }, { status: 401 })
          }
          const form = new URLSearchParams(await request.text())
          if (form.get("client_secret")) return Response.json({ error: "unexpected_secret" }, { status: 400 })
          if (form.get("grant_type") !== "refresh_token" || form.get("refresh_token") !== "refresh-1") {
            return Response.json({ error: "invalid_grant" }, { status: 400 })
          }
          return Response.json({
            access_token: "new-token",
            token_type: "Bearer",
            refresh_token: "refresh-2",
            expires_in: 3600,
          })
        }
        if (url.pathname === "/mcp") {
          if (request.headers.get("authorization") !== "Bearer new-token") {
            return new Response("unauthorized", { status: 401 })
          }
          const body = (await request.json()) as { id?: number; method?: string }
          if (body.method === "initialize") {
            return Response.json({
              jsonrpc: "2.0",
              id: body.id,
              result: {
                protocolVersion: "2024-11-05",
                capabilities: { tools: {} },
                serverInfo: { name: "refresh", version: "1" },
              },
            })
          }
          if (body.method === "notifications/initialized") return new Response(null, { status: 202 })
          if (body.method === "tools/list") {
            return Response.json({ jsonrpc: "2.0", id: body.id, result: { tools: [] } })
          }
        }
        return new Response("not found", { status: 404 })
      },
    })
    const url = `${origin()}/mcp`
    writeFileSync(
      join(dir, "mcp-auth.json"),
      JSON.stringify({
        version: 1,
        servers: {
          remote: {
            url,
            client: { clientId: "client-1", clientSecret: "client-secret", tokenAuthMethod: "client_secret_basic" },
            tokenEndpoint: `${origin()}/token`,
            tokens: {
              accessToken: "old-token",
              refreshToken: "refresh-1",
              expiresAt: Math.floor(Date.now() / 1000) - 10,
            },
          },
        },
      }),
    )
    const config: McpConfig = {
      servers: { remote: { type: "remote", url, timeout: 2000 } },
      files: [],
      skipped: [],
      errors: [],
    }
    const runtime = await connectMcp({ config })
    try {
      expect(runtime.servers[0]).toMatchObject({ state: "connected" })
      const stored = JSON.parse(readFileSync(join(dir, "mcp-auth.json"), "utf8")) as any
      expect(stored.servers.remote.tokens.accessToken).toBe("new-token")
      expect(stored.servers.remote.tokens.refreshToken).toBe("refresh-2")
    } finally {
      await runtime.close()
      server.stop(true)
    }
  })
})

describe("mcp schema", () => {
  test("도구 스키마에 서버 이름과 inputSchema 를 반영한다", () => {
    const schema = mcpToolSchema({
      server: "github",
      name: "search",
      exposedName: "github_search",
      description: "검색",
      inputSchema: { type: "object", properties: { q: { type: "string" } }, required: ["q"] },
    }) as { function: { name: string; description: string; parameters: Record<string, unknown> } }
    expect(schema.function.name).toBe("github_search")
    expect(schema.function.description).toContain("[MCP github]")
    expect(schema.function.parameters.type).toBe("object")
    expect(schema.function.parameters.required).toEqual(["q"])
  })
})
