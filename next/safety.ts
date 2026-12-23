import { basename } from "node:path"

/** 기존 내용을 비우거나 빈 컨테이너로 덮어쓰는 쓰기인지 본다. 새 파일이나 동일 내용은 해당하지 않는다. */
export function destructiveWrite(existing: string | null, next: string): boolean {
  if (existing === null) return false
  const oldText = existing.trim()
  const newText = next.trim()
  if (!oldText || oldText === newText) return false
  if (!newText) return true
  return newText === "{}" || newText === "[]" || newText === "null"
}

const DESTRUCTIVE_COMMANDS = new Set(["rm", "rmdir", "unlink", "shred", "truncate"])
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"])

/** 파일을 지우거나 비우는 셸 명령인지 본다. 이름은 보수적으로 명령 이름과 셸 스크립트를 함께 확인한다. */
export function destructiveShell(argv: string[]): boolean {
  if (argv.length === 0) return false
  const command = basename(argv[0].replaceAll("\\", "/")).toLowerCase()
  if (DESTRUCTIVE_COMMANDS.has(command)) return true
  if (command === "dd" && argv.some((part) => part.startsWith("of="))) return true
  if (command === "find" && argv.includes("-delete")) return true
  if (command === "cp" && argv.some((part) => part === "/dev/null")) return true
  if (SHELLS.has(command)) {
    const script = argv.slice(1).join(" ")
    if (/\b(?:rm|rmdir|unlink|shred|truncate)\b/.test(script)) return true
    if (/\bdd\b[^\n]*\bof=/.test(script)) return true
    if (/\bfind\b[^\n]*-delete\b/.test(script)) return true
    if (/(^|\s)(?::|true)?\s*>\s*(?!\/dev\/null)\S+/.test(script)) return true
  }
  return false
}

/** apply_patch가 파일을 삭제하는 패치인지 본다. */
export function destructivePatch(patchText: string): boolean {
  return /^\*\*\* Delete File: .+$/m.test(patchText)
}
