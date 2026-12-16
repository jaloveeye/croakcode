import { expect, test } from "bun:test"
import { runEvidence } from "./verification"

test("검사 근거는 실행과 요구사항 충족을 대신 판정하지 않는다", () => {
  expect(runEvidence()).toEqual({
    requirements: "unassessed",
    verification: { status: "unverified", zero: 0, failed: 0, unknown: 0, stale: 0 },
  })
  for (const [failed, unknown, stale, status] of [
    [0, 0, 0, "passed"],
    [0, 0, 1, "stale"],
    [0, 1, 1, "unknown"],
    [1, 1, 1, "failed"],
  ] as const) {
    const counts = { zero: 1, failed, unknown, stale }
    const event = { ...counts, type: "verification", round: 3 }
    expect(runEvidence(event)).toEqual({
      requirements: "unassessed", verification: { ...counts, status },
    })
  }
})
