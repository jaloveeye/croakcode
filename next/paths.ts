import { chmodSync, mkdirSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

/** 모든 croakcode-next 데이터(세션 DB, 피어 레지스트리, 설정)의 기본 디렉터리. */
export function dataDir(): string {
  const base = process.env.XDG_DATA_HOME || join(homedir(), ".local", "share")
  return join(base, "croakcode-next")
}

/** next/ 세션 DB 파일. */
export function dbFile(): string {
  return join(dataDir(), "sessions.db")
}

/** 기존 croakcode(upstream)가 쓰던 세션 DB. next/는 읽기 전용으로 호환한다. */
export function legacyDbFiles(): string[] {
  const base = process.env.XDG_DATA_HOME || join(homedir(), ".local", "share")
  const dir = join(base, "croakcode")
  // 설치본은 croakcode.db, 소스 실행은 croakcode-local.db를 쓴다.
  return [join(dir, "croakcode.db"), join(dir, "croakcode-local.db")]
}

/** 세션 간 메시징 소켓을 두는 디렉터리. 사용자 전용(0700)이어야 한다. */
export function socketDir(): string {
  const runtime = process.env.XDG_RUNTIME_DIR
  if (runtime) return join(runtime, "croakcode-next")
  return join("/tmp", `croak-next-${process.getuid?.() ?? "user"}`)
}

/** 활성 세션 등록 정보(JSON)를 두는 디렉터리. */
export function peersDir(): string {
  return join(dataDir(), "peers")
}

/** repo_clone 이 원격 저장소를 복제해 두는 관리 캐시 디렉터리. */
export function repoCacheDir(): string {
  return join(dataDir(), "repos")
}

/**
 * 사용자 전용 디렉터리를 보장한다. 새 디렉터리뿐 아니라 기존 디렉터리의 권한도 0700으로 낮춘다.
 * Windows에서는 chmod가 POSIX 권한을 지원하지 않으므로 EPERM/ENOSYS를 무시한다.
 */
export function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  try {
    chmodSync(dir, 0o700)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (process.platform !== "win32" || (code !== "EPERM" && code !== "ENOSYS")) throw error
  }
}

/** 설정 파일. 없으면 기본값을 쓴다. */
export function configFile(): string {
  return join(dataDir(), "config.json")
}

/**
 * Windows에서 붙여넣은 경로를 현재 환경의 경로로 바꾼다.
 * WSL에서는 `C:\Users\...`를 `/mnt/c/Users/...`로, `\\wsl$\Distro\...`를 `/...`로 옮긴다.
 */
export function toLocalPath(raw: string): string {
  let value = raw.trim()
  const quoted = /^(['"])(.*)\1$/.exec(value)
  if (quoted) value = quoted[2] ?? value
  // 터미널/브라우저 드래그가 file:// URI를 넣는 경우도 받아들인다.
  if (/^file:\/\//i.test(value)) {
    try {
      const url = new URL(value)
      value = decodeURIComponent(url.pathname)
      if (/^\/[A-Za-z]:\//.test(value)) value = value.slice(1)
    } catch {
      // URL이 아니면 아래 일반 경로 처리로 넘긴다.
    }
  }
  if (process.platform === "win32") return value
  const drive = /^([A-Za-z]):[\\/](.*)$/.exec(value)
  if (drive) return `/mnt/${drive[1]!.toLowerCase()}/${(drive[2] ?? "").replace(/\\/g, "/")}`
  const unc = /^\\\\wsl(?:\.localhost|\$)\\[^\\]+\\(.*)$/i.exec(value)
  if (unc) return `/${(unc[1] ?? "").replace(/\\/g, "/")}`
  return value
}

/** TUI 테마/키바인드 설정 파일. `CROAKCODE_TUI_CONFIG`로 경로를 바꿀 수 있다. */
export function tuiFile(): string {
  const explicit = process.env.CROAKCODE_TUI_CONFIG?.trim()
  return explicit ? explicit : join(dataDir(), "tui.json")
}

/** 교차 세션 수신 규칙의 종류. */
export type Inbound = "accept" | "hold" | "refuse"

export function isInbound(value: unknown): value is Inbound {
  return value === "accept" || value === "hold" || value === "refuse"
}
