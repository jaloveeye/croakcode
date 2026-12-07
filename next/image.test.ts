import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  MAX_IMAGE_BYTES,
  describeImage,
  formatBytes,
  imageDataUrl,
  readClipboardImage,
  readImageFile,
  sniffImageMime,
} from "./image"

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
)

let dir = ""
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = ""
})

function temp(): string {
  if (!dir) dir = mkdtempSync(join(tmpdir(), "croak-image-"))
  return dir
}

describe("image sniff/format", () => {
  test("매직 바이트로 png/jpeg/gif/webp 를 판별한다", () => {
    expect(sniffImageMime(PNG)).toBe("image/png")
    expect(sniffImageMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg")
    expect(sniffImageMime(Buffer.from("GIF89a....", "ascii"))).toBe("image/gif")
    expect(sniffImageMime(Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP")]))).toBe(
      "image/webp",
    )
  })

  test("이미지가 아닌 내용은 거부한다", () => {
    expect(sniffImageMime(Buffer.from("not an image"))).toBeNull()
    expect(sniffImageMime(Buffer.alloc(0))).toBeNull()
  })

  test("바이트와 data URL, 사람용 설명을 만든다", () => {
    expect(formatBytes(512)).toBe("512 B")
    expect(formatBytes(2048)).toBe("2.0 KB")
    expect(formatBytes(2 * 1024 * 1024)).toBe("2.0 MB")
    const image = { mime: "image/png", data: "AAAA", size: 3, filename: "a.png" }
    expect(imageDataUrl(image)).toBe("data:image/png;base64,AAAA")
    expect(describeImage(image)).toBe("a.png (image/png, 3 B)")
    expect(describeImage({ ...image, filename: undefined })).toStartWith("clipboard (image/png")
    expect(describeImage({ ...image, filename: "a\nb.png" })).toStartWith("a?b.png (image/png")
  })
})

describe("readImageFile", () => {
  test("이미지 파일을 base64 첨부로 읽는다", () => {
    const file = join(temp(), "dot.png")
    writeFileSync(file, PNG)
    const image = readImageFile(file)
    expect(image.mime).toBe("image/png")
    expect(image.filename).toBe("dot.png")
    expect(image.size).toBe(PNG.length)
    expect(Buffer.from(image.data, "base64").equals(PNG)).toBe(true)
  })

  test("빈 파일·너무 큰 파일·이미지가 아닌 파일을 거부한다", () => {
    const empty = join(temp(), "empty.png")
    writeFileSync(empty, "")
    expect(() => readImageFile(empty)).toThrow("비어 있다")

    const huge = join(temp(), "huge.png")
    writeFileSync(huge, Buffer.alloc(MAX_IMAGE_BYTES + 1))
    expect(() => readImageFile(huge)).toThrow("너무 크다")

    const text = join(temp(), "a.png")
    writeFileSync(text, "hello")
    expect(() => readImageFile(text)).toThrow("지원하지 않는 이미지 형식")

    expect(() => readImageFile(join(temp(), "missing.png"))).toThrow("찾을 수 없다")
  })
})

describe("readClipboardImage", () => {
  test("Linux 는 wl-paste 결과를 이미지로 읽는다", () => {
    const calls: string[] = []
    const image = readClipboardImage(
      (command) => {
        calls.push(command)
        return command === "wl-paste" ? PNG : null
      },
      "linux",
      false,
    )
    expect(image?.mime).toBe("image/png")
    expect(image?.filename).toBe("clipboard")
    expect(calls).toEqual(["wl-paste"])
  })

  test("wl-paste 가 없으면 xclip 으로 넘어간다", () => {
    const calls: string[] = []
    const image = readClipboardImage(
      (command) => {
        calls.push(command)
        return command === "xclip" ? PNG : null
      },
      "linux",
      false,
    )
    expect(image?.mime).toBe("image/png")
    expect(calls).toEqual(["wl-paste", "xclip"])
  })

  test("이미지가 아닌 클립보드는 null 이다", () => {
    expect(readClipboardImage(() => Buffer.from("text"), "linux", false)).toBeNull()
    expect(readClipboardImage(() => null, "linux", false)).toBeNull()
  })

  test("Windows PowerShell 의 base64 출력을 읽는다", () => {
    const image = readClipboardImage(() => Buffer.from(PNG.toString("base64")), "win32", false)
    expect(image?.mime).toBe("image/png")
  })

  test("WSL 은 PowerShell 이 실패하면 Linux 도구로 넘어간다", () => {
    const calls: string[] = []
    const image = readClipboardImage(
      (command) => {
        calls.push(command)
        return command === "wl-paste" ? PNG : null
      },
      "linux",
      true,
    )
    expect(image?.mime).toBe("image/png")
    expect(calls).toEqual(["powershell.exe", "wl-paste"])
  })
})
