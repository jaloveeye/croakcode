import { existsSync, lstatSync, readdirSync, rmSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { configDir } from "./auth"
import { dataDir } from "./paths"

export type UninstallTarget = {
  kind: "data" | "config" | "cache" | "state" | "binary"
  label: string
  path: string
  keep: boolean
}

export type UninstallOptions = {
  keepConfig?: boolean
  keepData?: boolean
  /** 명시한 실행 파일도 제거 대상에 넣는다. */
  binary?: string
  data?: string
  config?: string
  cache?: string
  state?: string
  home?: string
  execPath?: string
}

function cacheDir(home: string): string {
  const base = process.env.XDG_CACHE_HOME || join(home, ".cache")
  return join(base, "croakcode-next")
}

function stateDir(home: string): string {
  const base = process.env.XDG_STATE_HOME || join(home, ".local", "state")
  return join(base, "croakcode-next")
}

/** 설치본 위치일 때만 실행 파일을 지운다. 저장소의 dist 바이너리는 건드리지 않는다. */
function installedBinary(home: string, execPath: string): string | undefined {
  const value = resolve(execPath)
  const candidates = [
    join(home, ".local", "share", "croakcode-next", process.platform === "win32" ? "croakcode-next.exe" : "croakcode-next"),
    join(home, ".local", "share", "croakcode", process.platform === "win32" ? "croakcode.exe" : "croakcode"),
    join(home, ".local", "bin", process.platform === "win32" ? "croakcode-next.exe" : "croakcode-next"),
    join(home, ".local", "bin", process.platform === "win32" ? "croakcode.exe" : "croakcode"),
  ]
  return candidates.some((candidate) => resolve(candidate) === value) ? value : undefined
}

export function uninstallTargets(options: UninstallOptions = {}): UninstallTarget[] {
  const home = options.home ?? homedir()
  const data = options.data ?? dataDir()
  const config = options.config ?? configDir()
  const targets: UninstallTarget[] = [
    { kind: "data", label: "데이터", path: data, keep: options.keepData === true },
    { kind: "config", label: "설정", path: config, keep: options.keepConfig === true },
    { kind: "cache", label: "캐시", path: options.cache ?? cacheDir(home), keep: false },
    { kind: "state", label: "상태", path: options.state ?? stateDir(home), keep: false },
  ]
  const binary = options.binary
    ? resolve(options.binary)
    : installedBinary(home, options.execPath ?? process.execPath)
  if (binary) targets.push({ kind: "binary", label: "실행 파일", path: binary, keep: false })
  return targets
}

function unsafe(path: string, home: string): boolean {
  const value = resolve(path)
  const root = resolve(dirname(value)) === value
  return root || value === resolve(home)
}

export function sizeOf(path: string): number {
  try {
    const stat = lstatSync(path)
    if (!stat.isDirectory()) return stat.size
    let total = 0
    for (const entry of readdirSync(path)) {
      total += sizeOf(join(path, entry))
    }
    return total
  } catch {
    return 0
  }
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ["KB", "MB", "GB"]
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unit]}`
}

export function planUninstall(options: UninstallOptions = {}): Array<UninstallTarget & { exists: boolean; size: number; unsafe: boolean }> {
  const home = options.home ?? homedir()
  return uninstallTargets(options).map((target) => ({
    ...target,
    exists: existsSync(target.path),
    size: sizeOf(target.path),
    unsafe: unsafe(target.path, home),
  }))
}

export function removeUninstallTargets(targets: Array<UninstallTarget & { unsafe?: boolean }>): string[] {
  const removed: string[] = []
  for (const target of targets) {
    if (target.keep || target.unsafe) continue
    try {
      rmSync(target.path, { recursive: true, force: true })
      removed.push(target.path)
    } catch {
      // 권한 오류는 호출 쪽에서 요약만 보여 준다.
    }
  }
  return removed
}
