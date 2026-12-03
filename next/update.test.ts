import { afterAll, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { check, classify, compareVersions, entryFor, install, parseManifest, target, type Manifest } from "./update"

const roots: string[] = []
function root(): string {
  const dir = mkdtempSync(join(tmpdir(), "croak-update-test-"))
  roots.push(dir)
  return dir
}

afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true })
})

function manifest(version = "9.9.9", archive = "croakcode-9.9.9-linux-x64.tar.gz", sha = "a".repeat(64)): Manifest {
  return {
    product: "croakcode",
    latest: version,
    minimum: "0.0.1",
    files: {
      [target()]: { file: archive, sha256: sha, size: 10 },
    },
  }
}

describe("update", () => {
  test("버전을 semver 없이 비교한다", () => {
    expect(compareVersions("0.1.0", "0.1.0")).toBe(0)
    expect(compareVersions("0.1.0-next", "0.1.0")).toBe(-1)
    expect(compareVersions("0.1.0", "0.1.0-next")).toBe(1)
    expect(compareVersions("0.2.0", "0.1.9")).toBe(1)
    expect(compareVersions("1.0.0-alpha.2", "1.0.0-alpha.10")).toBe(-1)
    expect(compareVersions("1.0.0-beta", "1.0.0-alpha.9")).toBe(1)
  })

  test("매니페스트를 검증하고 업데이트 종류를 나눈다", () => {
    const value = manifest("1.2.0")
    value.minimum = "1.1.0"
    expect(parseManifest(value).latest).toBe("1.2.0")
    expect(classify(value, "1.0.0").kind).toBe("required")
    expect(classify(value, "1.1.5").kind).toBe("optional")
    expect(classify(value, "1.2.0").kind).toBe("current")
    expect(() => parseManifest({ ...value, product: "other" })).toThrow()
    expect(() => parseManifest({ ...value, minimum: "2.0.0" })).toThrow()
    expect(() => classify(value, "nope")).toThrow()
  })

  test("플랫폼 아카이브를 고른다", () => {
    const value = manifest()
    expect(entryFor(value).file).toContain("linux-x64")
    expect(() => entryFor(value, "linux", "ia32")).toThrow()
    expect(() => entryFor({ ...value, latest: "9.9.8" })).toThrow()
    expect(() => entryFor({ ...value, files: {} })).toThrow()
  })

  test("캐시를 재사용하고 force 로 다시 확인한다", async () => {
    const dir = root()
    const path = join(dir, "update-cache.json")
    let calls = 0
    const download = async () => {
      calls++
      return Response.json(manifest("2.0.0"))
    }
    const first = await check({ gate: "https://gate.test", version: "1.0.0", cachePath: path, download })
    expect(first.kind).toBe("optional")
    const second = await check({ gate: "https://gate.test", version: "1.0.0", cachePath: path, download })
    expect(second.kind).toBe("optional")
    expect(calls).toBe(1)
    await check({ gate: "https://gate.test", version: "1.0.0", cachePath: path, download, force: true })
    expect(calls).toBe(2)
  })

  test("다운로드가 실패하면 캐시로 대체한다", async () => {
    const dir = root()
    const path = join(dir, "update-cache.json")
    const good = async () => Response.json(manifest("2.0.0"))
    await check({ gate: "https://gate.test", version: "1.0.0", cachePath: path, download: good })
    const failed = async () => {
      throw new Error("offline")
    }
    const status = await check({ gate: "https://gate.test", version: "1.0.0", cachePath: path, download: failed })
    expect(status.manifest.latest).toBe("2.0.0")
    await expect(check({ gate: "https://gate.test", version: "1.0.0", cachePath: path, download: failed, force: true })).rejects.toThrow("offline")
  })

  test("릴리스 아카이브를 검증해 설치한다", async () => {
    const dir = root()
    const source = join(dir, "source")
    mkdirSync(join(source, "bin"), { recursive: true })
    mkdirSync(join(source, "config"), { recursive: true })
    writeFileSync(join(source, "bin", "croakcode"), "new binary")
    writeFileSync(join(source, "config", "app.json"), "{}")
    const archive = join(dir, "release.tar.gz")
    const tar = Bun.spawnSync(["tar", "-czf", archive, "-C", source, "bin/croakcode", "config/app.json"])
    expect(tar.exitCode).toBe(0)
    const bytes = readFileSync(archive)
    const sha = createHash("sha256").update(bytes).digest("hex")
    const value = manifest("9.9.9", `croakcode-9.9.9-${target()}.tar.gz`, sha)
    const entry = value.files[target()]!
    entry.size = bytes.length
    const installed = join(dir, "install", "croakcode")
    const config = join(dir, "config")
    mkdirSync(join(dir, "install"), { recursive: true })
    mkdirSync(config, { recursive: true })
    writeFileSync(installed, "old binary")
    writeFileSync(join(config, "old.json"), "{}")
    const download = async () => new Response(bytes)
    const result = await install(value, {
      installed,
      execPath: installed,
      configPath: config,
      gate: "https://gate.test",
      download,
    })
    expect(result.installed).toBe(installed)
    expect(readFileSync(installed, "utf8")).toBe("new binary")
    expect(readFileSync(join(config, "app.json"), "utf8")).toBe("{}")
    expect(existsSync(join(config, "old.json"))).toBe(false)
  })

  test("체크섬이 다르면 기존 바이너리를 바꾸지 않는다", async () => {
    const dir = root()
    const installed = join(dir, "croakcode")
    writeFileSync(installed, "old binary")
    const value = manifest("9.9.9", `croakcode-9.9.9-${target()}.tar.gz`, "b".repeat(64))
    value.files[target()]!.size = 3
    const download = async () => new Response("bad")
    await expect(
      install(value, { installed, execPath: installed, configPath: join(dir, "config"), gate: "https://gate.test", download }),
    ).rejects.toThrow("checksum")
    expect(readFileSync(installed, "utf8")).toBe("old binary")
  })

  test("설치 위치가 아니면 업데이트를 거부한다", async () => {
    const dir = root()
    await expect(
      install(manifest(), {
        installed: join(dir, "croakcode"),
        execPath: join(dir, "other"),
        configPath: join(dir, "config"),
        gate: "https://gate.test",
      }),
    ).rejects.toThrow("release installer")
  })
})
