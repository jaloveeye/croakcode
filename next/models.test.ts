import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  estimateCost,
  fetchModelList,
  listModels,
  modelsFromProviderHook,
  normalizeLevel,
  normalizeModelId,
  parseModelCost,
  parseModelList,
  defaultReasoningLevel,
  readVariantPreference,
  resolveReasoningLevel,
  saveVariantPreference,
} from "./models"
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
          cost: { input: 3, output: 15, cache: { read: 0.3, write: 0.6 } },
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
        cost: { input: 3, output: 15, cache: { read: 0.3, write: 0.6 } },
      },
      { id: "croak-small", display: "croak-small", levels: ["none"], defaultLevel: null, limits: null, cost: null },
    ])
  })

  test("가격표를 읽고 입력/출력/캐시/추론 토큰 비용을 계산한다", () => {
    expect(parseModelCost({ input: "3" })).toBeNull()
    expect(parseModelCost({ input: 3, output: 15, cache_read: 0.3, cache_write: 0.6 })).toEqual({
      input: 3,
      output: 15,
      cache: { read: 0.3, write: 0.6 },
    })
    expect(parseModelCost({ cache: { read: 0.3 } })).toEqual({
      input: 0,
      output: 0,
      cache: { read: 0.3, write: 0 },
    })
    const usage = { input: 1200, output: 300, reasoning: 100, cache: { read: 200, write: 0 } }
    expect(estimateCost(usage, { input: 3, output: 15, cache: { read: 0.3, write: 0.6 } })).toBeCloseTo(
      0.00756,
      8,
    )
    expect(estimateCost(usage, null)).toBe(0)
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

  test("provider 훅의 ModelV2 모양을 모델 정보로 읽는다", () => {
    const models = modelsFromProviderHook({
      "hook-model": {
        id: "hook-model",
        name: "훅 모델",
        variants: [{ id: "low" }, { id: "high" }],
        limit: { context: 4096, output: 512 },
        cost: [{ input: 1.5, output: 2, cache: { read: 0.1, write: 0.2 } }],
      },
      disabled: { id: "disabled", enabled: false },
      "bad id": { name: "무시" },
      objectVariants: {
        name: "객체 변형",
        variants: { none: {}, medium: {} },
        cost: { input: 1, output: 2 },
      },
      alias: { id: "vendor-model", name: "별칭" },
    })
    expect(models).toEqual([
      {
        id: "hook-model",
        display: "훅 모델",
        levels: ["low", "high"],
        defaultLevel: null,
        limits: { context: 4096, output: 512 },
        cost: { input: 1.5, output: 2, cache: { read: 0.1, write: 0.2 } },
      },
      {
        id: "objectVariants",
        display: "객체 변형",
        levels: ["none", "medium"],
        defaultLevel: null,
        limits: null,
        cost: { input: 1, output: 2, cache: { read: 0, write: 0 } },
      },
      {
        id: "alias",
        display: "별칭",
        levels: [],
        defaultLevel: null,
        limits: null,
        cost: null,
      },
    ])
    expect(modelsFromProviderHook(null)).toEqual([])
  })
})


test("선택한 추론 수준은 모델별로 보존하고 기본값으로 복원할 수 있다", () => {
  const model = "litellm-head/croak"
  saveVariantPreference(model, "high")
  saveVariantPreference("another-model", "low")
  expect(readVariantPreference(model)).toBe("high")
  expect(readVariantPreference("another-model")).toBe("low")
  saveVariantPreference(model, null)
  expect(readVariantPreference(model)).toBeNull()
  expect(readVariantPreference("another-model")).toBe("low")
})

test("지원하지 않는 저장 수준은 모델 기본값으로 되돌린다", () => {
  const info = {
    id: "croak",
    display: "사내 모델",
    levels: ["low", "high"],
    defaultLevel: "high",
    limits: null,
    cost: null,
  }
  expect(resolveReasoningLevel("high", info)).toBe("high")
  expect(resolveReasoningLevel("none", info)).toBe("high")
  expect(resolveReasoningLevel("none", { ...info, levels: [], defaultLevel: null })).toBeNull()
  expect(resolveReasoningLevel(null, info)).toBeNull()
  expect(resolveReasoningLevel("high", null)).toBe("high")
})

test("기본 추론 수준은 모델이 low를 지원하면 low, 아니면 게이트 기본값이다", () => {
  const info = {
    id: "croak",
    display: "사내 모델",
    levels: ["none", "low", "high"],
    defaultLevel: "none",
    limits: null,
    cost: null,
  }
  expect(defaultReasoningLevel(info)).toBe("low")
  expect(defaultReasoningLevel({ ...info, levels: ["none", "high"], defaultLevel: "high" })).toBe("high")
  expect(defaultReasoningLevel({ ...info, levels: ["none"], defaultLevel: "none" })).toBe("none")
  expect(defaultReasoningLevel({ ...info, levels: [], defaultLevel: null })).toBeNull()
  expect(defaultReasoningLevel(null)).toBe("low")
})
