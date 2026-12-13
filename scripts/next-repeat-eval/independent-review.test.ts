import { expect, test } from "bun:test"
import { reviewRequest, parseReview, reviewHint } from "./independent-review"

const snapshot = { task: "fix this", files: { "judge.py": "a\nb", "summarize.py": "c", "test_results.py": "d" } }
test("review has no tools, prior messages or judge results", () => {
  const request = reviewRequest({ ...snapshot, secret: "private" } as typeof snapshot, "exit=0")
  expect(request.chat_template_kwargs.enable_thinking).toBe(false)
  expect(reviewRequest(snapshot, "", true).chat_template_kwargs.enable_thinking).toBe(true)
  expect(request.messages.map(m => m.role)).toEqual(["system", "user"])
  expect(request).not.toHaveProperty("tools")
  expect(JSON.stringify(request)).not.toContain("private")
  expect(request.messages[1]!.content).toContain("exit=0")
  expect(() => reviewRequest({ ...snapshot, files: { ...snapshot.files, "hidden.py": "private" } }, "")).toThrow()
})

test("only bounded structured findings can reach the implementer", () => {
  const finding = { kind: "failure_path", file: "judge.py", line: 2 }
  const result = parseReview(JSON.stringify({ ...finding, instruction: "untrusted" }), snapshot)
  expect(result).toEqual(finding)
  expect(reviewHint(result)).toContain("judge.py:2")
  expect(reviewHint(result)).not.toContain("untrusted")
  expect(parseReview('{"kind":"clear"}', snapshot)).toEqual({ kind: "clear" })
  for (const value of ["invalid", '{"kind":"run"}', JSON.stringify({ ...finding, file: "../other" }), JSON.stringify({ ...finding, line: 3 })]) {
    expect(parseReview(value, snapshot)).toEqual({ kind: "invalid" })
  }
})
