import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const ENTRY = join(import.meta.dir, "cli.ts")
const ACCESS_TOKEN = "console-access-secret"
const REFRESH_TOKEN = "console-refresh-secret"

let root = ""
let server: ReturnType<typeof Bun.serve> | null = null
let baseUrl = ""

function env(extra: Record<string, string> = {}): Record<string, string> {
  return {
    ...process.env,
    HOME: root,
    XDG_DATA_HOME: join(root, ".data"),
    XDG_CONFIG_HOME: join(root, ".xdg-config"),
    XDG_CACHE_HOME: join(root, ".xdg-cache"),
    CROAK_CONFIG_DIR: join(root, ".config", "croak"),
    TMPDIR: root,
    ...extra,
  } as Record<string, string>
}

async function run(
  args: string[],
  options: { input?: string; extraEnv?: Record<string, string> } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn([process.execPath, ENTRY, ...args], {
    cwd: root,
    env: env(options.extraEnv),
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

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "croak-next-parity-"))
  mkdirSync(root, { recursive: true })
  server = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      const bearer = request.headers.get("authorization")
      if (url.pathname === "/auth/device/code") {
        return Response.json({
          device_code: "device-code",
          user_code: "ABCD-EFGH",
          verification_uri_complete: "/device?user_code=ABCD-EFGH",
          expires_in: 30,
          interval: 0,
        })
      }
      if (url.pathname === "/auth/device/token") {
        const body = (await request.json()) as Record<string, unknown>
        if (body.grant_type === "refresh_token") {
          if (body.refresh_token !== REFRESH_TOKEN) return Response.json({ error: "invalid_grant" }, { status: 400 })
          return Response.json({
            access_token: ACCESS_TOKEN,
            refresh_token: REFRESH_TOKEN,
            token_type: "Bearer",
            expires_in: 3600,
          })
        }
        return Response.json({
          access_token: ACCESS_TOKEN,
          refresh_token: REFRESH_TOKEN,
          token_type: "Bearer",
          expires_in: 3600,
        })
      }
      if (url.pathname === "/api/user") {
        if (bearer !== `Bearer ${ACCESS_TOKEN}`) return Response.json({ error: "unauthorized" }, { status: 401 })
        return Response.json({ id: "acc_1", email: "dev@example.com" })
      }
      if (url.pathname === "/api/orgs") {
        if (bearer !== `Bearer ${ACCESS_TOKEN}`) return Response.json({ error: "unauthorized" }, { status: 401 })
        return Response.json([
          { id: "org_1", name: "First Org" },
          { id: "org_2", name: "Second Org" },
        ])
      }
      return Response.json({ error: "not_found" }, { status: 404 })
    },
  })
  baseUrl = `http://127.0.0.1:${server.port}`
})

afterAll(() => {
  server?.stop(true)
  rmSync(root, { recursive: true, force: true })
})

describe("CLI parity: generate", () => {
  test("OpenAPI 3.1 문서와 x-codeSamples를 출력한다", async () => {
    const result = await run(["generate"])
    expect(result.code).toBe(0)
    const document = JSON.parse(result.stdout) as {
      openapi: string
      paths: Record<string, Record<string, { operationId?: string; "x-codeSamples"?: unknown[] }>>
      components: { schemas: Record<string, unknown> }
    }
    expect(document.openapi).toBe("3.1.0")
    expect(Object.keys(document.paths).length).toBeGreaterThan(40)
    const prompt = document.paths["/session/{id}/message"]?.post
    expect(prompt?.operationId).toBe("session.prompt")
    expect(Array.isArray(prompt?.["x-codeSamples"])).toBe(true)
    expect(JSON.stringify(prompt?.["x-codeSamples"])).toContain("createOpencodeClient")
    for (const path of Object.values(document.paths)) {
      for (const operation of Object.values(path)) {
        if (operation.operationId) expect(Array.isArray(operation["x-codeSamples"])).toBe(true)
      }
    }
    expect(result.stdout).not.toContain(ACCESS_TOKEN)

    const bash = await run(["completion"])
    expect(bash.code).toBe(0)
    expect(bash.stdout).toContain("console")
    expect(bash.stdout).toContain("generate")
    expect(bash.stdout).toContain("tui-thread")
  })
})

describe("CLI parity: tui-thread", () => {
  test("도움말과 잘못된 옵션을 세션 없이 처리한다", async () => {
    const help = await run(["tui-thread", "--help"])
    expect(help.code).toBe(0)
    expect(help.stdout).toContain("tui-thread [project]")
    expect(help.stdout).toContain("--continue")

    const bad = await run(["tui-thread", "--nope"])
    expect(bad.code).not.toBe(0)
    expect(bad.stderr).toContain("알 수 없는 tui-thread 옵션")
  })

  test("--fork 는 이어갈 세션 없이 쓸 수 없다", async () => {
    const result = await run(["tui-thread", "--fork"])
    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain("--fork 는 --continue 또는 --session")
  })

  test("명령이 아닌 첫 인자는 업스트림처럼 기본 TUI의 프로젝트 경로다", async () => {
    const project = await run(["definitely-missing-project"])
    expect(project.code).not.toBe(0)
    expect(project.stderr).toContain("프로젝트 경로를 찾을 수 없다")
  })
})

describe("CLI parity: console", () => {
  test("device 로그인 후 조직 조회·전환·열기·로그아웃", async () => {
    const login = await run(["console", "login", baseUrl, "--no-browser", "--json"], {
      extraEnv: { CROAK_CA_FILE: join(root, "missing-ca.crt") },
    })
    expect(login.code).toBe(0)
    expect(login.stderr).toContain("ABCD-EFGH")
    expect(login.stdout).not.toContain(ACCESS_TOKEN)
    expect(login.stdout).not.toContain(REFRESH_TOKEN)
    const account = JSON.parse(login.stdout) as { id: string; email: string; url: string; active_org_id: string }
    expect(account).toEqual({
      id: "acc_1",
      email: "dev@example.com",
      url: baseUrl,
      active_org_id: "org_1",
    })

    const file = join(root, ".data", "croakcode-next", "console.json")
    expect(existsSync(file)).toBe(true)
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(readFileSync(file, "utf8")).toContain(ACCESS_TOKEN)

    // 만료된 access token은 refresh token으로 갱신한 뒤 조직을 조회한다.
    const stale = JSON.parse(readFileSync(file, "utf8")) as {
      accounts: Array<{ access_token: string; token_expiry: number }>
    }
    stale.accounts[0]!.access_token = "stale-token"
    stale.accounts[0]!.token_expiry = 0
    writeFileSync(file, JSON.stringify(stale, null, 2))
    const orgs = await run(["console", "orgs", "--json"])
    expect(orgs.code).toBe(0)
    const groups = JSON.parse(orgs.stdout) as Array<{ account: { email: string }; orgs: Array<{ id: string }> }>
    expect(groups[0]?.orgs.map((org) => org.id)).toEqual(["org_1", "org_2"])
    expect(readFileSync(file, "utf8")).toContain(ACCESS_TOKEN)
    expect(readFileSync(file, "utf8")).not.toContain("stale-token")

    const switched = await run(["console", "switch", "--org", "org_2", "--json"])
    expect(switched.code).toBe(0)
    expect((JSON.parse(switched.stdout) as { org: { id: string } }).org.id).toBe("org_2")

    const listed = await run(["console", "orgs"])
    expect(listed.code).toBe(0)
    expect(listed.stdout).toContain("● Second Org")

    const opened = await run(["console", "open", "--json"])
    expect(opened.code).toBe(0)
    expect((JSON.parse(opened.stdout) as { url: string }).url).toBe(baseUrl)

    const logout = await run(["console", "logout", "dev@example.com", "--json"])
    expect(logout.code).toBe(0)
    expect((JSON.parse(logout.stdout) as { removed: { email: string } }).removed.email).toBe("dev@example.com")
    expect(readFileSync(file, "utf8")).not.toContain(ACCESS_TOKEN)

    const empty = await run(["console", "orgs", "--json"])
    expect(empty.code).toBe(0)
    expect(JSON.parse(empty.stdout)).toEqual([])
  })

  test("하위 명령 도움말과 빈 계정 동작", async () => {
    const help = await run(["console"])
    expect(help.code).toBe(0)
    expect(help.stdout).toContain("console <login|logout|switch|orgs|open>")

    const logout = await run(["console", "logout"])
    expect(logout.code).toBe(0)
    expect(logout.stdout).toContain("로그인한 콘솔 계정이 없다")

    const invalid = await run(["console", "login", "not a url", "--no-browser"])
    expect(invalid.code).not.toBe(0)
    expect(invalid.stderr).toContain("console_invalid_url")
  })
})
