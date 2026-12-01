import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Database } from "bun:sqlite"
import {
  createHistoryStore,
  createStore,
  deleteHistory,
  exportHistory,
  forkHistory,
  importHistory,
  importLegacyHistory,
  latestHistory,
  legacySessionFile,
  listHistory,
  loadHistory,
  openDb,
} from "./store"
import type { Message } from "./chat"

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

  test("opt-in 레거시 쓰기는 새 메시지만 기존 DB에 덧붙인다", () => {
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

  test("export/import 는 메시지를 왕복 보존한다", () => {
    const store = createHistoryStore(root)
    const id = store.id
    store.persist(msg("user", "안녕"))
    store.persist({ role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: "{}" } }] } as Message)
    store.setStatus("closed")
    store.close()

    const data = exportHistory(id)
    expect(data?.version).toBe(1)
    expect(data?.info.id).toBe(id)
    expect(data?.messages).toHaveLength(2)

    const imported = importHistory({ ...data, info: { ...data?.info, id: "ses_imported" } }, root)
    expect(imported.id).toBe("ses_imported")
    expect(loadedMessages(imported.id)).toEqual(data?.messages)
  })

  test("export --sanitize 는 본문과 도구 인자를 가린다", () => {
    const store = createHistoryStore(root)
    const id = store.id
    store.persist(msg("user", "비밀 본문"))
    store.persist({
      role: "assistant",
      content: "비밀 답",
      tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: JSON.stringify({ filePath: "secret.txt" }) } }],
    } as Message)
    store.setStatus("closed")
    store.close()

    const data = exportHistory(id, true)
    expect(data?.messages[0]?.content).toBe("[redacted:user]")
    expect(data?.messages[1]?.content).toBe("[redacted:assistant]")
    expect(data?.messages[1]?.tool_calls?.[0]?.function.arguments).toBe("{}")
  })

  test("import 는 같은 id 와 잘못된 형식을 거부한다", () => {
    const store = createHistoryStore(root)
    const id = store.id
    store.persist(msg("user", "하나"))
    store.close()
    const data = exportHistory(id)

    expect(() => importHistory(data, root)).toThrow("history_exists")
    expect(() => importHistory({ version: 2, messages: [] }, root)).toThrow("import_unsupported_version")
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
