import type { Payload } from "./first-action"

// Capture just after failure reproduction, or after the subsequent glob and four reads.
export function shellVariants(body: Payload, stage: "second" | "fourth" = "fourth") {
  const early = stage === "second"
  const expected = early ? "repo_overview,shell" : "repo_overview,shell/glob/read,read,read,read"
  const batches = body.messages.filter(m => m.role === "assistant")
    .map(m => m.tool_calls?.map(c => c.function.name).join(","))
  const results = body.messages.filter(m => m.role === "tool" && m.content.startsWith("exit=1\n"))
  const result = results[0]
  if (!body.stream || batches.join("/") !== expected
    || !result || results.length !== 1 || !result.content.endsWith("FAILED (failures=2)"))
    throw new Error("Unexpected parser exploration batches")
  const paths = result.content.match(/\/tmp\/tmp[\w-]{8}(?=\/next-1\/project\/test_results\.py")/g)
  if (paths?.length !== 2 || paths[0] !== paths[1] || !/^Ran 3 tests in \d+\.\d+s$/m.test(result.content))
    throw new Error("Unexpected parser failure format")
  const roots = ["/tmp/tmpalfaabcd", "/tmp/tmpbetaabcd"]
  if (early) roots.push("/tmp/tmpzetaabcd")
  return ["0.000", "0.001"].flatMap(time => roots.map(root => {
    const content = result.content.replaceAll(paths[0]!, root)
      .replace(/^Ran 3 tests in \d+\.\d+s$/m, `Ran 3 tests in ${time}s`)
    return { ...body, messages: body.messages.map(m => m === result ? { ...m, content } : m) }
  }))
}

// Only rewrite the first failure in the synthetic parser history, including later turns.
export function parserIntervention(body: Payload, mode: string) {
  if (!["raw", "clean", "hint", "both"].includes(mode)) throw new Error("Unknown parser intervention")
  const first = body.messages.find(m => m.role === "assistant")
  if (first?.tool_calls?.map(c => c.function.name).join(",") !== "repo_overview,shell") return false
  const failure = body.messages.find(m => m.role === "tool" && m.content.startsWith("exit=1\n"))
  if (!failure?.content.endsWith("FAILED (failures=2)")) return false
  if (failure.content.match(/\/tmp\/tmp[\w-]{8}\/next-1\/project\/test_results\.py"/g)?.length !== 2
    || !/^Ran 3 tests in \d+\.\d+s$/m.test(failure.content)) throw new Error("Unexpected initial failure")
  if (mode === "clean" || mode === "both") {
    failure.content = failure.content.replaceAll(/\/tmp\/tmp[\w-]{8}\/next-1\/project\/(?=test_results\.py")/g, "")
      .replace(/^Ran 3 tests in \d+\.\d+s$/m, "Ran 3 tests")
  }
  if (mode === "hint" || mode === "both") {
    const user = body.messages.find(m => m.role === "user")
    if (!user) throw new Error("Missing parser task")
    user.content += "\n실패를 재현한 직후 첫 조회에 test_results.py 읽기를 포함해."
  }
  return true
}
