import { describe, expect, test } from "bun:test"
import { toLocalPath } from "./paths"

describe("toLocalPath", () => {
  test("Windows 드라이브 경로를 WSL /mnt 경로로 바꾼다", () => {
    expect(toLocalPath("C:\\Users\\hjkim\\Pictures\\chart.png")).toBe("/mnt/c/Users/hjkim/Pictures/chart.png")
    expect(toLocalPath('"D:/work/image file.jpg"')).toBe("/mnt/d/work/image file.jpg")
    expect(toLocalPath("./local.png")).toBe("./local.png")
  })

  test("file:// URI와 퍼센트 인코딩을 로컬 경로로 바꾼다", () => {
    expect(toLocalPath("file:///C:/Users/hjkim/My%20Pictures/chart.png")).toBe("/mnt/c/Users/hjkim/My Pictures/chart.png")
  })

  test("WSL UNC 경로를 리눅스 절대 경로로 바꾼다", () => {
    expect(toLocalPath("\\\\wsl$\\Ubuntu\\home\\hjkim\\a.png")).toBe("/home/hjkim/a.png")
    expect(toLocalPath("\\\\wsl.localhost\\Ubuntu\\tmp\\b.png")).toBe("/tmp/b.png")
  })
})
