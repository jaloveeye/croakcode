import type { Payload } from "./first-action"

// Only replay the parser fixture after failure reproduction, glob and four reads.
export function shellVariants(body: Payload) {
  const batches = body.messages.filter(m => m.role === "assistant")
    .map(m => m.tool_calls?.map(c => c.function.name).join(","))
  const results = body.messages.filter(m => m.role === "tool" && m.content.startsWith("exit=1\n"))
  const result = results[0]
  if (!body.stream || batches.join("/") !== "repo_overview,shell/glob/read,read,read,read"
    || !result || results.length !== 1 || !result.content.endsWith("FAILED (failures=2)"))
    throw new Error("Expected the three parser exploration batches")
  const paths = result.content.match(/\/tmp\/tmp[\w-]{8}(?=\/next-1\/project\/test_results\.py")/g)
  if (paths?.length !== 2 || paths[0] !== paths[1] || !/^Ran 3 tests in \d+\.\d+s$/m.test(result.content))
    throw new Error("Unexpected parser failure format")
  return [0, 1, 2, 3].map(index => {
    const content = result.content.replaceAll(paths[0]!, index & 1 ? "/tmp/tmpbetaabcd" : "/tmp/tmpalfaabcd")
      .replace(/^Ran 3 tests in \d+\.\d+s$/m, index & 2 ? "Ran 3 tests in 0.001s" : "Ran 3 tests in 0.000s")
    return { ...body, messages: body.messages.map(m => m === result ? { ...m, content } : m) }
  })
}
