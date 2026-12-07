/** 주석과 위치를 보존하는 최소 JSONC 파서. 플러그인 설정 배열을 부분 수정할 때 쓴다. */

export type JsonObjectNode = {
  kind: "object"
  start: number
  end: number
  props: Map<string, { key: string; keyStart: number; keyEnd: number; value: JsonNode }>
}

export type JsonArrayNode = {
  kind: "array"
  start: number
  end: number
  items: JsonNode[]
}

export type JsonStringNode = {
  kind: "string"
  start: number
  end: number
  value: string
}

export type JsonLiteralNode = {
  kind: "literal"
  start: number
  end: number
  value: unknown
}

export type JsonNode = JsonObjectNode | JsonArrayNode | JsonStringNode | JsonLiteralNode

export class JsoncError extends Error {
  readonly offset: number

  constructor(message: string, offset: number) {
    super(message)
    this.name = "JsoncError"
    this.offset = offset
  }
}

export function jsoncLineCol(text: string, offset: number): { line: number; col: number } {
  const safe = Math.max(0, Math.min(offset, text.length))
  const before = text.slice(0, safe)
  const lines = before.split("\n")
  return { line: lines.length, col: (lines[lines.length - 1] ?? "").length + 1 }
}

function lineIndent(text: string, offset: number): string {
  const start = text.lastIndexOf("\n", Math.max(0, offset - 1)) + 1
  const line = text.slice(start, offset)
  const match = /^[\t ]*/.exec(line)
  return match ? match[0] : ""
}

class Parser {
  private index = 0

  constructor(private readonly text: string) {}

  parse(): JsonNode {
    this.skip()
    const node = this.value()
    this.skip()
    if (this.index !== this.text.length) this.fail("JSON 값 뒤에 불필요한 내용이 있다")
    return node
  }

  private fail(message: string): never {
    throw new JsoncError(message, this.index)
  }

  private skip(): void {
    while (this.index < this.text.length) {
      const char = this.text[this.index]
      if (char === " " || char === "\t" || char === "\n" || char === "\r") {
        this.index++
        continue
      }
      if (char === "/" && this.text[this.index + 1] === "/") {
        this.index += 2
        while (this.index < this.text.length && this.text[this.index] !== "\n") this.index++
        continue
      }
      if (char === "/" && this.text[this.index + 1] === "*") {
        const end = this.text.indexOf("*/", this.index + 2)
        if (end < 0) this.fail("닫히지 않은 블록 주석")
        this.index = end + 2
        continue
      }
      return
    }
  }

  private value(): JsonNode {
    const char = this.text[this.index]
    if (char === "{") return this.object()
    if (char === "[") return this.array()
    if (char === '"') return this.string()
    return this.literal()
  }

  private object(): JsonObjectNode {
    const start = this.index
    this.index++
    const props: JsonObjectNode["props"] = new Map()
    this.skip()
    if (this.text[this.index] === "}") {
      this.index++
      return { kind: "object", start, end: this.index, props }
    }
    while (true) {
      this.skip()
      if (this.text[this.index] !== '"') this.fail("객체 키는 문자열이어야 한다")
      const keyStart = this.index
      const key = this.string()
      this.skip()
      if (this.text[this.index] !== ":") this.fail("객체 키 뒤에 ':'가 필요하다")
      this.index++
      this.skip()
      const value = this.value()
      props.set(key.value, { key: key.value, keyStart, keyEnd: key.end, value })
      this.skip()
      if (this.text[this.index] === ",") {
        this.index++
        this.skip()
        if (this.text[this.index] === "}") {
          this.index++
          return { kind: "object", start, end: this.index, props }
        }
        continue
      }
      if (this.text[this.index] === "}") {
        this.index++
        return { kind: "object", start, end: this.index, props }
      }
      this.fail("객체를 닫는 '}'가 필요하다")
    }
  }

  private array(): JsonArrayNode {
    const start = this.index
    this.index++
    const items: JsonNode[] = []
    this.skip()
    if (this.text[this.index] === "]") {
      this.index++
      return { kind: "array", start, end: this.index, items }
    }
    while (true) {
      this.skip()
      items.push(this.value())
      this.skip()
      if (this.text[this.index] === ",") {
        this.index++
        this.skip()
        if (this.text[this.index] === "]") {
          this.index++
          return { kind: "array", start, end: this.index, items }
        }
        continue
      }
      if (this.text[this.index] === "]") {
        this.index++
        return { kind: "array", start, end: this.index, items }
      }
      this.fail("배열을 닫는 ']'가 필요하다")
    }
  }

  private string(): JsonStringNode {
    const start = this.index
    this.index++
    while (this.index < this.text.length) {
      const char = this.text[this.index]
      if (char === '"') {
        this.index++
        const raw = this.text.slice(start, this.index)
        try {
          return { kind: "string", start, end: this.index, value: JSON.parse(raw) as string }
        } catch {
          this.fail("잘못된 문자열")
        }
      }
      if (char === "\\") {
        this.index += 2
        continue
      }
      if (char === "\n" || char === "\r") this.fail("문자열 안에 줄바꿈이 있다")
      this.index++
    }
    this.fail("닫히지 않은 문자열")
  }

  private literal(): JsonLiteralNode {
    const start = this.index
    while (this.index < this.text.length && /[A-Za-z0-9.+-]/.test(this.text[this.index] as string)) this.index++
    const raw = this.text.slice(start, this.index)
    if (!raw) this.fail("JSON 값을 기대했다")
    try {
      return { kind: "literal", start, end: this.index, value: JSON.parse(raw) as unknown }
    } catch {
      this.fail(`알 수 없는 JSON 값: ${raw}`)
    }
  }
}

export function parseJsonc(text: string): JsonNode {
  return new Parser(text).parse()
}

export function nodeValue(node: JsonNode): unknown {
  if (node.kind === "string") return node.value
  if (node.kind === "literal") return node.value
  if (node.kind === "array") return node.items.map(nodeValue)
  const out: Record<string, unknown> = {}
  for (const [key, prop] of node.props) out[key] = nodeValue(prop.value)
  return out
}

export type TextEdit = { start: number; end: number; text: string }

export function applyTextEdits(text: string, edits: TextEdit[]): string {
  const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - a.end)
  let out = text
  let floor = Number.POSITIVE_INFINITY
  for (const edit of sorted) {
    if (edit.end > floor) throw new Error("겹치는 텍스트 편집")
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end)
    floor = edit.start
  }
  return out
}

function arrayIndent(text: string, array: JsonArrayNode): string {
  const first = array.items[0]
  if (first) return lineIndent(text, first.start)
  return lineIndent(text, array.start) + "  "
}

function insertArrayItem(text: string, array: JsonArrayNode, value: unknown): TextEdit {
  const json = JSON.stringify(value)
  if (array.items.length === 0) {
    const closing = lineIndent(text, array.start)
    // 빈 배열 안의 주석을 지우지 않도록 여는 괄호 바로 뒤에만 삽입한다.
    return { start: array.start + 1, end: array.start + 1, text: `\n${closing}  ${json}` }
  }
  const last = array.items[array.items.length - 1] as JsonNode
  return { start: last.end, end: last.end, text: `,\n${arrayIndent(text, array)}${json}` }
}

function insertPluginProperty(text: string, object: JsonObjectNode, value: unknown): TextEdit {
  const json = `"plugin": ${JSON.stringify([value])}`
  const closing = lineIndent(text, object.start)
  if (object.props.size === 0) {
    // 빈 객체 안의 주석을 지우지 않도록 여는 괄호 바로 뒤에만 삽입한다.
    return { start: object.start + 1, end: object.start + 1, text: `\n${closing}  ${json}` }
  }
  const first = object.props.values().next().value
  const indent = first ? lineIndent(text, first.keyStart) : closing + "  "
  const last = [...object.props.values()].at(-1)
  return { start: last!.value.end, end: last!.value.end, text: `,\n${indent}${json}` }
}

function deleteItemEdits(array: JsonArrayNode, index: number): TextEdit {
  const item = array.items[index]
  if (!item) return { start: 0, end: 0, text: "" }
  if (index < array.items.length - 1) {
    const next = array.items[index + 1] as JsonNode
    return { start: item.start, end: next.start, text: "" }
  }
  const previous = array.items[index - 1]
  return previous ? { start: previous.end, end: item.end, text: "" } : { start: item.start, end: item.end, text: "" }
}

function pluginSpec(node: JsonNode): string | undefined {
  if (node.kind === "string") return node.value
  if (node.kind !== "array") return
  const first = node.items[0]
  return first?.kind === "string" ? first.value : undefined
}

/** npm 스펙에서 패키지 이름만 뽑는다. 스코프 패키지의 @도 처리한다. */
export function pluginPackageName(spec: string): string {
  const value = spec.trim()
  if (!value) return value
  if (value.startsWith("file:") || value.startsWith(".") || value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value)) return value
  if (value.startsWith("@")) {
    const slash = value.indexOf("/")
    if (slash < 0) return value
    const at = value.indexOf("@", slash)
    return at < 0 ? value : value.slice(0, at)
  }
  const at = value.indexOf("@")
  return at <= 0 ? value : value.slice(0, at)
}

export type PatchListResult =
  | { ok: true; text: string; mode: "add" | "replace" | "noop" }
  | { ok: false; offset: number; message: string }

/**
 * `plugin` 배열에 항목을 추가하거나, 같은 패키지의 기존 항목을 `--force`로 교체한다.
 * 문자열 원소는 통째로, `[spec, options]` 튜플은 첫 원소만 바꿔 옵션을 보존한다.
 */
export function patchPluginList(
  text: string,
  spec: string,
  value: unknown,
  force = false,
): PatchListResult {
  let root: JsonNode
  try {
    root = parseJsonc(text)
  } catch (error) {
    if (error instanceof JsoncError) return { ok: false, offset: error.offset, message: error.message }
    throw error
  }
  if (root.kind !== "object") return { ok: false, offset: root.start, message: "설정 최상위는 객체여야 한다" }

  const prop = root.props.get("plugin")
  if (prop && prop.value.kind !== "array") {
    return { ok: false, offset: prop.value.start, message: '"plugin" 은 배열이어야 한다' }
  }
  const list = prop?.value as JsonArrayNode | undefined
  const pkg = pluginPackageName(spec)
  const rows = (list?.items ?? []).map((item, index) => ({ item, index, spec: pluginSpec(item) }))
  const duplicates = rows.filter((row) => {
    if (!row.spec) return false
    if (row.spec === spec) return true
    if (row.spec.startsWith("file://")) return false
    return pluginPackageName(row.spec) === pkg
  })

  if (duplicates.length === 0) {
    if (!list) {
      return { ok: true, text: applyTextEdits(text, [insertPluginProperty(text, root, value)]), mode: "add" }
    }
    return { ok: true, text: applyTextEdits(text, [insertArrayItem(text, list, value)]), mode: "add" }
  }

  if (!force) return { ok: true, text, mode: "noop" }

  const keep = duplicates[0]!
  if (duplicates.length === 1 && keep.spec === spec) return { ok: true, text, mode: "noop" }

  const edits: TextEdit[] = []
  if (keep.item.kind === "string") {
    edits.push({ start: keep.item.start, end: keep.item.end, text: JSON.stringify(value) })
  } else if (keep.item.kind === "array") {
    const first = keep.item.items[0]
    if (first?.kind === "string") edits.push({ start: first.start, end: first.end, text: JSON.stringify(spec) })
  }
  for (const row of duplicates) {
    if (row.index === keep.index) continue
    edits.push(deleteItemEdits(list!, row.index))
  }
  return { ok: true, text: applyTextEdits(text, edits), mode: "replace" }
}
