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
