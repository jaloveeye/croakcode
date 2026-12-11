import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"

/** 한 이미지의 최대 크기. base64 로 부풀려도 요청 본문이 지나치게 커지지 않게 한다. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024
/** 한 메시지에 붙일 수 있는 이미지 수. */
export const MAX_ATTACHMENTS = 4

export type ImageAttachment = {
  mime: string
  /** data URL 에 넣을 base64 본문(접두사 제외). */
  data: string
  /** 원본 바이트 수. */
  size: number
  filename?: string
}

/** 클립보드 명령을 실행해 표준 출력만 돌려주는 최소 어댑터. 테스트에서 바꿔 끼운다. */
export type ClipboardRunner = (command: string, args: string[]) => Buffer | null

function defaultRunner(command: string, args: string[]): Buffer | null {
  try {
    const maxBuffer = Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 64 * 1024
    const result = spawnSync(command, args, { timeout: 1_500, maxBuffer })
    if (result.error || result.status !== 0 || !result.stdout) return null
    const output = Buffer.isBuffer(result.stdout) ? result.stdout : Buffer.from(result.stdout)
    return output.length > 0 ? output : null
  } catch {
    return null
  }
}

function ascii(buffer: Buffer, start: number, end: number): string {
  return buffer.subarray(start, end).toString("ascii")
}

/** 파일 내용(매직 바이트)으로 이미지 MIME 을 판별한다. 지원하지 않으면 null. */
export function sniffImageMime(buffer: Buffer): string | null {
  if (buffer.length >= 8 && buffer[0] === 0x89 && ascii(buffer, 1, 4) === "PNG" && buffer[4] === 0x0d) {
    return "image/png"
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg"
  if (buffer.length >= 6 && (ascii(buffer, 0, 6) === "GIF87a" || ascii(buffer, 0, 6) === "GIF89a")) {
    return "image/gif"
  }
  if (buffer.length >= 12 && ascii(buffer, 0, 4) === "RIFF" && ascii(buffer, 8, 12) === "WEBP") return "image/webp"
  return null
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function safeText(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]/g, "?").slice(0, 120)
}

export function describeImage(image: ImageAttachment): string {
  return `${image.filename ? safeText(image.filename) : "clipboard"} (${safeText(image.mime)}, ${formatBytes(image.size)})`
}

export function imageDataUrl(image: ImageAttachment): string {
  return `data:${image.mime};base64,${image.data}`
}

/** 한 요청에 실을 수 있는 이미지 수. 실제 모델 한도(67장)보다 여유를 둔 내장 기본값. */
export const MAX_REQUEST_IMAGES = 64

function isImagePart(part: unknown): boolean {
  return typeof part === "object" && part !== null && "type" in part && part.type === "image_url"
}

/**
 * OpenAI Chat Completions 형식 메시지 배열에서 image_url 파트만 세어 최신 MAX_REQUEST_IMAGES 장을 남긴다.
 * 입력은 건드리지 않고, 바뀐 메시지만 새 객체로 만든다. 한도 이하이면 원본 배열을 그대로 돌려준다.
 */
export function limitRequestImages(messages: unknown[]): {
  messages: unknown[]
  imageCount: number
  omittedImageCount: number
} {
  let result = messages
  let imageCount = 0
  let omittedImageCount = 0
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (typeof message !== "object" || !message || !("content" in message) || !Array.isArray(message.content)) continue
    const images = message.content.filter(isImagePart).length
    const keptCount = Math.min(images, MAX_REQUEST_IMAGES - imageCount)
    const omitted = images - keptCount
    imageCount += keptCount
    omittedImageCount += omitted
    if (!omitted) continue

    let skip = omitted
    const kept = message.content.filter((part) => {
      if (skip === 0 || !isImagePart(part)) return true
      skip -= 1
      return false
    })
    kept.push({
      type: "text",
      text: `[croakcode: 이전 이미지 ${omitted}개가 이번 요청에서 생략됐다. 필요하면 다시 첨부를 요청한다.]`,
    })
    if (result === messages) result = messages.slice()
    result[index] = { ...message, content: kept }
  }
  return { messages: result, imageCount, omittedImageCount }
}

/** 이미지 파일을 검증하고 base64 첨부로 읽는다. cwd 제한은 호출자가 validateReadTarget 으로 한다. */
export function readImageFile(file: string): ImageAttachment {
  let size: number
  try {
    const stat = statSync(file)
    if (!stat.isFile()) throw new Error("이미지가 일반 파일이 아니다")
    size = stat.size
  } catch (error) {
    if (error instanceof Error && error.message === "이미지가 일반 파일이 아니다") throw error
    throw new Error("이미지 파일을 찾을 수 없다")
  }
  if (size === 0) throw new Error("이미지 파일이 비어 있다")
  if (size > MAX_IMAGE_BYTES) throw new Error(`이미지가 너무 크다 (최대 ${formatBytes(MAX_IMAGE_BYTES)})`)
  const buffer = readFileSync(file)
  if (buffer.length > MAX_IMAGE_BYTES) throw new Error(`이미지가 너무 크다 (최대 ${formatBytes(MAX_IMAGE_BYTES)})`)
  const mime = sniffImageMime(buffer)
  if (!mime) throw new Error("지원하지 않는 이미지 형식이다 (png, jpeg, gif, webp)")
  return { mime, data: buffer.toString("base64"), size, filename: safeText(basename(file)) }
}

function toAttachment(buffer: Buffer, filename = "clipboard"): ImageAttachment | null {
  if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) return null
  const mime = sniffImageMime(buffer)
  if (!mime) return null
  return { mime, data: buffer.toString("base64"), size: buffer.length, filename }
}

function readPowershellImage(run: ClipboardRunner): ImageAttachment | null {
  const script =
    "Add-Type -AssemblyName System.Windows.Forms; $img = [System.Windows.Forms.Clipboard]::GetImage(); " +
    "if ($img) { $ms = New-Object System.IO.MemoryStream; $img.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png); " +
    "[System.Convert]::ToBase64String($ms.ToArray()) }"
  const output = run("powershell.exe", ["-NonInteractive", "-NoProfile", "-command", script])
  if (!output) return null
  const text = output.toString("utf8").trim()
  if (!text) return null
  const buffer = Buffer.from(text, "base64")
  return toAttachment(buffer)
}

function readMacClipboard(): ImageAttachment | null {
  const dir = mkdtempSync(join(tmpdir(), "croakcode-clipboard-"))
  const file = join(dir, "clip.png")
  try {
    const result = spawnSync(
      "osascript",
      [
        "-e",
        'set imageData to the clipboard as "PNGf"',
        "-e",
        `set fileRef to open for access POSIX file "${file}" with write permission`,
        "-e",
        "set eof fileRef to 0",
        "-e",
        "write imageData to fileRef",
        "-e",
        "close access fileRef",
      ],
      { timeout: 3_000 },
    )
    if (result.error || result.status !== 0) return null
    return readImageFile(file)
  } catch {
    return null
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * 클립보드에서 이미지를 읽는다. 이미지가 없거나 읽을 도구가 없으면 null.
 * Linux 는 wl-paste/xclip, macOS 는 osascript, Windows 는 PowerShell, WSL 은 PowerShell 우선 후 Linux 도구를 쓴다.
 */
export function readClipboardImage(
  run: ClipboardRunner = defaultRunner,
  os: NodeJS.Platform = process.platform,
  wsl = Boolean(process.env.WSL_DISTRO_NAME),
): ImageAttachment | null {
  if (os === "darwin") return readMacClipboard()
  if (os === "win32") return readPowershellImage(run)
  if (wsl) {
    const image = readPowershellImage(run)
    if (image) return image
  }
  if (os === "linux") {
    for (const [command, args] of [
      ["wl-paste", ["-t", "image/png"]],
      ["xclip", ["-selection", "clipboard", "-t", "image/png", "-o"]],
    ] as const) {
      const output = run(command, [...args])
      const image = output ? toAttachment(output) : null
      if (image) return image
    }
  }
  return null
}
