import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Database } from "bun:sqlite"
import {
  addApprovalRule,
  addGlobalApprovalRule,
  addWorkspaceApprovalRule,
  claimNonce,
  clearApprovalRules,
  createHistoryStore,
  createStore,
  deleteHistory,
  exportHistory,
  exportHistoryV2,
  forkHistory,
  importHistory,
  importLegacyHistory,
  latestHistory,
  legacyMirrorFile,
  legacySessionFile,
  listApprovalRules,
  listEffectiveApprovalRules,
  listGlobalApprovalRules,
  listHistory,
  listWorkspaceApprovalRules,
  loadHistory,
  openDb,
  removeApprovalRule,
  statsHistory,
} from "./store"
import { toolAttemptID, UNRUN_RESULT, type Message } from "./chat"

let root = ""
let prev: string | undefined

const msg = (role: string, content: string): Message => ({ role, content }) as Message

/** upstream(croakcode) 형식의 session/message/part DB를 만든다. */
function seedLegacy(base: string, filename = "croakcode.db"): void {
  const dir = join(base, "croakcode")
  mkdirSync(dir, { recursive: true })
  const db = new Database(join(dir, filename), { create: true })
  try {
    db.exec(`
      CREATE TABLE session (
        id TEXT PRIMARY KEY, project_id TEXT, directory TEXT, title TEXT,
        time_created INTEGER, time_updated INTEGER
      );
      CREATE TABLE message (
        id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT
      );
      CREATE TABLE part (
        id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT
      );
    `)
    db.query("INSERT INTO session (id, project_id, directory, title, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?)").run(
      "ses_legacy",
      "prj_legacy",
      base,
      "기존 세션",
      1000,
      2000,
    )
    db.query("INSERT INTO message (id, session_id, time_created, data) VALUES (?, ?, ?, ?)").run(
      "msg_user",
      "ses_legacy",
      1000,
      JSON.stringify({ role: "user" }),
    )
    db.query("INSERT INTO part (id, message_id, session_id, time_created, data) VALUES (?, ?, ?, ?, ?)").run(
      "prt_user",
      "msg_user",
      "ses_legacy",
      1000,
      JSON.stringify({ type: "text", text: "안녕" }),
    )
    db.query("INSERT INTO message (id, session_id, time_created, data) VALUES (?, ?, ?, ?)").run(
      "msg_assistant",
      "ses_legacy",
      1001,
      JSON.stringify({ role: "assistant" }),
    )
    db.query("INSERT INTO part (id, message_id, session_id, time_created, data) VALUES (?, ?, ?, ?, ?)").run(
      "prt_text",
      "msg_assistant",
      "ses_legacy",
      1001,
      JSON.stringify({ type: "text", text: "파일을 읽는다" }),
    )
    db.query("INSERT INTO part (id, message_id, session_id, time_created, data) VALUES (?, ?, ?, ?, ?)").run(
      "prt_tool",
      "msg_assistant",
      "ses_legacy",
      1002,
      JSON.stringify({
        type: "tool",
        callID: "call_1",
        tool: "read",
        state: { status: "completed", input: { filePath: "README.md" }, output: "파일 내용" },
      }),
    )
  } finally {
    db.close()
  }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "croak-store-"))
  prev = process.env.XDG_DATA_HOME
  process.env.XDG_DATA_HOME = root
})

afterEach(() => {
  if (prev === undefined) delete process.env.XDG_DATA_HOME
  else process.env.XDG_DATA_HOME = prev
  rmSync(root, { recursive: true, force: true })
})

const loadedMessages = (id: string): Message[] => loadHistory(id)?.messages ?? []

describe("history store", () => {
  test("대화 이력을 저장하고 다시 불러온다", () => {
    const store = createHistoryStore(root)
    const id = store.id
    store.persist(msg("user", "안녕"))
    store.persist(msg("assistant", "반가워"))
    store.setStatus("closed")
    store.close()

    const loaded = loadHistory(id)
    expect(loaded).not.toBeNull()
    expect(loaded?.status).toBe("closed")
    expect(loaded?.cwd).toBe(root)
    expect(loaded?.messages.map((m) => m.content)).toEqual(["안녕", "반가워"])

    const rows = listHistory()
    expect(rows).toHaveLength(1)
    expect(rows[0]?.id).toBe(id)
    expect(rows[0]?.messages).toBe(2)
  })

  test("세션 제목을 저장하고 내보내기·목록·fork 에 반영한다", () => {
    const store = createHistoryStore(root, undefined, undefined, { title: "처음 제목" })
    store.persist(msg("user", "안녕"))
    store.setTitle("바뀐 제목")
    store.close()

    expect(loadHistory(store.id)?.title).toBe("바뀐 제목")
    expect(listHistory().find((row) => row.id === store.id)?.title).toBe("바뀐 제목")
    expect(exportHistoryV2(store.id)?.info.title).toBe("바뀐 제목")

    const forked = forkHistory(store.id, root)
    expect(forked.title).toBe("바뀐 제목")
    expect(loadHistory(forked.id)?.title).toBe("바뀐 제목")
  })

  test("미확정 도구 기록은 완료 메시지가 저장될 때만 지워진다", () => {
    const first = createHistoryStore(root)
    const id = first.id
    const attemptA = first.beginToolAttempt("read")
    const attemptB = first.beginToolAttempt("bash")
    expect(new Set(first.pendingTools().map((row) => row.id))).toEqual(new Set([attemptA, attemptB]))
    first.close()

    const store = createHistoryStore(root, id)
    try {
      const pending = store.pendingTools()
      expect(new Map(pending.map((row) => [row.id, row.tool]))).toEqual(new Map([[attemptA, "read"], [attemptB, "bash"]]))

      store.persistBatch([
        { role: "tool", content: "파일 내용", [toolAttemptID]: attemptA },
      ])
      expect(store.pendingTools().map((row) => row.id)).toEqual([attemptB])

      const reloaded = loadedMessages(id)
      expect(reloaded).toHaveLength(1)
      expect(JSON.stringify(reloaded)).not.toContain(toolAttemptID.toString())
      expect(JSON.stringify(reloaded)).not.toContain(attemptA)

      store.persist(msg("user", "계속"))
      expect(store.pendingTools().map((row) => row.id)).toEqual([attemptB])
    } finally {
      store.close()
    }
  })

  test("stats 는 assistant 메시지의 토큰·비용·도구·모델을 집계한다", () => {
    const store = createHistoryStore(root, undefined, "build")
    store.persist(msg("user", "해줘"))
    store.persist({
      role: "assistant",
      content: null,
      model: "croak",
      usage: { input: 100, output: 20, reasoning: 5, cache: { read: 30, write: 10 } },
      cost: 0.0015,
      tool_calls: [
        { id: "c1", type: "function", function: { name: "bash", arguments: "{}" } },
        { id: "c2", type: "function", function: { name: "read", arguments: "{}" } },
      ],
    })
    store.persist({
      role: "assistant",
      content: "끝",
      model: "other",
      usage: { input: 40, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
      cost: 0.0005,
    })
    store.persist(msg("tool", "ok"))
    store.setStatus("closed")
    store.close()

    const stats = statsHistory()
    expect(stats.messages).toBe(4)
    expect(stats.tokens).toEqual({
      input: 140,
      output: 30,
      reasoning: 5,
      cacheRead: 30,
      cacheWrite: 10,
      total: 170,
    })
    expect(stats.cost).toBeCloseTo(0.002)
    expect(stats.tools).toEqual({ bash: 1, read: 1 })
    expect(stats.models.croak).toEqual({ messages: 1, tokens: 120, cost: 0.0015 })
    expect(stats.models.other).toEqual({ messages: 1, tokens: 50, cost: 0.0005 })
  })

  test("stats 는 cwd 별로 집계하고 프로젝트로 거를 수 있다", () => {
    const other = join(root, "other")
    mkdirSync(other, { recursive: true })
    const first = createHistoryStore(root)
    first.persist(msg("user", "첫 질문"))
    first.persist({
      role: "assistant",
      content: "첫 응답",
      model: "croak",
      usage: { input: 100, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
      cost: 0.1,
      tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: "{}" } }],
    } as Message)
    first.setStatus("closed")
    first.close()

    const second = createHistoryStore(other)
    second.persist(msg("user", "둘째 질문"))
    second.persist({
      role: "assistant",
      content: "둘째 응답",
      model: "other",
      usage: { input: 30, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
      cost: 0.2,
      tool_calls: [{ id: "c2", type: "function", function: { name: "bash", arguments: "{}" } }],
    } as Message)
    second.setStatus("closed")
    second.close()

    const all = statsHistory()
    expect(all.projects).toHaveLength(2)
    expect(all.projects.find((project) => project.cwd === root)).toMatchObject({
      sessions: 1,
      messages: 2,
      runs: 0,
      cost: 0.1,
      tokens: { input: 100, output: 20, total: 120 },
      tools: { read: 1 },
      models: { croak: { messages: 1, tokens: 120, cost: 0.1 } },
    })
    expect(all.projects.find((project) => project.cwd === other)).toMatchObject({
      sessions: 1,
      messages: 2,
      cost: 0.2,
      tokens: { input: 30, output: 10, total: 40 },
      tools: { bash: 1 },
    })

    const filtered = statsHistory(undefined, other)
    expect(filtered.sessions).toBe(1)
    expect(filtered.messages).toBe(2)
    expect(filtered.cost).toBeCloseTo(0.2)
    expect(filtered.projects).toHaveLength(1)
    expect(filtered.projects[0]?.cwd).toBe(other)
  })

  test("이미지 첨부도 이력에 왕복 저장된다", () => {
    const image = { mime: "image/png", data: "AAAA", size: 3, filename: "dot.png" }
    const store = createHistoryStore(root)
    const id = store.id
    store.persist({ role: "user", content: "이 그림을 봐", images: [image] })
    store.persist(msg("assistant", "봤다"))
    store.close()

    const loaded = loadHistory(id)
    expect(loaded?.messages[0]?.content).toBe("이 그림을 봐")
    expect(loaded?.messages[0]?.images).toEqual([image])
    expect(loaded?.messages[1]?.images).toBeUndefined()
  })

  test("에이전트 역할은 저장·재개·포크에 이어지고 바꿀 수 있다", () => {
    const first = createHistoryStore(root, undefined, "planner")
    const id = first.id
    first.persist(msg("user", "계획"))
    first.setStatus("closed")
    first.close()

    expect(loadHistory(id)?.agent).toBe("planner")
    expect(listHistory().find((row) => row.id === id)?.agent).toBe("planner")

    const resumed = createHistoryStore(root, id)
    resumed.setAgent("explorer")
    resumed.close()
    expect(loadHistory(id)?.agent).toBe("explorer")

    const forked = forkHistory(id)
    expect(forked.agent).toBe("explorer")
    expect(loadHistory(forked.id)?.agent).toBe("explorer")

    const overridden = forkHistory(id, root, "tester")
    expect(overridden.agent).toBe("tester")
    expect(loadHistory(overridden.id)?.agent).toBe("tester")
    expect(loadHistory(id)?.agent).toBe("explorer")
  })

  test("permit nonce는 한 번만 사용할 수 있다", () => {
    const exp = Date.now() + 60_000
    expect(claimNonce("nonce-once", exp)).toBe(true)
    expect(claimNonce("nonce-once", exp)).toBe(false)
  })

  test("승인 규칙은 프로젝트별로 저장·갱신·삭제한다", () => {
    addApprovalRule(root, "read", "a.txt")
    addApprovalRule(root, "shell", "bun test")
    expect(listApprovalRules(root).map((rule) => [rule.permission, rule.pattern, rule.action])).toEqual([
      ["read", "a.txt", "allow"],
      ["shell", "bun test", "allow"],
    ])

    addApprovalRule(root, "read", "a.txt", "deny")
    const updated = listApprovalRules(root)
    expect(updated).toHaveLength(2)
    expect(updated[0]?.action).toBe("deny")

    expect(removeApprovalRule(root, updated[1]!.id)).toBe(true)
    expect(listApprovalRules(root).map((rule) => rule.pattern)).toEqual(["a.txt"])
    expect(clearApprovalRules(root)).toBe(1)
    expect(listApprovalRules(root)).toEqual([])
  })

  test("승인 규칙은 다른 프로젝트에 적용되지 않는다", () => {
    const other = join(root, "other")
    mkdirSync(other, { recursive: true })
    addApprovalRule(root, "read", "a.txt")
    expect(listApprovalRules(other)).toEqual([])
    expect(clearApprovalRules(other)).toBe(0)
    expect(listApprovalRules(root)).toHaveLength(1)
  })

  test("전역 승인 규칙은 모든 프로젝트에 적용되고 프로젝트 규칙이 덮는다", () => {
    const other = join(root, "other-global")
    mkdirSync(other, { recursive: true })
    addGlobalApprovalRule("read", "*.txt")
    addApprovalRule(root, "read", "blocked.txt", "deny")

    expect(listGlobalApprovalRules()).toContainEqual(
      expect.objectContaining({ permission: "read", pattern: "*.txt", scope: "global" }),
    )
    expect(listApprovalRules(other)).toEqual([])
    expect(listEffectiveApprovalRules(other)).toHaveLength(1)
    expect(listEffectiveApprovalRules(root).map((rule) => [rule.pattern, rule.action, rule.scope])).toEqual([
      ["*.txt", "allow", "global"],
      ["blocked.txt", "deny", "project"],
    ])

    const global = listGlobalApprovalRules()[0]!
    expect(removeApprovalRule(other, global.id, "global")).toBe(true)
    expect(listGlobalApprovalRules()).toEqual([])
    expect(listApprovalRules(root)).toHaveLength(1)
    expect(clearApprovalRules(root, "global")).toBe(0)
  })

  test("워크스페이스 승인 규칙은 그 디렉터리 세션에만 적용된다", () => {
    const workspace = join(root, "workspace")
    const other = join(root, "other-workspace")
    mkdirSync(workspace, { recursive: true })
    mkdirSync(other, { recursive: true })
    addWorkspaceApprovalRule(workspace, "read", "only-here.txt")
    addApprovalRule(root, "shell", "bun test")

    expect(listWorkspaceApprovalRules(workspace)).toContainEqual(
      expect.objectContaining({ permission: "read", pattern: "only-here.txt", scope: "workspace" }),
    )
    expect(listEffectiveApprovalRules(root, workspace).map((rule) => [rule.pattern, rule.scope])).toEqual([
      ["bun test", "project"],
      ["only-here.txt", "workspace"],
    ])
    expect(listEffectiveApprovalRules(root, other).map((rule) => rule.pattern)).toEqual(["bun test"])
    expect(listEffectiveApprovalRules(root).map((rule) => rule.pattern)).toEqual(["bun test"])

    const rule = listWorkspaceApprovalRules(workspace)[0]!
    expect(removeApprovalRule(root, rule.id, "workspace", workspace)).toBe(true)
    expect(listWorkspaceApprovalRules(workspace)).toEqual([])
    expect(clearApprovalRules(root, "workspace", workspace)).toBe(0)
  })

  test("run 저장소도 이력 목록과 재개 대상에 포함된다", () => {
    const store = createStore()
    store.persist(msg("user", "run"))
    store.setStatus("completed")
    store.close()

    const rows = listHistory()
    expect(rows).toHaveLength(1)
    expect(rows[0]?.id).toBe(store.sessionId)
    expect(rows[0]?.kind).toBe("run")
    expect(loadHistory(store.sessionId)?.messages.map((m) => m.content)).toEqual(["run"])
  })

  test("포크는 새 세션에 메시지를 복제하고 원본을 바꾸지 않는다", () => {
    const first = createHistoryStore(root)
    first.persist(msg("user", "하나"))
    first.persist(msg("assistant", "둘"))
    first.setStatus("closed")
    first.close()

    const forked = forkHistory(first.id)
    expect(forked.id).not.toBe(first.id)
    expect(forked.parentId).toBe(first.id)
    expect(forked.messages.map((m) => m.content)).toEqual(["하나", "둘"])

    const resumed = createHistoryStore(root, forked.id)
    resumed.persist(msg("user", "셋"))
    resumed.setStatus("closed")
    resumed.close()

    expect(loadHistory(first.id)?.messages.map((m) => m.content)).toEqual(["하나", "둘"])
    expect(loadHistory(forked.id)?.messages.map((m) => m.content)).toEqual(["하나", "둘", "셋"])
    expect(loadHistory(forked.id)?.parentId).toBe(first.id)
  })

  test("포크는 메시지 순번을 지정하면 그 지점까지만 복제해 분기한다", () => {
    const first = createHistoryStore(root)
    first.persist(msg("user", "하나"))
    first.persist(msg("assistant", "둘"))
    first.persist(msg("user", "셋"))
    first.setStatus("closed")
    first.close()

    const forked = forkHistory(first.id, undefined, undefined, 2)
    expect(forked.parentId).toBe(first.id)
    expect(forked.messages.map((m) => m.content)).toEqual(["하나", "둘"])
    expect(loadHistory(forked.id)?.messages.map((m) => m.content)).toEqual(["하나", "둘"])
    expect(loadHistory(first.id)?.messages.map((m) => m.content)).toEqual(["하나", "둘", "셋"])

    expect(() => forkHistory(first.id, undefined, undefined, 0)).toThrow("fork_point_invalid")
    expect(() => forkHistory(first.id, undefined, undefined, 4)).toThrow("fork_point_invalid")
  })

  test("기존 croakcode DB 세션을 읽고 next DB로 가져온다", () => {
    seedLegacy(root)

    const rows = listHistory()
    expect(rows.some((row) => row.id === "ses_legacy" && row.source === "legacy")).toBe(true)
    const loaded = loadHistory("ses_legacy")
    expect(loaded?.source).toBe("legacy")
    expect(loaded?.cwd).toBe(root)
    expect(loaded?.messages.map((m) => m.role)).toEqual(["user", "assistant", "tool"])
    expect(loaded?.messages[0]?.content).toBe("안녕")
    expect(loaded?.messages[1]?.tool_calls?.[0]?.function.name).toBe("read")
    expect(loaded?.messages[1]?.tool_calls?.[0]?.function.arguments).toBe(JSON.stringify({ filePath: "README.md" }))
    expect(loaded?.messages[2]).toMatchObject({ content: "파일 내용", tool_call_id: "call_1" })

    const imported = importLegacyHistory("ses_legacy", root)
    expect(imported?.source).toBe("next")
    expect(imported?.messages.map((m) => m.role)).toEqual(["user", "assistant", "tool"])

    const resumed = createHistoryStore(root, "ses_legacy")
    resumed.persist(msg("user", "이어서"))
    resumed.setStatus("closed")
    resumed.close()
    expect(loadHistory("ses_legacy")?.messages.map((m) => m.content).slice(-1)).toEqual(["이어서"])

    const legacy = new Database(join(root, "croakcode", "croakcode.db"), { readonly: true })
    try {
      const count = legacy.query("SELECT COUNT(*) AS n FROM message").get() as { n: number }
      expect(count.n).toBe(2)
    } finally {
      legacy.close()
    }
  })

  test("레거시 쓰기는 새 메시지만 기존 DB에 덧붙인다", () => {
    seedLegacy(root)
    importLegacyHistory("ses_legacy", root)
    const file = legacySessionFile("ses_legacy")
    expect(file).toBe(join(root, "croakcode", "croakcode.db"))

    const store = createHistoryStore(root, "ses_legacy", undefined, { legacyFile: file as string })
    store.persist(msg("user", "새 질문"))
    store.persist({
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: "call_new",
          type: "function",
          function: { name: "read", arguments: JSON.stringify({ filePath: "README.md" }) },
        },
      ],
    } as Message)
    store.persist({ role: "tool", content: "새 결과", tool_call_id: "call_new" } as Message)
    store.persist(msg("assistant", "완료"))
    store.close()

    const legacy = new Database(file as string, { readonly: true })
    try {
      const messages = legacy
        .query("SELECT data FROM message WHERE session_id = ? ORDER BY time_created, id")
        .all("ses_legacy") as Array<{ data: string }>
      expect(messages.map((row) => (JSON.parse(row.data) as { role: string }).role)).toEqual([
        "user",
        "assistant",
        "user",
        "assistant",
        "assistant",
      ])
      const parts = legacy
        .query("SELECT data FROM part WHERE session_id = ? ORDER BY time_created, id")
        .all("ses_legacy") as Array<{ data: string }>
      const parsed = parts.map((row) => JSON.parse(row.data) as Record<string, unknown>)
      expect(parsed.some((part) => part.type === "text" && part.text === "새 질문")).toBe(true)
      expect(parsed.some((part) => part.type === "text" && part.text === "완료")).toBe(true)
      expect(
        parsed.some(
          (part) =>
            part.type === "tool" &&
            (part.state as { status?: string; output?: string } | undefined)?.status === "completed" &&
            (part.state as { output?: string }).output === "새 결과",
        ),
      ).toBe(true)
    } finally {
      legacy.close()
    }
  })

  test("레거시 쓰기는 time_updated 가 있는 업스트림 스키마도 따른다", () => {
    const dir = join(root, "croakcode")
    mkdirSync(dir, { recursive: true })
    const file = join(dir, "croakcode.db")
    const legacy = new Database(file, { create: true })
    try {
      legacy.exec(`
        CREATE TABLE session (
          id TEXT PRIMARY KEY, project_id TEXT NOT NULL, workspace_id TEXT, parent_id TEXT,
          slug TEXT NOT NULL, directory TEXT NOT NULL, path TEXT, title TEXT NOT NULL, version TEXT NOT NULL,
          time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL
        );
        CREATE TABLE message (
          id TEXT PRIMARY KEY, session_id TEXT NOT NULL,
          time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL
        );
        CREATE TABLE part (
          id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL,
          time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL
        );
      `)
      legacy
        .query(
          "INSERT INTO session (id, project_id, slug, directory, title, version, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run("ses_full", "prj_full", "slug", root, "업스트림", "1.0.0", 1000, 1000)
    } finally {
      legacy.close()
    }

    expect(importLegacyHistory("ses_full", root)?.id).toBe("ses_full")
    const store = createHistoryStore(root, "ses_full", undefined, { legacyFile: file })
    store.persist(msg("user", "질문"))
    store.persist(msg("assistant", "답"))
    store.close()

    const check = new Database(file, { readonly: true })
    try {
      const rows = check
        .query("SELECT data, time_created AS created, time_updated AS updated FROM message ORDER BY time_created, id")
        .all() as Array<{ data: string; created: number; updated: number }>
      expect(rows.map((row) => (JSON.parse(row.data) as { role: string }).role)).toEqual(["user", "assistant"])
      expect(rows.every((row) => row.created > 0 && row.updated > 0)).toBe(true)
      const session = check.query("SELECT time_updated AS updated FROM session WHERE id = ?").get("ses_full") as {
        updated: number
      }
      expect(session.updated).toBeGreaterThan(1000)
    } finally {
      check.close()
    }
  })

  test("업스트림 project/session 필수 컬럼이 있는 DB에도 새 세션을 만든다", () => {
    const dir = join(root, "croakcode")
    mkdirSync(dir, { recursive: true })
    const file = join(dir, "croakcode.db")
    const legacy = new Database(file, { create: true })
    try {
      legacy.exec(`
        CREATE TABLE project (
          id TEXT PRIMARY KEY, worktree TEXT NOT NULL, vcs TEXT, name TEXT,
          sandboxes TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL
        );
        CREATE TABLE session (
          id TEXT PRIMARY KEY, project_id TEXT NOT NULL, workspace_id TEXT, parent_id TEXT,
          slug TEXT NOT NULL, directory TEXT NOT NULL, path TEXT, title TEXT NOT NULL, version TEXT NOT NULL,
          cost REAL NOT NULL DEFAULT 0,
          tokens_input INTEGER NOT NULL DEFAULT 0, tokens_output INTEGER NOT NULL DEFAULT 0,
          tokens_reasoning INTEGER NOT NULL DEFAULT 0, tokens_cache_read INTEGER NOT NULL DEFAULT 0,
          tokens_cache_write INTEGER NOT NULL DEFAULT 0,
          time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL
        );
        CREATE TABLE message (
          id TEXT PRIMARY KEY, session_id TEXT NOT NULL,
          time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL
        );
        CREATE TABLE part (
          id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL,
          time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL
        );
      `)
    } finally {
      legacy.close()
    }

    const store = createHistoryStore(root, undefined, "orchestrator", {
      legacyFile: file,
      legacyCreate: true,
      legacyTitle: "새 업스트림 세션",
    })
    const id = store.id
    store.persist(msg("user", "질문"))
    store.persist(msg("assistant", "답"))
    store.close()

    const check = new Database(file, { readonly: true })
    try {
      const project = check.query("SELECT worktree FROM project WHERE id = 'global'").get() as {
        worktree: string
      } | null
      expect(project).toEqual({ worktree: root })
      const session = check
        .query("SELECT project_id, directory, title, version FROM session WHERE id = ?")
        .get(id) as { project_id: string; directory: string; title: string; version: string } | null
      expect(session).toMatchObject({
        project_id: "global",
        directory: root,
        title: "새 업스트림 세션",
      })
      expect(session?.version).toBeTruthy()
      const count = (check.query("SELECT COUNT(*) AS n FROM message WHERE session_id = ?").get(id) as { n: number }).n
      expect(count).toBe(2)
    } finally {
      check.close()
    }
  })

  test("legacy DB가 있으면 새 next 세션도 자동으로 mirror 한다", () => {
    seedLegacy(root)
    const file = legacyMirrorFile()
    expect(file).toBe(join(root, "croakcode", "croakcode.db"))

    const store = createHistoryStore(root, undefined, "orchestrator", {
      legacyFile: file as string,
      legacyCreate: true,
      legacyTitle: "미러 세션",
    })
    const id = store.id
    store.persist(msg("user", "미러 질문"))
    store.persist(msg("assistant", "미러 답"))
    store.close()

    const legacy = new Database(file as string, { readonly: true })
    try {
      const session = legacy
        .query("SELECT directory, title FROM session WHERE id = ?")
        .get(id) as { directory: string; title: string } | null
      expect(session).toEqual({ directory: root, title: "미러 세션" })
      const messages = legacy
        .query("SELECT data FROM message WHERE session_id = ? ORDER BY time_created, id")
        .all(id) as Array<{ data: string }>
      expect(messages.map((row) => (JSON.parse(row.data) as { role: string }).role)).toEqual(["user", "assistant"])
      const original = legacy.query("SELECT COUNT(*) AS n FROM message WHERE session_id = ?").get("ses_legacy") as {
        n: number
      }
      expect(original.n).toBe(2)
    } finally {
      legacy.close()
    }
  })

  test("새 legacy 세션을 만들 때 기존 이력을 seed 하고 이어 쓴다", () => {
    seedLegacy(root)
    const file = legacyMirrorFile() as string
    const store = createHistoryStore(root, undefined, "orchestrator", {
      legacyFile: file,
      legacyCreate: true,
      legacySeed: [msg("user", "이전 질문"), msg("assistant", "이전 답")],
    })
    const id = store.id
    store.persist(msg("user", "새 질문"))
    store.close()

    const legacy = new Database(file, { readonly: true })
    try {
      const messages = legacy
        .query("SELECT data FROM message WHERE session_id = ? ORDER BY time_created, id")
        .all(id) as Array<{ data: string }>
      expect(messages.map((row) => (JSON.parse(row.data) as { role: string }).role)).toEqual([
        "user",
        "assistant",
        "user",
      ])
    } finally {
      legacy.close()
    }
  })

  test("undo/redo 는 legacy 접미사를 교체하고 compact 는 전체를 다시 쓴다", () => {
    seedLegacy(root)
    const file = legacyMirrorFile() as string
    const store = createHistoryStore(root, undefined, "orchestrator", { legacyFile: file, legacyCreate: true })
    const id = store.id
    const q1 = msg("user", "질문1")
    const a1 = msg("assistant", "답1")
    const q2 = msg("user", "질문2")
    const a2 = msg("assistant", "답2")
    store.persist(q1)
    store.persist(a1)
    store.persist(q2)
    store.persist(a2)

    const read = (): Array<{ id: string; role: string }> => {
      const legacy = new Database(file, { readonly: true })
      try {
        return (
          legacy.query("SELECT id, data FROM message WHERE session_id = ? ORDER BY time_created, id").all(id) as Array<{
            id: string
            data: string
          }>
        ).map((row) => ({ id: row.id, role: (JSON.parse(row.data) as { role: string }).role }))
      } finally {
        legacy.close()
      }
    }

    const before = read()
    expect(before.map((row) => row.role)).toEqual(["user", "assistant", "user", "assistant"])

    store.replace([q1, a1], "undo")
    const undone = read()
    expect(undone.map((row) => row.role)).toEqual(["user", "assistant"])
    expect(undone.map((row) => row.id)).toEqual(before.slice(0, 2).map((row) => row.id))

    store.replace([q1, a1, q2, a2], "redo")
    const redone = read()
    expect(redone.map((row) => row.role)).toEqual(["user", "assistant", "user", "assistant"])
    expect(redone.slice(0, 2).map((row) => row.id)).toEqual(before.slice(0, 2).map((row) => row.id))

    store.replace([msg("user", "[요약]"), msg("assistant", "계속")], "compact")
    const compacted = read()
    expect(compacted.map((row) => row.role)).toEqual(["user", "assistant"])
    expect(compacted.map((row) => row.id)).not.toContain(before[0]?.id)
    store.close()
  })

  test("설치본 DB가 없으면 소스 실행용 croakcode-local.db를 읽는다", () => {
    seedLegacy(root, "croakcode-local.db")
    expect(loadHistory("ses_legacy")?.source).toBe("legacy")
    expect(listHistory().some((row) => row.id === "ses_legacy")).toBe(true)
  })

  test("기존 croakcode DB 세션도 포크할 수 있다", () => {
    seedLegacy(root)
    const forked = forkHistory("ses_legacy", root)
    expect(forked.id).not.toBe("ses_legacy")
    expect(forked.parentId).toBe("ses_legacy")
    expect(loadHistory(forked.id)?.source).toBe("next")
    expect(loadHistory(forked.id)?.messages.map((m) => m.role)).toEqual(["user", "assistant", "tool"])
    expect(loadHistory("ses_legacy")?.source).toBe("legacy")
  })

  test("latestHistory 는 가장 최근 세션을 돌려준다", () => {
    const first = createHistoryStore(root)
    first.persist(msg("user", "첫째"))
    first.setStatus("closed")
    first.close()
    const second = createHistoryStore(root)
    second.persist(msg("user", "둘째"))
    second.setStatus("closed")
    second.close()

    expect(listHistory().map((r) => r.id)).toEqual([second.id, first.id])
    expect(latestHistory()?.id).toBe(second.id)
    expect(latestHistory()?.messages[0]?.content).toBe("둘째")
  })

  test("기존 id 로 이어 쓰면 seq 와 메시지가 보존된다", () => {
    const first = createHistoryStore(root)
    const id = first.id
    first.persist(msg("user", "하나"))
    first.close()

    const resumed = createHistoryStore(root, id)
    expect(resumed.id).toBe(id)
    resumed.persist(msg("assistant", "둘"))
    resumed.setStatus("closed")
    resumed.close()

    expect(loadHistory(id)?.messages.map((m) => m.content)).toEqual(["하나", "둘"])
  })

  test("replace 는 이력을 통째로 교체하고 seq 를 다시 매긴다", () => {
    const store = createHistoryStore(root)
    const id = store.id
    store.persist(msg("user", "하나"))
    store.persist(msg("assistant", "둘"))
    store.persist(msg("user", "셋"))
    store.replace([msg("user", "남김")])
    store.persist(msg("assistant", "이어짐"))
    store.setStatus("closed")
    store.close()

    expect(loadedMessages(id).map((m) => m.content)).toEqual(["남김", "이어짐"])
    expect(listHistory().find((row) => row.id === id)?.messages).toBe(2)
  })

  test("없는 id 로 재개하면 거부한다", () => {
    expect(() => createHistoryStore(root, "ses_missing")).toThrow("history_not_found")
  })

  test("export/import 는 메시지와 이미지를 왕복 보존한다", () => {
    const store = createHistoryStore(root)
    const id = store.id
    const image = { mime: "image/png", data: "AAAA", size: 3, filename: "dot.png" }
    store.persist(msg("user", "안녕"))
    store.persist({ role: "user", content: "그림", images: [image] })
    store.persist({ role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: "{}" } }] } as Message)
    store.persist({ role: "tool", content: UNRUN_RESULT, tool_call_id: "c1", unrunReason: "로컬 읽기 거부" })
    store.setStatus("closed")
    store.close()

    const data = exportHistory(id)
    expect(data?.version).toBe(1)
    expect(data?.info.id).toBe(id)
    expect(data?.messages).toHaveLength(4)

    const imported = importHistory({ ...data, info: { ...data?.info, id: "ses_imported" } }, root)
    expect(imported.id).toBe("ses_imported")
    expect(loadedMessages(imported.id)).toEqual(data?.messages)
    expect(loadedMessages(imported.id)[1]?.images).toEqual([image])
  })

  test("export v2 는 upstream MessageV2 형식으로 내보내고 다시 가져온다", () => {
    const store = createHistoryStore(root)
    const id = store.id
    store.persist(msg("user", "안녕"))
    store.persist({
      role: "assistant",
      content: null,
      tool_calls: [{ id: "call_1", type: "function", function: { name: "read", arguments: JSON.stringify({ filePath: "a.txt" }) } }],
    } as Message)
    store.persist({ role: "tool", content: "파일 내용", tool_call_id: "call_1" } as Message)
    store.persist(msg("assistant", "읽었다"))
    store.setStatus("closed")
    store.close()

    const data = exportHistoryV2(id)
    expect(data?.version).toBe(2)
    expect(data?.info.id).toBe(id)
    expect(data?.info.projectID).toBe("next")
    expect(data?.info.directory).toBe(root)
    expect(data?.info.title).toBe("안녕")
    expect(data?.messages).toHaveLength(3)

    const user = data!.messages[0]!
    expect(user.info.role).toBe("user")
    expect(user.parts[0]).toMatchObject({ type: "text", text: "안녕" })

    const toolTurn = data!.messages[1]!
    expect(toolTurn.info.role).toBe("assistant")
    expect(toolTurn.info.parentID).toBe(user.info.id)
    expect(toolTurn.parts[0]).toMatchObject({
      type: "tool",
      callID: "call_1",
      tool: "read",
      state: { status: "completed", output: "파일 내용", input: { filePath: "a.txt" } },
    })

    const imported = importHistory({ ...data, info: { ...data!.info, id: "ses_v2_imported" } }, root)
    expect(imported.id).toBe("ses_v2_imported")
    expect(imported.cwd).toBe(root)
    expect(loadedMessages(imported.id)).toEqual([
      { role: "user", content: "안녕" },
      {
        role: "assistant",
        content: null,
        tool_calls: [{ id: "call_1", type: "function", function: { name: "read", arguments: JSON.stringify({ filePath: "a.txt" }) } }],
      },
      { role: "tool", content: "파일 내용", tool_call_id: "call_1" },
      { role: "assistant", content: "읽었다" },
    ])
  })

  test("export v2 메시지/파트 id는 세션마다 겹치지 않는다", () => {
    const first = createHistoryStore(root)
    const firstId = first.id
    first.persist(msg("user", "첫 번째"))
    first.close()
    const second = createHistoryStore(root)
    const secondId = second.id
    second.persist(msg("user", "두 번째"))
    second.close()

    const a = exportHistoryV2(firstId)!
    const b = exportHistoryV2(secondId)!
    expect(a.messages[0]!.info.id).not.toBe(b.messages[0]!.info.id)
    expect(a.messages[0]!.parts[0]!.id).not.toBe(b.messages[0]!.parts[0]!.id)
  })

  test("export v2 --sanitize 는 제목·디렉터리·도구 출력을 가린다", () => {
    const store = createHistoryStore(root)
    const id = store.id
    store.persist(msg("user", "비밀 본문"))
    store.persist({
      role: "assistant",
      content: null,
      tool_calls: [{ id: "call_1", type: "function", function: { name: "read", arguments: '{"filePath":"secret.txt"}' } }],
    } as Message)
    store.persist({ role: "tool", content: "비밀 도구 출력", tool_call_id: "call_1" } as Message)
    store.setStatus("closed")
    store.close()

    const data = exportHistoryV2(id, true)
    expect(data?.info.title).toBe("[redacted:session-title]")
    expect(data?.info.directory).toBe("[redacted:session-directory]")
    expect(data?.messages[0]?.parts[0]).toMatchObject({ type: "text", text: "[redacted:user]" })
    expect(data?.messages[1]?.parts[0]).toMatchObject({
      type: "tool",
      state: { status: "completed", output: "[redacted:tool]" },
    })
  })

  test("import 는 공유 API 평면 배열을 info+messages 로 묶는다", () => {
    const share: unknown[] = [
      {
        type: "session",
        data: { id: "ses_shared", title: "공유", directory: root, slug: "shared", projectID: "prj", version: "1", time: { created: 1, updated: 2 } },
      },
      {
        type: "message",
        data: { id: "msg_1", sessionID: "ses_shared", role: "user", time: { created: 1 }, agent: "a", model: { providerID: "p", modelID: "m" } },
      },
      { type: "part", data: { id: "prt_1", sessionID: "ses_shared", messageID: "msg_1", type: "text", text: "공유 질문" } },
      {
        type: "message",
        data: {
          id: "msg_2",
          sessionID: "ses_shared",
          role: "assistant",
          time: { created: 2 },
          parentID: "msg_1",
          modelID: "m",
          providerID: "p",
          mode: "primary",
          agent: "a",
          path: { cwd: root, root },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        },
      },
      {
        type: "part",
        data: {
          id: "prt_2",
          sessionID: "ses_shared",
          messageID: "msg_2",
          type: "tool",
          callID: "call_1",
          tool: "bash",
          state: { status: "completed", input: { command: "ls" }, output: "a.txt", title: "bash", metadata: {}, time: { start: 2, end: 3 } },
        },
      },
      { type: "model", data: {} },
      { type: "session_diff", data: [] },
    ]

    const imported = importHistory(share, root)
    expect(imported.id).toBe("ses_shared")
    expect(imported.cwd).toBe(root)
    expect(loadedMessages(imported.id)).toEqual([
      { role: "user", content: "공유 질문" },
      {
        role: "assistant",
        content: null,
        tool_calls: [{ id: "call_1", type: "function", function: { name: "bash", arguments: JSON.stringify({ command: "ls" }) } }],
      },
      { role: "tool", content: "a.txt", tool_call_id: "call_1" },
    ])
  })

  test("import 는 빈 공유 데이터와 잘못된 v2 메시지를 거부한다", () => {
    expect(() => importHistory([], root)).toThrow("import_invalid")
    expect(() => importHistory({ version: 2, info: { id: "ses_bad" }, messages: [{ info: { role: "user" }, parts: "no" }] }, root)).toThrow(
      "import_invalid_message",
    )
  })

  test("export --sanitize 는 본문·도구 인자·이미지를 가린다", () => {
    const store = createHistoryStore(root)
    const id = store.id
    store.persist(msg("user", "비밀 본문"))
    store.persist({
      role: "user",
      content: "비밀 그림",
      images: [{ mime: "image/png", data: "AAAA", size: 3, filename: "secret.png" }],
    })
    store.persist({
      role: "assistant",
      content: "비밀 답",
      tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: JSON.stringify({ filePath: "secret.txt" }) } }],
    } as Message)
    store.persist({ role: "tool", content: UNRUN_RESULT, tool_call_id: "c1", unrunReason: "로컬 진단에만 남는 경로" })
    store.setStatus("closed")
    store.close()

    const data = exportHistory(id, true)
    expect(data?.messages[0]?.content).toBe("[redacted:user]")
    expect(data?.messages[1]?.content).toBe("[redacted:user]")
    expect(data?.messages[1]?.images).toBeUndefined()
    expect(data?.messages[2]?.content).toBe("[redacted:assistant]")
    expect(data?.messages[2]?.tool_calls?.[0]?.function.arguments).toBe("{}")
    expect(data?.messages[3]?.unrunReason).toBeUndefined()
  })

  test("import 는 같은 id 와 잘못된 형식을 거부한다", () => {
    const store = createHistoryStore(root)
    const id = store.id
    store.persist(msg("user", "하나"))
    store.close()
    const data = exportHistory(id)

    expect(() => importHistory(data, root)).toThrow("history_exists")
    expect(() => importHistory({ version: 3, messages: [] }, root)).toThrow("import_unsupported_version")
    expect(() => importHistory({ version: 1, messages: [{ role: "nope", content: "x" }] }, root)).toThrow("import_invalid")
  })

  test("deleteHistory 는 next DB 세션만 지운다", () => {
    const store = createHistoryStore(root)
    const id = store.id
    store.persist(msg("user", "지울 것"))
    store.setStatus("closed")
    store.close()

    expect(deleteHistory(id)).toBe(true)
    expect(loadHistory(id)).toBeNull()
    expect(deleteHistory(id)).toBe(false)

    seedLegacy(root)
    expect(deleteHistory("ses_legacy")).toBe(false)
    expect(loadHistory("ses_legacy")?.source).toBe("legacy")
  })

  test("구버전 DB 는 컬럼을 추가해 마이그레이션한다", () => {
    const dir = join(root, "croakcode-next")
    mkdirSync(dir, { recursive: true })
    const legacy = new Database(join(dir, "sessions.db"), { create: true })
    legacy.exec("CREATE TABLE sessions (id TEXT PRIMARY KEY, status TEXT NOT NULL, error TEXT)")
    legacy.exec("INSERT INTO sessions (id, status, error) VALUES ('legacy', 'completed', NULL)")
    legacy.close()

    const db = openDb()
    try {
      const cols = (db.query("PRAGMA table_info(sessions)").all() as Array<{ name: string }>).map((c) => c.name)
      expect(cols).toContain("kind")
      expect(cols).toContain("cwd")
      expect(cols).toContain("created_at")
      expect(cols).toContain("updated_at")
      expect(cols).toContain("agent")
      const row = db.query("SELECT kind FROM sessions WHERE id = 'legacy'").get() as { kind: string }
      expect(row.kind).toBe("run")
    } finally {
      db.close()
    }
  })
})
