import { describe, expect, test } from "bun:test"
import { nodeValue, parseJsonc, patchPluginList } from "./jsonc-edit"

describe("jsonc-edit", () => {
  test("주석을 보존하면서 plugin 배열에 추가한다", () => {
    const text = `{
  // head
  "plugin": [
    // keep
    "seed@1.0.0"
  ],
  // tail
  "model": "x"
}
`
    const out = patchPluginList(text, "acme@1.2.3", "acme@1.2.3")
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.mode).toBe("add")
    expect(out.text).toContain("// head")
    expect(out.text).toContain("// keep")
    expect(out.text).toContain("// tail")
    expect(nodeValue(parseJsonc(out.text))).toEqual({
      plugin: ["seed@1.0.0", "acme@1.2.3"],
      model: "x",
    })
  })

  test("plugin 항목이 없으면 객체 끝에 추가한다", () => {
    const out = patchPluginList(`{\n  "model": "x"\n}\n`, "@scope/acme@2.0.0", "@scope/acme@2.0.0")
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(nodeValue(parseJsonc(out.text))).toEqual({ model: "x", plugin: ["@scope/acme@2.0.0"] })
  })

  test("force 로 문자열 항목과 튜플 첫 원소를 교체하고 중복을 지운다", () => {
    const text = `{
  "plugin": [
    // keep this note
    ["acme@1.0.0", { "mode": "safe" }],
    "acme@1.1.0",
    "other@1.0.0"
  ]
}`
    const out = patchPluginList(text, "acme@2.0.0", "acme@2.0.0", true)
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.mode).toBe("replace")
    expect(out.text).toContain("// keep this note")
    expect(nodeValue(parseJsonc(out.text))).toEqual({
      plugin: [["acme@2.0.0", { mode: "safe" }], "other@1.0.0"],
    })
  })

  test("force 없이는 기존 패키지 버전을 바꾸지 않는다", () => {
    const text = `{ "plugin": ["acme@1.0.0"] }`
    const out = patchPluginList(text, "acme@2.0.0", "acme@2.0.0")
    expect(out).toEqual({ ok: true, text, mode: "noop" })
  })

  test("잘못된 JSON 은 위치와 함께 실패한다", () => {
    const out = patchPluginList('{\n  "plugin": ["acme@1.0.0",}\n', "acme@2.0.0", "acme@2.0.0")
    expect(out.ok).toBe(false)
    if (out.ok) return
    expect(out.offset).toBeGreaterThan(0)
  })
})

describe("jsonc trailing comma", () => {
  test("객체·배열의 마지막 쉼표를 허용한다", () => {
    expect(nodeValue(parseJsonc(`{ "plugin": ["acme@1.0.0",], }`))).toEqual({ plugin: ["acme@1.0.0"] })
  })
})

describe("jsonc comment preservation", () => {
  test("주석만 있는 빈 객체에 plugin 을 넣어도 주석을 남긴다", () => {
    const out = patchPluginList("{\n  // 설정\n}", "acme@1.0.0", "acme@1.0.0")
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.text).toContain("// 설정")
    expect(nodeValue(parseJsonc(out.text))).toEqual({ plugin: ["acme@1.0.0"] })
  })

  test("주석만 있는 빈 plugin 배열에 항목을 넣어도 주석을 남긴다", () => {
    const out = patchPluginList('{ "plugin": [\n  // 비어 있음\n] }', "acme@1.0.0", "acme@1.0.0")
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.text).toContain("// 비어 있음")
    expect(nodeValue(parseJsonc(out.text))).toEqual({ plugin: ["acme@1.0.0"] })
  })
})
