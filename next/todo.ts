import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { dataDir } from "./paths"

export const TODO_STATUSES = ["pending", "in_progress", "completed", "cancelled"] as const
export type TodoStatus = (typeof TODO_STATUSES)[number]

export type Todo = {
  content: string
  status: TodoStatus
  priority?: string
  linkedToolCalls?: string[]
  evidence?: "tool" | "none"
}

export type TodoSummary = { total: number; done: number; active: number }

const MAX_TODOS = 100
const MAX_CONTENT = 500
const MAX_PRIORITY = 20
const MAX_LINKED = 50
const MAX_CALL_ID = 200

export class TodoError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

function invalid(message: string): never {
  throw new TodoError("todo_invalid", message)
}

function checkString(value: unknown, field: string, max: number): string {
  if (typeof value !== "string") invalid(`${field}가 문자열이 아니다`)
  const text = value.trim()
  if (!text) invalid(`${field}가 비어 있다`)
  if (text.length > max) invalid(`${field}가 너무 길다 (최대 ${max}자)`)
  if (text.includes("\0")) invalid(`${field}에 NUL 문자는 허용되지 않는다`)
  return text
}

/** 모델이 보낸 할 일 목록을 검증·정규화한다. 추가 필드는 버린다. */
export function parseTodos(raw: unknown): Todo[] {
  if (!Array.isArray(raw)) invalid("todos가 배열이 아니다")
  if (raw.length > MAX_TODOS) invalid(`할 일이 너무 많다 (최대 ${MAX_TODOS}개)`)

  return raw.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) invalid(`todos[${index}]가 객체가 아니다`)
    const record = item as Record<string, unknown>
    const content = checkString(record.content, `todos[${index}].content`, MAX_CONTENT)
    const status = record.status
    if (typeof status !== "string" || !TODO_STATUSES.includes(status as TodoStatus)) {
      invalid(`todos[${index}].status가 올바르지 않다`)
    }

    const todo: Todo = { content, status: status as TodoStatus }
    if (record.priority !== undefined) todo.priority = checkString(record.priority, `todos[${index}].priority`, MAX_PRIORITY)
    if (record.linkedToolCalls !== undefined) {
      if (!Array.isArray(record.linkedToolCalls)) invalid(`todos[${index}].linkedToolCalls가 배열이 아니다`)
      if (record.linkedToolCalls.length > MAX_LINKED) {
        invalid(`todos[${index}].linkedToolCalls가 너무 많다 (최대 ${MAX_LINKED}개)`)
      }
      todo.linkedToolCalls = record.linkedToolCalls.map((call, callIndex) =>
        checkString(call, `todos[${index}].linkedToolCalls[${callIndex}]`, MAX_CALL_ID),
      )
    }
    if (record.evidence !== undefined) {
      if (record.evidence !== "tool" && record.evidence !== "none") {
        invalid(`todos[${index}].evidence는 "tool" 또는 "none"이어야 한다`)
      }
      todo.evidence = record.evidence
    }
    return todo
  })
}

function safeId(sessionId: string): string {
  const id = sessionId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 128)
  if (!id) invalid("세션 id가 비어 있다")
  return id
}

export function todoFile(sessionId: string): string {
  return join(dataDir(), "todos", `${safeId(sessionId)}.json`)
}

export function loadTodos(sessionId: string): Todo[] {
  const file = todoFile(sessionId)
  if (!existsSync(file)) return []
  try {
    return parseTodos(JSON.parse(readFileSync(file, "utf8")))
  } catch {
    return []
  }
}

/** 할 일 목록을 원자적으로 저장한다. 빈 목록은 파일을 지운다. */
export function saveTodos(sessionId: string, todos: Todo[]): void {
  const file = todoFile(sessionId)
  if (todos.length === 0) {
    try {
      unlinkSync(file)
    } catch {
      // 이미 없으면 무시한다
    }
    return
  }
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.${process.pid}.tmp`
  try {
    writeFileSync(tmp, JSON.stringify(todos, null, 2) + "\n", { mode: 0o600 })
    renameSync(tmp, file)
  } catch {
    try {
      unlinkSync(tmp)
    } catch {
      // 임시 파일 정리 실패는 무시한다
    }
    throw new TodoError("todo_save_failed", "할 일 목록을 저장할 수 없다")
  }
}

export function todoSummary(todos: Todo[]): TodoSummary {
  return {
    total: todos.length,
    done: todos.filter((todo) => todo.status === "completed" || todo.status === "cancelled").length,
    active: todos.filter((todo) => todo.status === "in_progress").length,
  }
}

export function renderTodo(todo: Todo): string {
  const mark =
    todo.status === "completed"
      ? "[x]"
      : todo.status === "cancelled"
        ? "[-]"
        : todo.status === "in_progress"
          ? "[>]"
          : "[ ]"
  const priority = todo.priority ? ` (${todo.priority})` : ""
  return `${mark} ${todo.content}${priority}`
}

export function renderTodos(todos: Todo[]): string[] {
  return todos.map(renderTodo)
}
