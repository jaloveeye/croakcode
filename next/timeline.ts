import type { Message } from "./chat"

export type TimelineToolCall = {
  name: string
  arguments: string
}

export type TimelineEntry = {
  /** 1부터 시작하는 메시지 순번. limit 으로 잘라도 원래 순번을 유지한다. */
  seq: number
  role: string
  content: string
  toolCalls: TimelineToolCall[]
}

export type Timeline = {
  total: number
  entries: TimelineEntry[]
}

export type SessionTreeRow = {
  id: string
  parentId: string | null
  kind: string
  status: string
  messages: number
  agent: string | null
  createdAt: number
  updatedAt: number
}

type SessionTreeNode = {
  row: SessionTreeRow
  children: SessionTreeNode[]
}

const PREVIEW_CHARS = 120

/** 줄바꿈과 연속 공백을 하나로 접어 표 한 줄에 들어가게 한다. */
export function oneLine(text: string, max = PREVIEW_CHARS): string {
  const normalized = text.replace(/\s+/g, " ").trim()
  if (normalized.length <= max) return normalized
  return `${normalized.slice(0, Math.max(0, max - 1))}…`
}

export function buildTimeline(messages: Message[], limit = 50): Timeline {
  const entries: TimelineEntry[] = messages.map((message, index) => ({
    seq: index + 1,
    role: message.role,
    content: typeof message.content === "string" ? message.content : "",
    toolCalls: (message.tool_calls ?? []).map((call) => ({
      name: call.function.name,
      arguments: call.function.arguments,
    })),
  }))
  const shown = limit <= 0 ? entries : entries.slice(-limit)
  return { total: entries.length, entries: shown }
}

/** 타임라인을 탭 구분 표로 만든다. JSON 조회는 buildTimeline 결과를 그대로 쓴다. */
export function renderTimeline(timeline: Timeline): string {
  const lines = [
    `타임라인: ${timeline.total}개 메시지${timeline.entries.length < timeline.total ? ` (최근 ${timeline.entries.length}개)` : ""}`,
    "SEQ\tROLE\tCONTENT",
  ]
  for (const entry of timeline.entries) {
    const content = oneLine(entry.content)
    const calls =
      entry.toolCalls.length > 0
        ? `[도구 ${entry.toolCalls.length}: ${entry.toolCalls.map((call) => call.name).join(", ")}]`
        : ""
    const preview = [content, calls].filter(Boolean).join(" ") || "(빈 메시지)"
    lines.push(`${entry.seq}\t${entry.role}\t${preview}`)
  }
  return lines.join("\n")
}


/** 세션의 parent_id 관계를 트리로 만든다. 선택한 세션이 있으면 그 뿌리의 가지만 돌려준다. */
export function buildSessionTree(rows: SessionTreeRow[], selectedId?: string): SessionTreeNode[] {
  const nodes = new Map<string, SessionTreeNode>()
  for (const row of rows) nodes.set(row.id, { row, children: [] })
  const roots: SessionTreeNode[] = []
  for (const node of nodes.values()) {
    const parent = node.row.parentId ? nodes.get(node.row.parentId) : undefined
    // 손상된 parent_id 순환이 있으면 그 노드를 뿌리로 취급한다.
    let cursor = parent
    let cyclic = false
    const seen = new Set<string>()
    while (cursor) {
      if (cursor === node || seen.has(cursor.row.id)) {
        cyclic = true
        break
      }
      seen.add(cursor.row.id)
      cursor = cursor.row.parentId ? nodes.get(cursor.row.parentId) : undefined
    }
    if (parent && parent !== node && !cyclic) parent.children.push(node)
    else roots.push(node)
  }
  const byCreated = (a: SessionTreeNode, b: SessionTreeNode) => a.row.createdAt - b.row.createdAt || a.row.id.localeCompare(b.row.id)
  for (const node of nodes.values()) node.children.sort(byCreated)
  roots.sort(byCreated)
  if (!selectedId) return roots

  let selected = nodes.get(selectedId)
  if (!selected) return roots
  const seen = new Set<string>()
  while (selected.row.parentId) {
    if (seen.has(selected.row.id)) break
    seen.add(selected.row.id)
    const parent = nodes.get(selected.row.parentId)
    if (!parent) break
    selected = parent
  }
  return [selected]
}

/** 세션 계보를 들여쓰기 트리로 그린다. 선택한 세션은 `*`로 표시한다. */
export function renderSessionTree(nodes: SessionTreeNode[], selectedId?: string): string {
  const lines: string[] = []
  const walk = (node: SessionTreeNode, prefix: string, connector: string) => {
    const marker = node.row.id === selectedId ? "*" : "-"
    const agent = node.row.agent ?? "-"
    lines.push(
      `${prefix}${connector}${marker} ${node.row.id}  ${node.row.kind}  ${node.row.status}  ${node.row.messages}개  agent=${agent}`,
    )
    const nextPrefix = `${prefix}${connector ? (connector.startsWith("└") ? "   " : "│  ") : ""}`
    node.children.forEach((child, index) => {
      walk(child, nextPrefix, index === node.children.length - 1 ? "└─ " : "├─ ")
    })
  }
  for (const node of nodes) walk(node, "", "")
  return lines.join("\n")
}
