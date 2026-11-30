import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fetchModelList, listModels, normalizeLevel, normalizeModelId, parseModelList } from "./models"
import type { Gate } from "./gate"

let root = ""
const prevConfig = process.env.CROAK_CONFIG_DIR

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "croak-models-"))
  process.env.CROAK_CONFIG_DIR = root
})

afterEach(() => {
  if (prevConfig === undefined) delete process.env.CROAK_CONFIG_DIR
  else process.env.CROAK_CONFIG_DIR = prevConfig
  rmSync(root, { recursive: true, force: true })
})

function gateWith(get: (route: string, timeoutMs: number) => Promise<Response>): Gate {
  return {
    publicKey: null as unknown as Gate["publicKey"],
    async post() {
      throw new Error("unexpected post")
    },
    get,
  }
}

describe("model list", () => {
  test("게이트 응답을 별칭·화면 이름·수준·한도로 검증한다", () => {
    const models = parseModelList({
      models: [
        {
          id: "croak",
          display: "사내 모델",
          levels: ["none", "low", "high", "low", "BAD LEVEL"],
          default: "low",
          limits: { context: 200_000, output: 8_192 },
        },
        { alias: "croak-small", levels: ["none"], default: "high" },
        { id: "bad id!" },
        { id: "croak", display: "중복" },
      ],
    })

    expect(models).toEqual([
      {
        id: "croak",
        display: "사내 모델",
        levels: ["none", "low", "high"],
        defaultLevel: "low",
        limits: { context: 200_000, output: 8_192 },
      },
      { id: "croak-small", display: "croak-small", levels: ["none"], defaultLevel: null, limits: null },
    ])
  })

  test("목록이 비었거나 배열이 아니면 거부한다", () => {
    expect(() => parseModelList({ models: [] })).toThrow("사용할 수 있는 모델")
    expect(() => parseModelList({})).toThrow("models 배열")
    expect(() => parseModelList(null)).toThrow("응답이 올바르지 않다")
  })

  test("별칭과 수준 형식을 검사한다", () => {
    expect(normalizeModelId(" croak-small ")).toBe("croak-small")
    expect(normalizeModelId("bad model")).toBeNull()
    expect(normalizeModelId("")).toBeNull()
    expect(normalizeLevel("HIGH")).toBeNull()
    expect(normalizeLevel("high")).toBe("high")
    expect(normalizeLevel("none1")).toBe("none1")
  })

  test("게이트가 실패하면 마지막 캐시를 쓴다", async () => {
    const fresh = gateWith(async () =>
      Response.json({
        models: [{ id: "croak", display: "사내 모델", levels: ["none"], default: "none" }],
      }),
    )
    const models = await fetchModelList(fresh)
    expect(models[0]?.id).toBe("croak")

    const down = gateWith(async () => {
      throw new Error("offline")
    })
    const result = await listModels(down)
    expect(result.source).toBe("cache")
    expect(result.models.map((model) => model.id)).toEqual(["croak"])
  })

  test("캐시도 없이 게이트가 실패하면 오류를 돌려준다", async () => {
    const down = gateWith(async () => new Response("down", { status: 503 }))
    await expect(listModels(down)).rejects.toThrow("HTTP 503")
  })
})
