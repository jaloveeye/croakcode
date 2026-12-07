import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { formatSize, planUninstall, removeUninstallTargets, sizeOf, uninstallTargets } from "./uninstall"

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "croak-uninstall-"))
  const home = join(root, "home")
  const data = join(home, ".local", "share", "croakcode-next")
  const config = join(home, ".config", "croak")
  const cache = join(home, ".cache", "croakcode-next")
  const state = join(home, ".local", "state", "croakcode-next")
  for (const dir of [data, config, cache, state, join(home, ".local", "share", "croakcode-next", "peers")]) {
    mkdirSync(dir, { recursive: true })
  }
  writeFileSync(join(data, "sessions.db"), "x".repeat(2048))
  writeFileSync(join(config, "session.json"), "{}")
  writeFileSync(join(cache, "blob"), "cache")
  writeFileSync(join(state, "lock"), "")
  return { root, home, data, config, cache, state }
}

describe("uninstall", () => {
  test("제거 대상과 유지 대상을 나눈다", () => {
    const f = fixture()
    try {
      const binary = join(f.home, ".local", "share", "croakcode-next", "croakcode-next")
      writeFileSync(binary, "bin")
      const targets = uninstallTargets({
        home: f.home,
        data: f.data,
        config: f.config,
        cache: f.cache,
        state: f.state,
        execPath: binary,
        keepConfig: true,
      })
      expect(targets.map((target) => target.kind)).toEqual(["data", "config", "cache", "state", "binary"])
      expect(targets.find((target) => target.kind === "config")?.keep).toBe(true)
      expect(targets.find((target) => target.kind === "binary")?.path).toBe(binary)
    } finally {
      rmSync(f.root, { recursive: true, force: true })
    }
  })

  test("croakcode 배포 경로에 설치된 실행 파일도 제거 대상에 넣는다", () => {
    const f = fixture()
    try {
      const binary = join(f.home, ".local", "share", "croakcode", "croakcode")
      mkdirSync(dirname(binary), { recursive: true })
      writeFileSync(binary, "bin")
      const targets = uninstallTargets({
        home: f.home,
        data: f.data,
        config: f.config,
        cache: f.cache,
        state: f.state,
        execPath: binary,
      })
      expect(targets.find((target) => target.kind === "binary")?.path).toBe(binary)
    } finally {
      rmSync(f.root, { recursive: true, force: true })
    }
  })

  test("설치 위치가 아닌 실행 파일은 제거 대상에 넣지 않는다", () => {
    const f = fixture()
    try {
      const targets = uninstallTargets({
        home: f.home,
        data: f.data,
        config: f.config,
        cache: f.cache,
        state: f.state,
        execPath: join(f.root, "dist", "croakcode-next"),
      })
      expect(targets.some((target) => target.kind === "binary")).toBe(false)
    } finally {
      rmSync(f.root, { recursive: true, force: true })
    }
  })

  test("크기와 안전하지 않은 경로를 계산한다", () => {
    const f = fixture()
    try {
      const plan = planUninstall({ home: f.home, data: f.data, config: f.config, cache: f.cache, state: f.state })
      const data = plan.find((target) => target.kind === "data")
      expect(data?.exists).toBe(true)
      expect(data?.size).toBeGreaterThanOrEqual(2048)
      expect(data?.unsafe).toBe(false)
      expect(plan.find((target) => target.kind === "config")?.size).toBe(2)
      expect(formatSize(512)).toBe("512 B")
      expect(formatSize(2048)).toBe("2.0 KB")
      expect(sizeOf(join(f.root, "missing"))).toBe(0)
    } finally {
      rmSync(f.root, { recursive: true, force: true })
    }
  })

  test("유지 대상과 홈 디렉터리는 지우지 않는다", () => {
    const f = fixture()
    try {
      const plan = planUninstall({
        home: f.home,
        data: f.home,
        config: f.config,
        cache: f.cache,
        state: f.state,
        keepConfig: true,
      })
      const removed = removeUninstallTargets(plan)
      expect(existsSync(f.home)).toBe(true)
      expect(existsSync(f.config)).toBe(true)
      expect(removed).not.toContain(f.home)
      expect(removed).not.toContain(f.config)
      expect(removed).toContain(f.cache)
    } finally {
      rmSync(f.root, { recursive: true, force: true })
    }
  })

  test("선택한 대상만 제거한다", () => {
    const f = fixture()
    try {
      const plan = planUninstall({ home: f.home, data: f.data, config: f.config, cache: f.cache, state: f.state })
      const removed = removeUninstallTargets(plan.filter((target) => target.kind !== "config"))
      expect(existsSync(f.data)).toBe(false)
      expect(existsSync(f.cache)).toBe(false)
      expect(existsSync(f.state)).toBe(false)
      expect(existsSync(f.config)).toBe(true)
      expect(removed).toHaveLength(3)
    } finally {
      rmSync(f.root, { recursive: true, force: true })
    }
  })
})
