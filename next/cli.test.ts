import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Database } from "bun:sqlite"
import { createHistoryStore, createStore } from "./store"
import { registerProject } from "./project"
import { UNRUN_RESULT, type Message } from "./chat"
import { canonicalJson } from "./gate"
import { VERSION } from "./version"

const ENTRY = join(import.meta.dir, "cli.ts")
const README_MARKER = "CROAK_TEST_README_MARKER_7f3a"
const OTHER_MARKER = "CROAK_TEST_OTHER_MARKER_91bc"
const KOREAN_REPLY = "요약: 테스트용 README 파일입니다."
const SECRET_FILENAME = "." + "env"
const PATCHED_FILE = "PATCHED.md"
const PATCH_TEXT = `*** Begin Patch
*** Add File: ${PATCHED_FILE}
+patched by tool
*** End Patch`
const ESCAPE_PATCH_TEXT = `*** Begin Patch
*** Add File: ../ESCAPED.md
+x
*** End Patch`
const SHARE_SESSION_ID = "ses_share_cli"
const SHARE_SESSION_DIR = "/tmp/croak-share"
const SHARE_DATA = [
  {
    type: "session",
    data: {
      id: SHARE_SESSION_ID,
      title: "공유 세션",
      directory: SHARE_SESSION_DIR,
      slug: "share-cli",
      projectID: "prj_share",
      version: "1",
      time: { created: 1, updated: 2 },
    },
  },
  {
    type: "message",
    data: { id: "msg_share_1", sessionID: SHARE_SESSION_ID, role: "user", time: { created: 1 }, agent: "a", model: { providerID: "p", modelID: "m" } },
  },
  { type: "part", data: { id: "prt_share_1", sessionID: SHARE_SESSION_ID, messageID: "msg_share_1", type: "text", text: "공유 질문" } },
  {
    type: "message",
    data: {
      id: "msg_share_2",
      sessionID: SHARE_SESSION_ID,
      role: "assistant",
      time: { created: 2 },
      parentID: "msg_share_1",
      modelID: "m",
      providerID: "p",
      mode: "primary",
      agent: "a",
      path: { cwd: SHARE_SESSION_DIR, root: SHARE_SESSION_DIR },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    },
  },
  { type: "part", data: { id: "prt_share_2", sessionID: SHARE_SESSION_ID, messageID: "msg_share_2", type: "text", text: "공유 답" } },
]

const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex")

let root = ""
let binPath = ""
let server: ReturnType<typeof Bun.serve> | null = null
let baseUrl = ""
let privateKeyPem = ""
let publicKeyRaw = ""

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex")
}

function b64url(value: Buffer): string {
  return value.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

function signPermit(payload: Record<string, unknown>): string {
  const segment = b64url(Buffer.from(JSON.stringify(payload), "utf8"))
  const signature = sign(null, Buffer.from(segment, "ascii"), privateKeyPem)
  return `${segment}.${b64url(signature)}`
}

function sse(events: unknown[]): Response {
  const body = events.map((event) => `data: ${JSON.stringify(event)}\r\n\r\n`).join("") + "data: [DONE]\r\n\r\n"
  return new Response(body, { headers: { "content-type": "text/event-stream" } })
}

function toolCallEvents(id: string, name: string, argsObject: Record<string, unknown>): unknown[] {
  const args = JSON.stringify(argsObject)
  const split = Math.floor(args.length / 2)
  return [
    { choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: "" } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(0, split) } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(split) } }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]
}

function textEvents(text: string): unknown[] {
  return [
    { choices: [{ index: 0, delta: { role: "assistant", content: text } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
  ]
}

type Mode =
  | "toolSequence"
  | "slowRead"
  | "success"
  | "repairRead"
  | "permit503"
  | "wrongArgs"
  | "write"
  | "writeEnv"
  | "writePermit503"
  | "edit"
  | "glob"
  | "grep"
  | "shell"
  | "shellDenied"
  | "shellApprove"
  | "applyPatch"
  | "applyPatchEscape"
  | "modelAlt"

let lastPermit = { tool: "", argsHash: "", calls: 0 }
let githubPosting = {
  exchangeAuth: "",
  exchangeBody: null as Record<string, unknown> | null,
  comments: [] as string[],
  prs: [] as Array<Record<string, unknown>>,
}

function startServer(mode: Mode): void {
  lastPermit = { tool: "", argsHash: "", calls: 0 }
  githubPosting = { exchangeAuth: "", exchangeBody: null, comments: [], prs: [] }
  const state = { toolCallId: "", toolArgsHash: "", sawTool: false, permitCalls: 0 }
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url)
      if (url.pathname === "/v1/croak/models") {
        if (req.method !== "GET" || req.headers.get("authorization") !== "Bearer test-token") {
          return new Response("unauthorized", { status: 401 })
        }
        return Response.json({
          models: [
            {
              id: "croak",
              display: "사내 모델",
              levels: ["none", "low", "high"],
              default: "none",
              limits: { context: 200_000, output: 8_192 },
            },
            { id: "croak-small", display: "작은 모델", levels: ["none", "low"], default: "low" },
          ],
        })
      }
      if (url.pathname === "/auth/token" && req.method === "POST") {
        const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
        if (body.grant_type !== "authorization_code" || body.code !== "test-code") {
          return Response.json({ error: "invalid_grant", message: "bad code" }, { status: 400 })
        }
        return Response.json({
          access_token: "login-token",
          refresh_token: "refresh-token",
          access_expires_at: new Date(Date.now() + 3_600_000).toISOString(),
          session_expires_at: new Date(Date.now() + 7_200_000).toISOString(),
          user: { username: "logintester" },
        })
      }
      if (url.pathname === "/auth/logout" && req.method === "POST") {
        return Response.json({ ok: true })
      }
      if (url.pathname === "/v1/chat/completions") {
        const body = (await req.json()) as { model?: string; messages: Array<Record<string, unknown>> }
        if (mode === "modelAlt" && body.model !== "croak-small") {
          return new Response("bad model", { status: 400 })
        }
        const messages = body.messages
        if (mode === "toolSequence") {
          const results = messages.filter((m) => m.role === "tool")
          const filePath = "README.md"
          const sequence: [string, Record<string, unknown>][] = [
            ["read", { filePath: "README.md.missing" }],
            ["read", { filePath }],
            ["edit", { filePath, oldString: "# Event summary", newString: "# Verified summary", replaceAll: false }],
            ["shell", { command: "python3", args: ["-m", "unittest", "-q"] }],
          ]
          const next = sequence[results.length]
          if (next) return sse(toolCallEvents(`call_fixture_${results.length}`, ...next))
          const outputs = results.map((m) => String(m.content))
          const ok = results.every((m, i) => m.tool_call_id === `call_fixture_${i}`)
            && !outputs[0]?.includes("# Event summary") && outputs[1]?.includes("# Event summary")
            && outputs[2]?.includes("+# Verified summary")
            && outputs[3]?.includes("exit=0") && outputs[3].includes("Ran 2 tests")
          return sse(textEvents(ok ? "fixture-ready" : JSON.stringify(outputs)))
        }
        const hasTool = messages.some((m) => m.role === "tool")
        const scenario =
          mode === "write" || mode === "writePermit503"
            ? "write"
            : mode === "writeEnv"
              ? "writeEnv"
              : mode === "edit"
                ? "edit"
                : mode === "glob"
                  ? "glob"
                  : mode === "grep"
                    ? "grep"
                    : mode === "shell"
                      ? "shell"
                      : mode === "shellDenied"
                        ? "shellDenied"
                        : mode === "shellApprove"
                          ? "shellApprove"
                        : mode === "applyPatch"
                          ? "applyPatch"
                          : mode === "applyPatchEscape"
                            ? "applyPatchEscape"
                            : "read"
        if (!hasTool) {
          const id = `call_${randomUUID()}`
          state.toolCallId = id
          if (scenario === "write") return sse(toolCallEvents(id, "write", { filePath: "OUT.md", content: "written by tool\n" }))
          if (scenario === "writeEnv") return sse(toolCallEvents(id, "write", { filePath: SECRET_FILENAME, content: "SECRET=1\n" }))
          if (scenario === "edit") {
            return sse(toolCallEvents(id, "edit", { filePath: "EDIT.md", oldString: "beta", newString: "BETA", replaceAll: false }))
          }
          if (scenario === "glob") return sse(toolCallEvents(id, "glob", { pattern: "**/*.md" }))
          if (scenario === "grep") {
            return sse(toolCallEvents(id, "grep", { pattern: "CROAK_TEST", include: "README*.md" }))
          }
          if (scenario === "shell") {
            return sse(toolCallEvents(id, "shell", { command: "bun", args: ["--version"] }))
          }
          if (scenario === "shellDenied") {
            return sse(toolCallEvents(id, "shell", { command: "rm", args: ["-rf", "/"] }))
          }
          if (scenario === "shellApprove") {
            return sse(toolCallEvents(id, "shell", { command: "printf", args: ["approved"] }))
          }
          if (scenario === "applyPatch") {
            return sse(toolCallEvents(id, "apply_patch", { patchText: PATCH_TEXT }))
          }
          if (scenario === "applyPatchEscape") {
            return sse(toolCallEvents(id, "apply_patch", { patchText: ESCAPE_PATCH_TEXT }))
          }
          if (mode === "slowRead") await Bun.sleep(350)
          return sse(toolCallEvents(id, "read", { filePath: "README.md" }))
        }
        const tool = messages.find((m) => m.role === "tool") as Record<string, unknown>
        const assistant = messages.find((m) => m.role === "assistant" && Array.isArray(m.tool_calls)) as Record<string, unknown>
        const calls = assistant.tool_calls as Array<Record<string, unknown>>
        const callId = calls[0]?.id
        if (tool.tool_call_id !== callId || callId !== state.toolCallId) {
          return new Response("bad tool id", { status: 400 })
        }
        const content = typeof tool.content === "string" ? tool.content : ""
        if (mode === "repairRead") {
          return content === UNRUN_RESULT
            ? sse(textEvents(KOREAN_REPLY))
            : Response.json({ error: { message: "unpermitted_tool 도구의 결과가 있다: read" } }, { status: 403 })
        }
        if ("unrunReason" in tool) return new Response("local diagnostic on wire", { status: 400 })
        if (content === UNRUN_RESULT) return sse(textEvents(KOREAN_REPLY))
        let ok: boolean
        if (scenario === "glob") {
          ok = content.includes("README.md") && content.includes("OTHER.md")
        } else if (scenario === "grep") {
          ok = content.includes("README.md") && !content.includes("OTHER.md") && content.includes("CROAK_TEST")
        } else if (scenario === "shell") {
          ok = content.startsWith("exit=0") && /\d+\.\d+\.\d+/.test(content)
        } else if (scenario === "shellDenied") {
          return new Response("denied shell is missing its unrun marker", { status: 400 })
        } else if (scenario === "shellApprove") {
          ok = content.startsWith("exit=0") && content.includes("approved")
        } else if (scenario === "applyPatch") {
          ok =
            content.includes("패치를 적용했다") &&
            content.includes("추가 1") &&
            content.includes("+++ b/" + PATCHED_FILE) &&
            content.includes("+patched by tool")
        } else if (scenario === "applyPatchEscape") {
          ok = content.includes("밖은 허용되지 않는다")
        } else if (scenario === "write") {
          ok = content.includes("파일을 썼다") && content.includes("+++ b/OUT.md") && content.includes("+written by tool")
        } else if (scenario === "edit") {
          ok =
            content.includes("곳을 바꿨다") &&
            content.includes("--- a/EDIT.md") &&
            content.includes("-alpha beta alpha") &&
            content.includes("+alpha BETA alpha")
        } else {
          const expected = scenario === "writeEnv" ? "오류" : README_MARKER
          ok = content.includes(expected)
        }
        if (!ok && !content.startsWith("오류:")) return new Response("bad tool content", { status: 400 })
        state.sawTool = true
        return sse(textEvents(KOREAN_REPLY))
      }
      if (url.pathname === "/v1/execution-permits") {
        state.permitCalls += 1
        lastPermit.calls += 1
        const body = (await req.json()) as Record<string, unknown>
        if (mode === "permit503" || mode === "writePermit503") return new Response("unavailable", { status: 503 })
        const sid = String(body.sid)
        const rid = String(body.rid)
        const pid = String(body.pid)
        const tool = String(body.tool)
        const argsHash = String(body.args)
        state.toolArgsHash = argsHash
        lastPermit.tool = tool
        lastPermit.argsHash = argsHash
        const now = Date.now()
        const signedArgs = mode === "wrongArgs" ? sha256Hex(canonicalJson({ filePath: "OTHER.md" })) : argsHash
        const token = signPermit({
          aud: "croakcode",
          sid,
          pid,
          rid,
          tool,
          args: signedArgs,
          nonce: `nonce_${randomUUID()}`,
          iat: now,
          exp: now + 30_000,
          rev: 0,
        })
        return Response.json({ token })
      }
      if (url.pathname === "/api/share/test/data" || url.pathname === "/share/test") {
        return Response.json(SHARE_DATA)
      }
      if (url.pathname === "/exchange_github_app_token_with_pat" && req.method === "POST") {
        githubPosting.exchangeAuth = req.headers.get("authorization") ?? ""
        githubPosting.exchangeBody = (await req.json().catch(() => ({}))) as Record<string, unknown>
        return Response.json({ token: "app-token" })
      }
      if (url.pathname === "/repos/acme/widgets/issues/7/comments" && req.method === "POST") {
        const body = (await req.json()) as { body?: string }
        githubPosting.comments.push(String(body.body ?? ""))
        return Response.json({ id: 99, html_url: "https://github.com/acme/widgets/issues/7#issuecomment-99" })
      }
      if (url.pathname === "/repos/acme/widgets/pulls" && req.method === "GET") {
        return Response.json([])
      }
      if (url.pathname === "/repos/acme/widgets/pulls" && req.method === "POST") {
        const body = (await req.json()) as Record<string, unknown>
        githubPosting.prs.push(body)
        return Response.json({ number: 43 })
      }
      return new Response("not found", { status: 404 })
    },
  })
  baseUrl = `http://127.0.0.1:${server.port}`
}

function stopServer(): void {
  if (server) {
    server.stop(true)
    server = null
  }
}

function makeWorkspace(): string {
  const dir = mkdtempSync(join(root, "ws-"))
  writeFileSync(join(dir, "README.md"), `# 테스트\n\n${README_MARKER}\n`)
  writeFileSync(join(dir, "OTHER.md"), `# 다른 파일\n\n${OTHER_MARKER}\n`)
  return dir
}

function initGitRepo(workspace: string): void {
  const run = (args: string[]) => {
    const proc = Bun.spawnSync(["git", ...args], { cwd: workspace, stdout: "pipe", stderr: "pipe", env: process.env })
    if ((proc.exitCode ?? 1) !== 0) throw new Error(new TextDecoder().decode(proc.stderr))
  }
  run(["init"])
  run(["-c", "user.email=test@example.com", "-c", "user.name=test", "commit", "--allow-empty", "-m", "init"])
}

function makeEnv(workspace: string, deny: string[] = [], withSession = true): Record<string, string> {
  const configDir = join(workspace, ".config")
  const dataHome = join(workspace, ".data")
  const policyFile = join(workspace, "tool-policy.json")
  mkdirSync(configDir, { recursive: true })
  mkdirSync(dataHome, { recursive: true })
  writeFileSync(policyFile, JSON.stringify({ deny }))
  const session = {
    access_token: "test-token",
    auth_url: baseUrl,
    user: { username: "tester" },
    access_expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    session_expires_at: new Date(Date.now() + 7_200_000).toISOString(),
    execution_permits: { required: true, public_key: publicKeyRaw, url: `${baseUrl}/v1/execution-permits` },
  }
  if (withSession) writeFileSync(join(configDir, "session.json"), JSON.stringify(session))
  return {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: workspace,
    TMPDIR: workspace,
    CROAK_AUTH_URL: baseUrl,
    LITELLM_BASE_URL: baseUrl,
    CROAK_CONFIG_DIR: configDir,
    CROAK_TOOL_POLICY_FILE: policyFile,
    XDG_DATA_HOME: dataHome,
    XDG_CONFIG_HOME: join(workspace, ".xdg-config"),
    XDG_CACHE_HOME: join(workspace, ".xdg-cache"),
  }
}

async function runCli(
  workspace: string,
  args: string[],
  options: { input?: string; deny?: string[]; env?: Record<string, string>; session?: boolean } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn([binPath, ...args], {
    cwd: workspace,
    env: { ...makeEnv(workspace, options.deny, options.session !== false), ...options.env },
    stdin: options.input === undefined ? "ignore" : "pipe",
    stdout: "pipe",
    stderr: "pipe",
  })
  if (options.input !== undefined) {
    proc.stdin?.write(options.input)
    proc.stdin?.end()
  }
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { code, stdout, stderr }
}

function openSessions(workspace: string): Database {
  return new Database(join(workspace, ".data", "croakcode-next", "sessions.db"))
}

type SessionRow = { id: string; status: string; cwd: string }

function sessionRows(workspace: string): SessionRow[] {
  const db = openSessions(workspace)
  try {
    return db.query("SELECT id, status, cwd FROM sessions ORDER BY created_at").all() as SessionRow[]
  } finally {
    db.close()
  }
}

async function waitForRows(workspace: string, predicate: (rows: SessionRow[]) => boolean): Promise<SessionRow[]> {
  const deadline = Date.now() + 5_000
  while (Date.now() < deadline) {
    const rows = sessionRows(workspace)
    if (predicate(rows)) return rows
    await Bun.sleep(25)
  }
  throw new Error(`세션 상태를 기다리다 시간이 초과됐다: ${JSON.stringify(sessionRows(workspace))}`)
}

function seedProject(workspace: string, directory: string): { id: string; worktree: string } {
  const prevData = process.env.XDG_DATA_HOME
  process.env.XDG_DATA_HOME = join(workspace, ".data")
  try {
    return registerProject(directory)
  } finally {
    if (prevData === undefined) delete process.env.XDG_DATA_HOME
    else process.env.XDG_DATA_HOME = prevData
  }
}

/** 이력 DB 에 run 세션 하나를 심는다. */
function seedRun(workspace: string): string {
  const prevData = process.env.XDG_DATA_HOME
  process.env.XDG_DATA_HOME = join(workspace, ".data")
  try {
    const store = createStore(workspace)
    store.persist({ role: "user", content: "run 질문" } as Message)
    store.persist({ role: "assistant", content: "run 답" } as Message)
    store.setStatus("completed")
    store.close()
    return store.sessionId
  } finally {
    if (prevData === undefined) delete process.env.XDG_DATA_HOME
    else process.env.XDG_DATA_HOME = prevData
  }
}

/** 기존 croakcode 형식(croakcode.db)의 세션 하나를 심는다. */
function seedLegacySession(workspace: string): string {
  const dir = join(workspace, ".data", "croakcode")
  mkdirSync(dir, { recursive: true })
  const db = new Database(join(dir, "croakcode.db"), { create: true })
  try {
    db.exec(`
      CREATE TABLE session (
        id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, title TEXT,
        time_created INTEGER, time_updated INTEGER
      );
      CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);
      CREATE TABLE part (
        id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT
      );
    `)
    const now = Date.now()
    db.query("INSERT INTO session (id, directory, title, time_created, time_updated) VALUES (?, ?, ?, ?, ?)").run(
      "ses_legacy_cli",
      workspace,
      "기존",
      now,
      now,
    )
    db.query("INSERT INTO message (id, session_id, time_created, data) VALUES (?, ?, ?, ?)").run(
      "msg_legacy_cli",
      "ses_legacy_cli",
      now,
      JSON.stringify({ role: "user" }),
    )
    db.query("INSERT INTO part (id, message_id, session_id, time_created, data) VALUES (?, ?, ?, ?, ?)").run(
      "prt_legacy_cli",
      "msg_legacy_cli",
      "ses_legacy_cli",
      now,
      JSON.stringify({ type: "text", text: "기존 대화" }),
    )
    return "ses_legacy_cli"
  } finally {
    db.close()
  }
}

/** 이력 DB 에 대화형 세션 하나를 심는다(자식 CLI 와 같은 XDG_DATA_HOME 사용). */
function seedHistory(workspace: string, pending: string[] = []): string {
  const prevData = process.env.XDG_DATA_HOME
  process.env.XDG_DATA_HOME = join(workspace, ".data")
  try {
    const store = createHistoryStore(workspace, undefined, undefined, { title: "시드 세션" })
    store.persist({ role: "user", content: "안녕" } as Message)
    store.persist({ role: "assistant", content: "반가워" } as Message)
    for (const tool of pending) store.beginToolAttempt(tool)
    store.setStatus("closed")
    store.close()
    return store.id
  } finally {
    if (prevData === undefined) delete process.env.XDG_DATA_HOME
    else process.env.XDG_DATA_HOME = prevData
  }
}

/** 같은 테스트 DB에 다른 cwd를 가진 세션을 심는다. */
function seedHistoryAt(workspace: string, cwd: string, title: string): string {
  const prevData = process.env.XDG_DATA_HOME
  process.env.XDG_DATA_HOME = join(workspace, ".data")
  try {
    const store = createHistoryStore(cwd, undefined, undefined, { title })
    store.persist({ role: "user", content: `${title} 질문` } as Message)
    store.persist({ role: "assistant", content: `${title} 답` } as Message)
    store.setStatus("closed")
    store.close()
    return store.id
  } finally {
    if (prevData === undefined) delete process.env.XDG_DATA_HOME
    else process.env.XDG_DATA_HOME = prevData
  }
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "croak-next-test-"))
  binPath = join(root, "croakcode-next")
  const build = Bun.spawn(["bun", "build", "--compile", ENTRY, "--outfile", binPath], {
    cwd: import.meta.dir,
    stdout: "pipe",
    stderr: "pipe",
  })
  const code = await build.exited
  if (code !== 0) {
    const err = await new Response(build.stderr).text()
    throw new Error(`compile failed: ${err}`)
  }
  chmodSync(binPath, 0o755)

  const pair = generateKeyPairSync("ed25519")
  privateKeyPem = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString()
  const raw = pair.publicKey.export({ type: "spki", format: "der" })
  publicKeyRaw = Buffer.from(raw).subarray(ED25519_SPKI_PREFIX.length).toString("base64")
})

afterAll(() => {
  stopServer()
  if (root && existsSync(root)) rmSync(root, { recursive: true, force: true })
})

describe("croakcode-next cli", () => {
  test("help works without login", async () => {
    const workspace = makeWorkspace()
    const result = await runCli(workspace, ["--help"])
    expect(result.code).toBe(0)
    expect(result.stdout).toContain("사용법")
  })

  test("인자 없이 비TTY에서 실행하면 사용법을 보여 준다", async () => {
    const workspace = makeWorkspace()
    const result = await runCli(workspace, [])
    expect(result.code).toBe(0)
    expect(result.stdout).toContain("사용법")
  })

  test("upgrade --help 는 인증 없이 사용법을 보여 준다", async () => {
    const workspace = makeWorkspace()
    const result = await runCli(workspace, ["upgrade", "--help"])
    expect(result.code).toBe(0)
    expect(result.stdout).toContain("upgrade [--check] [--json]")
  })

  test("uninstall --dry-run 은 제거 대상을 보여 주고 파일을 남긴다", async () => {
    const workspace = makeWorkspace()
    const data = join(workspace, ".data", "croakcode-next")
    mkdirSync(data, { recursive: true })
    const marker = join(data, "sessions.db")
    writeFileSync(marker, "keep")
    const result = await runCli(workspace, ["uninstall", "--dry-run"])
    expect(result.code).toBe(0)
    expect(result.stdout).toContain("제거 대상")
    expect(result.stdout).toContain("데이터")
    expect(result.stdout).toContain("(dry-run)")
    expect(existsSync(marker)).toBe(true)
  })

  test("acp 는 initialize 요청에 응답하고 stdin EOF로 종료한다", async () => {
    const workspace = makeWorkspace()
    const request = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1 } })
    const result = await runCli(workspace, ["acp"], { input: request + "\n" })
    expect(result.code).toBe(0)
    const response = JSON.parse(result.stdout.trim()) as { id: number; result?: { protocolVersion?: number } }
    expect(response.id).toBe(1)
    expect(response.result?.protocolVersion).toBe(1)
  })

  test("--version 은 인증 없이 버전을 출력한다", async () => {
    const workspace = makeWorkspace()
    const result = await runCli(workspace, ["--version"])
    expect(result.code).toBe(0)
    expect(result.stdout.trim()).toBe(VERSION)
  })

  test("debug paths/info 는 인증 없이 경로와 환경을 출력한다", async () => {
    const workspace = makeWorkspace()
    const paths = await runCli(workspace, ["debug", "paths"])
    expect(paths.code).toBe(0)
    expect(paths.stdout).toContain(join(workspace, ".data", "croakcode-next"))
    expect(paths.stdout).toContain(join(workspace, ".data", "croakcode-next", "sessions.db"))
    expect(paths.stdout).toContain(join(workspace, ".config", "session.json"))
    expect(paths.stdout).toContain("legacy")

    const info = await runCli(workspace, ["debug", "info"])
    expect(info.code).toBe(0)
    expect(info.stdout).toContain(`croakcode-next version: ${VERSION}`)
    expect(info.stdout).toContain("os: ")
    expect(info.stdout).toContain("terminal: ")
    expect(info.stdout).toContain(`gate: ${baseUrl}`)
    expect(info.stdout).toContain("auth: logged in")
  })

  test("debug config/startup 는 설정과 시작 시간을 출력한다", async () => {
    const workspace = makeWorkspace()
    const config = await runCli(workspace, ["debug", "config"])
    expect(config.code).toBe(0)
    const parsed = JSON.parse(config.stdout) as { settings: { inbound: string }; tui: { themes: string[] } }
    expect(parsed.settings.inbound).toBe("hold")
    expect(Array.isArray(parsed.tui.themes)).toBe(true)

    const startup = await runCli(workspace, ["debug", "startup"])
    expect(startup.code).toBe(0)
    expect(Number(startup.stdout.trim())).toBeGreaterThan(0)
  })

  test("debug agent/skill 는 정의와 스킬을 JSON으로 출력한다", async () => {
    const workspace = makeWorkspace()
    const agent = await runCli(workspace, ["debug", "agent", "planner"])
    expect(agent.code).toBe(0)
    expect(JSON.parse(agent.stdout)).toMatchObject({ name: "planner", mode: "all" })

    const missing = await runCli(workspace, ["debug", "agent", "nope"])
    expect(missing.code).not.toBe(0)
    expect(missing.stderr).toContain("agent_not_found")

    const skillDir = join(workspace, ".croakcode", "skills", "demo")
    mkdirSync(skillDir, { recursive: true })
    writeFileSync(join(skillDir, "SKILL.md"), "---\nname: demo\ndescription: Demo skill\n---\nDo it.\n")
    const skill = await runCli(workspace, ["debug", "skill"])
    expect(skill.code).toBe(0)
    expect(JSON.parse(skill.stdout)).toContainEqual(
      expect.objectContaining({ name: "demo", description: "Demo skill" }),
    )
  })

  test("session list 는 표와 JSON 형식을 지원한다", async () => {
    const workspace = makeWorkspace()
    const id = seedHistory(workspace)

    const table = await runCli(workspace, ["session", "list"])
    expect(table.code).toBe(0)
    expect(table.stdout).toContain(id)
    expect(table.stdout).toContain("TITLE")
    expect(table.stdout).toContain("시드 세션")
    expect(table.stdout).toContain("STATUS")

    const json = await runCli(workspace, ["session", "list", "--format", "json", "--max-count", "1"])
    expect(json.code).toBe(0)
    const rows = JSON.parse(json.stdout) as Array<{ id: string; title: string | null; messages: number; agent: string | null }>
    expect(rows).toHaveLength(1)
    expect(rows[0]?.id).toBe(id)
    expect(rows[0]?.title).toBe("시드 세션")
    expect(rows[0]?.messages).toBe(2)
  })

  test("session timeline 은 표와 JSON 으로 메시지를 조회한다", async () => {
    const workspace = makeWorkspace()
    const id = seedHistory(workspace)

    const table = await runCli(workspace, ["session", "timeline", id])
    expect(table.code).toBe(0)
    expect(table.stdout).toContain(`세션: ${id}`)
    expect(table.stdout).toContain("타임라인: 2개 메시지")
    expect(table.stdout).toContain("1\tuser\t안녕")
    expect(table.stdout).toContain("2\tassistant\t반가워")

    const json = await runCli(workspace, ["session", "timeline", "--last", "--format", "json", "--limit", "1"])
    expect(json.code).toBe(0)
    const parsed = JSON.parse(json.stdout) as {
      id: string
      total: number
      shown: number
      entries: Array<{ seq: number; role: string; content: string }>
    }
    expect(parsed.id).toBe(id)
    expect(parsed.total).toBe(2)
    expect(parsed.shown).toBe(1)
    expect(parsed.entries).toEqual([{ seq: 2, role: "assistant", content: "반가워", toolCalls: [] }])

    const legacy = seedLegacySession(workspace)
    const old = await runCli(workspace, ["session", "timeline", legacy])
    expect(old.code).toBe(0)
    expect(old.stdout).toContain("출처: legacy")
    expect(old.stdout).toContain("기존 대화")

    const missing = await runCli(workspace, ["session", "timeline", "ses_missing"])
    expect(missing.code).not.toBe(0)
    expect(missing.stderr).toContain("history_not_found")
  })

  test("session timeline --tree 는 포크 계보를 표시한다", async () => {
    const workspace = makeWorkspace()
    const parent = seedHistory(workspace)
    const child = seedHistory(workspace)
    const db = openSessions(workspace)
    try {
      db.query("UPDATE sessions SET parent_id = ? WHERE id = ?").run(parent, child)
    } finally {
      db.close()
    }

    const tree = await runCli(workspace, ["session", "timeline", child, "--tree"])
    expect(tree.code).toBe(0)
    expect(tree.stdout).toContain("계보:")
    expect(tree.stdout).toContain(`- ${parent}`)
    expect(tree.stdout).toContain(`* ${child}`)

    const json = await runCli(workspace, ["session", "timeline", child, "--tree", "--format", "json"])
    expect(json.code).toBe(0)
    const parsed = JSON.parse(json.stdout) as { tree: string }
    expect(parsed.tree).toContain(`* ${child}`)
  })

  test("새 session 도 이력 DB에 저장되고 종료 상태가 된다", async () => {
    const workspace = makeWorkspace()
    const result = await runCli(workspace, ["session", "--no-tui", "--name", "fresh"], { input: "/quit\n" })
    expect(result.code).toBe(0)

    const listed = await runCli(workspace, ["session", "list", "--format", "json"])
    expect(listed.code).toBe(0)
    const rows = JSON.parse(listed.stdout) as Array<{ id: string; status: string; messages: number; directory: string; agent: string | null }>
    expect(rows).toHaveLength(1)
    expect(rows[0]?.status).toBe("closed")
    expect(rows[0]?.messages).toBe(0)
    expect(rows[0]?.directory).toBe(workspace)
    expect(rows[0]?.agent).toBe("orchestrator")
  })

  test("session --model 은 선택한 별칭으로 요청한다", async () => {
    startServer("modelAlt")
    const workspace = makeWorkspace()
    const result = await runCli(workspace, ["session", "--no-tui", "--model", "croak-small"], {
      input: "요약해줘\n/quit\n",
    })
    expect(result.code).toBe(0)
    expect(result.stdout).toContain(KOREAN_REPLY)
  })

  test("models 는 게이트 목록을 표와 JSON 으로 보여준다", async () => {
    startServer("success")
    const workspace = makeWorkspace()

    const table = await runCli(workspace, ["models"])
    expect(table.code).toBe(0)
    expect(table.stdout).toContain("ALIAS\tDISPLAY\tLEVELS\tDEFAULT\tCONTEXT\tOUTPUT")
    expect(table.stdout).toContain("croak\t사내 모델\tnone|low|high\tnone\t200000\t8192")
    expect(table.stdout).toContain("croak-small\t작은 모델\tnone|low\tlow\t-\t-")

    const json = await runCli(workspace, ["models", "--format", "json"])
    expect(json.code).toBe(0)
    const parsed = JSON.parse(json.stdout) as {
      source: string
      models: Array<{ id: string; display: string; levels: string[]; defaultLevel: string | null }>
    }
    expect(parsed.source).toBe("gate")
    expect(parsed.models[0]).toEqual({
      id: "croak",
      display: "사내 모델",
      levels: ["none", "low", "high"],
      defaultLevel: "none",
      limits: { context: 200_000, output: 8_192 },
      cost: null,
    })
  })

  test("providers list 는 자격 증명과 환경을 표와 JSON 으로 보여준다", async () => {
    const workspace = makeWorkspace()
    const table = await runCli(workspace, ["providers", "list"])
    expect(table.code).toBe(0)
    expect(table.stdout).toContain("PROVIDER\tTYPE\tACCOUNT\tEXPIRES")
    expect(table.stdout).toContain("litellm-head\tgate\ttester\t")
    expect(table.stdout).toContain("CROAK_AUTH_URL\t" + baseUrl)

    const json = await runCli(workspace, ["auth", "ls", "--format", "json"])
    expect(json.code).toBe(0)
    const parsed = JSON.parse(json.stdout) as {
      authFile: string
      providers: Array<{ id: string; loggedIn: boolean; account: string | null; type: string }>
      environment: Array<{ name: string; set: boolean }>
    }
    expect(parsed.authFile).toBe(join(workspace, ".config", "session.json"))
    expect(parsed.providers[0]).toMatchObject({
      id: "litellm-head",
      type: "gate",
      loggedIn: true,
      account: "tester",
    })
    expect(parsed.environment.find((item) => item.name === "CROAK_AUTH_URL")?.set).toBe(true)
  })

  test("providers login 은 확인 코드를 교환하고 logout 은 세션을 지운다", async () => {
    startServer("success")
    const workspace = makeWorkspace()

    const before = await runCli(workspace, ["providers", "list", "--format", "json"], { session: false })
    expect((JSON.parse(before.stdout) as { providers: Array<{ loggedIn: boolean }> }).providers[0]?.loggedIn).toBe(false)

    const login = await runCli(workspace, [
      "providers",
      "login",
      "--url",
      baseUrl,
      "--code",
      "test-code",
      "--no-browser",
      "--json",
    ], { session: false })
    expect(login.code).toBe(0)
    const logged = JSON.parse(login.stdout.slice(login.stdout.indexOf("{"))) as {
      loggedIn: boolean
      account: string | null
      sessionExpiresAt: string | null
    }
    expect(logged.loggedIn).toBe(true)
    expect(logged.account).toBe("logintester")
    expect(logged.sessionExpiresAt).toBeTruthy()

    const after = await runCli(workspace, ["providers", "list", "--format", "json"], { session: false })
    expect((JSON.parse(after.stdout) as { providers: Array<{ loggedIn: boolean; account: string | null }> }).providers[0]).toMatchObject({
      loggedIn: true,
      account: "logintester",
    })

    const logout = await runCli(workspace, ["providers", "logout", "--json"], { session: false })
    expect(logout.code).toBe(0)
    expect(JSON.parse(logout.stdout)).toEqual({ loggedOut: true })
    expect(existsSync(join(workspace, ".config", "session.json"))).toBe(false)

    const again = await runCli(workspace, ["providers", "logout"], { session: false })
    expect(again.code).toBe(0)
    expect(again.stdout).toContain("로그인 상태가 아니다")
  })

  test("providers login 은 잘못된 확인 코드를 거부한다", async () => {
    startServer("success")
    const workspace = makeWorkspace()
    const result = await runCli(workspace, [
      "providers",
      "login",
      "--url",
      baseUrl,
      "--code",
      "wrong-code",
      "--no-browser",
    ], { session: false })
    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain("login_failed")
  })

  test("providers login/logout 은 플러그인 auth 훅의 OAuth·API 키를 저장하고 지운다", async () => {
    const workspace = makeWorkspace()
    const dir = join(workspace, ".croakcode", "plugins")
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, "auth.js"),
      `
      export const server = async () => ({
        auth: {
          provider: "mock-auth",
          methods: [
            {
              type: "api",
              label: "API 키",
              async authorize() {
                return { type: "success", key: "hook-key" }
              },
            },
            {
              type: "oauth",
              label: "OAuth",
              async authorize() {
                return {
                  url: "https://example.test/oauth",
                  method: "code",
                  instructions: "코드를 붙여 넣는다",
                  async callback(code) {
                    if (code !== "ok") return { type: "failed" }
                    return { type: "success", refresh: "refresh", access: "access", expires: 123, accountId: "acct" }
                  },
                }
              },
            },
          ],
        },
      })
    `,
    )
    const env = { CROAKCODE_TRUST_PROJECT_PLUGINS: "1" }
    const before = await runCli(workspace, ["providers", "list", "--format", "json"], { session: false, env })
    expect(
      (JSON.parse(before.stdout) as { providers: Array<{ id: string; type: string; loggedIn: boolean }> }).providers.find(
        (item) => item.id === "mock-auth",
      ),
    ).toMatchObject({ type: "plugin", loggedIn: false })

    const login = await runCli(
      workspace,
      ["providers", "login", "mock-auth", "--method", "1", "--code", "ok", "--no-browser", "--json"],
      { session: false, env },
    )
    expect(login.code).toBe(0)
    expect(login.stdout).toContain("로그인 주소: https://example.test/oauth")
    const parsed = JSON.parse(login.stdout.slice(login.stdout.indexOf("{"))) as {
      loggedIn: boolean
      provider: string
      type: string
      account: string | null
    }
    expect(parsed).toEqual({ loggedIn: true, provider: "mock-auth", type: "oauth", account: "acct" })

    const after = await runCli(workspace, ["providers", "list", "--format", "json"], { session: false, env })
    expect(
      (JSON.parse(after.stdout) as { providers: Array<{ id: string; loggedIn: boolean; account: string | null }> }).providers.find(
        (item) => item.id === "mock-auth",
      ),
    ).toMatchObject({ loggedIn: true, account: "acct" })

    const logout = await runCli(workspace, ["providers", "logout", "--provider", "mock-auth", "--json"], { session: false, env })
    expect(logout.code).toBe(0)
    expect(JSON.parse(logout.stdout)).toEqual({ loggedOut: true, provider: "mock-auth" })

    const api = await runCli(
      workspace,
      ["providers", "login", "mock-auth", "--method", "0", "--key", "sk-cli", "--json"],
      { session: false, env },
    )
    expect(api.code).toBe(0)
    expect(JSON.parse(api.stdout)).toEqual({ loggedIn: true, provider: "mock-auth", type: "api" })

    const unknown = await runCli(workspace, ["providers", "login", "missing"], { session: false, env })
    expect(unknown.code).not.toBe(0)
    expect(unknown.stderr).toContain("provider_not_found")
  })

  test("mcp add/list 는 전역 설정을 쓰고 프로젝트 설정은 신뢰 옵트인을 따른다", async () => {
    const workspace = makeWorkspace()
    const home = join(workspace, ".home")

    const add = await runCli(workspace, [
      "mcp",
      "add",
      "fs",
      "--command",
      "node server.mjs",
      "--env",
      "TOKEN=abc",
      "--global",
      "--json",
    ])
    expect(add.code).toBe(0)
    const added = JSON.parse(add.stdout) as { added: boolean; name: string; file: string; mode: string }
    expect(added).toEqual({
      added: true,
      name: "fs",
      file: join(workspace, ".config", "mcp.json"),
      mode: "add",
    })
    const saved = JSON.parse(readFileSync(join(workspace, ".config", "mcp.json"), "utf8")) as any
    expect(saved.mcpServers.fs).toMatchObject({
      type: "local",
      command: ["node", "server.mjs"],
      environment: { TOKEN: "abc" },
    })

    const duplicate = await runCli(workspace, ["mcp", "add", "fs", "--command", "node next.mjs", "--global"])
    expect(duplicate.code).not.toBe(0)
    expect(duplicate.stderr).toContain("config_exists")

    const forced = await runCli(workspace, [
      "mcp",
      "add",
      "fs",
      "--command",
      "node next.mjs",
      "--global",
      "--force",
      "--json",
    ])
    expect(forced.code).toBe(0)
    expect((JSON.parse(forced.stdout) as { mode: string }).mode).toBe("replace")

    const listed = await runCli(workspace, ["mcp", "list", "--format", "json"])
    expect(listed.code).toBe(0)
    const global = JSON.parse(listed.stdout) as {
      files: string[]
      servers: Array<{ name: string; type: string; state: string; command?: string[] }>
    }
    expect(global.files).toContain(join(workspace, ".config", "mcp.json"))
    expect(global.servers.find((item) => item.name === "fs")).toMatchObject({
      type: "local",
      state: "failed",
      command: ["node", "next.mjs"],
    })

    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => new Response("fixture unavailable", { status: 500 }),
    })
    try {
      const url = `http://127.0.0.1:${server.port}/mcp`
      const project = await runCli(
        workspace,
        ["mcp", "add", "remote", "--url", url, "--oauth", "--timeout", "1000", "--json"],
        { env: { HOME: home } },
      )
      expect(project.code).toBe(0)
      expect((JSON.parse(project.stdout) as { file: string }).file).toBe(join(workspace, ".croakcode", "mcp.json"))

      const untrusted = await runCli(workspace, ["mcp", "list", "--format", "json"], { env: { HOME: home } })
      const untrustedJson = JSON.parse(untrusted.stdout) as {
        skipped: Array<{ file: string; reason: string }>
        servers: Array<{ name: string }>
      }
      expect(untrustedJson.skipped).toContainEqual({ file: join(workspace, ".croakcode", "mcp.json"), reason: "untrusted" })
      expect(untrustedJson.servers.some((item) => item.name === "remote")).toBe(false)

      const trusted = await runCli(workspace, ["mcp", "list", "--format", "json"], {
        env: { CROAKCODE_TRUST_PROJECT_MCP: "1", HOME: home },
      })
      expect(trusted.code).toBe(0)
      const trustedJson = JSON.parse(trusted.stdout) as {
        servers: Array<{ name: string; type: string; state: string; auth: string; url?: string }>
      }
      expect(trustedJson.servers.find((item) => item.name === "remote")).toMatchObject({
        type: "remote",
        state: "failed",
        auth: "not_authenticated",
        url,
      })
    } finally {
      server.stop(true)
    }
  })

  test("mcp add 는 전송 방식과 맞지 않는 옵션을 거부한다", async () => {
    const workspace = makeWorkspace()
    const localHeader = await runCli(workspace, [
      "mcp",
      "add",
      "bad",
      "--command",
      "node server.mjs",
      "--header",
      "Authorization: x",
      "--global",
    ])
    expect(localHeader.code).not.toBe(0)
    expect(localHeader.stderr).toContain("--header")
    expect(localHeader.stderr).toContain("--url")

    const localOAuth = await runCli(workspace, [
      "mcp",
      "add",
      "bad",
      "--command",
      "node server.mjs",
      "--oauth",
      "--global",
    ])
    expect(localOAuth.code).not.toBe(0)
    expect(localOAuth.stderr).toContain("OAuth")

    const remoteEnv = await runCli(workspace, [
      "mcp",
      "add",
      "bad",
      "--url",
      "http://127.0.0.1:1/mcp",
      "--env",
      "TOKEN=abc",
      "--global",
    ])
    expect(remoteEnv.code).not.toBe(0)
    expect(remoteEnv.stderr).toContain("--env")
    expect(remoteEnv.stderr).toContain("--command")
  })

  test("mcp list 표는 서버가 보낸 제어문자를 출력하지 않는다", async () => {
    const workspace = makeWorkspace()
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch() {
        return new Response("\u001b[31mboom\u001b[0m", { status: 500 })
      },
    })
    try {
      const url = `http://127.0.0.1:${server.port}/mcp`
      const add = await runCli(workspace, ["mcp", "add", "remote", "--url", url, "--global", "--json"])
      expect(add.code).toBe(0)
      const listed = await runCli(workspace, ["mcp", "list"])
      expect(listed.code).toBe(0)
      expect(listed.stdout).toContain("boom")
      expect(listed.stdout).not.toContain("\u001b")
    } finally {
      server.stop(true)
    }
  }, 15_000)

  test("mcp auth/list/debug/logout 은 저장 토큰을 원문 없이 다룬다", async () => {
    const workspace = makeWorkspace()
    const accessToken = "debug-access-token"
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request) {
        if (request.headers.get("authorization") !== `Bearer ${accessToken}`) {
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
              serverInfo: { name: "debug", version: "1" },
            },
          })
        }
        if (body.method === "notifications/initialized") return new Response(null, { status: 202 })
        if (body.method === "tools/list") {
          return Response.json({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              tools: [{ name: "echo", description: "인증된 도구", inputSchema: { type: "object", properties: {} } }],
            },
          })
        }
        return Response.json({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "unknown" } })
      },
    })
    try {
      const url = `http://127.0.0.1:${server.port}/mcp`
      const add = await runCli(workspace, [
        "mcp",
        "add",
        "remote",
        "--url",
        url,
        "--oauth",
        "--client-id",
        "client-1",
        "--timeout",
        "3000",
        "--global",
        "--json",
      ])
      expect(add.code).toBe(0)
      writeFileSync(
        join(workspace, ".config", "mcp-auth.json"),
        JSON.stringify({
          version: 1,
          servers: {
            remote: {
              url,
              client: { clientId: "client-1", clientSecret: "client-secret" },
              tokens: {
                accessToken,
                refreshToken: "refresh-secret",
                expiresAt: Math.floor(Date.now() / 1000) + 3600,
                scope: "read",
              },
            },
          },
        }),
      )

      const authList = await runCli(workspace, ["mcp", "auth", "list", "--json"])
      expect(authList.code).toBe(0)
      expect(authList.stdout).not.toContain(accessToken)
      expect(authList.stdout).not.toContain("refresh-secret")
      const authJson = JSON.parse(authList.stdout) as {
        servers: Array<{ name: string; status: string; hasAccessToken: boolean; hasRefreshToken: boolean }>
      }
      expect(authJson.servers[0]).toMatchObject({
        name: "remote",
        status: "authenticated",
        hasAccessToken: true,
        hasRefreshToken: true,
      })

      const already = await runCli(workspace, ["mcp", "auth", "remote", "--json"])
      expect(already.code).toBe(0)
      expect(JSON.parse(already.stdout)).toMatchObject({
        authenticated: true,
        changed: false,
        server: "remote",
        auth: "authenticated",
      })

      const debug = await runCli(workspace, ["mcp", "debug", "remote", "--json"])
      expect(debug.code).toBe(0)
      expect(debug.stdout).not.toContain(accessToken)
      const debugJson = JSON.parse(debug.stdout) as {
        auth: string
        stored: { hasAccessToken: boolean; hasClient: boolean; hasRefreshToken: boolean }
        connection: { state: string; tools: number }
      }
      expect(debugJson).toMatchObject({
        auth: "authenticated",
        stored: { hasAccessToken: true, hasClient: true, hasRefreshToken: true },
        connection: { state: "connected", tools: 1 },
      })

      const logout = await runCli(workspace, ["mcp", "logout", "remote", "--json"])
      expect(logout.code).toBe(0)
      expect(JSON.parse(logout.stdout)).toEqual({ loggedOut: ["remote"] })

      const after = await runCli(workspace, ["mcp", "auth", "list", "--json"])
      expect((JSON.parse(after.stdout) as { servers: Array<{ status: string }> }).servers[0]?.status).toBe(
        "not_authenticated",
      )
    } finally {
      server.stop(true)
    }
  })

  test("pr 은 gh 로 체크아웃하고 포크 원격을 추적한다", async () => {
    const workspace = makeWorkspace()
    initGitRepo(workspace)
    const bin = join(workspace, "bin")
    mkdirSync(bin, { recursive: true })
    const log = join(workspace, "gh.log")
    const view = join(workspace, "view.json")
    writeFileSync(
      view,
      JSON.stringify({
        number: 7,
        title: "기능 추가",
        url: "https://github.com/acme/repo/pull/7",
        isCrossRepository: true,
        headRepository: { name: "repo" },
        headRepositoryOwner: { login: "forkowner" },
        headRefName: "feature",
        body: "",
      }),
    )
    writeFileSync(
      join(bin, "gh"),
      `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$GH_LOG"
if [ "$1" = "pr" ] && [ "$2" = "checkout" ]; then
  git checkout -q -B "$5" >/dev/null 2>&1
  exit 0
fi
if [ "$1" = "pr" ] && [ "$2" = "view" ]; then
  cat "$GH_VIEW_JSON"
  exit 0
fi
exit 1
`,
      { mode: 0o755 },
    )
    const head = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: workspace, stdout: "pipe" })
    const oid = new TextDecoder().decode(head.stdout).trim()
    Bun.spawnSync(["git", "update-ref", "refs/remotes/forkowner/feature", oid], { cwd: workspace })

    const result = await runCli(workspace, ["pr", "7", "--no-session"], {
      env: {
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        GH_LOG: log,
        GH_VIEW_JSON: view,
      },
    })
    expect(result.code).toBe(0)
    expect(result.stdout).toContain("기능 추가")
    expect(result.stdout).toContain("https://github.com/acme/repo/pull/7")
    expect(result.stdout).toContain("포크 원격 추가: forkowner")
    expect(readFileSync(log, "utf8")).toContain("pr checkout 7 --branch pr/7 --force")
    const remotes = Bun.spawnSync(["git", "remote"], { cwd: workspace, stdout: "pipe" })
    expect(new TextDecoder().decode(remotes.stdout)).toContain("forkowner")
    const upstream = Bun.spawnSync(["git", "rev-parse", "--abbrev-ref", "pr/7@{upstream}"], {
      cwd: workspace,
      stdout: "pipe",
      stderr: "pipe",
    })
    expect(new TextDecoder().decode(upstream.stdout).trim()).toBe("forkowner/feature")
  })

  test("pr 은 git 저장소가 아니면 거부한다", async () => {
    const workspace = makeWorkspace()
    const result = await runCli(workspace, ["pr", "1", "--no-session"])
    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain("not_git_repo")
  })

  test("github install 은 워크플로를 쓰고 --force 로 덮어쓴다", async () => {
    const workspace = makeWorkspace()
    initGitRepo(workspace)
    const first = await runCli(workspace, ["github", "install", "--command", "croakcode-next github run"])
    expect(first.code).toBe(0)
    const file = join(workspace, ".github", "workflows", "croakcode.yml")
    const yaml = readFileSync(file, "utf8")
    expect(yaml).toContain("name: croakcode")
    expect(yaml).toContain("croakcode-next github run")
    expect(yaml).toContain("CROAKCODE_SESSION")
    expect(yaml).toContain("CROAK_AUTH_URL")

    const again = await runCli(workspace, ["github", "install"])
    expect(again.code).not.toBe(0)
    expect(again.stderr).toContain("github_workflow_exists")
    const forced = await runCli(workspace, ["github", "install", "--force"])
    expect(forced.code).toBe(0)
  })

  test("github run 은 코멘트 트리거를 프롬프트로 만들고 실행한다", async () => {
    startServer("success")
    const workspace = makeWorkspace()
    const event = join(workspace, "event.json")
    writeFileSync(event, JSON.stringify({ comment: { body: "/croak README.md 를 읽어라" } }))

    const dry = await runCli(workspace, [
      "github",
      "run",
      "--event",
      event,
      "--event-name",
      "issue_comment",
      "--dry-run",
    ])
    expect(dry.code).toBe(0)
    expect(dry.stdout).toContain("README.md 를 읽어라")

    const missing = await runCli(workspace, [
      "github",
      "run",
      "--event",
      JSON.stringify({ comment: { body: "그냥 질문" } }),
      "--event-name",
      "issue_comment",
      "--dry-run",
    ])
    expect(missing.code).not.toBe(0)
    expect(missing.stderr).toContain("github_mention_required")

    const run = await runCli(workspace, [
      "github",
      "run",
      "--event",
      event,
      "--event-name",
      "issue_comment",
    ])
    expect(run.code).toBe(0)
    expect(run.stdout).toContain(KOREAN_REPLY)
  })

  test("github run 은 리뷰 코멘트의 파일·diff 문맥과 --prompt 를 지원한다", async () => {
    const workspace = makeWorkspace()
    const review = JSON.stringify({
      comment: {
        body: "/oc 예외 처리 추가",
        path: "src/app.ts",
        line: 12,
        diff_hunk: "@@ -10,3 +10,4 @@\n-const a = 1\n+const a = 2",
      },
    })
    const dry = await runCli(workspace, [
      "github",
      "run",
      "--event",
      review,
      "--event-name",
      "pull_request_review_comment",
      "--dry-run",
    ])
    expect(dry.code).toBe(0)
    expect(dry.stdout).toContain("File: src/app.ts")
    expect(dry.stdout).toContain("Lines: 12")
    expect(dry.stdout).toContain("const a = 2")

    const issues = await runCli(workspace, [
      "github",
      "run",
      "--event",
      JSON.stringify({ issue: { number: 1 } }),
      "--event-name",
      "issues",
      "--prompt",
      "이 이슈를 요약하라",
      "--dry-run",
    ])
    expect(issues.code).toBe(0)
    expect(issues.stdout.trim()).toBe("이 이슈를 요약하라")
  })

  test("프로젝트를 전환하면 이전 세션 저장소를 closed 로 마감한다", async () => {
    const workspace = makeWorkspace()
    const target = makeWorkspace()
    const project = seedProject(workspace, target)
    const proc = Bun.spawn([binPath, "session", "--no-tui", "--name", "switch-status"], {
      cwd: workspace,
      env: makeEnv(workspace),
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    })
    const stdout = new Response(proc.stdout).text()
    const stderr = new Response(proc.stderr).text()
    try {
      const initial = await waitForRows(workspace, (rows) => rows.some((row) => row.status === "running"))
      const source = initial.find((row) => row.status === "running") as SessionRow
      proc.stdin.write(`/projects switch ${project.id}\n`)
      await proc.stdin.flush()
      const rows = await waitForRows(
        workspace,
        (next) =>
          next.some((row) => row.id === source.id && row.status === "closed") &&
          next.some((row) => row.id !== source.id && row.status === "running"),
      )
      expect(rows.find((row) => row.id === source.id)?.status).toBe("closed")
      expect(rows.find((row) => row.id !== source.id)?.cwd).toBe(target)
    } finally {
      proc.stdin.end()
      await proc.exited
      await Promise.all([stdout, stderr])
    }
  })

  test("github run 은 App 토큰을 교환해 결과 댓글과 PR을 게시한다", async () => {
    startServer("success")
    try {
      const workspace = makeWorkspace()
      const event = JSON.stringify({
        repository: { full_name: "acme/widgets" },
        issue: { number: 7 },
        sender: { login: "octo" },
        comment: { body: "/croak README.md 를 읽어라" },
      })
      const run = await runCli(
        workspace,
        [
          "github",
          "run",
          "--event",
          event,
          "--event-name",
          "issue_comment",
          "--comment",
          "--create-pr",
          "--head",
          "feature",
          "--base",
          "main",
          "--token",
          "github_pat_test",
        ],
        { env: { GITHUB_API_URL: baseUrl } },
      )
      expect(run.code).toBe(0)
      expect(run.stdout).toContain(KOREAN_REPLY)
      expect(run.stdout).toContain("PR #43")
      expect(githubPosting.exchangeAuth).toBe("Bearer github_pat_test")
      expect(githubPosting.exchangeBody).toEqual({ owner: "acme", repo: "widgets" })
      expect(githubPosting.comments).toHaveLength(1)
      expect(githubPosting.comments[0]).toContain(KOREAN_REPLY)
      expect(githubPosting.prs).toHaveLength(1)
      expect(githubPosting.prs[0]).toMatchObject({ head: "feature", base: "main" })
    } finally {
      stopServer()
    }
  })

  test("session delete 는 next 세션을 지우고 legacy 세션은 거부한다", async () => {
    const workspace = makeWorkspace()
    const id = seedHistory(workspace)
    const deleted = await runCli(workspace, ["session", "delete", id])
    expect(deleted.code).toBe(0)
    expect(deleted.stdout).toContain(id)

    const listed = await runCli(workspace, ["session", "list", "--format", "json"])
    expect(JSON.parse(listed.stdout)).toEqual([])

    const legacy = seedLegacySession(workspace)
    const rejected = await runCli(workspace, ["session", "delete", legacy])
    expect(rejected.code).not.toBe(0)
    expect(rejected.stderr).toContain("legacy_readonly")
  })

  test("export 와 import 는 세션 JSON 을 왕복한다", async () => {
    const workspace = makeWorkspace()
    const id = seedHistory(workspace)

    const exported = await runCli(workspace, ["export", id])
    expect(exported.code).toBe(0)
    const data = JSON.parse(exported.stdout) as { version: number; info: { id: string }; messages: unknown[] }
    expect(data.version).toBe(1)
    expect(data.info.id).toBe(id)
    expect(data.messages).toHaveLength(2)

    data.info.id = "ses_imported_cli"
    const file = join(workspace, "session.json")
    writeFileSync(file, JSON.stringify(data))
    const imported = await runCli(workspace, ["import", file])
    expect(imported.code).toBe(0)
    expect(imported.stdout).toContain("ses_imported_cli")

    const listed = await runCli(workspace, ["session", "list", "--format", "json"])
    const rows = JSON.parse(listed.stdout) as Array<{ id: string }>
    expect(rows.map((row) => row.id)).toContain("ses_imported_cli")
  })

  test("export --format v2 와 v2 import 가 동작한다", async () => {
    const workspace = makeWorkspace()
    const id = seedHistory(workspace)

    const exported = await runCli(workspace, ["export", id, "--format", "v2"])
    expect(exported.code).toBe(0)
    const data = JSON.parse(exported.stdout) as {
      version: number
      info: { id: string; projectID?: string; directory?: string; title?: string }
      messages: Array<{ info: Record<string, unknown>; parts: Array<Record<string, unknown>> }>
    }
    expect(data.version).toBe(2)
    expect(data.info.id).toBe(id)
    expect(data.info.projectID).toBe("next")
    expect(data.info.directory).toBe(workspace)
    expect(data.info.title).toBe("시드 세션")
    expect(data.messages).toHaveLength(2)
    expect(data.messages[0]?.info.role).toBe("user")
    expect(data.messages[0]?.parts[0]).toMatchObject({ type: "text", text: "안녕" })

    data.info.id = "ses_imported_v2_cli"
    const file = join(workspace, "session-v2.json")
    writeFileSync(file, JSON.stringify(data))
    const imported = await runCli(workspace, ["import", file])
    expect(imported.code).toBe(0)
    expect(imported.stdout).toContain("ses_imported_v2_cli")
  })

  test("import 는 공유 URL의 API 데이터를 가져온다", async () => {
    startServer("success")
    try {
      const workspace = makeWorkspace()
      const imported = await runCli(workspace, ["import", `${baseUrl}/share/test`], {
        env: { CROAKCODE_ALLOW_PRIVATE_FETCH: "1" },
      })
      expect(imported.code).toBe(0)
      expect(imported.stdout).toContain(SHARE_SESSION_ID)

      const db = openSessions(workspace)
      try {
        const rows = db.query("SELECT body FROM messages WHERE session_id = ? ORDER BY seq").all(SHARE_SESSION_ID) as Array<{
          body: string
        }>
        expect(rows.map((row) => JSON.parse(row.body))).toEqual([
          { role: "user", content: "공유 질문" },
          { role: "assistant", content: "공유 답" },
        ])
        const session = db.query("SELECT cwd FROM sessions WHERE id = ?").get(SHARE_SESSION_ID) as { cwd: string }
        expect(session.cwd).toBe(SHARE_SESSION_DIR)
      } finally {
        db.close()
      }
    } finally {
      stopServer()
    }
  })

  test("import URL 은 사설 네트워크 주소를 거부한다", async () => {
    const workspace = makeWorkspace()
    const result = await runCli(workspace, ["import", "http://127.0.0.1:1/share/test"])
    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain("import_url_invalid")
  })

  test("agent list 는 역할을 보여준다", async () => {
    const workspace = makeWorkspace()
    const result = await runCli(workspace, ["agent", "list"])
    expect(result.code).toBe(0)
    expect(result.stdout).toContain("orchestrator")
    expect(result.stdout).toContain("planner")
    expect(result.stdout).toContain("product-planner")
  })

  test("agent create 는 프로젝트 에이전트 파일을 만들고 agent list 에 보인다", async () => {
    const workspace = makeWorkspace()
    const created = await runCli(workspace, [
      "agent",
      "create",
      "--name",
      "cli-reviewer",
      "--description",
      "Review CLI changes",
      "--mode",
      "subagent",
      "--permissions",
      "read,grep,task",
    ])
    expect(created.code).toBe(0)
    const file = join(workspace, ".croakcode", "agents", "cli-reviewer.md")
    expect(created.stdout.trim()).toBe(file)
    expect(readFileSync(file, "utf8")).toContain("permission:")
    expect(readFileSync(file, "utf8")).toContain("  bash: deny")

    const listed = await runCli(workspace, ["agent", "list"])
    expect(listed.code).toBe(0)
    expect(listed.stdout).toContain("cli-reviewer\tsubagent\tReview CLI changes")

    const again = await runCli(workspace, [
      "agent",
      "create",
      "--name",
      "cli-reviewer",
      "--description",
      "Review CLI changes",
    ])
    expect(again.code).not.toBe(0)
    expect(again.stderr).toContain("agent_exists")
  })

  test("agent create 는 설명이 없거나 잘못된 모드·권한을 거부한다", async () => {
    const workspace = makeWorkspace()
    const noDescription = await runCli(workspace, ["agent", "create", "--name", "x"])
    expect(noDescription.code).not.toBe(0)
    expect(noDescription.stderr).toContain("--description")

    const badMode = await runCli(workspace, ["agent", "create", "--description", "x", "--mode", "nope"])
    expect(badMode.code).not.toBe(0)
    expect(badMode.stderr).toContain("--mode")

    const badPermission = await runCli(workspace, [
      "agent",
      "create",
      "--description",
      "x",
      "--permissions",
      "read,nope",
    ])
    expect(badPermission.code).not.toBe(0)
    expect(badPermission.stderr).toContain("agent_permission_invalid")
  })

  test("stats 는 세션과 메시지를 집계한다", async () => {
    const workspace = makeWorkspace()
    seedHistory(workspace)
    const result = await runCli(workspace, ["stats", "--json"])
    expect(result.code).toBe(0)
    const stats = JSON.parse(result.stdout) as {
      sessions: number
      messages: number
      sessionsByStatus: Record<string, number>
      tokens: { total: number }
      cost: number
      tools: Record<string, number>
      models: Record<string, number>
      projects: Array<{ cwd: string; sessions: number; messages: number; runs: number }>
    }
    expect(stats.sessions).toBe(1)
    expect(stats.messages).toBe(2)
    expect(stats.projects).toHaveLength(1)
    expect(stats.projects[0]).toMatchObject({ cwd: workspace, sessions: 1, messages: 2, runs: 0 })
    expect(stats.sessionsByStatus.closed).toBe(1)
    expect(stats.tokens.total).toBe(0)
    expect(stats.cost).toBe(0)
    expect(stats.tools).toEqual({})
    expect(stats.models).toEqual({})

    const filtered = await runCli(workspace, ["stats", "--project", workspace, "--json"])
    expect(filtered.code).toBe(0)
    const filteredStats = JSON.parse(filtered.stdout) as { sessions: number; projects: Array<{ cwd: string }> }
    expect(filteredStats.sessions).toBe(1)
    expect(filteredStats.projects.map((project) => project.cwd)).toEqual([workspace])

    const text = await runCli(workspace, ["stats"])
    expect(text.code).toBe(0)
    expect(text.stdout).toContain(`프로젝트 ${workspace}`)
  })

  test("db path/query/migrate 가 동작한다", async () => {
    const workspace = makeWorkspace()
    seedHistory(workspace)

    const path = await runCli(workspace, ["db", "path"])
    expect(path.code).toBe(0)
    expect(path.stdout.trim()).toEndWith("sessions.db")

    const query = await runCli(workspace, ["db", "SELECT COUNT(*) AS n FROM sessions", "--format", "json"])
    expect(query.code).toBe(0)
    expect(JSON.parse(query.stdout)).toEqual([{ n: 1 }])

    const migrate = await runCli(workspace, ["db", "migrate"])
    expect(migrate.code).toBe(0)
    expect(migrate.stdout).toContain("마이그레이션 완료")
  })

  test("completion 은 bash/zsh/fish 스크립트를 출력한다", async () => {
    const workspace = makeWorkspace()
    const bash = await runCli(workspace, ["completion"])
    expect(bash.code).toBe(0)
    expect(bash.stdout).toContain("_croakcode_next_completions")
    expect(bash.stdout).toContain("complete -F")

    const zsh = await runCli(workspace, ["completion", "zsh"])
    expect(zsh.code).toBe(0)
    expect(zsh.stdout).toContain("#compdef croakcode-next")

    const fish = await runCli(workspace, ["completion", "fish"])
    expect(fish.code).toBe(0)
    expect(fish.stdout).toContain("complete -c croakcode-next")
  })

  test("export --sanitize 는 본문을 가린다", async () => {
    const workspace = makeWorkspace()
    const id = seedHistory(workspace)
    const exported = await runCli(workspace, ["export", id, "--sanitize"])
    expect(exported.code).toBe(0)
    const data = JSON.parse(exported.stdout) as { messages: Array<{ content: string }> }
    expect(data.messages.map((message) => message.content)).toEqual(["[redacted:user]", "[redacted:assistant]"])
    expect(exported.stdout).not.toContain("안녕")
    expect(exported.stdout).not.toContain("반가워")
  })

  test("tool sequence: recover a missing read, edit the real file and run tests", async () => {
    startServer("toolSequence")
    try {
      const workspace = makeWorkspace()
      writeFileSync(join(workspace, "README.md"), "# Event summary\n")
      writeFileSync(join(workspace, "test_summary.py"), [
        "import unittest",
        "from pathlib import Path",
        "class Summary(unittest.TestCase):",
        "    def test_heading(self): self.assertEqual(Path('README.md').read_text().strip(), '# Verified summary')",
        "    def test_missing(self): self.assertFalse(Path('README.md.missing').exists())",
      ].join("\n"))
      writeFileSync(join(workspace, "opencode.json"), JSON.stringify({
        permission: { bash: { "*": "deny", "python3 -m unittest -q": "allow" } },
      }))
      const result = await runCli(workspace, ["run", "--format", "json", "--title", "fixture", "Verify README and run tests"])
      expect(result.code, result.stderr).toBe(0)
      const done = JSON.parse(result.stdout.trim().split("\n").at(-1)!)
      expect(done).toMatchObject({ type: "done", text: "fixture-ready", status: "completed",
        verification: { status: "passed", zero: 1 }, requirements: "unassessed" })
      expect(readFileSync(join(workspace, "README.md"), "utf8")).toBe("# Verified summary\n")
      expect(lastPermit.tool).toBe("shell")
    } finally {
      stopServer()
    }
  })

  test("시간 예산 만료 후 세션을 재개하면 완료된 읽기를 반복하지 않는다", async () => {
    startServer("slowRead")
    try {
      const workspace = makeWorkspace()
      const first = await runCli(workspace, ["run", "--title", "fixture", "README.md"], {
        env: { CROAKCODE_TURN_BUDGET_MS: "200" },
      })
      expect(first.code).toBe(1)
      expect(first.stdout + first.stderr).toContain("시간 예산")
      expect(lastPermit.calls).toBe(1)
      const db = openSessions(workspace)
      let id: string
      try {
        id = (db.query("SELECT id FROM sessions").get() as { id: string }).id
      } finally {
        db.close()
      }
      const resumed = await runCli(workspace, ["run", "--session", id, "이어서 진행"])
      expect(resumed.code).toBe(0)
      expect(resumed.stdout).toContain(KOREAN_REPLY)
      expect(lastPermit.calls).toBe(1)
    } finally {
      stopServer()
    }
  })

  test("successful read persists tool message and exits 0", async () => {
    startServer("success")
    try {
      const workspace = makeWorkspace()
      const result = await runCli(workspace, ["run", "README.md"])
      expect(result.code).toBe(0)
      expect(result.stdout).toContain(KOREAN_REPLY)

      const db = openSessions(workspace)
      try {
        const session = db.query("SELECT id, status, error FROM sessions").get() as { id: string; status: string; error: string | null }
        expect(session.status).toBe("completed")
        expect(session.error).toBeNull()
        const rows = db.query("SELECT seq, body FROM messages WHERE session_id = ? ORDER BY seq").all(session.id) as Array<{ seq: number; body: string }>
        const tool = rows.map((r) => JSON.parse(r.body) as Record<string, unknown>).find((m) => m.role === "tool")
        expect(tool).toBeDefined()
        expect(tool?.content).toContain(README_MARKER)
        expect(tool?.content).not.toContain(OTHER_MARKER)
        const expectedDigest = sha256Hex(canonicalJson({ filePath: "README.md" }))
        expect(expectedDigest).toHaveLength(64)
      } finally {
        db.close()
      }
    } finally {
      stopServer()
    }
  })

  test("run 프롬프트는 비대화형 에이전트로 도구를 실행하고 완료 상태를 남긴다", async () => {
    startServer("success")
    try {
      const workspace = makeWorkspace()
      const result = await runCli(workspace, ["run", "파일을", "요약해줘"])
      expect(result.code).toBe(0)
      expect(result.stdout).toContain(KOREAN_REPLY)

      const db = openSessions(workspace)
      try {
        const session = db.query("SELECT id, status, error FROM sessions").get() as {
          id: string
          status: string
          error: string | null
        }
        expect(session.status).toBe("completed")
        expect(session.error).toBeNull()
        const rows = db.query("SELECT body FROM messages WHERE session_id = ? ORDER BY seq").all(session.id) as Array<{
          body: string
        }>
        const messages = rows.map((row) => JSON.parse(row.body) as Record<string, unknown>)
        expect(messages.some((message) => message.role === "tool" && String(message.content).includes(README_MARKER))).toBe(
          true,
        )
      } finally {
        db.close()
      }
    } finally {
      stopServer()
    }
  })

  test("run --format final-json 은 세션과 메시지를 함께 출력한다", async () => {
    startServer("success")
    try {
      const workspace = makeWorkspace()
      const result = await runCli(workspace, ["run", "--format", "final-json", "파일을", "요약해줘"])
      expect(result.code).toBe(0)
      const data = JSON.parse(result.stdout) as {
        sessionID: string
        status: string
        text: string
        messages: Array<{ role: string }>
      }
      expect(data.sessionID).toStartWith("ses_")
      expect(data.status).toBe("completed")
      expect(data).toMatchObject({ verification: { status: "unverified" }, requirements: "unassessed" })
      expect(data.text).toContain(KOREAN_REPLY)
      expect(data.messages.some((message) => message.role === "tool")).toBe(true)
    } finally {
      stopServer()
    }
  })

  test("run 라운드 한도는 정리 답변을 남기고 정상 완료와 다른 상태로 종료한다", async () => {
    startServer("write")
    try {
      const workspace = makeWorkspace()
      const result = await runCli(workspace, ["run", "--title", "한도 검사", "--format", "json", "파일 생성"], {
        env: { CROAKCODE_MAX_TOOL_ROUNDS: "1" },
      })
      expect(result.code).toBe(1)
      const events = result.stdout.trim().split("\n").map((line) => JSON.parse(line))
      const done = events.find((event) => event.type === "done")
      expect(done).toMatchObject({ status: "tool_round_limit", turnOutcome: "tool_round_limit" })
      expect(done?.text).toContain(KOREAN_REPLY)
      expect(events.find((event) => event.type === "phase" && event.activity === "idle"))
        .toMatchObject({ turnOutcome: "tool_round_limit" })
      expect(readFileSync(join(workspace, "OUT.md"), "utf8")).toBe("written by tool\n")
      const db = openSessions(workspace)
      try {
        expect(db.query("SELECT status, last_turn_outcome FROM sessions WHERE id = ?").get(done?.sessionID))
          .toEqual({ status: "tool_round_limit", last_turn_outcome: "tool_round_limit" })
        expect(db.query("SELECT body FROM messages WHERE session_id = ? ORDER BY seq DESC LIMIT 1").get(done?.sessionID))
          .toMatchObject({ body: expect.stringContaining(KOREAN_REPLY) })
      } finally {
        db.close()
      }
    } finally {
      stopServer()
    }
  })

  test("session recovery 는 다른 세션의 확인을 거부하고 재확인 시 최초 시각을 유지한다", async () => {
    const workspace = makeWorkspace()
    const other = seedHistory(workspace)
    const id = seedHistory(workspace, ["write", "shell"])
    const recovery = (session: string, ...args: string[]) =>
      runCli(workspace, ["session", "recovery", session, ...args], { session: false })
    const listed = await recovery(id)
    expect(listed.code, listed.stderr).toBe(0)
    const { attempts } = JSON.parse(listed.stdout)
    expect(attempts).toHaveLength(2)
    const ack = ["--ack", attempts[0].id]
    const denied = await recovery(other, ...ack)
    expect(denied.code).not.toBe(0)
    expect(denied.stderr).toContain("attempt_not_found")
    expect(JSON.parse((await recovery(id)).stdout).attempts).toEqual(attempts)
    const first = await recovery(id, ...ack)
    expect(first.code, first.stderr).toBe(0)
    expect(JSON.parse(first.stdout).attempts).toEqual([
      { ...attempts[0], reviewedAt: expect.any(Number) },
      { ...attempts[1], reviewedAt: null },
    ])
    const repeated = await recovery(id, ...ack)
    expect(repeated.code, repeated.stderr).toBe(0)
    expect(JSON.parse(repeated.stdout)).toEqual(JSON.parse(first.stdout))
  })

  test("강제 종료한 도구 배치의 미확정 호출을 재개 때 보고한다", async () => {
    let permitCalls = 0
    let releasePermit: () => void = () => {}
    const release = new Promise<void>((resolve) => { releasePermit = resolve })
    let permitHeld: () => void = () => {}
    const held = new Promise<void>((resolve) => { permitHeld = resolve })
    let chatRequests = 0
    let capturedMessages: unknown
    const files = [
      { filePath: "first.txt", content: "FIRST_EFFECT" },
      { filePath: "second.txt", content: "SECOND_EFFECT" },
    ]
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const url = new URL(req.url)
        if (url.pathname === "/v1/chat/completions" && req.method === "POST") {
          const body = (await req.json()) as Record<string, unknown>
          if (chatRequests++ === 0) {
            const tool_calls = files.map((args, index) => ({
              index, id: `call_${index}`, type: "function",
              function: { name: "write", arguments: JSON.stringify(args) },
            }))
            return sse([
              { choices: [{ index: 0, delta: { role: "assistant", tool_calls } }] },
              { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
            ])
          }
          capturedMessages = body.messages
          return sse(textEvents("재개 확인"))
        }
        if (url.pathname === "/v1/execution-permits" && req.method === "POST") {
          permitCalls += 1
          const body = (await req.json()) as Record<string, unknown>
          if (permitCalls === 1) {
            const now = Date.now()
            const token = signPermit({
              ...body,
              aud: "croakcode",
              nonce: randomUUID(),
              iat: now,
              exp: now + 30_000,
              rev: 0,
            })
            return Response.json({ token })
          }
          permitHeld()
          await release
          return new Response("unavailable", { status: 503 })
        }
        return new Response("not found", { status: 404 })
      },
    })
    baseUrl = `http://127.0.0.1:${server.port}`
    const workspace = makeWorkspace()
    let proc: ReturnType<typeof Bun.spawn> | undefined
    try {
      proc = Bun.spawn([binPath, "run", "--format", "trace-json", "--title", "test", "write twice"], {
        cwd: workspace,
        env: makeEnv(workspace),
        stdin: "ignore",
        stdout: "ignore",
        stderr: "inherit",
      })
      await Promise.race([
        held,
        proc.exited.then((code) => { throw new Error(`두 번째 permit 요청 전 종료: ${code}`) }),
      ])
      expect(existsSync(join(workspace, "first.txt"))).toBe(true)
      expect(readFileSync(join(workspace, "first.txt"), "utf8")).toBe("FIRST_EFFECT")
      expect(existsSync(join(workspace, "second.txt"))).toBe(false)
      const db = openSessions(workspace)
      let sessionID: string
      try {
        sessionID = (db.query("SELECT id FROM sessions").get() as { id: string }).id
      } finally {
        db.close()
      }
      proc.kill("SIGKILL")
      await proc.exited
      releasePermit()
      const check = openSessions(workspace)
      try {
        const pending = check
          .query("SELECT id, tool, started_at FROM pending_tool_calls WHERE session_id = ? ORDER BY rowid")
          .all(sessionID) as { id: string; tool: string; started_at: number }[]
        expect(pending.map((row) => row.tool)).toEqual(["write", "write"])
        expect(new Set(pending.map((row) => row.id)).size).toBe(2)
        const bodies = check
          .query("SELECT body FROM messages WHERE session_id = ? ORDER BY seq")
          .all(sessionID) as { body: string }[]
        expect(bodies.some((row) => row.body.includes("FIRST_EFFECT") || row.body.includes("SECOND_EFFECT"))).toBe(false)
      } finally {
        check.close()
      }
      const resumed = await runCli(workspace, [
        "run",
        "--session",
        sessionID,
        "--format",
        "trace-json",
        "write twice",
      ])
      if (resumed.code !== 0) throw new Error(resumed.stderr)
      expect(resumed.code).toBe(0)
      const events = resumed.stdout.trim().split("\n").map((line) => JSON.parse(line))
      const recovery = events.filter((event) => event.type === "tool_recovery")
      expect(recovery).toHaveLength(1)
      expect(recovery[0]).toMatchObject({ count: 2, tools: ["write"] })
      expect(JSON.stringify(capturedMessages)).toContain("도구 복구 알림")
      expect(resumed.stdout).not.toContain("FIRST_EFFECT")
      expect(permitCalls).toBe(2)
      expect(existsSync(join(workspace, "second.txt"))).toBe(false)

      const listed = await runCli(workspace, ["session", "recovery", sessionID])
      expect(listed.code).toBe(0)
      const { attempts } = JSON.parse(listed.stdout) as { attempts: Array<{ id: string; reviewedAt: number | null }> }
      expect(attempts.map((attempt) => attempt.reviewedAt)).toEqual([null, null])
      const approved = await runCli(workspace, ["session", "recovery", sessionID, "--ack", attempts[0]!.id])
      expect(approved.code).toBe(0)
      expect(JSON.parse(approved.stdout).attempts).toMatchObject([
        { id: attempts[0]!.id, reviewedAt: expect.any(Number) },
        { id: attempts[1]!.id, reviewedAt: null },
      ])
      expect(permitCalls).toBe(2)
    } finally {
      releasePermit()
      if (proc && proc.exitCode === null) {
        proc.kill("SIGKILL")
        await proc.exited
      }
      stopServer()
    }
  })

  test("trace-json 은 역할 예산과 요청 메타데이터만 출력한다", async () => {
    startServer("write")
    try {
      const workspace = makeWorkspace()
      writeFileSync(
        join(workspace, "croakcode.json"),
        JSON.stringify({
          model: "litellm-head/croak",
          agents: { "local-check": { maxToolRounds: 1 } },
          permission: { bash: "deny" },
        }),
      )
      const result = await runCli(workspace, [
        "run",
        "--agent",
        "local-check",
        "--title",
        "TRACE_PRIVATE_TITLE",
        "--format",
        "trace-json",
        "--thinking",
        "TRACE_PRIVATE_PROMPT",
      ])
      expect(result.code).toBe(1)
      expect(readFileSync(join(workspace, "OUT.md"), "utf8")).toBe("written by tool\n")
      expect(result.stdout).not.toContain("TRACE_PRIVATE_TITLE")
      expect(result.stdout).not.toContain("TRACE_PRIVATE_PROMPT")
      expect(result.stdout).not.toContain(KOREAN_REPLY)
      expect(result.stdout).not.toContain("written by tool")
      const events = result.stdout.trim().split("\n").map((line) => JSON.parse(line))
      const turnConfig = events.find((event) => event.type === "turn_config")
      expect(turnConfig).toMatchObject({
        maxToolRounds: 1,
        agent: "local-check",
        budgetSource: "role",
        modelSource: "project",
      })
      const requests = events.filter((event) => event.type === "model_request")
      const first = requests.find((event) => event.round === 1 && event.attempt === 1)
      expect(first?.model).toBe("croak")
      expect(first?.tools).toContain("write")
      expect(first?.tools).not.toContain("shell")
      const second = requests.find((event) => event.round === 2)
      expect(second).toMatchObject({ summaryOnly: true, tools: [] })
      const done = events.find((event) => event.type === "done")
      expect(done).toMatchObject({ status: "tool_round_limit", answerPresent: true,
        verification: { status: "unverified" }, requirements: "unassessed" })
      const db = openSessions(workspace)
      try {
        const rows = db
          .query("SELECT body FROM messages WHERE session_id = ? ORDER BY seq")
          .all(done?.sessionID) as Array<{ body: string }>
        expect(rows.map((row) => JSON.parse(row.body).role)).toEqual([
          "user",
          "assistant",
          "tool",
          "assistant",
        ])
      } finally {
        db.close()
      }
    } finally {
      stopServer()
    }
  })

  test("run --check 는 permit 복구 후에도 응답과 도구 이벤트를 출력한다", async () => {
    startServer("repairRead")
    try {
      const workspace = makeWorkspace()
      const result = await runCli(workspace, ["run", "--check", "--format", "json", "상태 확인"])
      expect(result.code, result.stderr).toBe(0)
      const events = result.stdout.trim().split("\n").map((line) => JSON.parse(line))
      expect(events.filter((event) => event.type === "tool_result")).toHaveLength(1)
      expect(events.find((event) => event.type === "tool_result")?.content).toBe(UNRUN_RESULT)
      expect(events.find((event) => event.type === "done")?.text).toContain(KOREAN_REPLY)
    } finally {
      stopServer()
    }
  })

  test("run -c 는 현재 프로젝트의 마지막 세션을 이어간다", async () => {
    startServer("success")
    try {
      const workspace = makeWorkspace()
      const id = seedHistory(workspace)
      const result = await runCli(workspace, ["run", "-c", "--format", "final-json", "이어서"])
      expect(result.code).toBe(0)
      const data = JSON.parse(result.stdout) as { sessionID: string; status: string }
      expect(data.sessionID).toBe(id)
      expect(data.status).toBe("completed")
      const db = openSessions(workspace)
      try {
        const count = db.query("SELECT COUNT(*) AS n FROM messages WHERE session_id = ?").get(id) as { n: number }
        expect(count.n).toBeGreaterThan(2)
      } finally {
        db.close()
      }
    } finally {
      stopServer()
    }
  })

  test("run -s --fork 는 원본을 보존하고 새 세션으로 이어간다", async () => {
    startServer("success")
    try {
      const workspace = makeWorkspace()
      const id = seedHistory(workspace)
      const result = await runCli(workspace, ["run", "-s", id, "--fork", "--format", "final-json", "포크"])
      expect(result.code).toBe(0)
      const data = JSON.parse(result.stdout) as { sessionID: string }
      expect(data.sessionID).not.toBe(id)
      const db = openSessions(workspace)
      try {
        const original = db.query("SELECT COUNT(*) AS n FROM messages WHERE session_id = ?").get(id) as { n: number }
        expect(original.n).toBe(2)
        const forked = db.query("SELECT parent_id AS parentId FROM sessions WHERE id = ?").get(data.sessionID) as {
          parentId: string | null
        } | null
        expect(forked?.parentId).toBe(id)
      } finally {
        db.close()
      }
    } finally {
      stopServer()
    }
  })

  test("run --file 은 텍스트 파일을 프롬프트에 붙인다", async () => {
    startServer("success")
    try {
      const workspace = makeWorkspace()
      writeFileSync(join(workspace, "note.txt"), "첨부 파일 내용\n")
      const result = await runCli(workspace, ["run", "--file", "note.txt", "--format", "final-json", "확인"])
      expect(result.code).toBe(0)
      const data = JSON.parse(result.stdout) as { messages: Message[] }
      const user = data.messages.find((message) => message.role === "user")
      expect(String(user?.content)).toContain('<file path="note.txt">')
      expect(String(user?.content)).toContain("첨부 파일 내용")
    } finally {
      stopServer()
    }
  })

  test("run --dir 은 실행 디렉터리를 바꾸고 --title 은 새 세션 제목을 저장한다", async () => {
    startServer("success")
    try {
      const workspace = makeWorkspace()
      const sub = join(workspace, "sub")
      mkdirSync(sub)
      const result = await runCli(workspace, [
        "run",
        "--dir",
        sub,
        "--title",
        "실행 제목",
        "--format",
        "final-json",
        "안녕",
      ])
      expect(result.code).toBe(0)
      const data = JSON.parse(result.stdout) as { sessionID: string }
      const db = openSessions(workspace)
      try {
        const row = db.query("SELECT cwd, title FROM sessions WHERE id = ?").get(data.sessionID) as {
          cwd: string
          title: string | null
        }
        expect(row.cwd).toBe(sub)
        expect(row.title).toBe("실행 제목")
      } finally {
        db.close()
      }
    } finally {
      stopServer()
    }
  })

  test("run 은 이어가기 옵션 조합과 --dir 오류를 검증한다", async () => {
    const workspace = makeWorkspace()
    const noTarget = await runCli(workspace, ["run", "--fork", "안녕"])
    expect(noTarget.code).not.toBe(0)
    expect(noTarget.stderr).toContain("--fork")

    const both = await runCli(workspace, ["run", "-c", "-s", "ses_x", "안녕"])
    expect(both.code).not.toBe(0)
    expect(both.stderr).toContain("--continue")

    const title = await runCli(workspace, ["run", "-s", "ses_x", "--title", "제목", "안녕"])
    expect(title.code).not.toBe(0)
    expect(title.stderr).toContain("--title")

    const missing = await runCli(workspace, ["run", "-c", "안녕"])
    expect(missing.code).not.toBe(0)
    expect(missing.stderr).toContain("저장된 세션이 없다")

    const dir = await runCli(workspace, ["run", "--dir", join(workspace, "missing"), "안녕"])
    expect(dir.code).not.toBe(0)
    expect(dir.stderr).toContain("실행 디렉터리")
  })

  test("run --variant 는 잘못된 수준을 사용법 오류로 거부한다", async () => {
    const workspace = makeWorkspace()
    const result = await runCli(workspace, ["run", "--variant", "BAD", "안녕"])
    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain("추론 수준")
  })

  test("run --format json 은 줄 단위 이벤트를 출력한다", async () => {
    startServer("success")
    try {
      const workspace = makeWorkspace()
      const result = await runCli(workspace, ["run", "--format", "json", "파일을", "요약해줘"])
      expect(result.code).toBe(0)
      const events = result.stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { type: string; sessionID?: string; timestamp?: number; part?: { type?: string } })
      expect(events[0]?.type).toBe("session")
      expect(events[0]?.sessionID).toStartWith("ses_")
      expect(events.some((event) => event.type === "phase")).toBe(true)
      expect(events.some((event) => event.type === "message")).toBe(true)
      expect(events.some((event) => event.type === "text")).toBe(true)
      expect(events.some((event) => event.type === "tool_use")).toBe(true)
      expect(events.some((event) => event.type === "tool_result")).toBe(true)
      expect(events.at(-1)?.type).toBe("done")
      expect(events.every((event) => typeof event.timestamp === "number")).toBe(true)
    } finally {
      stopServer()
    }
  })

  test("run 은 설정의 기본 모델과 에이전트를 사용한다", async () => {
    startServer("modelAlt")
    try {
      const workspace = makeWorkspace()
      writeFileSync(join(workspace, "croakcode.json"), JSON.stringify({ model: "croak-small", default_agent: "planner" }))
      const result = await runCli(workspace, ["run", "파일을", "요약해줘"])
      expect(result.code).toBe(0)
      const db = openSessions(workspace)
      try {
        const session = db.query("SELECT agent FROM sessions").get() as { agent: string }
        expect(session.agent).toBe("planner")
      } finally {
        db.close()
      }
    } finally {
      stopServer()
    }
  })

  test("run 은 기본적으로 허용목록 밖 셸 명령을 실행하지 않는다", async () => {
    startServer("shellApprove")
    try {
      const workspace = makeWorkspace()
      const result = await runCli(workspace, ["run", "승인 없이 실행해봐"])
      expect(result.code).toBe(0)
      expect(lastPermit.calls).toBe(0)
      const db = openSessions(workspace)
      try {
        const rows = db.query("SELECT body FROM messages ORDER BY seq").all() as Array<{ body: string }>
        const messages = rows.map((row) => JSON.parse(row.body) as Record<string, unknown>)
        const tool = messages.find((message) => message.role === "tool")
        expect(tool?.content).toBe(UNRUN_RESULT)
        expect(tool?.unrunReason).toContain("shell 실행이 승인되지 않았다")
      } finally {
        db.close()
      }
    } finally {
      stopServer()
    }
  })

  test("run --yes 는 허용목록 밖 셸 명령을 승인하고 실행한다", async () => {
    startServer("shellApprove")
    try {
      const workspace = makeWorkspace()
      const result = await runCli(workspace, ["run", "--yes", "승인하고 실행해봐"])
      expect(result.code).toBe(0)
      expect(result.stdout).toContain(KOREAN_REPLY)
      expect(lastPermit.tool).toBe("shell")
      expect(lastPermit.argsHash).toBe(sha256Hex(canonicalJson({ command: "printf", args: ["approved"] })))
    } finally {
      stopServer()
    }
  })

  test("trace-json은 --yes 승인 출처를 셸 인자 없이 기록한다", async () => {
    startServer("shellApprove")
    try {
      const workspace = makeWorkspace()
      const result = await runCli(workspace, ["run", "--format", "trace-json", "--yes", "--title", "trace", "명령 실행"])
      expect(result.code).toBe(0)
      const events = result.stdout.trim().split("\n").map((line) => JSON.parse(line))
      expect(events.find((event) => event.type === "approval_choice")).toMatchObject({
        tool: "shell", source: "auto", choice: "once", effective: "once",
      })
      expect(result.stdout).not.toContain("approved")
      expect(lastPermit.calls).toBe(1)
    } finally {
      stopServer()
    }
  })

  test("permit 503 fails without executing read", async () => {
    startServer("permit503")
    try {
      const workspace = makeWorkspace()
      const result = await runCli(workspace, ["run", "README.md"])
      expect(result.code).not.toBe(0)
      const db = openSessions(workspace)
      try {
        const session = db.query("SELECT id, status, error FROM sessions").get() as { id: string; status: string; error: string | null }
        expect(session.status).toBe("error")
        expect(session.error ?? "").toContain("permit_unavailable")
        const rows = db.query("SELECT body FROM messages WHERE session_id = ? ORDER BY seq").all(session.id) as Array<{ body: string }>
        const tool = rows.map((r) => JSON.parse(r.body) as Record<string, unknown>).find((m) => m.role === "tool")
        expect(tool).toBeDefined()
        expect(String(tool?.content)).not.toContain(README_MARKER)
      } finally {
        db.close()
      }
    } finally {
      stopServer()
    }
  })

  test("wrong signed args fail and do not read file", async () => {
    startServer("wrongArgs")
    try {
      const workspace = makeWorkspace()
      const result = await runCli(workspace, ["run", "README.md"])
      expect(result.code).not.toBe(0)
      const db = openSessions(workspace)
      try {
        const session = db.query("SELECT id, status, error FROM sessions").get() as { id: string; status: string; error: string | null }
        expect(session.status).toBe("error")
        const rows = db.query("SELECT body FROM messages WHERE session_id = ? ORDER BY seq").all(session.id) as Array<{ body: string }>
        const tool = rows.map((r) => JSON.parse(r.body) as Record<string, unknown>).find((m) => m.role === "tool")
        expect(tool).toBeDefined()
        expect(String(tool?.content)).not.toContain(README_MARKER)
      } finally {
        db.close()
      }
    } finally {
      stopServer()
    }
  })



  test("glob 도구는 permit 후 파일 목록을 돌려준다", async () => {
    startServer("glob")
    try {
      const workspace = makeWorkspace()
      const result = await runCli(workspace, ["session", "--no-tui"], { input: "마크다운 찾아줘\n" })
      expect(result.code).toBe(0)
      expect(result.stdout).toContain(KOREAN_REPLY)
      expect(lastPermit.tool).toBe("glob")
      expect(lastPermit.argsHash).toBe(sha256Hex(canonicalJson({ pattern: "**/*.md" })))
    } finally {
      stopServer()
    }
  })

  test("grep 도구는 include 로 대상을 좁힌다", async () => {
    startServer("grep")
    try {
      const workspace = makeWorkspace()
      const result = await runCli(workspace, ["session", "--no-tui"], { input: "마커 찾아줘\n" })
      expect(result.code).toBe(0)
      expect(result.stdout).toContain(KOREAN_REPLY)
      expect(lastPermit.tool).toBe("grep")
      expect(lastPermit.argsHash).toBe(
        sha256Hex(canonicalJson({ pattern: "CROAK_TEST", include: "README*.md" })),
      )
    } finally {
      stopServer()
    }
  })

  test("shell 도구는 허용목록 명령을 permit 후 실행한다", async () => {
    startServer("shell")
    try {
      const workspace = makeWorkspace()
      const result = await runCli(workspace, ["session", "--no-tui"], { input: "버전 확인해줘\n" })
      expect(result.code).toBe(0)
      expect(result.stdout).toContain(KOREAN_REPLY)
      expect(lastPermit.tool).toBe("shell")
      expect(lastPermit.argsHash).toBe(sha256Hex(canonicalJson({ command: "bun", args: ["--version"] })))
    } finally {
      stopServer()
    }
  })

  test("shell 도구는 승인 없는 허용목록 밖 명령을 permit 없이 거부한다", async () => {
    startServer("shellDenied")
    try {
      const workspace = makeWorkspace()
      const result = await runCli(workspace, ["session", "--no-tui"], { input: "지워줘\n" })
      expect(result.code).toBe(0)
      expect(result.stdout).toContain(KOREAN_REPLY)
      expect(lastPermit.calls).toBe(0)
    } finally {
      stopServer()
    }
  })

  test("apply_patch 도구는 여러 파일 패치를 permit 후 적용한다", async () => {
    startServer("applyPatch")
    try {
      const workspace = makeWorkspace()
      const result = await runCli(workspace, ["session", "--no-tui"], { input: "패치 적용해줘\n" })
      expect(result.code).toBe(0)
      expect(result.stdout).toContain(KOREAN_REPLY)
      expect(lastPermit.tool).toBe("apply_patch")
      expect(lastPermit.argsHash).toBe(sha256Hex(canonicalJson({ patchText: PATCH_TEXT })))
      expect(readFileSync(join(workspace, PATCHED_FILE), "utf8")).toBe("patched by tool\n")
    } finally {
      stopServer()
    }
  })

  test("apply_patch 는 cwd 밖 경로를 거부하고 파일을 만들지 않는다", async () => {
    startServer("applyPatchEscape")
    try {
      const workspace = makeWorkspace()
      const result = await runCli(workspace, ["session", "--no-tui"], { input: "패치 적용해줘\n" })
      expect(result.code).toBe(0)
      expect(result.stdout).toContain(KOREAN_REPLY)
      expect(lastPermit.tool).toBe("apply_patch")
      expect(existsSync(join(root, "ESCAPED.md"))).toBe(false)
      expect(existsSync(join(workspace, PATCHED_FILE))).toBe(false)
    } finally {
      stopServer()
    }
  })

  test("resume --list 는 저장된 세션이 없으면 안내한다", async () => {
    const workspace = makeWorkspace()
    const result = await runCli(workspace, ["resume", "--list"])
    expect(result.code).toBe(0)
    expect(result.stdout).toContain("저장된 세션이 없다")
  })

  test("resume --list 는 저장된 대화형 세션을 보여준다", async () => {
    const workspace = makeWorkspace()
    const id = seedHistory(workspace)
    const result = await runCli(workspace, ["resume", "--list"])
    expect(result.code).toBe(0)
    expect(result.stdout).toContain(id)
    expect(result.stdout).toContain("closed")
    expect(result.stdout).toContain("2개")
  })

  test("resume --list 는 현재 프로젝트만 기본으로 보고 --all/--project/JSON을 지원한다", async () => {
    const workspace = makeWorkspace()
    const other = mkdtempSync(join(tmpdir(), "croak-other-"))
    try {
      const rootId = seedHistoryAt(workspace, workspace, "root")
      const otherId = seedHistoryAt(workspace, other, "other")

      const scoped = await runCli(workspace, ["resume", "--list", "--format", "json"])
      expect(scoped.code).toBe(0)
      const scopedIds = (JSON.parse(scoped.stdout) as Array<{ id: string }>).map((row) => row.id)
      expect(scopedIds).toContain(rootId)
      expect(scopedIds).not.toContain(otherId)

      const all = await runCli(workspace, ["resume", "--list", "--all", "--format", "json"])
      expect(all.code).toBe(0)
      const allIds = (JSON.parse(all.stdout) as Array<{ id: string }>).map((row) => row.id)
      expect(allIds).toContain(rootId)
      expect(allIds).toContain(otherId)

      const project = await runCli(workspace, ["resume", "--list", "--project", other, "--format", "json"])
      expect(project.code).toBe(0)
      const projectIds = (JSON.parse(project.stdout) as Array<{ id: string }>).map((row) => row.id)
      expect(projectIds).toContain(otherId)
      expect(projectIds).not.toContain(rootId)
    } finally {
      rmSync(other, { recursive: true, force: true })
    }
  })

  test("resume 는 -l/-s/-m/-n 단축 별칭을 받는다", async () => {
    const workspace = makeWorkspace()
    const id = seedHistory(workspace)

    const listed = await runCli(workspace, ["resume", "--list", "-n", "1", "--format", "json"])
    expect(listed.code).toBe(0)
    expect((JSON.parse(listed.stdout) as Array<{ id: string }>)[0]?.id).toBe(id)

    const last = await runCli(workspace, ["resume", "-l", "--no-tui"], { input: "/quit\n" })
    expect(last.code).toBe(0)

    const byId = await runCli(workspace, ["resume", "-s", id, "--no-tui"], { input: "/quit\n" })
    expect(byId.code).toBe(0)

    const withModel = await runCli(workspace, ["resume", "-s", id, "-m", "croak", "--no-tui"], { input: "/quit\n" })
    expect(withModel.code).toBe(0)
  })

  test("session --agent 는 시작 역할을 적용하고 모르는 역할을 거부한다", async () => {
    const workspace = makeWorkspace()
    const result = await runCli(workspace, ["session", "--agent", "explorer", "--no-tui"], {
      input: "/agents\n/quit\n",
    })
    expect(result.code).toBe(0)
    expect(result.stdout).toContain("에이전트: explorer")
    expect(result.stdout).toContain("현재 에이전트: explorer")

    const bad = await runCli(workspace, ["session", "--agent", "nope", "--no-tui"])
    expect(bad.code).not.toBe(0)
    expect(bad.stderr).toContain("알 수 없는 에이전트 역할")
  })

  test("session 종료 시 다시 열 수 있는 명령을 남긴다", async () => {
    const workspace = makeWorkspace()
    const result = await runCli(workspace, ["session", "--no-tui"], { input: "/quit\n" })
    expect(result.code).toBe(0)
    expect(result.stdout).toMatch(/세션을 다시 열려면: croakcode resume --session ses_[0-9a-z-]+/)
  })

  test("resume 종료 시 같은 세션 id로 다시 여는 명령을 남긴다", async () => {
    const workspace = makeWorkspace()
    const id = seedHistory(workspace)
    const result = await runCli(workspace, ["resume", "--session", id, "--no-tui"], { input: "/quit\n" })
    expect(result.code).toBe(0)
    expect(result.stdout).toContain(`세션을 다시 열려면: croakcode resume --session ${id}`)
  })

  test("resume --agent 는 역할을 저장하고 다음 재개에 이어간다", async () => {
    const workspace = makeWorkspace()
    const id = seedHistory(workspace)
    const first = await runCli(workspace, ["resume", "--session", id, "--agent", "planner", "--no-tui"], {
      input: "/agents\n/quit\n",
    })
    expect(first.code).toBe(0)
    expect(first.stdout).toContain("현재 에이전트: planner")

    const db = openSessions(workspace)
    try {
      const row = db.query("SELECT agent FROM sessions WHERE id = ?").get(id) as { agent: string }
      expect(row.agent).toBe("planner")
    } finally {
      db.close()
    }

    const second = await runCli(workspace, ["resume", "--session", id, "--no-tui"], {
      input: "/agents\n/quit\n",
    })
    expect(second.code).toBe(0)
    expect(second.stdout).toContain("현재 에이전트: planner")
  })

  test("저장된 세션이 없으면 resume --last 는 실패한다", async () => {
    const workspace = makeWorkspace()
    const result = await runCli(workspace, ["resume", "--last"])
    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain("저장된 세션이 없다")
  })

  test("resume --list 와 재개는 run 이력도 포함한다", async () => {
    const workspace = makeWorkspace()
    const id = seedRun(workspace)
    const listed = await runCli(workspace, ["resume", "--list"])
    expect(listed.code).toBe(0)
    expect(listed.stdout).toContain(id)

    const resumed = await runCli(workspace, ["resume", "--session", id, "--no-tui"], { input: "/quit\n" })
    expect(resumed.code).toBe(0)
    const db = openSessions(workspace)
    try {
      const row = db.query("SELECT status, kind FROM sessions WHERE id = ?").get(id) as {
        status: string
        kind: string
      }
      expect(row).toEqual({ status: "closed", kind: "run" })
    } finally {
      db.close()
    }
  })

  test("resume --fork 는 새 세션에 이력을 복제하고 원본을 보존한다", async () => {
    const workspace = makeWorkspace()
    const id = seedHistory(workspace)
    const result = await runCli(workspace, ["resume", "--session", id, "--fork", "--no-tui"], { input: "/quit\n" })
    expect(result.code).toBe(0)

    const db = openSessions(workspace)
    try {
      const forked = db.query("SELECT id FROM sessions WHERE parent_id = ?").all(id) as Array<{ id: string }>
      expect(forked).toHaveLength(1)
      const forkedId = forked[0]?.id as string
      expect(forkedId).not.toBe(id)
      const count = (sessionId: string) =>
        (db.query("SELECT COUNT(*) AS n FROM messages WHERE session_id = ?").get(sessionId) as { n: number }).n
      expect(count(id)).toBe(2)
      expect(count(forkedId)).toBe(2)
      const original = db.query("SELECT status, parent_id FROM sessions WHERE id = ?").get(id) as {
        status: string
        parent_id: string | null
      }
      expect(original).toEqual({ status: "closed", parent_id: null })
    } finally {
      db.close()
    }
  })

  test("resume --fork --at 은 지정한 메시지까지만 복제해 분기한다", async () => {
    const workspace = makeWorkspace()
    const id = seedHistory(workspace)
    const result = await runCli(workspace, ["resume", "--session", id, "--fork", "--at", "1", "--no-tui"], {
      input: "/quit\n",
    })
    expect(result.code).toBe(0)

    const db = openSessions(workspace)
    try {
      const forked = db.query("SELECT id FROM sessions WHERE parent_id = ?").all(id) as Array<{ id: string }>
      expect(forked).toHaveLength(1)
      const forkedId = forked[0]?.id as string
      const contents = (sessionId: string) =>
        (db.query("SELECT body FROM messages WHERE session_id = ? ORDER BY seq").all(sessionId) as Array<{ body: string }>)
          .map((row) => (JSON.parse(row.body) as { content: string }).content)
      expect(contents(forkedId)).toEqual(["안녕"])
      expect(contents(id)).toEqual(["안녕", "반가워"])
    } finally {
      db.close()
    }
  })

  test("resume --at 은 --fork 없이 쓰거나 범위를 벗어나면 거부한다", async () => {
    const workspace = makeWorkspace()
    const id = seedHistory(workspace)
    const withoutFork = await runCli(workspace, ["resume", "--session", id, "--at", "1", "--no-tui"])
    expect(withoutFork.code).not.toBe(0)
    expect(withoutFork.stderr).toContain("--fork")

    const outOfRange = await runCli(workspace, ["resume", "--session", id, "--fork", "--at", "3", "--no-tui"])
    expect(outOfRange.code).not.toBe(0)
    expect(outOfRange.stderr).toContain("--at 범위를 벗어났다")
  })

  test("resume 은 기존 croakcode DB 세션을 가져와 이어간다", async () => {
    const workspace = makeWorkspace()
    const id = seedLegacySession(workspace)
    const listed = await runCli(workspace, ["resume", "--list"])
    expect(listed.code).toBe(0)
    expect(listed.stdout).toContain(id)

    const resumed = await runCli(workspace, ["resume", "--session", id, "--no-tui"], { input: "/quit\n" })
    expect(resumed.code).toBe(0)
    const db = openSessions(workspace)
    try {
      const row = db.query("SELECT status, kind FROM sessions WHERE id = ?").get(id) as {
        status: string
        kind: string
      }
      expect(row).toEqual({ status: "closed", kind: "session" })
      const count = (db.query("SELECT COUNT(*) AS n FROM messages WHERE session_id = ?").get(id) as { n: number }).n
      expect(count).toBe(1)
    } finally {
      db.close()
    }

    const legacy = new Database(join(workspace, ".data", "croakcode", "croakcode.db"), { readonly: true })
    try {
      const count = (legacy.query("SELECT COUNT(*) AS n FROM message").get() as { n: number }).n
      expect(count).toBe(1)
    } finally {
      legacy.close()
    }
  })


  test("legacy 세션을 재개하면 새 메시지를 기존 DB에도 덧붙인다", async () => {
    startServer("success")
    const workspace = makeWorkspace()
    const id = seedLegacySession(workspace)
    const resumed = await runCli(workspace, ["resume", "--session", id, "--no-tui"], {
      input: "새 질문\n/quit\n",
    })
    expect(resumed.code).toBe(0)

    const legacy = new Database(join(workspace, ".data", "croakcode", "croakcode.db"), { readonly: true })
    try {
      const messages = legacy
        .query("SELECT data FROM message WHERE session_id = ? ORDER BY time_created, id")
        .all(id) as Array<{ data: string }>
      expect(messages.map((row) => (JSON.parse(row.data) as { role: string }).role)).toEqual([
        "user",
        "user",
        "assistant",
        "assistant",
      ])
      const parts = legacy
        .query("SELECT data FROM part WHERE session_id = ? ORDER BY time_created, id")
        .all(id) as Array<{ data: string }>
      const texts = parts
        .map((row) => JSON.parse(row.data) as { type?: string; text?: string })
        .filter((part) => part.type === "text")
        .map((part) => part.text)
      expect(texts).toContain("기존 대화")
      expect(texts).toContain("새 질문")
      expect(texts).toContain(KOREAN_REPLY)
    } finally {
      legacy.close()
    }

    const db = openSessions(workspace)
    try {
      const count = (db.query("SELECT COUNT(*) AS n FROM messages WHERE session_id = ?").get(id) as { n: number }).n
      expect(count).toBe(5)
    } finally {
      db.close()
    }
  })

  test("legacy DB가 있으면 새 next 세션도 자동으로 기존 DB에 mirror 한다", async () => {
    startServer("success")
    try {
      const workspace = makeWorkspace()
      seedLegacySession(workspace)
      const result = await runCli(workspace, ["session", "--name", "자동 미러", "--no-tui"], {
        input: "새 세션 질문\n/quit\n",
      })
      expect(result.code).toBe(0)

      const legacy = new Database(join(workspace, ".data", "croakcode", "croakcode.db"), { readonly: true })
      try {
        const session = legacy.query("SELECT id FROM session WHERE title = ?").get("새 세션 질문") as { id: string } | null
        expect(session).not.toBeNull()
        const messages = legacy
          .query("SELECT data FROM message WHERE session_id = ? ORDER BY time_created, id")
          .all(session?.id ?? "") as Array<{ data: string }>
        expect(messages.map((row) => (JSON.parse(row.data) as { role: string }).role)).toEqual([
          "user",
          "assistant",
          "assistant",
        ])
        const original = legacy.query("SELECT COUNT(*) AS n FROM message WHERE session_id = ?").get("ses_legacy_cli") as {
          n: number
        }
        expect(original.n).toBe(1)
      } finally {
        legacy.close()
      }
    } finally {
      stopServer()
    }
  })

  test("resume 한 next 세션도 legacy DB로 seed·mirror 한다", async () => {
    startServer("success")
    try {
      const workspace = makeWorkspace()
      seedLegacySession(workspace)
      const id = seedHistory(workspace)
      const resumed = await runCli(workspace, ["resume", "--session", id, "--no-tui"], {
        input: "이어 질문\n/quit\n",
      })
      expect(resumed.code).toBe(0)

      const legacy = new Database(join(workspace, ".data", "croakcode", "croakcode.db"), { readonly: true })
      try {
        const messages = legacy
          .query("SELECT data FROM message WHERE session_id = ? ORDER BY time_created, id")
          .all(id) as Array<{ data: string }>
        expect((JSON.parse(messages[0]?.data ?? "{}") as { role?: string }).role).toBe("user")
        const parts = legacy
          .query("SELECT data FROM part WHERE session_id = ? ORDER BY time_created, id")
          .all(id) as Array<{ data: string }>
        const texts = parts
          .map((row) => JSON.parse(row.data) as { type?: string; text?: string })
          .filter((part) => part.type === "text")
          .map((part) => part.text)
        expect(texts).toContain("안녕")
        expect(texts).toContain("반가워")
        expect(texts).toContain("이어 질문")
      } finally {
        legacy.close()
      }
    } finally {
      stopServer()
    }
  })

  test("legacy 세션 포크도 새 legacy 세션으로 mirror 한다", async () => {
    const workspace = makeWorkspace()
    const id = seedLegacySession(workspace)
    const forked = await runCli(workspace, ["resume", "--session", id, "--fork", "--at", "1", "--no-tui"], {
      input: "/quit\n",
    })
    expect(forked.code).toBe(0)

    const legacy = new Database(join(workspace, ".data", "croakcode", "croakcode.db"), { readonly: true })
    try {
      const session = legacy
        .query("SELECT id FROM session WHERE parent_id = ?")
        .get(id) as { id: string } | null
      expect(session).not.toBeNull()
      const messages = legacy
        .query("SELECT data FROM message WHERE session_id = ? ORDER BY time_created, id")
        .all(session?.id ?? "") as Array<{ data: string }>
      expect(messages.map((row) => (JSON.parse(row.data) as { role: string }).role)).toEqual(["user"])
      const parts = legacy
        .query("SELECT data FROM part WHERE session_id = ? ORDER BY time_created, id")
        .all(session?.id ?? "") as Array<{ data: string }>
      expect(parts.map((row) => (JSON.parse(row.data) as { text?: string }).text)).toContain("기존 대화")
    } finally {
      legacy.close()
    }
  })

  test("CROAKCODE_LEGACY_WRITE=0 이면 legacy mirror 를 하지 않는다", async () => {
    startServer("success")
    try {
      const workspace = makeWorkspace()
      seedLegacySession(workspace)
      const result = await runCli(workspace, ["session", "--name", "미러 없음", "--no-tui"], {
        input: "질문\n/quit\n",
        env: { CROAKCODE_LEGACY_WRITE: "0" },
      })
      expect(result.code).toBe(0)
      const legacy = new Database(join(workspace, ".data", "croakcode", "croakcode.db"), { readonly: true })
      try {
        const count = (legacy.query("SELECT COUNT(*) AS n FROM session").get() as { n: number }).n
        expect(count).toBe(1)
      } finally {
        legacy.close()
      }
    } finally {
      stopServer()
    }
  })

  test("legacy 세션의 undo/redo 를 기존 DB에 반영한다", async () => {
    startServer("success")
    try {
      const workspace = makeWorkspace()
      const id = seedLegacySession(workspace)
      const resumed = await runCli(workspace, ["resume", "--session", id, "--no-tui"], {
        input: "새 질문\n/undo\n/redo\n/quit\n",
      })
      expect(resumed.code).toBe(0)

      const legacy = new Database(join(workspace, ".data", "croakcode", "croakcode.db"), { readonly: true })
      try {
        const messages = legacy
          .query("SELECT data FROM message WHERE session_id = ? ORDER BY time_created, id")
          .all(id) as Array<{ data: string }>
        expect(messages.map((row) => (JSON.parse(row.data) as { role: string }).role)).toEqual([
          "user",
          "user",
          "assistant",
          "assistant",
        ])
        const parts = legacy
          .query("SELECT data FROM part WHERE session_id = ? ORDER BY time_created, id")
          .all(id) as Array<{ data: string }>
        const texts = parts
          .map((row) => JSON.parse(row.data) as { type?: string; text?: string })
          .filter((part) => part.type === "text")
          .map((part) => part.text)
        expect(texts.filter((text) => text === "기존 대화")).toHaveLength(1)
        expect(texts).toContain("새 질문")
      } finally {
        legacy.close()
      }
    } finally {
      stopServer()
    }
  })

  test("write 도구는 permit 검증 후 파일을 쓴다", async () => {
    startServer("write")
    try {
      const workspace = makeWorkspace()
      const result = await runCli(workspace, ["session", "--no-tui"], { input: "OUT.md 만들어줘\n" })
      expect(result.code).toBe(0)
      expect(readFileSync(join(workspace, "OUT.md"), "utf8")).toBe("written by tool\n")
      expect(lastPermit.tool).toBe("write")
      expect(lastPermit.argsHash).toBe(
        sha256Hex(canonicalJson({ filePath: "OUT.md", content: "written by tool\n" })),
      )
    } finally {
      stopServer()
    }
  })

  test("write permit 실패 시 파일을 만들지 않는다", async () => {
    startServer("writePermit503")
    try {
      const workspace = makeWorkspace()
      const result = await runCli(workspace, ["session", "--no-tui"], { input: "OUT.md 만들어줘\n" })
      expect(result.code).toBe(0)
      expect(existsSync(join(workspace, "OUT.md"))).toBe(false)
      expect(lastPermit.calls).toBe(1)
    } finally {
      stopServer()
    }
  })

  test("비밀 경로 write 는 permit 전에 거부한다", async () => {
    startServer("writeEnv")
    try {
      const workspace = makeWorkspace()
      const result = await runCli(workspace, ["session", "--no-tui"], { input: "비밀 파일 써줘\n" })
      expect(result.code).toBe(0)
      expect(existsSync(join(workspace, SECRET_FILENAME))).toBe(false)
      expect(lastPermit.calls).toBe(0)
    } finally {
      stopServer()
    }
  })

  test("로컬 정책이 write 를 금지하면 permit 을 요청하지 않는다", async () => {
    startServer("write")
    try {
      const workspace = makeWorkspace()
      const result = await runCli(workspace, ["session", "--no-tui"], { input: "OUT.md 만들어줘\n", deny: ["write"] })
      expect(result.code).toBe(0)
      expect(existsSync(join(workspace, "OUT.md"))).toBe(false)
      expect(lastPermit.calls).toBe(0)
    } finally {
      stopServer()
    }
  })

  test("edit 도구는 permit 검증 후 문자열을 바꾼다", async () => {
    startServer("edit")
    try {
      const workspace = makeWorkspace()
      writeFileSync(join(workspace, "EDIT.md"), "alpha beta alpha\n")
      const result = await runCli(workspace, ["session", "--no-tui"], { input: "beta 를 고쳐줘\n" })
      expect(result.code).toBe(0)
      expect(readFileSync(join(workspace, "EDIT.md"), "utf8")).toBe("alpha BETA alpha\n")
      expect(lastPermit.tool).toBe("edit")
      expect(lastPermit.argsHash).toBe(
        sha256Hex(
          canonicalJson({ filePath: "EDIT.md", oldString: "beta", newString: "BETA", replaceAll: false }),
        ),
      )
    } finally {
      stopServer()
    }
  })

  test("mismatched filename cannot read other file", async () => {
    startServer("success")
    try {
      const workspace = makeWorkspace()
      const result = await runCli(workspace, ["run", "OTHER.md"])
      expect(result.code).not.toBe(0)
      const db = openSessions(workspace)
      try {
        const session = db.query("SELECT id, status, error FROM sessions").get() as { id: string; status: string; error: string | null }
        expect(session.status).toBe("error")
        const rows = db.query("SELECT body FROM messages WHERE session_id = ? ORDER BY seq").all(session.id) as Array<{ body: string }>
        const tool = rows.map((r) => JSON.parse(r.body) as Record<string, unknown>).find((m) => m.role === "tool")
        expect(tool).toBeDefined()
        expect(String(tool?.content)).not.toContain(OTHER_MARKER)
      } finally {
        db.close()
      }
    } finally {
      stopServer()
    }
  })
})
