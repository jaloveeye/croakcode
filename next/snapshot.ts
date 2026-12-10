/**
 * 도구가 바꾸기 직전의 파일 내용을 턴 단위로 보관한다.
 *
 * `/undo` 는 대화 이력만 자르는 대신, 그 턴에서 도구가 건드린 파일도 함께 되돌린다.
 * 셸 명령이 만든 변경처럼 도구 밖에서 일어난 변경은 다루지 않는다.
 */
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { dataDir, ensurePrivateDir } from "./paths"
import { deleteFileBounded, resolveInside, validateDeleteTarget, writeFileBounded } from "./fsafe"

/** 도구가 파일을 건드리기 전 상태. `existed=false` 면 undo 시 파일을 지운다. */
export type FileSnapshot = { path: string; existed: boolean; content: string | null }

/** 사용자 턴 하나에서 처음 건드린 파일들의 이전 상태. `turn` 은 이력의 사용자 턴 순번(0부터). */
export type TurnSnapshot = { turn: number; files: FileSnapshot[] }

export type RestoreResult = {
  restored: string[]
  removed: string[]
  /** 내용을 읽지 못해 되돌리지 못한 파일. */
  skipped: string[]
  errors: string[]
}

const VERSION = 1
const MAX_TURNS = 50
const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024
/** undo를 위해 파일 하나의 내용을 보관하는 상한. write 허용량과 별개로 둔다. */
const MAX_SNAPSHOT_FILE_BYTES = 64 * 1024

type SnapshotFile = { version: number; cwd: string; turns: TurnSnapshot[] }

function snapshotsDir(): string {
  return join(dataDir(), "snapshots")
}

function snapshotPath(sessionID: string): string {
  const safe = sessionID.replace(/[^A-Za-z0-9_-]/g, "_")
  return join(snapshotsDir(), `${safe}.json`)
}

function isFileSnapshot(value: unknown): value is FileSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const item = value as Record<string, unknown>
  return (
    typeof item.path === "string" &&
    item.path.length > 0 &&
    typeof item.existed === "boolean" &&
    (item.content === null || typeof item.content === "string")
  )
}

function isTurnSnapshot(value: unknown): value is TurnSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const item = value as Record<string, unknown>
  return (
    typeof item.turn === "number" &&
    Number.isSafeInteger(item.turn) &&
    item.turn >= 0 &&
    Array.isArray(item.files) &&
    item.files.every(isFileSnapshot)
  )
}

/** 파일을 건드리기 전 상태를 읽는다. 심볼릭 링크나 너무 큰/바이너리 파일은 안전하게 복원할 수 없다. */
export function captureFile(cwd: string, rawPath: unknown): FileSnapshot | null {
  const path = typeof rawPath === "string" ? rawPath.trim() : ""
  if (!path) return null
  let abs: string
  try {
    abs = resolveInside(cwd, path)
  } catch {
    return null
  }
  let stat: ReturnType<typeof lstatSync>
  try {
    stat = lstatSync(abs)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === "ENOENT" || code === "ENOTDIR") return { path, existed: false, content: null }
    // 권한 오류 등은 "없던 파일"로 오인해 undo 에서 지우지 않도록 캡처하지 않는다.
    return null
  }
  if (stat.isSymbolicLink() || !stat.isFile()) return null
  if (stat.size > MAX_SNAPSHOT_FILE_BYTES) return { path, existed: true, content: null }
  let buffer: Buffer
  try {
    buffer = readFileSync(abs)
  } catch {
    return { path, existed: true, content: null }
  }
  // NUL 이 있는 파일은 텍스트 편집 도구의 대상이 아니므로 되돌리지 않는다.
  if (buffer.includes(0)) return { path, existed: true, content: null }
  return { path, existed: true, content: buffer.toString("utf8") }
}

/** 저장된 상태로 파일을 되돌린다. cwd 밖·비밀 경로·심볼릭 링크는 fsafe 가 다시 거부한다. */
export function restoreFiles(cwd: string, files: FileSnapshot[]): RestoreResult {
  const result: RestoreResult = { restored: [], removed: [], skipped: [], errors: [] }
  for (const file of files) {
    try {
      if (!file.existed) {
        resolveInside(cwd, file.path)
        try {
          validateDeleteTarget(cwd, file.path)
        } catch {
          // undo 사이에 이미 사라졌으면 지울 것이 없다.
          continue
        }
        deleteFileBounded(cwd, file.path)
        result.removed.push(file.path)
        continue
      }
      if (file.content === null) {
        result.skipped.push(file.path)
        continue
      }
      writeFileBounded(cwd, file.path, file.content)
      result.restored.push(file.path)
    } catch (error) {
      result.errors.push(`${file.path}: ${(error as Error).message}`)
    }
  }
  return result
}

/** 세션의 턴 스냅샷을 읽는다. 저장된 cwd 와 현재 cwd 가 다르면 다른 작업 트리이므로 쓰지 않는다. */
export function loadTurnSnapshots(sessionID: string, cwd: string): TurnSnapshot[] {
  const file = snapshotPath(sessionID)
  let raw: string
  try {
    raw = readFileSync(file, "utf8")
  } catch {
    return []
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return []
  const data = parsed as Partial<SnapshotFile>
  if (data.version !== VERSION || data.cwd !== resolve(cwd) || !Array.isArray(data.turns)) return []
  return data.turns.filter(isTurnSnapshot).sort((a, b) => a.turn - b.turn)
}

/** 턴 스냅샷을 원자적으로 저장한다. 오래된 턴과 8MB 초과분은 버린다. */
export function saveTurnSnapshots(sessionID: string, cwd: string, turns: TurnSnapshot[]): void {
  const sorted = [...turns].sort((a, b) => a.turn - b.turn)
  let kept = sorted.slice(-MAX_TURNS)
  const payload = (): string =>
    JSON.stringify({ version: VERSION, cwd: resolve(cwd), turns: kept } satisfies SnapshotFile, null, 2) + "\n"
  let text = payload()
  while (kept.length > 1 && Buffer.byteLength(text, "utf8") > MAX_SNAPSHOT_BYTES) {
    kept = kept.slice(1)
    text = payload()
  }
  ensurePrivateDir(snapshotsDir())
  const file = snapshotPath(sessionID)
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  try {
    writeFileSync(tmp, text, { encoding: "utf8", mode: 0o600 })
    renameSync(tmp, file)
  } catch (error) {
    rmSync(tmp, { force: true })
    throw error
  }
}

/** 같은 턴 번호의 기존 기록을 새 기록으로 바꾸고 정렬해 돌려준다. */
export function mergeTurnSnapshots(base: TurnSnapshot[], extra: TurnSnapshot[]): TurnSnapshot[] {
  const byTurn = new Map<number, TurnSnapshot>()
  for (const item of base) byTurn.set(item.turn, item)
  for (const item of extra) byTurn.set(item.turn, item)
  return [...byTurn.values()].sort((a, b) => a.turn - b.turn)
}
