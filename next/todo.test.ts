import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  loadTodos,
  parseTodos,
  renderTodos,
  saveTodos,
  todoFile,
  todoSummary,
} from "./todo"

let root = ""

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "croak-todo-"))
  process.env.XDG_DATA_HOME = root
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe("todo parsing", () => {
  test("유효한 항목을 정규화하고 추가 필드는 버린다", () => {
    const todos = parseTodos([
      { content: "  조사  ", status: "in_progress", priority: " high ", extra: true },
      {
        content: "구현",
        status: "pending",
        linkedToolCalls: ["call_1"],
        evidence: "tool",
      },
    ])

    expect(todos).toEqual([
      { content: "조사", status: "in_progress", priority: "high" },
      { content: "구현", status: "pending", linkedToolCalls: ["call_1"], evidence: "tool" },
    ])
  })

  test("잘못된 모양은 거부한다", () => {
    expect(() => parseTodos("nope")).toThrow(/배열/)
    expect(() => parseTodos([{ content: "", status: "pending" }])).toThrow(/비어/)
    expect(() => parseTodos([{ content: "x", status: "done" }])).toThrow(/status/)
    expect(() => parseTodos([{ content: "x", status: "pending", evidence: "guess" }])).toThrow(/evidence/)
    expect(() =>
      parseTodos(Array.from({ length: 101 }, (_, i) => ({ content: `t${i}`, status: "pending" }))),
    ).toThrow(/너무 많다/)
  })

  test("큰 입력은 상한에서 거부한다", () => {
    expect(() => parseTodos([{ content: "x".repeat(501), status: "pending" }])).toThrow(/길다/)
    expect(() =>
      parseTodos([{ content: "x", status: "pending", linkedToolCalls: Array.from({ length: 51 }, () => "c") }]),
    ).toThrow(/많다/)
  })
})

describe("todo storage", () => {
  test("저장·로드 왕복, 요약과 렌더링", () => {
    const todos = parseTodos([
      { content: "조사", status: "completed" },
      { content: "구현", status: "in_progress", priority: "high" },
      { content: "검증", status: "cancelled" },
    ])
    saveTodos("ses_1", todos)

    expect(loadTodos("ses_1")).toEqual(todos)
    expect(todoSummary(todos)).toEqual({ total: 3, done: 2, active: 1 })
    expect(renderTodos(todos)).toEqual(["[x] 조사", "[>] 구현 (high)", "[-] 검증"])
  })

  test("빈 목록은 저장 파일을 지운다", () => {
    saveTodos("ses_1", parseTodos([{ content: "x", status: "pending" }]))
    const file = todoFile("ses_1")
    expect(existsSync(file)).toBe(true)

    saveTodos("ses_1", [])
    expect(existsSync(file)).toBe(false)
  })

  test("세션 id는 파일 이름으로 안전하게 바뀐다", () => {
    const file = todoFile("../../etc/passwd")
    expect(file).toContain("todos")
    expect(file).not.toContain("..")
    expect(file).not.toContain("/etc/")
    saveTodos("../../etc/passwd", parseTodos([{ content: "x", status: "pending" }]))
    expect(loadTodos("../../etc/passwd")).toHaveLength(1)
  })

  test("깨진 파일은 빈 목록으로 읽는다", () => {
    saveTodos("ses_bad", parseTodos([{ content: "x", status: "pending" }]))
    const file = todoFile("ses_bad")
    writeFileSync(file, "{not json")
    expect(loadTodos("ses_bad")).toEqual([])
  })
})
