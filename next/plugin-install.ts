import { existsSync } from "node:fs"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import { dataDir } from "./paths"
import { jsoncLineCol, patchPluginList } from "./jsonc-edit"
import {
  isPathPluginSpec,
  readPluginManifest,
  resolvePluginTarget,
  type PluginKind,
  type PluginTarget,
} from "./plugin-spec"

export type PatchDeps = {
  readText: (file: string) => Promise<string>
  write: (file: string, text: string) => Promise<void>
  exists: (file: string) => Promise<boolean>
  files: (dir: string, name: "croakcode" | "tui") => string[]
}

export type PatchInput = {
  spec: string
  targets: PluginTarget[]
  force?: boolean
  global?: boolean
  directory: string
  config?: string
}

export type PatchItem = { kind: PluginKind; mode: "add" | "replace" | "noop"; file: string }
export type PatchResult =
  | { ok: true; dir: string; items: PatchItem[] }
  | { ok: false; code: "invalid_json"; kind: PluginKind; file: string; line: number; col: number; parse: string }
  | { ok: false; code: "patch_failed"; kind: PluginKind; error: unknown }

export const defaultPatchDeps: PatchDeps = {
  readText: (file) => readFile(file, "utf8"),
  write: async (file, text) => {
    await mkdir(dirname(file), { recursive: true, mode: 0o700 })
    await writeFile(file, text, { mode: 0o600 })
  },
  exists: async (file) => existsSync(file),
  files: (dir, name) => {
    if (name === "tui") return [join(dir, "tui.jsonc"), join(dir, "tui.json")]
    return [join(dir, "croakcode.jsonc"), join(dir, "croakcode.json"), join(dir, "config.json")]
  },
}

function patchDir(input: PatchInput): string {
  if (input.global) return input.config ?? dataDir()
  return join(resolve(input.directory), ".croakcode")
}

async function patchOne(
  dir: string,
  target: PluginTarget,
  spec: string,
  force: boolean,
  dep: PatchDeps,
): Promise<PatchResult | { ok: true; item: PatchItem }> {
  const name = target.kind === "server" ? "croakcode" : "tui"
  const files = dep.files(dir, name)
  let file = files[0] as string
  for (const candidate of files) {
    if (await dep.exists(candidate)) {
      file = candidate
      break
    }
  }

  let source: string
  try {
    source = await dep.readText(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") source = "{}"
    else return { ok: false, code: "patch_failed", kind: target.kind, error }
  }
  const text = source.trim() ? source : "{}"
  const value = target.opts ? [spec, target.opts] : spec
  const patched = patchPluginList(text, spec, value, force)
  if (!patched.ok) {
    const pos = jsoncLineCol(text, patched.offset)
    return {
      ok: false,
      code: "invalid_json",
      kind: target.kind,
      file,
      line: pos.line,
      col: pos.col,
      parse: patched.message,
    }
  }
  if (patched.mode === "noop") return { ok: true, item: { kind: target.kind, mode: "noop", file } }

  try {
    await dep.write(file, patched.text)
  } catch (error) {
    return { ok: false, code: "patch_failed", kind: target.kind, error }
  }
  return { ok: true, item: { kind: target.kind, mode: patched.mode, file } }
}

export async function patchPluginConfig(
  input: PatchInput,
  dep: PatchDeps = defaultPatchDeps,
): Promise<PatchResult> {
  const dir = patchDir(input)
  const items: PatchItem[] = []
  for (const target of input.targets) {
    const hit = await patchOne(dir, target, input.spec, Boolean(input.force), dep)
    if (!hit.ok) return hit
    items.push(hit.item)
  }
  return { ok: true, dir, items }
}

export type PlugDeps = {
  resolve: (spec: string) => Promise<string>
  readText: (file: string) => Promise<string>
  write: (file: string, text: string) => Promise<void>
  exists: (file: string) => Promise<boolean>
  files: (dir: string, name: "croakcode" | "tui") => string[]
  global: string
  log: {
    error: (message: string) => void
    info: (message: string) => void
    success: (message: string) => void
  }
}

export type PlugInput = { mod: string; global?: boolean; force?: boolean }
export type PlugContext = { directory: string }

export const defaultPlugDeps: PlugDeps = {
  resolve: resolvePluginTarget,
  readText: defaultPatchDeps.readText,
  write: defaultPatchDeps.write,
  exists: defaultPatchDeps.exists,
  files: defaultPatchDeps.files,
  global: dataDir(),
  log: {
    error: (message) => process.stderr.write(`croakcode-next: ${message}\n`),
    info: (message) => process.stdout.write(`${message}\n`),
    success: (message) => process.stdout.write(`${message}\n`),
  },
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** `plugin <module>` 명령의 본체. 설치, 매니페스트 확인, 설정 패치를 순서대로 수행한다. */
export function createPlugTask(input: PlugInput, dep: PlugDeps = defaultPlugDeps) {
  const mod = input.mod.trim()
  return async (ctx: PlugContext): Promise<boolean> => {
    if (!mod) {
      dep.log.error("모듈 이름이 필요하다")
      return false
    }

    let target: string
    try {
      target = await dep.resolve(mod)
    } catch (error) {
      dep.log.error(`"${mod}" 설치에 실패했다: ${messageOf(error)}`)
      return false
    }

    const manifest = await readPluginManifest(target)
    if (!manifest.ok) {
      if (manifest.code === "manifest_read_failed") {
        dep.log.error(`설치했지만 ${manifest.file} 를 읽지 못했다: ${messageOf(manifest.error)}`)
      } else {
        dep.log.error(`"${mod}" 는 지원하는 플러그인 엔트리가 없다`)
        dep.log.info('필요: exports["./server"], exports["./tui"], main 또는 oc-themes')
      }
      return false
    }

    // 상대 경로는 설정 파일 위치가 아니라 현재 cwd 기준이므로, 로더가 다시 해석할 수 있게 절대 URL 로 남긴다.
    const spec = isPathPluginSpec(mod) ? target : mod
    const patched = await patchPluginConfig(
      {
        spec,
        targets: manifest.targets,
        force: Boolean(input.force),
        global: Boolean(input.global),
        directory: ctx.directory,
        config: dep.global,
      },
      dep,
    )
    if (!patched.ok) {
      if (patched.code === "invalid_json") {
        dep.log.error(`잘못된 JSON: ${patched.file} (${patched.parse} at line ${patched.line}, column ${patched.col})`)
        dep.log.info("설정 파일을 고친 뒤 다시 실행하라")
      } else {
        dep.log.error(`설정을 수정하지 못했다: ${messageOf(patched.error)}`)
      }
      return false
    }

    for (const item of patched.items) {
      if (item.mode === "noop") dep.log.info(`이미 설정됨: ${item.file}`)
      else if (item.mode === "replace") dep.log.info(`교체됨: ${item.file}`)
      else dep.log.info(`추가됨: ${item.file}`)
    }
    dep.log.success(`설치 완료: ${mod}`)
    dep.log.info(`범위: ${input.global ? "전역" : "프로젝트"} (${patched.dir})`)
    return true
  }
}
