import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  MAX_IMAGE_BYTES,
  MAX_REQUEST_IMAGES,
  describeImage,
  formatBytes,
  imageDataUrl,
  limitRequestImages,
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

describe("모델 요청 이미지 한도", () => {
  function imagePart(n: number) {
    return { type: "image_url", image_url: { url: `https://example.test/img-${n}.png` } }
  }

  test("한도 이하이면 원본 배열을 그대로 돌려준다", () => {
    const messages = [
      { role: "user", content: [{ type: "text", text: "hi" }, imagePart(1)] },
      { role: "user", content: Array.from({ length: MAX_REQUEST_IMAGES - 1 }, (_, i) => imagePart(i + 2)) },
    ]
    const result = limitRequestImages(messages)
    expect(result.messages).toBe(messages)
    expect(result.imageCount).toBe(MAX_REQUEST_IMAGES)
    expect(result.omittedImageCount).toBe(0)
  })

  test("총 68장이면 앞 4장만 탈락하고 최신 64장이 남는다", () => {
    const messages = Array.from({ length: 68 }, (_, i) => ({
      role: "user",
      content: [{ type: "text", text: `m${i}` }, imagePart(i)],
    }))
    const snapshot = JSON.stringify(messages)
    const result = limitRequestImages(messages)
    expect(result.imageCount).toBe(64)
    expect(result.omittedImageCount).toBe(4)
    expect(JSON.stringify(messages)).toBe(snapshot)
    const kept: number[] = []
    for (const message of result.messages as { content: { type: string; image_url?: { url: string } }[] }[]) {
      for (const part of message.content) {
        if (part.type === "image_url") kept.push(Number(part.image_url!.url.match(/img-(\d+)/)![1]))
      }
    }
    expect(kept).toEqual(Array.from({ length: 64 }, (_, i) => i + 4))
    const first = (result.messages[0] as { content: { type: string; text?: string }[] }).content
    expect(first.some((part) => part.type === "text" && part.text?.includes("이전 이미지 1개"))).toBe(true)
  })

  test("한도가 메시지 중간에 걸려도 텍스트와 최신 이미지 순서를 유지한다", () => {
    const messages = [
      { role: "system", content: "sys" },
      { role: "user", content: [{ type: "text", text: "old" }, imagePart(0), imagePart(1)] },
      { role: "assistant", content: [{ type: "text", text: "ok" }], tool_call_id: "t1" },
      { role: "user", content: Array.from({ length: 66 }, (_, i) => imagePart(i + 2)) },
    ]
    const snapshot = JSON.stringify(messages)
    const result = limitRequestImages(messages)
    expect(result.imageCount).toBe(64)
    expect(result.omittedImageCount).toBe(4)
    expect(JSON.stringify(messages)).toBe(snapshot)
    expect(result.messages[0]).toBe(messages[0])
    expect(result.messages[2]).toBe(messages[2])
    const oldContent = (result.messages[1] as { content: { type: string; text?: string }[] }).content
    expect(oldContent[0]).toEqual({ type: "text", text: "old" })
    expect(oldContent.filter((part) => part.type === "image_url")).toHaveLength(0)
    expect(oldContent[oldContent.length - 1]).toEqual({
      type: "text",
      text: "[croakcode: 이전 이미지 2개가 이번 요청에서 생략됐다. 필요하면 다시 첨부를 요청한다.]",
    })
    const latest = (result.messages[3] as { content: { type: string; image_url?: { url: string } }[] }).content
    const urls = latest.filter((part) => part.type === "image_url").map((part) => part.image_url!.url)
    expect(urls).toEqual(Array.from({ length: 64 }, (_, i) => `https://example.test/img-${i + 4}.png`))
  })

  test("malformed 메시지와 비배열 content 는 그대로 통과한다", () => {
    const messages = [null, { role: "user", content: "plain" }, { role: "user" }, 42]
    const result = limitRequestImages(messages)
    expect(result.messages).toBe(messages)
    expect(result.imageCount).toBe(0)
    expect(result.omittedImageCount).toBe(0)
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
