import type { Hunk } from "./patch"

/** 편집 도구 결과에 붙이는 주변 코드 상한. */
export const MAX_EDIT_CONTEXT_BYTES = 64 * 1024
const MAX_EDIT_CONTEXT_LINES = 120
const DEFAULT_CONTEXT_LINES = 3

export type EditContextOptions = {
  /** 변경 지점 앞뒤로 남길 줄 수. 기본 3줄. */
  context?: number
  /** 컨텍스트 전체 줄 수 상한. 기본 120줄. */
  maxLines?: number
  /** 컨텍스트 전체 바이트 상한. 기본 64KiB(UTF-8). */
  maxBytes?: number
}

function splitLines(text: string): string[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n")
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop()
  return lines
}

function displayPath(filePath: string): string {
  const value = filePath.replace(/^\.\//, "")
  return value.length > 0 ? value : "file"
}

function header(filePath: string, before: string, after: string): string[] {
  const path = displayPath(filePath)
  return [`--- ${before.length === 0 ? "/dev/null" : `a/${path}`}`, `+++ ${after.length === 0 ? "/dev/null" : `b/${path}`}`]
}

function hunkHeader(oldStart: number, oldCount: number, newStart: number, newCount: number): string {
  const oldFrom = oldCount === 0 ? oldStart : oldStart + 1
  const newFrom = newCount === 0 ? newStart : newStart + 1
  return `@@ -${oldFrom},${oldCount} +${newFrom},${newCount} @@`
}

function capContext(lines: string[], maxLines: number, maxBytes: number): string {
  let shown = lines
  if (shown.length > maxLines) {
    const keep = Math.max(1, maxLines - 1)
    shown = [...shown.slice(0, keep), `... (${lines.length - keep}줄 생략)`]
  }
  let bytes = 0
  const output: string[] = []
  for (const line of shown) {
    const size = Buffer.byteLength(line, "utf8") + 1
    if (bytes + size > maxBytes) {
      output.push("... (출력이 길어 잘렸다)")
      break
    }
    output.push(line)
    bytes += size
  }
  return output.join("\n")
}

/** 변경 줄 수. unified diff 와 같은 기준(추가/삭제)으로 센다. */
export type DiffStat = { additions: number; deletions: number }

const MAX_STAT_EDITS = 2_000

function changeRange(old: string[], lines: string[]) {
  let prefix = 0
  while (prefix < old.length && old[prefix] === lines[prefix]) prefix++
  let newChangeEnd = lines.length
  let oldChangeEnd = old.length
  while (newChangeEnd > prefix && oldChangeEnd > prefix && old[oldChangeEnd - 1] === lines[newChangeEnd - 1]) {
    newChangeEnd--
    oldChangeEnd--
  }
  return { prefix, oldChangeEnd, newChangeEnd }
}

/**
 * 이전/이후 텍스트의 추가·삭제 줄 수를 센다.
 * Myers O(ND) 로 최단 편집 거리만 구하고, 너무 멀면 바뀐 구간 전체를 세는 폴백을 쓴다.
 */
export function diffStat(before: string, after: string): DiffStat {
  if (before === after) return { additions: 0, deletions: 0 }
  const a = splitLines(before)
  const b = splitLines(after)
  if (a.length === 0) return { additions: b.length, deletions: 0 }
  if (b.length === 0) return { additions: 0, deletions: a.length }

  let prefix = 0
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix += 1
  let suffix = 0
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1
  }
  const left = a.slice(prefix, a.length - suffix)
  const right = b.slice(prefix, b.length - suffix)
  if (left.length === 0) return { additions: right.length, deletions: 0 }
  if (right.length === 0) return { additions: 0, deletions: left.length }

  const fallback = { additions: right.length, deletions: left.length }
  const max = left.length + right.length
  if (max > MAX_STAT_EDITS * 4) return fallback
  const offset = max + 1
  const v = new Int32Array(2 * max + 3).fill(-1)
  v[offset + 1] = 0
  const limit = Math.min(max, MAX_STAT_EDITS)
  for (let d = 0; d <= limit; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x: number
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) x = v[offset + k + 1]
      else x = v[offset + k - 1] + 1
      let y = x - k
      while (x < left.length && y < right.length && left[x] === right[y]) {
        x += 1
        y += 1
      }
      v[offset + k] = x
      if (x >= left.length && y >= right.length) {
        const insertions = (d + right.length - left.length) / 2
        const deletions = (d - right.length + left.length) / 2
        if (insertions >= 0 && deletions >= 0) {
          return { additions: insertions, deletions }
        }
        return fallback
      }
    }
  }
  return fallback
}

/**
 * 이전/이후 텍스트에서 바뀐 구간과 주변 줄을 unified diff 형태로 만든다.
 * 파일이 크거나 한 번에 많은 줄이 바뀌면 상한 안에서 잘라 낸다.
 */
export function diffContext(
  filePath: string,
  before: string,
  after: string,
  options: EditContextOptions = {},
): string {
  if (before === after || before.includes("\0") || after.includes("\0")) return ""
  const oldLines = splitLines(before)
  const newLines = splitLines(after)
  const { prefix, oldChangeEnd, newChangeEnd } = changeRange(oldLines, newLines)
  const around = Math.max(0, options.context ?? DEFAULT_CONTEXT_LINES)
  const oldStart = Math.max(0, prefix - around)
  const oldEnd = Math.min(oldLines.length, oldChangeEnd + around)
  const newEnd = Math.min(newLines.length, newChangeEnd + around)
  const body: string[] = []

  for (const line of oldLines.slice(oldStart, prefix)) body.push(` ${line}`)
  for (const line of oldLines.slice(prefix, oldChangeEnd)) body.push(`-${line}`)
  for (const line of newLines.slice(prefix, newChangeEnd)) body.push(`+${line}`)
  for (const line of oldLines.slice(oldChangeEnd, oldEnd)) body.push(` ${line}`)

  const lines = [
    ...header(filePath, before, after),
    hunkHeader(oldStart, oldEnd - oldStart, oldStart, newEnd - oldStart),
    ...body,
  ]
  return capContext(
    lines,
    Math.max(1, options.maxLines ?? MAX_EDIT_CONTEXT_LINES),
    Math.max(1, options.maxBytes ?? MAX_EDIT_CONTEXT_BYTES),
  )
}

// 구문 분석 결과가 아니라 다시 읽을 위치를 찾는 단서다. 변경 전 본문은 출력하지 않는다.
const FUNCTION_NAME = /^\s*(?:(?:export|default|async|pub|private|public|static)\s+)*(?:def|function|fn|func)\s+([A-Za-z_$][\w$]*)\s*\(/
const REFERENCE_BYTES = 1536

/** 전체를 읽었던 파일에서 편집한 함수와 같은 이름을 쓰는 먼 위치를 변경 후 줄 번호로 표시한다. */
export function editReferences(before: string, after: string): string {
  if (!before || !after || before === after || after.includes("\0")) return ""
  const old = splitLines(before)
  const lines = splitLines(after)
  const { prefix: start, newChangeEnd: end, oldChangeEnd: oldEnd } = changeRange(old, lines)

  // 함수 본문만 바뀐 경우에도 선언을 찾고, 이름을 바꾼 경우 이전 이름의 남은 호출도 찾는다.
  const names = new Set<string>()
  let declaration = -1
  for (let i = start - 1; i >= 0; i--) {
    if (!lines[i]!.trim()) continue
    const name = FUNCTION_NAME.exec(lines[i]!)?.[1]
    if (name) {
      names.add(name)
      declaration = i
      break
    }
    if (/^\S/.test(lines[i]!)) break
  }
  for (const [source, stop] of [[lines, end], [old, oldEnd]] as const) {
    for (let i = start; i < stop && names.size < 8; i++) {
      const name = FUNCTION_NAME.exec(source[i]!)?.[1]
      if (name) names.add(name)
    }
  }
  if (!names.size) return ""

  const header = "[편집 직후 같은 파일의 관련 위치 후보 · 행 번호]"
  const entries: string[] = []
  let remaining = REFERENCE_BYTES - Buffer.byteLength(header)
  const add = (i: number) => {
    const line = lines[i]
    if (!line?.trim() || line.length > 300 || entries.length >= 10 || /^\s*(?:#|\/\/)/.test(line)) return
    const entry = "\n" + (i + 1) + ": " + line.trimEnd()
    const size = Buffer.byteLength(entry)
    if (size <= remaining) {
      entries.push(entry)
      remaining -= size
    }
  }
  const outside = (i: number) => i < start - DEFAULT_CONTEXT_LINES || i >= end + DEFAULT_CONTEXT_LINES
  if (declaration >= 0 && outside(declaration)) add(declaration)
  for (let i = 0; i < lines.length && entries.length < 10; i++) {
    if (!outside(i) || i === declaration) continue
    const line = lines[i]!
    if (line.length > 300 || !line.includes("(") || /^\s*(?:#|\/\/)/.test(line)) continue
    if (!Array.from(line.matchAll(/[\w$]+\s*\(/g)).some(m => names.has(m[0].slice(0, -1).trim()))) continue
    add(i)
    if (outside(i + 1) && i + 1 !== declaration && !lines[i + 1]?.includes("(")) add(i + 1)
  }
  return entries.length ? header + entries.join("") : ""
}

/** apply_patch 의 hunk 목록에서 파일별 변경 컨텍스트를 만든다. */
export function patchContext(hunks: Hunk[], options: EditContextOptions = {}): string {
  const parts: string[] = []
  for (const hunk of hunks) {
    if (hunk.type === "add") {
      const diff = diffContext(hunk.path, "", hunk.contents, options)
      if (diff) parts.push(diff)
      continue
    }
    if (hunk.type === "delete") {
      parts.push(`--- a/${displayPath(hunk.path)}\n+++ /dev/null\n(파일 삭제)`)
      continue
    }
    const target = hunk.move_path ?? hunk.path
    for (const chunk of hunk.chunks) {
      const diff = diffContext(target, chunk.old_lines.join("\n"), chunk.new_lines.join("\n"), options)
      if (diff) parts.push(diff)
    }
  }
  return parts.join("\n")
}
