import { randomUUID } from "node:crypto"
import { readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { dataDir, ensurePrivateDir } from "./paths"

/** 큰 도구 출력의 원문을 보관하는 디렉터리. 사용자 전용(0700)이다. */
export const RETENTION_MS = 7 * 24 * 60 * 60 * 1000

export function truncationDir(): string {
  return join(dataDir(), "truncation")
}

function cleanup(dir: string, now: number): void {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return
  }
  for (const name of names) {
    if (!name.startsWith("tool_") || !name.endsWith(".txt")) continue
    const file = join(dir, name)
    try {
      if (now - statSync(file).mtimeMs <= RETENTION_MS) continue
      unlinkSync(file)
    } catch {
      // 정리 실패가 도구 결과를 막지 않는다.
    }
  }
}

/**
 * 도구 출력이 인라인 상한을 넘을 때 원문 전체를 보관하고 경로를 돌려준다.
 * 이전 croakcode의 truncation 디렉터리와 같은 역할이며, 모델은 경로를 받아
 * 다음 턴에 `read`로 필요한 구간만 다시 열 수 있다.
 */
export function saveToolOutput(text: string, label = "tool"): string {
  const dir = truncationDir()
  ensurePrivateDir(dir)
  const now = Date.now()
  cleanup(dir, now)
  const safe = label.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 40) || "tool"
  const file = join(dir, `tool_${now}_${randomUUID().slice(0, 8)}_${safe}.txt`)
  writeFileSync(file, text, { mode: 0o600 })
  return file
}
