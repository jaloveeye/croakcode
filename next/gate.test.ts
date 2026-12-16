import { describe, expect, test } from "bun:test"
import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto"
import { authorizeAnyTool, authorizeRead, authorizeTool, canonicalJson, GATE_CLIENT_VERSION, type Gate, type PermitTool } from "./gate"
import { VERSION } from "./version"

const ids = { sid: "sid-1", rid: "rid-1", pid: "pid-1" }
const keys = generateKeyPairSync("ed25519")
const otherKeys = generateKeyPairSync("ed25519")

function b64url(value: Buffer): string {
  return value.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

function hashArgs(args: Record<string, unknown>): string {
  return createHash("sha256").update(canonicalJson(args), "utf8").digest("hex")
}

function permit(
  tool: string,
  args: Record<string, unknown>,
  overrides: Record<string, unknown> = {},
  privateKey: KeyObject = keys.privateKey,
): string {
  const now = Date.now()
  const payload = {
    aud: "croakcode",
    sid: ids.sid,
    pid: ids.pid,
    rid: ids.rid,
    tool,
    args: hashArgs(args),
    nonce: `nonce-${Math.random()}`,
    iat: now,
    exp: now + 30_000,
    rev: 0,
    ...overrides,
  }
  const segment = b64url(Buffer.from(JSON.stringify(payload), "utf8"))
  const signature = sign(null, Buffer.from(segment, "ascii"), privateKey)
  return `${segment}.${b64url(signature)}`
}

function gateFor(makeToken: (body: Record<string, unknown>) => string): Gate & { calls: unknown[] } {
  const calls: unknown[] = []
  return {
    publicKey: keys.publicKey,
    calls,
    async post(route, body) {
      calls.push({ route, body })
      return new Response(JSON.stringify({ token: makeToken(body as Record<string, unknown>) }), { status: 200 })
    },
  }
}

function gateReturning(response: Response): Gate {
  return { publicKey: keys.publicKey, async post() { return response } }
}

async function expectCode(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toThrow(code)
}

describe("gate permit", () => {
  test("서명·인자·nonce가 맞는 permit을 통과시킨다", async () => {
    const args = { filePath: "a.txt", offset: 5000, limit: 2000 }
    const gate = gateFor((body) => permit(body.tool as PermitTool, args))
    const claimed: string[] = []
    await authorizeTool(gate, ids, "read", args, (nonce) => {
      claimed.push(nonce)
      return true
    })
    expect(gate.calls).toHaveLength(1)
    expect(claimed).toHaveLength(1)
  })

  test("read offset은 2000을 넘어도 되지만 limit은 넘을 수 없다", async () => {
    const args = { filePath: "a.txt", offset: 3000, limit: 2000 }
    await authorizeTool(gateFor(() => permit("read", args)), ids, "read", args, () => true)
    await expectCode(
      authorizeTool(gateFor(() => ""), ids, "read", { filePath: "a.txt", limit: 2001 }, () => true),
      "permit_malformed",
    )
    await expectCode(
      authorizeTool(gateFor(() => ""), ids, "read", { filePath: "a.txt", offset: 0 }, () => true),
      "permit_malformed",
    )
  })

  test("서명이 틀리거나 payload가 깨진 permit을 거부한다", async () => {
    const args = { filePath: "a.txt" }
    await expectCode(
      authorizeTool(gateFor(() => permit("read", args, {}, otherKeys.privateKey)), ids, "read", args, () => true),
      "permit_signature",
    )
    for (const token of ["", "one", "one.two.three", "!!!.???", `${b64url(Buffer.from("not-json"))}.AAAA`]) {
      await expectCode(authorizeTool(gateFor(() => token), ids, "read", args, () => true), "permit_")
    }
    await expectCode(
      authorizeTool(gateFor(() => permit("read", args, { aud: "other" })), ids, "read", args, () => true),
      "permit_mismatch",
    )
  })

  test("sid/pid/rid/tool/args 불일치를 거부한다", async () => {
    const args = { filePath: "a.txt" }
    for (const overrides of [{ sid: "other" }, { pid: "other" }, { rid: "other" }, { tool: "glob" }, { args: "other" }]) {
      await expectCode(
        authorizeTool(gateFor(() => permit("read", args, overrides)), ids, "read", args, () => true),
        "permit_mismatch",
      )
    }
  })

  test("TTL·시계 오차·만료를 검사한다", async () => {
    const args = { filePath: "a.txt" }
    const now = Date.now()
    for (const overrides of [
      { iat: now, exp: now + 60_001 },
      { iat: now, exp: now - 1 },
      { iat: now + 31_000, exp: now + 40_000 },
      { iat: now - 40_000, exp: now - 31_000 },
    ]) {
      await expectCode(
        authorizeTool(gateFor(() => permit("read", args, overrides)), ids, "read", args, () => true),
        "permit_",
      )
    }
  })

  test("nonce 재사용과 저장소 오류를 거부한다", async () => {
    const args = { filePath: "a.txt" }
    const gate = gateFor(() => permit("read", args))
    await expectCode(authorizeTool(gate, ids, "read", args, () => false), "permit_replayed")
    await expectCode(
      authorizeTool(gate, ids, "read", args, () => {
        throw new Error("db down")
      }),
      "permit_nonce_unavailable",
    )
  })

  test("canonical JSON은 키 순서와 무관하고, 임의 도구 인자 전체를 해시한다", async () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}')
    const args = { numResults: 2, query: "서울 날씨" }
    const gate = gateFor((body) => permit(body.tool as string, args))
    const permitPayload = await authorizeAnyTool(gate, ids, "websearch", args, () => true)
    expect(permitPayload.tool).toBe("websearch")
    const body = gate.calls[0] as { body: { tool: string; args: string } }
    expect(body.body.tool).toBe("websearch")
    expect(body.body.args).toBe(hashArgs(args))
  })

  test("도구별 인자 모양을 엄격히 검사한다", async () => {
    const gate = gateFor(() => "")
    const bad: Array<[PermitTool, Record<string, unknown>]> = [
      ["read", { filePath: "a.txt", extra: true }],
      ["read", { filePath: 1 }],
      ["read", {}],
      ["write", { filePath: "a.txt" }],
      ["edit", { filePath: "a.txt", oldString: "a", newString: "b" }],
      ["edit", { filePath: "a.txt", oldString: "", newString: "b", replaceAll: false }],
      ["glob", { pattern: "" }],
      ["glob", { pattern: "a", path: "" }],
      ["grep", { pattern: "a", path: 1 }],
      ["shell", { command: "git" }],
      ["shell", { command: "git", args: [1] }],
      ["apply_patch", { patchText: "  " }],
      ["shell", { command: "", args: [] }],
      ["lsp", { operation: "hover", filePath: "" }],
      ["lsp", { operation: "hover", filePath: "a.txt", line: 0 }],
      ["lsp", { operation: "hover", filePath: "a.txt", query: 1 }],
      ["lsp", { operation: "hover", filePath: "a.txt", extra: true }],
    ]
    for (const [tool, args] of bad) {
      await expectCode(authorizeTool(gate, ids, tool, args, () => true), "permit_malformed")
    }
    expect(gate.calls).toHaveLength(0)
  })

  test("게이트 응답 오류를 구분한다", async () => {
    const args = { filePath: "a.txt" }
    await expectCode(authorizeTool(gateReturning(new Response("no", { status: 403 })), ids, "read", args, () => true), "permit_denied")
    await expectCode(authorizeTool(gateReturning(new Response("no", { status: 500 })), ids, "read", args, () => true), "permit_unavailable")
    await expectCode(authorizeTool(gateReturning(new Response("not json", { status: 200 })), ids, "read", args, () => true), "permit_malformed")
    await expectCode(authorizeTool(gateReturning(new Response("{}", { status: 200 })), ids, "read", args, () => true), "permit_malformed")
    await expectCode(
      authorizeTool(
        { publicKey: keys.publicKey, async post() { throw new Error("offline") } },
        ids,
        "read",
        args,
        () => true,
      ),
      "permit_unavailable",
    )
  })

  test("authorizeRead는 read permit을 요청한다", async () => {
    const args = { filePath: "a.txt" }
    const gate = gateFor(() => permit("read", args))
    await authorizeRead(gate, ids, args, () => true)
    expect((gate.calls[0] as { body: { tool: string } }).body.tool).toBe("read")
  })
})

describe("gate client version", () => {
  test("게이트에는 배포 버전을 보낸다", () => {
    expect(GATE_CLIENT_VERSION).toBe(VERSION)
  })
})
