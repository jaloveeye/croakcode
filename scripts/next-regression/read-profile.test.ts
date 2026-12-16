import { expect, test } from "bun:test"
import { readProfile } from "./read-profile"

function inspect(name: string, args: object, text: string) {
  const fn = {name,arguments:JSON.stringify(args)}
  return readProfile({messages:[
    {role:"assistant",tool_calls:[{id:"a",function:fn}]},
    {role:"tool",tool_call_id:"b",content:"unrelated"},
    {role:"tool",tool_call_id:"a",content:text},
  ]}).steps[0]
}

test("recognize continuous returned lines in both formats, without recording source", () => {
  for (const header of ["[4-5/8]\n","<path>private</path>\n<content>\n"]) {
    const row = inspect("read",{filePath:"/tmp/tmpalfaabcd/next-1/project/tui.ts", offset:4,limit:20},
      header+"4: private\n5: xyz\n")
    expect(row).toMatchObject({file:"tui.ts",start:4,end:5,limit:20})
    expect(JSON.stringify(row)).not.toContain("private")
  }
  expect(inspect("read",{filePath:"private"},"1: a\n3: b")).toMatchObject({file:"other",start:null})
})

test("distinguish search hits and shell categories", () => {
  expect(inspect("grep",{},"tui.ts:3886: text").rule).toBe(true)
  expect(inspect("grep",{},"/dir/tui.ts:\n  Line 3886: text")).toMatchObject({hits:1,rule:true})
  expect(inspect("grep",{},"/dir/other.ts:\n  Line 3886: text").rule).toBe(false)
  expect(inspect("bash",{command:"ls -la"},"").category).toBe("list")
  expect(inspect("bash",{command:"ls && cat private"},"").category).toBe("other")
  expect(inspect("shell",{command:"python3",args:["-m","unittest","-q"]},"").category).toBe("test")
})

test("retain only tui implementation search coordinates", () => {
  const result = inspect("grep", {}, "tui.test.ts:1212: private\ntui.ts:3989: private\n/dir/tui.ts:\n  Line 1213: private")
  expect(result.tuiLines).toEqual([3989,1213])
  expect(JSON.stringify(result)).not.toContain("private")
})

test("DSH uses file_path and unindented match rows", () => {
  expect(inspect("read",{file_path:"tui.ts",offset:8},"<content>\n8: private\n9: text\n</content>"))
    .toMatchObject({file:"tui.ts",start:8,end:9})
  expect(inspect("grep",{},"tui.ts\nLine 1212: text\nLine 3989: text\n\nother.ts\nLine 4: text"))
    .toMatchObject({hits:3,tuiLines:[1212,3989]})
})
