import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  captureFile,
  loadTurnSnapshots,
  mergeTurnSnapshots,
  restoreFiles,
  saveTurnSnapshots,
} from "./snapshot"

let root = ""
let prevData: string | undefined

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "croak-snapshot-"))
  prevData = process.env.XDG_DATA_HOME
  process.env.XDG_DATA_HOME = join(root, "data")
})

afterEach(() => {
  if (prevData === undefined) delete process.env.XDG_DATA_HOME
  else process.env.XDG_DATA_HOME = prevData
  rmSync(root, { recursive: true, force: true })
})

describe("snapshot", () => {
  test("기존 파일의 이전 내용을 되돌린다", () => {
    const file = join(root, "note.txt")
    writeFileSync(file, "원본\n")
    const snapshot = captureFile(root, "note.txt")
    expect(snapshot).toEqual({ path: "note.txt", existed: true, content: "원본\n" })

    writeFileSync(file, "바뀐 내용\n")
    const result = restoreFiles(root, snapshot ? [snapshot] : [])

    expect(readFileSync(file, "utf8")).toBe("원본\n")
    expect(result.restored).toEqual(["note.txt"])
    expect(result.errors).toEqual([])
  })

  test("턴에서 새로 만든 파일은 undo 시 지운다", () => {
    const snapshot = captureFile(root, "new.txt")
    expect(snapshot).toEqual({ path: "new.txt", existed: false, content: null })
    writeFileSync(join(root, "new.txt"), "새 파일")

    const result = restoreFiles(root, snapshot ? [snapshot] : [])

    expect(existsSync(join(root, "new.txt"))).toBe(false)
    expect(result.removed).toEqual(["new.txt"])
  })

  test("심볼릭 링크와 cwd 밖 경로는 캡처하지 않는다", () => {
    const outside = join(root, "..", `outside-${process.pid}.txt`)
    writeFileSync(outside, "밖")
    try {
      mkdirSync(join(root, "dir"))
      symlinkSync(outside, join(root, "link.txt"))
      expect(captureFile(root, "link.txt")).toBeNull()
      expect(captureFile(root, "../escape.txt")).toBeNull()
      expect(captureFile(root, join(root, "note.txt"))).toBeNull()
    } finally {
      rmSync(outside, { force: true })
    }
  })

  test("복원 시 cwd 밖 경로와 바이너리 내용은 건너뛴다", () => {
    const outside = join(root, "..", `escape-${process.pid}.txt`)
    writeFileSync(outside, "밖")
    try {
      const result = restoreFiles(root, [
        { path: "../escape.txt", existed: true, content: "덮어쓰기" },
        { path: "binary.dat", existed: true, content: null },
      ])
      expect(result.errors).toHaveLength(1)
      expect(result.skipped).toEqual(["binary.dat"])
      expect(readFileSync(outside, "utf8")).toBe("밖")
    } finally {
      rmSync(outside, { force: true })
    }
  })

  test("바이너리 파일은 내용 없이 기록해 복원 대상에서 뺀다", () => {
    writeFileSync(join(root, "binary.dat"), Buffer.from([0, 1, 2, 3]))
    expect(captureFile(root, "binary.dat")).toEqual({ path: "binary.dat", existed: true, content: null })
  })

  test("턴 스냅샷을 저장하고 같은 cwd 에서만 읽는다", () => {
    const turns = [
      { turn: 0, files: [{ path: "a.txt", existed: false, content: null }] },
      { turn: 1, files: [{ path: "b.txt", existed: true, content: "b" }] },
    ]
    saveTurnSnapshots("ses_test", root, turns)

    expect(loadTurnSnapshots("ses_test", root)).toEqual(turns)
    expect(loadTurnSnapshots("ses_test", join(root, "other"))).toEqual([])
    expect(loadTurnSnapshots("ses_missing", root)).toEqual([])
  })

  test("같은 턴 번호는 새 기록으로 합친다", () => {
    const merged = mergeTurnSnapshots(
      [
        { turn: 0, files: [{ path: "a.txt", existed: false, content: null }] },
        { turn: 1, files: [{ path: "b.txt", existed: false, content: null }] },
      ],
      [
        { turn: 1, files: [{ path: "c.txt", existed: false, content: null }] },
        { turn: 2, files: [{ path: "d.txt", existed: false, content: null }] },
      ],
    )
    expect(merged.map((item) => item.turn)).toEqual([0, 1, 2])
    expect(merged[1]?.files[0]?.path).toBe("c.txt")
  })
})
