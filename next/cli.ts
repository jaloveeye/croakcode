#!/usr/bin/env bun
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { arch, homedir, release, type as osType } from "node:os"
import { createInterface } from "node:readline"
import { PassThrough, Writable } from "node:stream"
import { dirname, join, resolve } from "node:path"
import { authorizeRead, openGate, type Gate } from "./gate"
import { completion, type Call, type Message } from "./chat"
import { runEvidence } from "./verification"
import type { TurnOutcome } from "./turn-timing"
import { readFileBounded, SafeError, validateFilename } from "./fsafe"
import {
  acknowledgeToolAttempt,
  createHistoryStore,
  createStore,
  databasePath,
  deleteHistory,
  exportHistory,
  exportHistoryV2,
  forkHistory,
  importHistory,
  importLegacyHistory,
  latestHistory,
  legacyMirrorFile,
  legacySessionFile,
  listHistory,
  listToolAttempts,
  loadHistory,
  migrateDb,
  queryDb,
  statsHistory,
} from "./store"
import { startSession, SessionError } from "./session"
import type { HistoryStore, LoadedHistory } from "./store"
import { formatSize, planUninstall, removeUninstallTargets } from "./uninstall"
import { check as checkUpdate, install as installUpdate } from "./update"
import { AGENT_PERMISSIONS, AgentError, createAgentFile, listAgents, resolveAgent } from "./agents"
import { loadConfig, type ConfigProvenance } from "./config"
import { DEFAULT_MODEL, listModels, normalizeLevel } from "./models"
import { createTui, type Status } from "./tui"
import { loadTuiConfig } from "./tui-config"
import { loadTuiPlugins, type TuiPluginToast } from "./tui-plugins"
import { listPeers, PeerError } from "./peers"
import { buildSessionTree, buildTimeline, renderSessionTree, renderTimeline } from "./timeline"
import { resolveProject, type ResolvedProject } from "./project"
import { assertPublicDns, parseUrl, WebFetchError } from "./webfetch"
import {
  authUrl,
  caFile,
  exchange as exchangeAuthCode,
  load as loadAuthSession,
  logout as logoutAuthSession,
  pkce,
  sessionFile,
} from "./auth"
import { configFile, dataDir, dbFile, legacyDbFiles, peersDir, repoCacheDir, socketDir, tuiFile } from "./paths"
import { loadSettings } from "./settings"
import { VERSION } from "./version"
import { discoverSkills } from "./skills"
import { startServer, type ServeHandle } from "./server"
import { openapiDocument, withCodeSamples } from "./openapi"
import {
  ConsoleError,
  activeAccount,
  listAccounts,
  login as consoleLogin,
  orgsByAccount,
  removeAccount,
  setActiveOrg,
} from "./console"
import {
  emptyPlugins,
  loadPlugins,
  pluginAuthHook,
  pluginAuthProviders,
  pluginProviderIDs,
  type LoadedPlugins,
  type PluginAuthMethod,
  type PluginAuthOAuthResult,
  type PluginAuthPrompt,
  type PluginAuthSuccess,
} from "./plugins"
import {
  hasProviderAuth,
  parseProviderAuth,
  providerAuthGet,
  providerAuthRemove,
  providerAuthSet,
  type ProviderAuth,
} from "./provider-auth"
import { AttachError, createRemoteSession } from "./attach"
import { AcpError, runAcp } from "./acp"
import { MAX_ATTACHMENTS, MAX_IMAGE_BYTES, sniffImageMime, type ImageAttachment } from "./image"
import {
  GITHUB_WORKFLOW_FILE,
  GithubError,
  createGithubComment,
  createGithubPullRequest,
  getGithubDefaultBranch,
  githubEventContext,
  githubPrompt,
  githubWorkflow,
  resolveGithubToken,
  type GithubEventContext,
} from "./github"
import { createPlugTask } from "./plugin-install"
import { commandArguments } from "./commands"
import {
  addMcpServer,
  authenticateMcp,
  connectMcp,
  listMcpAuth,
  loadMcpConfig,
  McpError,
  mcpAuthStatus,
  mcpAuthSummary,
  removeMcpAuth,
  type McpAuthStatus,
  type McpServerConfig,
  type McpServerDraft,
} from "./mcp"

const USAGE = `사용법: croakcode-next [project] [options]
       croakcode-next <command> [args]

  run [--format text|json|final-json|trace-json] [--agent <역할>] [--model <별칭>] [--variant <수준>]
      [--thinking] [--check] [--attach <이미지>] [--file <경로>] [--continue|--session <id>]
      [--fork] [--title <제목>] [--dir <경로>] [--yes] <프롬프트...>
                            비대화형 에이전트를 한 번 실행하거나 세션을 이어간다
    <filename> [prompt]      파일이 실제로 있으면 기존 단일 파일 요약 모드
    --format <형식>          text(기본)·json(이벤트)·final-json(최종 객체)·trace-json(추적)
    --attach <이미지>        이미지 첨부(여러 번 사용 가능)
    --file <경로>            텍스트·이미지 파일 첨부(여러 번 사용 가능)
    --continue, -c           현재 프로젝트의 마지막 세션 이어가기
    --session, -s <id>       지정한 세션 이어가기
    --fork                   이어가기 전에 새 세션으로 복제
    --title <제목>           새 세션 제목
    --dir <경로>             실행 디렉터리
    --variant <수준>         추론 수준 (기본 low, 예: none, low, high)
    --thinking               추론 본문 표시
    --check                  읽기 전용 상태 확인 (최대 4라운드)
    --yes                    허용목록 밖 shell 명령을 비대화형으로 승인
  session [--name <이름>] [--agent <역할>] [--model <별칭>]
                            대화형 세션을 연다(다른 세션과 메시지 교환)
    --model <별칭>           게이트 모델 별칭 선택 (기본: croak, 세션 안 /model)
    --tui / --no-tui         전체화면 TUI 강제/해제 (기본: TTY면 TUI)
    --no-launchpad           빈 세션의 시작 안내를 끈다
    --prompt <문장>          세션을 연 직후 보낼 첫 프롬프트
    --dangerously-skip-permissions
                             도구 승인 질문을 자동 승인한다(question 도구 제외)
                             테마/키바인드는 ~/.local/share/croakcode-next/tui.json,
                             사용자 테마는 같은 디렉터리의 themes/*.json
  session list [--max-count <n>] [--format table|json] [--project <경로>|--all]
                            저장된 세션 목록(run 이력·기존 croakcode DB 포함)
  session timeline [id] [--last] [--limit <n>] [--tree] [--format table|json]
                            저장된 세션의 메시지 타임라인을 조회한다 (기본: 최근 50개, 0=전체)
  session delete <id>       next/ DB의 세션을 지운다(기존 croakcode DB의 원본은 남긴다)
  session recovery <id> [--ack <호출 id>]
                            결과를 저장하지 못한 도구 호출을 조회하고 수동 확인을 기록한다
  resume                    저장된 세션을 이어간다(기본: --last)
    -l, --last               현재 프로젝트의 가장 최근 세션
    -s, --session <id>       지정한 세션
    --list                   저장된 세션 목록
    -n, --max-count <n>      목록 개수 제한 (기본: 20)
    --format table|json      --list 출력 형식
    --project <경로>         --last/--list의 프로젝트 기준 경로
    --all                    --last/--list를 모든 프로젝트로 확장
    --fork                   새 세션으로 복제해 이어간다(원본 보존)
    --at <n>                 --fork 시 1부터 세는 n번째 메시지까지만 복제한다
    --name <이름>            세션 이름 (기본: resume-<pid>)
    --agent <역할>           에이전트 역할 선택(기본: 저장된 역할 또는 orchestrator)
    -m, --model <별칭>       게이트 모델 별칭 선택(기본: croak)
    --prompt <문장>          이어간 세션에서 바로 보낼 첫 프롬프트
    --dangerously-skip-permissions
                             도구 승인 질문을 자동 승인한다(question 도구 제외)
                             legacy DB가 있으면 새 세션/메시지를 자동으로 함께 기록한다
                             CROAKCODE_LEGACY_WRITE=0이면 이 동기화를 끈다
  models [--format table|json]
                            게이트가 제공하는 모델과 추론 수준을 보여준다
  pr <번호> [--branch <이름>] [--no-session] [--agent <역할>] [--model <별칭>]
                            gh 로 GitHub PR을 체크아웃하고(cross-repo면 포크 원격 추적)
                             세션을 시작한다. PR 본문의 공유 URL은 가져와 이어간다
  github install|run
                            install [--path <파일>] [--command <명령>] [--force] [--stdout]
                             GitHub Actions 코멘트 워크플로를 만든다
    run [--event <JSON|파일>] [--event-name <이름>] [--prompt <문장>]
        [--mentions <목록>] [--agent <역할>] [--model <별칭>] [--dry-run]
        [--comment] [--create-pr] [--head <브랜치>] [--base <브랜치>] [--title <제목>]
        [--use-github-token|--token <OIDC|PAT>]
                             /croak·/oc·/opencode 코멘트 이벤트를 에이전트 프롬프트로 실행하고
                             App 토큰으로 결과 댓글/PR을 게시한다
  providers list|login|logout
                            공급자 자격 증명을 조회·로그인·로그아웃한다 (별칭: auth)
    list [--format table|json]  자격 증명 파일·환경 변수·로그인 상태
    login [<provider>] [--provider <id>] [--method <번호>] [--key <키>]
        [--url <주소>] [--code <코드>] [--no-browser] [--json]
                             게이트는 PKCE로, 플러그인 auth 훅은 선언한 방법으로 로그인한다
    logout [<provider>] [--provider <id>] [--json]
                             게이트 세션 또는 플러그인 공급자 자격 증명을 지운다
  mcp list [--format table|json]
                            MCP 서버 설정·연결 상태·OAuth 상태를 보여준다
  mcp add <이름> (--command <명령>|--url <주소>) [--global|--file <경로>]
        [--oauth|--no-oauth] [--client-id <id>] [--client-secret <비밀>]
        [--scope <범위>] [--callback-port <포트>] [--redirect-uri <주소>]
        [--header <이름: 값>] [--env <이름=값>] [--timeout <ms>] [--force] [--json]
                            MCP 서버를 .croakcode/mcp.json 또는 전역 설정에 추가한다
  mcp auth [list] [<이름>] [--no-browser] [--force] [--callback-port <포트>] [--json]
                            원격 MCP OAuth 로그인 상태를 보거나 인증한다
  mcp logout [<이름>] [--all] [--json]
                            저장된 MCP OAuth 자격 증명을 지운다
  mcp debug <이름> [--json]
                            OAuth·토큰·연결 상태를 진단한다(토큰 원문은 숨김)
  tui-thread [project] [--model <별칭>] [--agent <역할>] [--prompt <문장>]
      [--continue|--session <id>] [--fork] [--dangerously-skip-permissions]
                            업스트림 호환 TUI 진입점(프로젝트 경로·이어가기 옵션)
  generate                  serve API의 OpenAPI 3.1 JSON을 출력한다
  console <login|logout|switch|orgs|open>
                            console.croakcode.ai 계정·조직을 관리한다
  sessions                  실행 중인 세션 목록을 보여준다
  export [id] [--sanitize] [--format v1|v2]
                            세션을 JSON으로 내보낸다(기본: 최근, v2: upstream 호환)
  import <file|url>         export JSON 또는 공유 URL을 새 세션으로 가져온다
  plugin <module> [--global] [--force]
                            npm 모듈/경로 플러그인을 설치하고 설정에 등록한다 (별칭: plug)
    --global, -g            프로젝트 대신 전역 설정에 등록한다
    --force, -f             같은 패키지의 기존 버전 항목을 교체한다
  agent list                사용 가능한 에이전트 역할을 보여준다
  agent create --description <설명> [--name <이름>] [--path <디렉터리>]
      [--mode all|primary|subagent] [--permissions <목록>]
                            프로젝트 에이전트 markdown을 만든다(기본 .croakcode/agents)
  uninstall [--keep-config] [--keep-data] [--binary <경로>]
      [--dry-run] [--force]
                            croakcode-next 데이터·설정·캐시·상태를 제거한다
    --keep-config, -c       설정 디렉터리를 남긴다
    --keep-data, -d         세션 데이터를 남긴다
    --dry-run               제거 대상만 보여 주고 바꾸지 않는다
    --force, -f             확인 질문 없이 제거한다
  upgrade [--check] [--json]
                            croak-gate 릴리스 매니페스트를 확인하고 설치본을 갱신한다
    --check                 확인만 하고 설치하지 않는다
    --json                  확인 결과를 JSON으로 출력한다(설치하지 않음)
                             릴리스 설치본(~/.local/share/croakcode)에서만 설치할 수 있다
  stats [--days <n>] [--project <경로>] [--json]
                            세션/메시지 사용량과 프로젝트별 집계를 보여준다
  db path                   next/ DB 파일 경로를 출력한다
  db migrate                스키마를 만들거나 보강한다
  db <query> [--format json|tsv]
                            읽기 전용 SQL을 실행한다
  serve [--port <n>] [--hostname <주소>] [--cors <origin,...>]
                            헤드리스 HTTP API 서버를 연다
                             CROAKCODE_SERVER_PASSWORD가 있으면 Basic 인증을 요구한다
  web [--port <n>] [--hostname <주소>] [--cors <origin,...>] [--no-open]
                            브라우저용 웹 UI와 API 서버를 연다
                             --no-open 은 브라우저 자동 실행을 끈다
  acp [--cwd <경로>]
                            ACP(Agent Client Protocol) 서버를 stdio로 연다
    --cwd <경로>             작업 디렉터리 (기본: 현재 디렉터리)
  attach <url> [--session <id>|--continue] [--fork]
                            실행 중인 서버의 세션에 붙는다
    --dir, -d <경로>         서버 작업 디렉터리
    --session, -s <id>       붙을 세션 id
    --continue, -c           가장 최근 세션을 이어간다
    --fork                   대상 세션을 복제해 붙는다
    --password, -p <암호>    Basic 인증 암호
    --username, -u <이름>    Basic 인증 사용자 (기본: croakcode)
    --tui / --no-tui         전체화면 TUI 강제/해제 (기본: TTY면 TUI)
  debug paths|info|config|startup|skill
                            진단 정보(경로·환경·설정·시작 시간·스킬)를 출력한다
  debug agent <역할>        에이전트 정의를 JSON으로 출력한다
  completion [bash|zsh|fish]
                            셸 자동완성 스크립트를 출력한다

  --version, -v             버전을 출력한다
  --help, -h                이 도움말을 출력한다 (인증 불필요)

세션 안에서는 /help 로 명령 목록을 볼 수 있다.
에이전트 역할: /agents [역할]

Linux 전용 프로토타입이다.`

const DEFAULT_PROMPT = "이 파일의 내용을 한국어로 요약해 주세요."
const UNRUN_RESULT = "[croak] 이 도구 호출은 실행되지 않았다."
const MAX_PROMPT_BYTES = 8 * 1024
const MAX_IMPORT_BYTES = 8 * 1024 * 1024
const IMPORT_URL_TIMEOUT_MS = 15_000
const MAX_IMPORT_REDIRECTS = 5

class CliError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

function fail(code: string, message: string): never {
  throw new CliError(code, message)
}

function validatePrompt(raw: string | undefined): string {
  if (raw === undefined) return DEFAULT_PROMPT
  const trimmed = raw.trim()
  if (!trimmed) return DEFAULT_PROMPT
  if (Buffer.byteLength(trimmed, "utf8") > MAX_PROMPT_BYTES) fail("prompt_too_large", "프롬프트가 너무 크다")
  return trimmed
}

function trimPatterns(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== "string") return null
    const trimmed = item.trim()
    if (trimmed.length > 0) out.push(trimmed)
  }
  return out
}

function checkPolicy(sid: string): void {
  if (process.env.CROAKCODE_ADMIN_POLICY_FILE) {
    fail("policy_unsupported", "CROAKCODE_ADMIN_POLICY_FILE는 이 프로토타입에서 지원되지 않는다")
  }
  const file =
    process.env.CROAK_TOOL_POLICY_FILE ||
    join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "croak", "tool-policy.json")
  let text: string
  try {
    text = readFileSync(file, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return
    fail("policy_unavailable", "정책 파일을 읽을 수 없다")
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    fail("policy_unavailable", "정책 파일이 올바른 JSON이 아니다")
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail("policy_unavailable", "정책 파일 형식이 올바르지 않다")
  const policy = raw as Record<string, unknown>
  const deny = trimPatterns(policy.deny)
  if (deny === null) fail("policy_unavailable", "정책 deny 목록 형식이 올바르지 않다")
  const sessions =
    policy.sessions && typeof policy.sessions === "object" && !Array.isArray(policy.sessions)
      ? (policy.sessions as Record<string, unknown>)
      : {}
  const patterns = [...deny]
  for (const key of ["*", sid]) {
    if (!(key in sessions)) continue
    const sessionDeny = trimPatterns(sessions[key])
    if (sessionDeny === null) fail("policy_unavailable", "정책 세션 deny 목록 형식이 올바르지 않다")
    patterns.push(...sessionDeny)
  }
  const denied = patterns.some((pattern) => {
    if (pattern === "*") return true
    if (pattern.endsWith("*")) return "read".startsWith(pattern.slice(0, -1))
    return pattern === "read"
  })
  if (denied) fail("policy_denied", "로컬 정책이 read 도구를 금지한다")
}

function validateCall(calls: Call[], filename: string): Call {
  if (calls.length !== 1) fail("call_invalid", "도구 호출은 정확히 하나여야 한다")
  const call = calls[0] as Call
  if (call.type !== "function" || call.function.name !== "read") fail("call_invalid", "read 도구 호출만 허용된다")
  let args: unknown
  try {
    args = JSON.parse(call.function.arguments)
  } catch {
    fail("call_invalid", "도구 인자가 JSON이 아니다")
  }
  if (!args || typeof args !== "object" || Array.isArray(args)) fail("call_invalid", "도구 인자는 객체여야 한다")
  const keys = Object.keys(args as Record<string, unknown>)
  if (keys.length !== 1 || keys[0] !== "filePath") fail("call_invalid", "filePath 외 인자는 허용되지 않는다")
  const filePath = (args as Record<string, unknown>).filePath
  if (typeof filePath !== "string" || filePath !== filename) fail("call_invalid", "filePath가 CLI 파일 이름과 다르다")
  return call
}

function readFileBoundedForRun(filename: string): string {
  try {
    return readFileBounded(filename)
  } catch (error) {
    if (error instanceof SafeError) fail(error.code, error.message)
    throw error
  }
}

function firstUserMessage(filename: string, prompt: string): string {
  return [
    `파일 이름: ${filename}`,
    `요청: ${prompt}`,
    `반드시 read 도구를 호출하고 filePath 인자에 정확히 "${filename}"을 넣어라.`,
    "다른 도구나 다른 인자는 허용되지 않는다.",
  ].join("\n")
}

function usageExitCode(error: unknown): number {
  const code = (error as { code?: unknown } | null)?.code
  if (typeof code !== "string") return 1
  if (code === "usage" || code === "model_invalid" || code === "reasoning_invalid") return 2
  if (code.startsWith("attachment_")) return 2
  return 1
}

function safeErrorReason(error: unknown): string {
  if (error instanceof CliError) return `${error.code}: ${error.message}`
  if (
    error instanceof SessionError ||
    error instanceof PeerError ||
    error instanceof AttachError ||
    error instanceof AcpError ||
    error instanceof McpError
  ) {
    return `${error.code}: ${error.message}`
  }
  const code = (error as { code?: unknown } | null)?.code
  if (typeof code === "string") {
    if (code === "gate_unavailable" || code === "gate_denied" || code === "login_required") {
      return `${code}: 인증 또는 게이트 오류`
    }
    if (code === "stream_error" || code === "stream_failed") return `${code}: 스트림 오류`
  }
  const message = (error as { message?: unknown } | null)?.message
  if (typeof message === "string") {
    const permit = /^(permit_[a-z_]+)$/.exec(message.trim())
    if (permit) return permit[1] as string
  }
  return "run_failed: 실행 중 오류가 발생했다"
}

async function run(filename: string, prompt: string): Promise<void> {
  if (process.platform !== "linux") fail("platform_unsupported", "현재 Linux만 지원한다")

  const store = createStore()
  try {
    const gate = openGate()
    const sid = store.sessionId
    const rid = `run_${randomUUID()}`
    const pid = `apr_${randomUUID()}`

    const system: Message = {
      role: "system",
      content: "너는 파일 읽기 도구를 사용하는 도우미다. 지시된 도구 호출만 수행한다.",
    }
    const user: Message = { role: "user", content: firstUserMessage(filename, prompt) }
    store.persist(system)
    store.persist(user)

    const first = await completion(gate, { sid, rid }, [system, user], true)

    const assistant: Message = {
      role: "assistant",
      content: first.text.length > 0 ? first.text : null,
      tool_calls: first.calls,
    }

    const failRun = (error: unknown, callID: string): never => {
      const reason = safeErrorReason(error)
      const toolMessage: Message = { role: "tool", content: UNRUN_RESULT, tool_call_id: callID }
      store.persist(toolMessage)
      store.setStatus("error", reason)
      fail("run_failed", reason)
    }

    store.persist(assistant)

    let call: Call
    let toolContent: string
    try {
      call = validateCall(first.calls, filename)
      checkPolicy(sid)
      await authorizeRead(gate, { sid, rid, pid }, { filePath: filename }, store.claim)
      toolContent = readFileBoundedForRun(filename)
    } catch (error) {
      failRun(error, first.calls[0]?.id ?? "")
    }

    const toolMessage: Message = { role: "tool", content: toolContent, tool_call_id: call.id }
    store.persist(toolMessage)

    const second = await completion(gate, { sid, rid }, [system, user, assistant, toolMessage], false)
    const finalMessage: Message = { role: "assistant", content: second.text }
    store.persist(finalMessage)
    store.setStatus("completed")
    process.stdout.write(second.text.endsWith("\n") ? second.text : second.text + "\n")
  } catch (error) {
    const reason = safeErrorReason(error)
    try {
      store.setStatus("error", reason)
    } catch {
      // 상태 기록 실패는 무시한다
    }
    if (error instanceof CliError) throw error
    throw new CliError("run_failed", reason)
  } finally {
    store.close()
  }
}

async function commandRun(argv: string[]): Promise<void> {
  if (argv[0] === "--help" || argv[0] === "-h") {
    process.stdout.write(
      [
        "사용법: croakcode-next run [옵션] <프롬프트...>",
        "",
        "  <filename> [prompt]        기존 단일 파일 요약 모드(파일이 실제로 있을 때)",
        "  --format default|text|json|final-json|trace-json",
        "                            출력 형식 (기본: text, json=이벤트, final-json=최종 객체, trace-json=추적 NDJSON)",
        "  --agent <역할>             에이전트 역할",
        "  --model, -m <별칭>         게이트 모델 별칭",
        "  --variant <수준>           추론 수준 (기본 low, 예: none, low, high)",
        "  --check                    읽기 전용 상태 확인 (최대 4라운드)",
        "  --thinking                 추론 본문 표시",
        "  --attach, -a <이미지>      이미지 첨부(여러 번 사용 가능)",
        "  --file, -f <경로>          텍스트·이미지 파일 첨부(여러 번 사용 가능)",
        "  --continue, -c             현재 프로젝트의 마지막 세션 이어가기",
        "  --session, -s <id>         지정한 세션 이어가기",
        "  --fork                     이어가기 전에 새 세션으로 복제",
        "  --title <제목>             새 세션 제목",
        "  --dir <경로>               실행 디렉터리",
        "  --yes, --allow-shell      허용목록 밖 shell 명령을 비대화형으로 승인",
        "",
        "  도구 라운드 한도에 도달하면 정리 답변을 저장하고 종료 코드 1을 반환한다.",
      ].join("\n") + "\n",
    )
    return
  }

  let format: "default" | "text" | "json" | "final-json" | "trace-json" = "text"
  let agent: string | undefined
  let model: string | undefined
  let variant: string | undefined
  let check = false
  let thinking = false
  let approveShell = false
  let dir: string | undefined
  let byContinue = false
  let sessionId: string | undefined
  let fork = false
  let title: string | undefined
  const attachments: string[] = []
  const files: string[] = []
  const promptParts: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string
    const next = (name: string): string => {
      const value = argv[++i] ?? ""
      if (!value) fail("usage", `${name} 뒤에 값이 필요하다`)
      return value
    }
    if (arg === "--format") {
      const value = next("--format")
      if (value !== "default" && value !== "text" && value !== "json" && value !== "final-json" && value !== "trace-json") {
        fail("usage", "--format 은 default, text, json, final-json, trace-json 중 하나여야 한다")
      }
      format = value
    } else if (arg === "--agent") {
      agent = next("--agent")
    } else if (arg === "--model" || arg === "-m") {
      model = next("--model")
    } else if (arg === "--variant") {
      variant = next("--variant")
    } else if (arg === "--check") {
      check = true
    } else if (arg === "--thinking") {
      thinking = true
    } else if (arg === "--attach" || arg === "-a") {
      attachments.push(next("--attach"))
    } else if (arg === "--file" || arg === "-f") {
      files.push(next("--file"))
    } else if (arg === "--dir") {
      dir = next("--dir")
    } else if (arg === "--continue" || arg === "-c") {
      byContinue = true
    } else if (arg === "--session" || arg === "-s") {
      sessionId = next("--session")
    } else if (arg === "--fork") {
      fork = true
    } else if (arg === "--title") {
      title = next("--title")
    } else if (arg === "--yes" || arg === "--allow-shell" || arg === "--dangerously-skip-permissions") {
      approveShell = true
    } else if (arg.startsWith("-")) {
      fail("usage", `알 수 없는 run 옵션이다: ${arg}`)
    } else {
      promptParts.push(arg)
    }
  }
  if (byContinue && sessionId) fail("usage", "--continue 와 --session 은 함께 쓸 수 없다")
  if (fork && !byContinue && !sessionId) fail("usage", "--fork 는 --continue 또는 --session 과 함께 써야 한다")
  if (title && (byContinue || sessionId)) fail("usage", "--title 은 새 세션에서만 쓸 수 있다")

  // 기존 `run <file> [prompt]` 호출은 파일 요약 모드로 유지한다.
  if (
    attachments.length === 0 &&
    files.length === 0 &&
    !approveShell &&
    !agent &&
    !model &&
    !variant &&
    !check &&
    !thinking &&
    !byContinue &&
    !sessionId &&
    !fork &&
    !title &&
    !dir &&
    format === "text" &&
    promptParts.length >= 1 &&
    promptParts.length <= 2 &&
    existsSync(promptParts[0] as string) &&
    statSync(promptParts[0] as string).isFile()
  ) {
    const filename = validateFilename(promptParts[0] as string)
    return run(filename, validatePrompt(promptParts[1]))
  }

  const prompt = promptParts.join(" ").trim()
  if (!prompt && files.length === 0) fail("usage", "run 에 프롬프트나 --file 이 필요하다")
  if (attachments.length + files.length > MAX_ATTACHMENTS) {
    fail("attachment_too_many", `첨부는 최대 ${MAX_ATTACHMENTS}개다`)
  }
  await runAgent(prompt || "첨부한 파일을 확인해 주세요", {
    format,
    agent,
    model,
    variant,
    check,
    thinking,
    approveShell,
    cwd: dir,
    continue: byContinue,
    session: sessionId,
    fork,
    title,
    attachments,
    files,
  })
}

function readRunAttachment(filename: string, cwd: string): ImageAttachment {
  let bytes: Buffer
  try {
    bytes = readFileSync(resolve(cwd, filename))
  } catch {
    fail("attachment_unreadable", `첨부 파일을 읽을 수 없다: ${filename}`)
  }
  if (bytes.length === 0) fail("attachment_empty", `첨부 파일이 비어 있다: ${filename}`)
  if (bytes.length > MAX_IMAGE_BYTES) fail("attachment_too_large", `첨부 이미지가 너무 크다: ${filename}`)
  const mime = sniffImageMime(bytes)
  if (!mime) fail("attachment_unsupported", `지원하지 않는 이미지 형식이다: ${filename}`)
  return { mime, data: bytes.toString("base64"), size: bytes.length, filename }
}

const MAX_RUN_FILE_BYTES = 256 * 1024
const MAX_RUN_FILE_TOTAL = 1024 * 1024

/** `--attach`는 이미지 전용, `--file`은 이미지와 텍스트 파일을 모두 받는다. */
function readRunFiles(attachments: string[], files: string[], cwd: string): {
  images: ImageAttachment[]
  blocks: string[]
} {
  const images: ImageAttachment[] = []
  const blocks: string[] = []
  let total = 0
  for (const filename of attachments) images.push(readRunAttachment(filename, cwd))
  for (const filename of files) {
    let bytes: Buffer
    try {
      bytes = readFileSync(resolve(cwd, filename))
    } catch {
      fail("attachment_unreadable", `첨부 파일을 읽을 수 없다: ${filename}`)
    }
    if (bytes.length === 0) fail("attachment_empty", `첨부 파일이 비어 있다: ${filename}`)
    const mime = sniffImageMime(bytes)
    if (mime) {
      if (bytes.length > MAX_IMAGE_BYTES) fail("attachment_too_large", `첨부 이미지가 너무 크다: ${filename}`)
      images.push({ mime, data: bytes.toString("base64"), size: bytes.length, filename })
      continue
    }
    if (bytes.includes(0)) fail("attachment_unsupported", `바이너리 파일은 --file 로 첨부할 수 없다: ${filename}`)
    if (bytes.length > MAX_RUN_FILE_BYTES) fail("attachment_too_large", `첨부 파일이 너무 크다: ${filename}`)
    total += bytes.length
    if (total > MAX_RUN_FILE_TOTAL) fail("attachment_too_large", "첨부 텍스트 파일의 전체 크기가 너무 크다")
    const content = bytes.toString("utf8").replace(/\r\n/g, "\n").replace(/\n+$/, "")
    blocks.push(`<file path="${filename.replace(/"/g, "&quot;")}">\n${content}\n</file>`)
  }
  return { images, blocks }
}

async function runAgent(
  prompt: string,
  options: {
    format: "default" | "text" | "json" | "final-json" | "trace-json"
    agent?: string
    model?: string
    variant?: string
    check?: boolean
    thinking?: boolean
    approveShell: boolean
    cwd?: string
    continue?: boolean
    session?: string
    fork?: boolean
    title?: string
    attachments: string[]
    files: string[]
  },
): Promise<void> {
  if (process.platform !== "linux") fail("platform_unsupported", "현재 Linux만 지원한다")
  const captured: string[] = []
  const output = new Writable({
    write(chunk, _encoding, callback) {
      captured.push(chunk.toString())
      callback()
    },
  })
  const appended: Message[] = []
  const requestedCwd = resolve(options.cwd ?? process.cwd())
  if (!existsSync(requestedCwd) || !statSync(requestedCwd).isDirectory()) {
    fail("usage", `실행 디렉터리를 찾을 수 없다: ${options.cwd}`)
  }
  let loaded: LoadedHistory | null = null
  if (options.session) {
    loaded = loadHistory(options.session)
    if (!loaded) fail("usage", `세션을 찾을 수 없다: ${options.session}`)
  } else if (options.continue) {
    const row = scopedHistory(1, historyScope(requestedCwd, false))[0]
    if (!row) fail("usage", "저장된 세션이 없다")
    loaded = loadHistory(row.id)
    if (!loaded) fail("usage", "저장된 세션을 읽을 수 없다")
  }
  const cwd = options.cwd
    ? requestedCwd
    : loaded?.cwd && existsSync(loaded.cwd)
      ? loaded.cwd
      : requestedCwd
  const provenance: ConfigProvenance = {}
  const config = loadConfig(cwd, undefined, provenance)
  const agent = resolveAgent(options.agent ?? config.agent, cwd).name
  const model = options.model ?? config.model
  const { images, blocks } = readRunFiles(options.attachments, options.files, cwd)
  const finalPrompt = blocks.length > 0 ? `${prompt}\n\n${blocks.join("\n\n")}` : prompt
  const target = loaded
    ? options.fork
      ? forkHistory(loaded.id, cwd, agent)
      : loaded.source === "legacy"
        ? (importLegacyHistory(loaded.id, cwd) ?? loaded)
        : loaded
    : null
  const store = createHistoryStore(
    cwd,
    target?.id,
    agent,
    target ? { title: target.title ?? options.title } : { title: options.title },
  )
  const writeJson = (type: string, data: Record<string, unknown> = {}): void => {
    process.stdout.write(`${JSON.stringify({ type, timestamp: Date.now(), sessionID: store.id, ...data })}\n`)
  }
  const emitJson = (type: string, data: Record<string, unknown> = {}): void => {
    if (options.format !== "json") return
    writeJson(type, data)
  }
  const emitTrace = (type: string, data: Record<string, unknown> = {}): void => {
    if (options.format !== "trace-json") return
    writeJson(type, data)
  }
  const reportMessage = (message: Message): void => {
    emitJson("message", { message })
    if (message.role === "assistant") {
      if (typeof message.content === "string" && message.content.trim()) {
        emitJson("text", { part: { type: "text", text: message.content } })
      }
      for (const call of message.tool_calls ?? []) {
        emitJson("tool_use", {
          part: {
            type: "tool",
            tool: call.function.name,
            callID: call.id,
            input: call.function.arguments,
          },
        })
      }
    } else if (message.role === "tool") {
      emitJson("tool_result", { toolCallID: message.tool_call_id, content: message.content })
    }
  }
  const initialHistory = target?.messages.filter((message) => message.role !== "system") ?? []
  emitJson("session", {
    cwd,
    agent,
    model,
    resumed: Boolean(target),
    parentID: target?.parentId ?? null,
    title: target?.title ?? options.title ?? null,
  })
  let lastActivity = ""
  const runState: { outcome?: TurnOutcome } = {}
  let evidence = runEvidence()
  let session: Awaited<ReturnType<typeof startSession>>
  try {
    session = await startSession({
      name: store.id,
      cwd,
      agent,
      model,
      reasoning: options.variant,
      thinking: options.thinking ? "show" : undefined,
      history: initialHistory,
      snapshotID: target?.id ?? store.id,
      toolJournal: store,
      title: target?.title ?? options.title,
      modelTitle: !options.title,
      input: new PassThrough(),
      output,
      ask: async (question) => (options.approveShell && /^(shell 승인 필요|도구 '|MCP 도구 '|플러그인 도구 ')/.test(question) ? "y" : ""),
      onAppend: (message) => {
        try {
          store.persist(message)
        } finally {
          appended.push(message)
        }
      },
      onCheckpoint: (messages) => {
        store.persistBatch(messages)
        appended.push(...messages)
      },
      onToolRecovery: (notice) => {
        emitTrace("tool_recovery", notice)
        process.stderr.write(`완료 결과가 저장되지 않은 이전 도구 호출 ${notice.count}건. 다시 실행하기 전에 실제 변경을 확인하세요.\n`)
      },
      onTurnActivity: (activity) => {
        if (activity.turnOutcome) {
          runState.outcome = activity.turnOutcome
          store.setTurnOutcome(activity.turnOutcome)
        }
        const key = `${activity.activity}:${activity.phase ?? ""}:${activity.phaseDetail ?? ""}:${activity.turnOutcome ?? ""}`
        if (key === lastActivity) return
        lastActivity = key
        emitJson("phase", {
          activity: activity.activity,
          phase: activity.phase,
          detail: activity.phaseDetail,
          elapsedMs: activity.turnElapsedMs,
          turnOutcome: activity.turnOutcome,
        })
        emitTrace("phase", {
          phase: activity.phase,
          elapsedMs: activity.turnElapsedMs,
          turnOutcome: activity.turnOutcome,
        })
      },
      onChatTrace: ["trace-json", "json", "final-json"].includes(options.format)
        ? (event) => {
            if (event.type === "verification") evidence = runEvidence(event)
            if (options.format !== "trace-json") return
            const { type, ...data } = event
            if (type === "turn_config") {
              emitTrace(type, {
                ...data,
                modelSource: options.model !== undefined ? "cli" : provenance.model ?? "default",
              })
              return
            }
            if (event.type === "approval_choice" && options.approveShell && event.source === "prompt" &&
                event.choice === "once") {
              emitTrace(type, { ...data, source: "auto" })
              return
            }
            emitTrace(type, data)
          }
        : undefined,
      onReplace: (messages, reason) => {
        store.replace(messages, reason)
        if (reason === undefined) {
          appended.splice(0, appended.length, ...messages.slice(initialHistory.length))
        }
      },
      onAgent: (name) => store.setAgent(name),
      onTitle: (title) => {
        store.setTitle(title)
        emitJson("title", { title })
      },
    })
  } catch (error) {
    emitJson("error", { error: (error as Error).message })
    emitTrace("error", { turnOutcome: runState.outcome ?? "error" })
    store.setStatus("error", (error as Error).message)
    store.close()
    throw error
  }
  try {
    if (images.length > 0) session.attach(images)
    await session.handleLine(options.check ? `/check ${finalPrompt}` : finalPrompt)
  } catch (error) {
    emitJson("error", { error: (error as Error).message })
    emitTrace("error", { turnOutcome: runState.outcome ?? "error" })
    store.setStatus("error", (error as Error).message)
    store.close()
    throw error
  } finally {
    await session.interrupt()
  }

  for (const message of appended) reportMessage(message)

  const final =
    [...appended]
      .reverse()
      .find((message) => message.role === "assistant" && typeof message.content === "string" && message.content.trim())
      ?.content ?? ""
  const outcome = runState.outcome === "completed" && !final ? "error" : runState.outcome ?? "error"
  const failure = !final
    ? captured.join("").split("\n").findLast((line) => /^(\(오류\)|오류:)/.test(line)) ?? outcome
    : undefined
  store.setStatus(outcome, failure)
  const result = loadHistory(store.id)
  const messages = result?.messages ?? appended
  store.close()
  if (failure) {
    emitJson("error", { error: failure, turnOutcome: outcome })
    emitTrace("error", { turnOutcome: outcome })
    fail("run_failed", failure)
  }
  if (outcome !== "completed") process.exitCode = 1

  if (options.thinking && options.format !== "trace-json") {
    const thinking = captured
      .join("")
      .split("\n")
      .filter((line) => line.startsWith("(작업 본문)"))
      .map((line) => line.replace(/^\(작업 본문\)\s?/, ""))
    if (thinking.length > 0) {
      if (options.format === "json") {
        for (const line of thinking) emitJson("reasoning", { text: line })
      } else {
        process.stderr.write(`${thinking.join("\n")}\n`)
      }
    }
  }

  const usage = messages.findLast((message) => message.usage !== undefined)?.usage ?? null
  emitJson("done", { status: outcome, turnOutcome: outcome, ...evidence, text: final, usage })
  emitTrace("done", { status: outcome, turnOutcome: outcome, ...evidence, answerPresent: Boolean(final.trim()), usage })

  if (options.format === "trace-json") return
  if (options.format === "final-json") {
    process.stdout.write(
      JSON.stringify({
        sessionID: store.id,
        status: outcome,
        turnOutcome: outcome,
        ...evidence,
        text: final,
        messages,
      }) + "\n",
    )
    return
  }
  if (options.format === "json") return
  process.stdout.write(final.endsWith("\n") ? final : final + "\n")
}

async function commandSession(argv: string[]): Promise<void> {
  if (argv[0] === "list") return commandSessionList(argv.slice(1))
  if (argv[0] === "timeline") return commandSessionTimeline(argv.slice(1))
  if (argv[0] === "delete") return commandSessionDelete(argv.slice(1))
  if (argv[0] === "recovery") return commandSessionRecovery(argv.slice(1))
  if (process.platform !== "linux") fail("platform_unsupported", "현재 Linux만 지원한다")
  let name = `session-${process.pid}`
  let agent: string | undefined
  let model: string | undefined
  let forceTui = false
  let forceNoTui = false
  let launchpad = true
  let prompt: string | undefined
  let approveShell = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--name") {
      name = argv[i + 1] ?? ""
      if (!name) fail("usage", "--name 뒤에 이름이 필요하다")
      i++
    } else if (arg === "--agent") {
      agent = argv[i + 1] ?? ""
      if (!agent) fail("usage", "--agent 뒤에 역할이 필요하다")
      i++
    } else if (arg === "--model") {
      model = argv[i + 1] ?? ""
      if (!model) fail("usage", "--model 뒤에 모델 별칭이 필요하다")
      i++
    } else if (arg === "--tui") {
      forceTui = true
    } else if (arg === "--no-tui") {
      forceNoTui = true
    } else if (arg === "--no-launchpad") {
      launchpad = false
    } else if (arg === "--prompt") {
      prompt = argv[i + 1] ?? ""
      if (!prompt.trim()) fail("usage", "--prompt 뒤에 프롬프트가 필요하다")
      i++
    } else if (arg === "--dangerously-skip-permissions") {
      approveShell = true
    } else {
      fail("usage", "알 수 없는 인자다. --help를 참고하라")
    }
  }

  let chosenAgent: string
  try {
    chosenAgent = resolveAgent(agent, process.cwd()).name
  } catch (error) {
    fail("agent_unknown", (error as Error).message)
  }

  const cwd = process.cwd()
  const legacyFile = legacyWriteDisabled() ? null : legacyMirrorFile()
  const store = createHistoryStore(
    cwd,
    undefined,
    chosenAgent,
    legacyFile ? { legacyFile, legacyCreate: true, legacyTitle: name } : undefined,
  )
  try {
    await launchSession({
      name,
      agent: chosenAgent,
      model,
      cwd,
      snapshotID: store.id,
      toolJournal: store,
      onAppend: (message) => store.persist(message),
      onCheckpoint: (messages) => store.persistBatch(messages),
      onTurnOutcome: store.setTurnOutcome,
      onReplace: (messages) => store.replace(messages),
      onAgent: (next) => store.setAgent(next),
      onTitle: (title) => store.setTitle(title),
      onSwitchAway: () => store.setStatus("closed"),
      prompt,
      approveShell,
      forceTui,
      forceNoTui,
      launchpad,
    })
    store.setStatus("closed")
  } catch (error) {
    store.setStatus("error")
    throw error
  } finally {
    store.close()
  }
}




function consoleJson(value: unknown): void {
  process.stdout.write(JSON.stringify(value, null, 2) + "\n")
}

/** 업스트림 `console` 명령과 같은 계정/조직 관리. */
async function commandConsole(argv: string[]): Promise<void> {
  const [sub, ...rest] = argv
  if (!sub || sub === "--help" || sub === "-h") {
    process.stdout.write(
      "사용법: croakcode-next console <login|logout|switch|orgs|open>\n\n" +
        "  login [url] [--no-browser] [--json]   device code로 콘솔에 로그인한다\n" +
        "  logout [email] [--json]              계정에서 로그아웃한다\n" +
        "  switch [--org <id>] [--json]          활성 조직을 바꾼다\n" +
        "  orgs [--json]                        계정별 조직을 보여준다\n" +
        "  open [--json]                        활성 콘솔 계정을 브라우저로 연다\n",
    )
    return
  }
  if (sub === "login") {
    let url: string | undefined
    let noBrowser = false
    let json = false
    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i] as string
      if (arg === "--url") {
        url = rest[i + 1] ?? ""
        if (!url) fail("usage", "--url 뒤에 서버 주소가 필요하다")
        i++
      } else if (arg.startsWith("--url=")) {
        url = arg.slice("--url=".length)
      } else if (arg === "--no-browser") {
        noBrowser = true
      } else if (arg === "--json") {
        json = true
      } else if (arg.startsWith("-")) {
        fail("usage", `알 수 없는 console login 옵션이다: ${arg}`)
      } else if (url === undefined) {
        url = arg
      } else {
        fail("usage", "서버 주소는 하나만 지정할 수 있다")
      }
    }
    try {
      const account = await consoleLogin({
        url,
        noBrowser,
        log: (line) => process.stderr.write(line + "\n"),
        open: (target) => openBrowser(target),
      })
      if (json) consoleJson(account)
      else process.stdout.write(`로그인 완료: ${account.email}\n`)
    } catch (error) {
      if (error instanceof ConsoleError) fail(`console_${error.code}`, error.message)
      throw error
    }
    return
  }
  if (sub === "logout") {
    let email: string | undefined
    let json = false
    for (const arg of rest) {
      if (arg === "--json") json = true
      else if (arg.startsWith("-")) fail("usage", `알 수 없는 console logout 옵션이다: ${arg}`)
      else if (email === undefined) email = arg
      else fail("usage", "이메일은 하나만 지정할 수 있다")
    }
    const accounts = listAccounts()
    if (accounts.length === 0) {
      if (json) consoleJson({ removed: null })
      else process.stdout.write("로그인한 콘솔 계정이 없다\n")
      return
    }
    let target = email ? accounts.find((account) => account.email === email) : undefined
    if (email && !target) {
      if (json) consoleJson({ removed: null, error: "not_found", email })
      else process.stdout.write(`계정을 찾을 수 없다: ${email}\n`)
      return
    }
    if (!target) {
      if (accounts.length === 1) {
        target = accounts[0]
      } else if (process.stdin.isTTY) {
        process.stderr.write("로그아웃할 계정을 선택하세요:\n")
        accounts.forEach((account, index) => process.stderr.write(`  ${index + 1}. ${account.email}  ${account.url}\n`))
        const raw = (await readStdinLine())?.trim() ?? ""
        const index = Number(raw) - 1
        if (!Number.isSafeInteger(index) || index < 0 || index >= accounts.length) {
          fail("usage", "올바른 계정 번호가 아니다")
        }
        target = accounts[index]
      } else {
        fail("usage", "여러 계정이 있으면 로그아웃할 이메일을 지정하라")
      }
    }
    const removed = removeAccount(target.id)
    if (json) consoleJson({ removed })
    else process.stdout.write(`로그아웃: ${removed?.email ?? target.email}\n`)
    return
  }
  if (sub === "orgs") {
    let json = false
    for (const arg of rest) {
      if (arg === "--json") json = true
      else fail("usage", `알 수 없는 console orgs 옵션이다: ${arg}`)
    }
    const groups = await orgsByAccount()
    if (groups.length === 0) {
      if (json) consoleJson([])
      else process.stdout.write("로그인한 콘솔 계정이 없다\n")
      return
    }
    if (json) {
      consoleJson(groups)
      return
    }
    if (!groups.some((group) => group.orgs.length > 0)) {
      process.stdout.write("조직이 없다\n")
      return
    }
    const active = activeAccount()
    for (const group of groups) {
      for (const org of group.orgs) {
        const isActive = active?.id === group.account.id && active.active_org_id === org.id
        process.stdout.write(
          `  ${isActive ? "●" : " "} ${org.name}  ${group.account.email}  ${group.account.url}  ${org.id}\n`,
        )
      }
    }
    return
  }
  if (sub === "switch") {
    let orgId: string | undefined
    let json = false
    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i] as string
      if (arg === "--org") {
        orgId = rest[i + 1] ?? ""
        if (!orgId) fail("usage", "--org 뒤에 조직 id가 필요하다")
        i++
      } else if (arg.startsWith("--org=")) {
        orgId = arg.slice("--org=".length)
      } else if (arg === "--json") {
        json = true
      } else {
        fail("usage", `알 수 없는 console switch 옵션이다: ${arg}`)
      }
    }
    const groups = await orgsByAccount()
    if (groups.length === 0) {
      if (json) consoleJson({ switched: null })
      else process.stdout.write("로그인한 콘솔 계정이 없다\n")
      return
    }
    const choices = groups.flatMap((group) =>
      group.orgs.map((org) => ({ account: group.account, org })),
    )
    if (choices.length === 0) {
      if (json) consoleJson({ switched: null })
      else process.stdout.write("조직이 없다\n")
      return
    }
    let selected = orgId ? choices.find((choice) => choice.org.id === orgId) : undefined
    if (orgId && !selected) fail("usage", `조직을 찾을 수 없다: ${orgId}`)
    if (!selected) {
      if (choices.length === 1) {
        selected = choices[0]
      } else if (process.stdin.isTTY) {
        process.stderr.write("전환할 조직을 선택하세요:\n")
        choices.forEach((choice, index) =>
          process.stderr.write(`  ${index + 1}. ${choice.org.name} (${choice.account.email})\n`),
        )
        const raw = (await readStdinLine())?.trim() ?? ""
        const index = Number(raw) - 1
        if (!Number.isSafeInteger(index) || index < 0 || index >= choices.length) {
          fail("usage", "올바른 조직 번호가 아니다")
        }
        selected = choices[index]
      } else {
        fail("usage", "여러 조직이 있으면 --org <id>로 지정하라")
      }
    }
    const account = setActiveOrg(selected.account.id, selected.org.id)
    if (json) consoleJson({ account, org: selected.org })
    else process.stdout.write(`조직 전환: ${selected.org.name} (${account.email})\n`)
    return
  }
  if (sub === "open") {
    let json = false
    for (const arg of rest) {
      if (arg === "--json") json = true
      else fail("usage", `알 수 없는 console open 옵션이다: ${arg}`)
    }
    const active = activeAccount()
    if (!active) {
      if (json) consoleJson({ url: null })
      else process.stdout.write("활성 콘솔 계정이 없다\n")
      return
    }
    openBrowser(active.url)
    if (json) consoleJson({ url: active.url })
    else process.stdout.write(`열었다: ${active.url}\n`)
    return
  }
  fail("usage", `알 수 없는 console 하위 명령이다: ${sub}`)
}

/** serve API의 OpenAPI 3.1 문서를 stdout에 출력한다. */
function commandGenerate(argv: string[]): void {
  if (argv[0] === "--help" || argv[0] === "-h") {
    process.stdout.write("사용법: croakcode-next generate\n\n  serve API의 OpenAPI 3.1 JSON을 출력한다.\n")
    return
  }
  if (argv.length > 0) fail("usage", "generate 는 인자를 받지 않는다")
  const document = withCodeSamples(openapiDocument(VERSION))
  process.stdout.write(JSON.stringify(document, null, 2) + "\n")
}

/**
 * 업스트림 `tui-thread`의 next/ 별칭. 별도 Worker 스레드 없이 같은 TUI를 열되,
 * 프로젝트 경로와 이어가기 옵션을 업스트림과 같은 이름으로 받는다.
 */
async function commandTuiThread(argv: string[]): Promise<void> {
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(
      "사용법: croakcode-next tui-thread [project] [options]\n\n" +
        "  --model, -m <별칭>       게이트 모델 별칭\n" +
        "  --agent <역할>           에이전트 역할\n" +
        "  --prompt <문장>          연 직후 보낼 첫 프롬프트\n" +
        "  --continue, -c           가장 최근 세션을 이어간다\n" +
        "  --session, -s <id>       지정 세션을 이어간다\n" +
        "  --fork                   이어갈 세션을 복제한다\n" +
        "  --tui / --no-tui         전체화면 TUI 강제/해제\n" +
        "  --no-launchpad           빈 세션의 시작 안내를 끈다\n" +
        "  --dangerously-skip-permissions\n" +
        "                            도구 승인 질문을 자동 승인한다\n",
    )
    return
  }
  let project: string | null = null
  let model: string | null = null
  let agent: string | null = null
  let prompt: string | null = null
  let sessionId: string | null = null
  let shouldContinue = false
  let fork = false
  let forceTui = false
  let forceNoTui = false
  let launchpad = true
  let approveShell = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string
    if (arg === "--model" || arg === "-m") {
      model = argv[i + 1] ?? ""
      if (!model) fail("usage", "--model 뒤에 모델 별칭이 필요하다")
      i++
    } else if (arg.startsWith("--model=")) {
      model = arg.slice("--model=".length)
      if (!model) fail("usage", "--model 뒤에 모델 별칭이 필요하다")
    } else if (arg === "--agent") {
      agent = argv[i + 1] ?? ""
      if (!agent) fail("usage", "--agent 뒤에 역할이 필요하다")
      i++
    } else if (arg.startsWith("--agent=")) {
      agent = arg.slice("--agent=".length)
      if (!agent) fail("usage", "--agent 뒤에 역할이 필요하다")
    } else if (arg === "--prompt") {
      prompt = argv[i + 1] ?? ""
      if (!prompt.trim()) fail("usage", "--prompt 뒤에 프롬프트가 필요하다")
      i++
    } else if (arg.startsWith("--prompt=")) {
      prompt = arg.slice("--prompt=".length)
      if (!prompt.trim()) fail("usage", "--prompt 뒤에 프롬프트가 필요하다")
    } else if (arg === "--continue" || arg === "-c") {
      shouldContinue = true
    } else if (arg === "--session" || arg === "-s") {
      sessionId = argv[i + 1] ?? ""
      if (!sessionId) fail("usage", "--session 뒤에 세션 id가 필요하다")
      i++
    } else if (arg.startsWith("--session=")) {
      sessionId = arg.slice("--session=".length)
      if (!sessionId) fail("usage", "--session 뒤에 세션 id가 필요하다")
    } else if (arg === "--fork") {
      fork = true
    } else if (arg === "--tui") {
      forceTui = true
    } else if (arg === "--no-tui") {
      forceNoTui = true
    } else if (arg === "--no-launchpad") {
      launchpad = false
    } else if (arg === "--dangerously-skip-permissions") {
      approveShell = true
    } else if (arg === "--select-session") {
      // 업스트림 내부 옵션. next/는 저장 세션 선택을 TUI 안에서 처리한다.
    } else if (arg.startsWith("-")) {
      fail("usage", `알 수 없는 tui-thread 옵션이다: ${arg}`)
    } else if (project === null) {
      project = arg
    } else {
      fail("usage", "프로젝트 경로는 하나만 지정할 수 있다")
    }
  }
  if (shouldContinue && sessionId) fail("usage", "--continue 와 --session 은 함께 쓸 수 없다")
  if (fork && !shouldContinue && !sessionId) fail("usage", "--fork 는 --continue 또는 --session 과 함께 써야 한다")

  const base = resolve(process.env.PWD ?? process.cwd())
  const target = project ? resolve(base, project) : process.cwd()
  try {
    if (!statSync(target).isDirectory()) fail("usage", `프로젝트 경로가 디렉터리가 아니다: ${target}`)
  } catch (error) {
    if (error instanceof CliError) throw error
    fail("usage", `프로젝트 경로를 찾을 수 없다: ${target}`)
  }
  process.chdir(target)

  const common = [
    ...(model ? ["--model", model] : []),
    ...(agent ? ["--agent", agent] : []),
    ...(prompt ? ["--prompt", prompt] : []),
    ...(approveShell ? ["--dangerously-skip-permissions"] : []),
    ...(forceTui ? ["--tui"] : []),
    ...(forceNoTui ? ["--no-tui"] : []),
    ...(launchpad ? [] : ["--no-launchpad"]),
  ]
  if (shouldContinue || sessionId) {
    await commandResume([
      ...(shouldContinue ? ["--last"] : ["--session", sessionId as string]),
      ...(fork ? ["--fork"] : []),
      ...common,
    ])
    return
  }
  await commandSession(common)
}


function parseCount(raw: string | undefined): number {
  if (raw === undefined) fail("usage", "--max-count 뒤에 숫자가 필요하다")
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value <= 0) fail("usage", "--max-count 는 1 이상의 정수여야 한다")
  return value
}

function parseSeq(raw: string | undefined): number {
  if (raw === undefined) fail("usage", "--at 뒤에 숫자가 필요하다")
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value <= 0) fail("usage", "--at 은 1 이상의 정수여야 한다")
  return value
}

function printHistoryTable(rows: ReturnType<typeof listHistory>): void {
  if (rows.length === 0) {
    process.stdout.write("저장된 세션이 없다.\n")
    return
  }
  process.stdout.write("ID\tTITLE\tSTATUS\tUPDATED\tMESSAGES\tAGENT\tCWD\n")
  for (const row of rows) {
    const when = new Date(row.updatedAt || row.createdAt).toISOString()
    const title = (row.title ?? "-").replace(/\s+/g, " ").slice(0, 40)
    process.stdout.write(
      `${row.id}\t${title}\t${row.status}\t${when}\t${row.messages}\t${row.agent ?? "-"}\t${row.cwd || "-"}\n`,
    )
  }
}

function historyScope(projectPath: string | undefined, all: boolean): ResolvedProject | null {
  if (all) return null
  const base = projectPath ? resolve(projectPath) : process.cwd()
  if (projectPath && (!existsSync(base) || !statSync(base).isDirectory())) {
    fail("usage", `프로젝트 디렉터리를 찾을 수 없다: ${projectPath}`)
  }
  return resolveProject(base)
}

/** `--all`이 아니면 현재 프로젝트(또는 --project)에 속한 세션만 고른다. */
function scopedHistory(limit: number, project: ResolvedProject | null): ReturnType<typeof listHistory> {
  if (!project) return listHistory(limit)
  const cache = new Map<string, string | null>()
  const idFor = (cwd: string): string | null => {
    if (!cwd) return null
    if (cache.has(cwd)) return cache.get(cwd) ?? null
    let id: string | null = null
    try {
      id = resolveProject(cwd).id
    } catch {
      id = null
    }
    cache.set(cwd, id)
    return id
  }
  return listHistory(Math.max(limit * 5, 100))
    .filter((row) => idFor(row.cwd) === project.id)
    .slice(0, limit)
}

function commandSessionList(argv: string[]): void {
  let limit = 20
  let format: "table" | "json" = "table"
  let projectPath: string | undefined
  let all = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--max-count" || arg === "-n") {
      limit = parseCount(argv[i + 1])
      i++
    } else if (arg.startsWith("--max-count=")) {
      limit = parseCount(arg.slice("--max-count=".length))
    } else if (arg === "--format") {
      const value = argv[i + 1]
      if (value !== "table" && value !== "json") fail("usage", "--format 은 table 또는 json 이어야 한다")
      format = value
      i++
    } else if (arg.startsWith("--format=")) {
      const value = arg.slice("--format=".length)
      if (value !== "table" && value !== "json") fail("usage", "--format 은 table 또는 json 이어야 한다")
      format = value
    } else if (arg === "--project") {
      projectPath = argv[i + 1] ?? ""
      if (!projectPath) fail("usage", "--project 뒤에 디렉터리가 필요하다")
      i++
    } else if (arg.startsWith("--project=")) {
      projectPath = arg.slice("--project=".length)
      if (!projectPath) fail("usage", "--project 뒤에 디렉터리가 필요하다")
    } else if (arg === "--all") {
      all = true
    } else {
      fail("usage", "알 수 없는 인자다. --help를 참고하라")
    }
  }
  if (projectPath && all) fail("usage", "--project 와 --all 은 함께 쓸 수 없다")
  const rows = scopedHistory(limit, historyScope(projectPath, all))
  if (format === "json") {
    process.stdout.write(
      JSON.stringify(
        rows.map((row) => ({
          id: row.id,
          title: row.title,
          status: row.status,
          lastTurnOutcome: row.lastTurnOutcome ?? null,
          updated: row.updatedAt,
          created: row.createdAt,
          messages: row.messages,
          kind: row.kind,
          parentId: row.parentId,
          agent: row.agent,
          directory: row.cwd,
          source: row.source,
        })),
        null,
        2,
      ) + "\n",
    )
    return
  }
  printHistoryTable(rows)
}

function commandSessionDelete(argv: string[]): void {
  const id = argv[0]
  if (!id) fail("usage", "삭제할 세션 id가 필요하다")
  if (argv.length > 1) fail("usage", "인자가 너무 많다")
  const loaded = loadHistory(id)
  if (!loaded) fail("history_not_found", `세션을 찾을 수 없다: ${id}`)
  if (loaded.source === "legacy") fail("legacy_readonly", "기존 croakcode DB의 세션은 지울 수 없다")
  if (!deleteHistory(id)) fail("history_not_found", `세션을 찾을 수 없다: ${id}`)
  process.stdout.write(`삭제했다: ${id}\n`)
}

function commandSessionRecovery(argv: string[]): void {
  const [id, flag, attempt] = argv
  if (!id || id.startsWith("-") || (argv.length !== 1 && (argv.length !== 3 || flag !== "--ack" || !attempt))) {
    fail("usage", "session recovery <세션 id> [--ack <호출 id>]")
  }
  const session = loadHistory(id)
  if (!session) fail("history_not_found", `세션을 찾을 수 없다: ${id}`)
  if (session.source === "legacy") fail("legacy_readonly", "기존 croakcode DB에는 도구 복구 기록이 없다")
  if (attempt && !acknowledgeToolAttempt(session.id, attempt)) fail("attempt_not_found", "도구 호출을 찾을 수 없다")
  process.stdout.write(JSON.stringify({ sessionID: session.id, attempts: listToolAttempts(session.id) }) + "\n")
}

function commandSessionTimeline(argv: string[]): void {
  let id: string | undefined
  let last = false
  let format: "table" | "json" = "table"
  let limit = 50
  let tree = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--last") {
      last = true
    } else if (arg === "--tree") {
      tree = true
    } else if (arg === "--format" || arg.startsWith("--format=")) {
      const value = arg === "--format" ? argv[i + 1] : arg.slice("--format=".length)
      if (value !== "table" && value !== "json") fail("usage", "--format 은 table 또는 json 이어야 한다")
      format = value
      if (arg === "--format") i++
    } else if (arg === "--limit" || arg.startsWith("--limit=")) {
      const value = Number(arg === "--limit" ? argv[i + 1] : arg.slice("--limit=".length))
      if (!Number.isSafeInteger(value) || value < 0 || value > 10_000) {
        fail("usage", "--limit 은 0(전체) 또는 1~10000의 정수여야 한다")
      }
      limit = value
      if (arg === "--limit") i++
    } else if (arg.startsWith("-")) {
      fail("usage", "알 수 없는 인자다. --help를 참고하라")
    } else if (id) {
      fail("usage", "세션 id는 하나만 지정할 수 있다")
    } else {
      id = arg
    }
  }
  if (last && id) fail("usage", "--last 와 세션 id는 함께 쓸 수 없다")
  if (last) {
    const latest = latestHistory()
    if (!latest) fail("history_not_found", "저장된 세션이 없다")
    id = latest.id
  }
  const loaded = id ? loadHistory(id) : latestHistory()
  if (!loaded) fail("history_not_found", id ? `세션을 찾을 수 없다: ${id}` : "저장된 세션이 없다")

  const timeline = buildTimeline(loaded.messages, limit)
  const lineage = tree ? renderSessionTree(buildSessionTree(listHistory(500), loaded.id), loaded.id) : ""
  if (format === "json") {
    process.stdout.write(
      JSON.stringify(
        {
          id: loaded.id,
          status: loaded.status,
          kind: loaded.kind,
          parentId: loaded.parentId,
          agent: loaded.agent,
          directory: loaded.cwd,
          source: loaded.source,
          total: timeline.total,
          shown: timeline.entries.length,
          ...(tree ? { tree: lineage } : {}),
          entries: timeline.entries,
        },
        null,
        2,
      ) + "\n",
    )
    return
  }

  process.stdout.write(`세션: ${loaded.id}\n`)
  process.stdout.write(
    `상태: ${loaded.status} · 종류: ${loaded.kind} · 에이전트: ${loaded.agent ?? "-"} · 출처: ${loaded.source}\n`,
  )
  process.stdout.write(`디렉터리: ${loaded.cwd || "-"}\n`)
  if (tree) process.stdout.write(`계보:\n${lineage}\n`)
  process.stdout.write(renderTimeline(timeline) + "\n")
}

function commandExport(argv: string[]): void {
  let sanitize = false
  let format: "v1" | "v2" = "v1"
  let id: string | undefined
  const setFormat = (value: string | undefined) => {
    if (value !== "v1" && value !== "v2") fail("usage", "--format 은 v1 또는 v2여야 한다")
    format = value
  }
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!
    if (arg === "--sanitize") {
      sanitize = true
    } else if (arg === "--format") {
      setFormat(argv[++index])
    } else if (arg.startsWith("--format=")) {
      setFormat(arg.slice("--format=".length))
    } else if (arg.startsWith("-")) {
      fail("usage", "알 수 없는 인자다. --help를 참고하라")
    } else if (id === undefined) {
      id = arg
    } else {
      fail("usage", "세션 id는 하나만 지정할 수 있다")
    }
  }
  const target = id ?? latestHistory()?.id
  if (!target) fail("history_not_found", "저장된 세션이 없다")
  const data = format === "v2" ? exportHistoryV2(target, sanitize) : exportHistory(target, sanitize)
  if (!data) fail("history_not_found", `세션을 찾을 수 없다: ${target}`)
  process.stdout.write(JSON.stringify(data, null, 2) + "\n")
}

function importUrlCandidates(url: URL): URL[] {
  const match = /^\/share\/([A-Za-z0-9_-]+)\/?$/.exec(url.pathname)
  if (!match) return [url]
  const api = new URL(`/api/share/${encodeURIComponent(match[1]!)}/data`, url.origin)
  return api.toString() === url.toString() ? [url] : [api, url]
}

async function fetchImportJsonCandidate(initial: URL): Promise<unknown> {
  let url = initial
  let response: Response | undefined
  for (let redirects = 0; ; redirects++) {
    await assertPublicDns(url)
    try {
      response = await fetch(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(IMPORT_URL_TIMEOUT_MS),
        headers: { Accept: "application/json" },
      })
    } catch (error) {
      const name = (error as { name?: string }).name
      if (name === "TimeoutError" || name === "AbortError") {
        fail("import_fetch_failed", "URL 요청 시간이 초과됐다")
      }
      fail("import_fetch_failed", "URL을 가져올 수 없다")
    }
    if (response.status < 300 || response.status >= 400) break
    const location = response.headers.get("location")
    if (!location || redirects >= MAX_IMPORT_REDIRECTS) {
      fail("import_fetch_failed", "URL 리다이렉트를 따라갈 수 없다")
    }
    url = parseUrl(new URL(location, url).toString())
  }
  if (!response) fail("import_fetch_failed", "URL 응답이 없다")
  if (!response.ok) fail("import_fetch_failed", `URL 응답이 실패했다 (HTTP ${response.status})`)
  const length = Number(response.headers.get("content-length") ?? "0")
  if (Number.isFinite(length) && length > MAX_IMPORT_BYTES) fail("import_too_large", "가져올 URL 응답이 너무 크다")
  let bytes: ArrayBuffer
  try {
    bytes = await response.arrayBuffer()
  } catch {
    fail("import_fetch_failed", "URL 응답을 읽을 수 없다")
  }
  if (bytes.byteLength > MAX_IMPORT_BYTES) fail("import_too_large", "가져올 URL 응답이 너무 크다")
  let text: string
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    fail("import_invalid", "URL 응답이 UTF-8 JSON이 아니다")
  }
  try {
    return JSON.parse(text) as unknown
  } catch {
    fail("import_invalid", "URL 응답이 올바른 JSON이 아니다")
  }
}

async function readImportUrl(raw: string): Promise<unknown> {
  const url = parseUrl(raw)
  let lastError: unknown
  // 공유 URL은 API 경로를 먼저 시도하고, 실패하면 원래 URL로 한 번 더 시도한다.
  for (const candidate of importUrlCandidates(url)) {
    try {
      return await fetchImportJsonCandidate(candidate)
    } catch (error) {
      lastError = error
    }
  }
  throw lastError
}

async function commandImport(argv: string[]): Promise<void> {
  const file = argv[0]
  if (!file) fail("usage", "가져올 JSON 파일이나 URL이 필요하다")
  if (argv.length > 1) fail("usage", "인자가 너무 많다")
  let raw: unknown
  if (/^https?:\/\//i.test(file)) {
    try {
      raw = await readImportUrl(file)
    } catch (error) {
      if (error instanceof WebFetchError) {
        if (error.code === "url_invalid" || error.code === "url_private") {
          fail("import_url_invalid", error.message)
        }
        fail("import_fetch_failed", error.message)
      }
      throw error
    }
  } else {
    let size = 0
    try {
      size = statSync(file).size
    } catch {
      fail("import_read_failed", "가져올 파일을 읽을 수 없다")
    }
    if (size > MAX_IMPORT_BYTES) fail("import_too_large", "가져올 파일이 너무 크다")
    try {
      raw = JSON.parse(readFileSync(file, "utf8")) as unknown
    } catch {
      fail("import_invalid", "가져올 파일이 올바른 JSON이 아니다")
    }
  }
  try {
    const loaded = importHistory(raw, process.cwd())
    process.stdout.write(`가져왔다: ${loaded.id}\n`)
  } catch (error) {
    const code = (error as Error).message
    if (code === "history_exists") fail("history_exists", "같은 id의 세션이 이미 있다")
    if (code === "import_unsupported_version") fail("import_unsupported_version", "지원하지 않는 export 버전이다")
    if (code.startsWith("import_invalid")) fail("import_invalid", "가져올 세션 형식이 올바르지 않다")
    throw error
  }
}

async function commandPlugin(argv: string[]): Promise<void> {
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write("사용법: croakcode-next plugin <module> [--global|-g] [--force|-f]\n")
    return
  }
  let global = false
  let force = false
  let mod: string | undefined
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string
    if (arg === "--global" || arg === "-g") global = true
    else if (arg === "--force" || arg === "-f") force = true
    else if (arg === "--") {
      mod = argv[++i]
      if (mod === undefined || i + 1 < argv.length) fail("usage", "plugin <module> 형식이 필요하다")
    } else if (arg.startsWith("-")) fail("usage", `알 수 없는 plugin 옵션이다: ${arg}`)
    else if (mod === undefined) mod = arg
    else fail("usage", "plugin 은 모듈을 하나만 받는다")
  }
  if (!mod?.trim()) fail("usage", "plugin <module> 형식이 필요하다")
  const ok = await createPlugTask({ mod, global, force })({ directory: process.cwd() })
  if (!ok) process.exitCode = 1
}

function mcpUsage(): string {
  return `사용법: croakcode-next mcp <command> [...]
  list [--format table|json]
  add <이름> (--command <명령>|--url <주소>) [--global|--file <경로>]
      [--oauth|--no-oauth] [--client-id <id>] [--client-secret <비밀>]
      [--scope <범위>] [--callback-port <포트>] [--redirect-uri <주소>]
      [--header <이름: 값>] [--env <이름=값>] [--timeout <ms>] [--force] [--json]
  auth [list] [<이름>] [--no-browser] [--force] [--callback-port <포트>] [--json]
  logout [<이름>] [--all] [--json]
  debug <이름> [--json]`
}

function mcpAuthLabel(status: McpAuthStatus | null): string {
  if (status === "authenticated") return "인증됨"
  if (status === "expired") return "만료"
  if (status === "not_authenticated") return "없음"
  return "-"
}

function mcpStateLabel(state: string): string {
  if (state === "connected") return "연결"
  if (state === "needs_auth") return "인증 필요"
  if (state === "failed") return "실패"
  return "미확인"
}

function mcpAuthExpiry(expiresAt: number | undefined): string {
  return expiresAt === undefined ? "-" : new Date(expiresAt * 1000).toISOString()
}

/** 서버가 보낸 문자열이 터미널 제어문자로 출력을 조작하지 못하게 한다. */
function terminalText(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f-\u009f]/gu, " ")
}

function parseMcpPort(raw: string | undefined): number {
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < 0 || value > 65535) {
    fail("usage", "--callback-port 는 0~65535 사이의 정수여야 한다")
  }
  return value
}

function parseMcpTimeout(raw: string | undefined): number {
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < 1_000 || value > 120_000) {
    fail("usage", "--timeout 은 1000~120000 사이의 정수(ms)여야 한다")
  }
  return value
}

function parseMcpHeader(raw: string): [string, string] {
  const index = raw.indexOf(":")
  if (index <= 0) fail("usage", "--header 는 '이름: 값' 형식이어야 한다")
  return [raw.slice(0, index).trim(), raw.slice(index + 1).trim()]
}

function parseMcpEnvironment(raw: string): [string, string] {
  const index = raw.indexOf("=")
  if (index <= 0) fail("usage", "--env 는 '이름=값' 형식이어야 한다")
  return [raw.slice(0, index), raw.slice(index + 1)]
}

async function commandMcpList(argv: string[]): Promise<void> {
  let format: "table" | "json" = "table"
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string
    if (arg === "--json") format = "json"
    else if (arg === "--format") {
      const value = argv[++i]
      if (value !== "table" && value !== "json") fail("usage", "--format 은 table 또는 json 이어야 한다")
      format = value
    } else if (arg.startsWith("--format=")) {
      const value = arg.slice("--format=".length)
      if (value !== "table" && value !== "json") fail("usage", "--format 은 table 또는 json 이어야 한다")
      format = value
    } else if (arg === "--help" || arg === "-h") {
      process.stdout.write(mcpUsage() + "\n")
      return
    } else {
      fail("usage", "알 수 없는 mcp list 인자다. --help를 참고하라")
    }
  }
  const config = loadMcpConfig(process.cwd())
  let runtime: Awaited<ReturnType<typeof connectMcp>> | null = null
  try {
    if (Object.keys(config.servers).length > 0) runtime = await connectMcp({ config })
    const servers = Object.entries(config.servers).map(([name, server]) => {
      const status = runtime?.servers.find((item) => item.name === name)
      const auth = server.type === "remote" ? mcpAuthStatus(name, server.url) : null
      return {
        name,
        type: server.type,
        state: status?.state ?? "not_initialized",
        auth,
        tools: status?.tools ?? 0,
        resources: status?.resources ?? 0,
        prompts: status?.prompts ?? 0,
        error: status?.error ?? null,
        ...(server.type === "remote" ? { url: server.url } : { command: server.command }),
      }
    })
    const errors = runtime?.errors ?? []
    if (format === "json") {
      process.stdout.write(
        JSON.stringify(
          {
            files: config.files,
            skipped: config.skipped,
            configErrors: config.errors,
            servers,
            errors,
          },
          null,
          2,
        ) + "\n",
      )
      return
    }
    for (const file of config.files) process.stdout.write(`MCP 설정: ${terminalText(file)}\n`)
    for (const skip of config.skipped) {
      const reason = skip.reason === "untrusted" ? "프로젝트 신뢰 필요" : skip.reason === "unsafe" ? "안전하지 않은 경로" : skip.reason
      process.stdout.write(`건너뜀: ${terminalText(skip.file)} (${reason})\n`)
    }
    for (const error of config.errors) {
      process.stdout.write(`설정 오류: ${terminalText(error.file)} — ${terminalText(error.message)}\n`)
    }
    if (servers.length === 0) {
      process.stdout.write("설정된 MCP 서버가 없다. mcp add 또는 .croakcode/mcp.json 으로 추가한다.\n")
    } else {
      process.stdout.write("NAME\tTYPE\tSTATE\tAUTH\tTOOLS\tRESOURCES\tPROMPTS\tDETAIL\n")
      for (const server of servers) {
        const detail = terminalText("url" in server ? server.url : server.command.join(" "))
        const reason = server.error ? ` — ${terminalText(server.error)}` : ""
        process.stdout.write(
          `${terminalText(server.name)}\t${server.type}\t${mcpStateLabel(server.state)}\t${mcpAuthLabel(server.auth)}\t` +
            `${server.tools}\t${server.resources}\t${server.prompts}\t${detail}${reason}\n`,
        )
      }
    }
    for (const error of errors) {
      process.stdout.write(`연결 오류: ${terminalText(error.server)} — ${terminalText(error.message)}\n`)
    }
  } finally {
    await runtime?.close()
  }
}

async function commandMcpAdd(argv: string[]): Promise<void> {
  let name: string | null = null
  let commandText: string | null = null
  let url: string | null = null
  let global = false
  let file: string | undefined
  let force = false
  let json = false
  let timeout: number | undefined
  let oauthMode: boolean | null = null
  const oauth: { clientId?: string; clientSecret?: string; scope?: string; callbackPort?: number; redirectUri?: string } = {}
  const headers: Record<string, string> = {}
  const environment: Record<string, string> = {}
  const positionals: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string
    if (arg === "--help" || arg === "-h") {
      process.stdout.write(mcpUsage() + "\n")
      return
    }
    if (arg === "--global" || arg === "-g") global = true
    else if (arg === "--project") global = false
    else if (arg === "--force" || arg === "-f") force = true
    else if (arg === "--json") json = true
    else if (arg === "--oauth") oauthMode = true
    else if (arg === "--no-oauth") oauthMode = false
    else if (arg === "--command") {
      const value = argv[++i]
      if (value === undefined || !value.trim()) fail("usage", "--command 뒤에 실행 명령이 필요하다")
      commandText = commandText ? `${commandText} ${value}` : value
    } else if (arg.startsWith("--command=")) {
      const value = arg.slice("--command=".length)
      if (!value.trim()) fail("usage", "--command 뒤에 실행 명령이 필요하다")
      commandText = commandText ? `${commandText} ${value}` : value
    } else if (arg === "--url") {
      url = argv[++i] ?? ""
      if (!url.trim()) fail("usage", "--url 뒤에 주소가 필요하다")
    } else if (arg.startsWith("--url=")) {
      url = arg.slice("--url=".length)
      if (!url.trim()) fail("usage", "--url 뒤에 주소가 필요하다")
    } else if (arg === "--file") {
      file = argv[++i]
      if (!file?.trim()) fail("usage", "--file 뒤에 경로가 필요하다")
    } else if (arg.startsWith("--file=")) {
      file = arg.slice("--file=".length)
      if (!file.trim()) fail("usage", "--file 뒤에 경로가 필요하다")
    } else if (arg === "--client-id") {
      oauth.clientId = argv[++i] ?? ""
      if (!oauth.clientId) fail("usage", "--client-id 뒤에 값이 필요하다")
    } else if (arg.startsWith("--client-id=")) {
      oauth.clientId = arg.slice("--client-id=".length)
      if (!oauth.clientId) fail("usage", "--client-id 뒤에 값이 필요하다")
    } else if (arg === "--client-secret") {
      oauth.clientSecret = argv[++i] ?? ""
      if (!oauth.clientSecret) fail("usage", "--client-secret 뒤에 값이 필요하다")
    } else if (arg.startsWith("--client-secret=")) {
      oauth.clientSecret = arg.slice("--client-secret=".length)
      if (!oauth.clientSecret) fail("usage", "--client-secret 뒤에 값이 필요하다")
    } else if (arg === "--scope") {
      oauth.scope = argv[++i] ?? ""
      if (!oauth.scope) fail("usage", "--scope 뒤에 값이 필요하다")
    } else if (arg.startsWith("--scope=")) {
      oauth.scope = arg.slice("--scope=".length)
      if (!oauth.scope) fail("usage", "--scope 뒤에 값이 필요하다")
    } else if (arg === "--callback-port") {
      oauth.callbackPort = parseMcpPort(argv[++i])
    } else if (arg.startsWith("--callback-port=")) {
      oauth.callbackPort = parseMcpPort(arg.slice("--callback-port=".length))
    } else if (arg === "--redirect-uri") {
      oauth.redirectUri = argv[++i] ?? ""
      if (!oauth.redirectUri) fail("usage", "--redirect-uri 뒤에 주소가 필요하다")
    } else if (arg.startsWith("--redirect-uri=")) {
      oauth.redirectUri = arg.slice("--redirect-uri=".length)
      if (!oauth.redirectUri) fail("usage", "--redirect-uri 뒤에 주소가 필요하다")
    } else if (arg === "--header") {
      const value = argv[++i]
      if (value === undefined) fail("usage", "--header 뒤에 '이름: 값'이 필요하다")
      const [key, item] = parseMcpHeader(value)
      headers[key] = item
    } else if (arg.startsWith("--header=")) {
      const [key, item] = parseMcpHeader(arg.slice("--header=".length))
      headers[key] = item
    } else if (arg === "--env") {
      const value = argv[++i]
      if (value === undefined) fail("usage", "--env 뒤에 '이름=값'이 필요하다")
      const [key, item] = parseMcpEnvironment(value)
      environment[key] = item
    } else if (arg.startsWith("--env=")) {
      const [key, item] = parseMcpEnvironment(arg.slice("--env=".length))
      environment[key] = item
    } else if (arg === "--timeout") {
      timeout = parseMcpTimeout(argv[++i])
    } else if (arg.startsWith("--timeout=")) {
      timeout = parseMcpTimeout(arg.slice("--timeout=".length))
    } else if (arg === "--") {
      for (const value of argv.slice(i + 1)) positionals.push(value)
      break
    } else if (arg.startsWith("-")) {
      fail("usage", `알 수 없는 mcp add 옵션이다: ${arg}`)
    } else if (name === null) {
      name = arg
    } else {
      positionals.push(arg)
    }
  }
  if (global && file) fail("usage", "--global 과 --file 은 함께 쓸 수 없다")
  if (!commandText && !url && positionals.length > 0) {
    if (positionals.length === 1 && /^https?:\/\//u.test(positionals[0] as string)) url = positionals[0] as string
    else commandText = positionals.join(" ")
  } else if (positionals.length > 0) {
    fail("usage", "남는 위치 인자는 --command 또는 --url 과 함께 쓸 수 없다")
  }
  let reader: ReturnType<typeof stdinLineQueue> | null = null
  const ask = async (message: string, fallback?: string): Promise<string> => {
    reader ??= stdinLineQueue()
    if (process.stdin.isTTY) {
      process.stdout.write(`${message}${fallback !== undefined ? ` [${fallback}]` : ""}: `)
    }
    const value = (await reader.next())?.trim() ?? ""
    return value || fallback || ""
  }
  try {
    if (!name) {
      if (!process.stdin.isTTY) fail("usage", "mcp add <이름> ... 형식이 필요하다")
      name = await ask("MCP 서버 이름")
      if (!name) fail("usage", "MCP 서버 이름이 필요하다")
    }
    if (!commandText && !url) {
      if (!process.stdin.isTTY) fail("usage", "mcp add 는 --command 또는 --url 이 필요하다")
      const type = (await ask("유형 (local/remote)", "local")).toLowerCase()
      if (type === "remote") {
        url = await ask("MCP 서버 URL")
        if (!url) fail("usage", "MCP 서버 URL이 필요하다")
        if (oauthMode === null && Object.keys(oauth).length === 0) {
          const answer = (await ask("OAuth 사용? (Y/n)", "y")).toLowerCase()
          if (answer === "n" || answer === "no") oauthMode = false
        }
      } else {
        commandText = await ask("실행 명령")
        if (!commandText) fail("usage", "실행 명령이 필요하다")
      }
    }
    if (commandText && url) fail("usage", "--command 와 --url 은 함께 쓸 수 없다")
    if (oauthMode === false && Object.keys(oauth).length > 0) {
      fail("usage", "--no-oauth 와 OAuth 클라이언트 옵션은 함께 쓸 수 없다")
    }
    if (commandText) {
      if (oauthMode !== null || Object.keys(oauth).length > 0) {
        fail("usage", "OAuth 옵션은 원격 서버(--url)에만 쓸 수 있다")
      }
      if (Object.keys(headers).length > 0) fail("usage", "--header 는 원격 서버(--url)에만 쓸 수 있다")
    }
    if (url && Object.keys(environment).length > 0) {
      fail("usage", "--env 는 로컬 서버(--command)에만 쓸 수 있다")
    }
    let server: McpServerDraft
    if (url) {
      const auth: false | typeof oauth | undefined =
        oauthMode === false ? false : oauthMode === true || Object.keys(oauth).length > 0 ? oauth : undefined
      server = {
        type: "remote",
        url,
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
        ...(auth !== undefined ? { oauth: auth } : {}),
        ...(timeout !== undefined ? { timeout } : {}),
      }
    } else {
      const command = commandArguments(commandText as string)
      if (command.length === 0) fail("usage", "실행 명령이 비어 있다")
      server = {
        type: "local",
        command,
        ...(Object.keys(environment).length > 0 ? { environment } : {}),
        ...(timeout !== undefined ? { timeout } : {}),
      }
    }
    const result = addMcpServer({ name, server, global, file, force, cwd: process.cwd() })
    if (json) {
      process.stdout.write(JSON.stringify({ added: true, name, file: result.file, mode: result.mode }) + "\n")
      return
    }
    process.stdout.write(`MCP 서버를 ${result.mode === "replace" ? "교체" : "추가"}했다: ${name} (${result.file})\n`)
    if (!global && !file) {
      process.stdout.write("프로젝트 MCP 설정은 CROAKCODE_TRUST_PROJECT_MCP=1 일 때 연결한다.\n")
    }
  } finally {
    reader?.close()
  }
}

function commandMcpAuthList(argv: string[]): void {
  let format: "table" | "json" = "table"
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string
    if (arg === "--json") format = "json"
    else if (arg === "--format") {
      const value = argv[++i]
      if (value !== "table" && value !== "json") fail("usage", "--format 은 table 또는 json 이어야 한다")
      format = value
    } else if (arg.startsWith("--format=")) {
      const value = arg.slice("--format=".length)
      if (value !== "table" && value !== "json") fail("usage", "--format 은 table 또는 json 이어야 한다")
      format = value
    } else if (arg === "--help" || arg === "-h") {
      process.stdout.write(mcpUsage() + "\n")
      return
    } else {
      fail("usage", "알 수 없는 mcp auth list 인자다. --help를 참고하라")
    }
  }
  const config = loadMcpConfig(process.cwd())
  const rows = Object.entries(config.servers)
    .filter((entry): entry is [string, Extract<McpServerConfig, { type: "remote" }>] => {
      const server = entry[1]
      return server.type === "remote" && server.oauth !== false
    })
    .map(([name, server]) => {
      const summary = mcpAuthSummary(name)
      const status = mcpAuthStatus(name, server.url)
      return {
        name,
        url: server.url,
        status,
        hasAccessToken: summary?.hasAccessToken ?? false,
        hasClient: summary?.hasClient ?? false,
        hasRefreshToken: summary?.hasRefreshToken ?? false,
        expiresAt: summary?.expiresAt ?? null,
      }
    })
  if (format === "json") {
    process.stdout.write(JSON.stringify({ servers: rows }, null, 2) + "\n")
    return
  }
  if (rows.length === 0) {
    process.stdout.write("OAuth를 쓸 수 있는 원격 MCP 서버가 없다.\n")
    return
  }
  process.stdout.write("NAME\tSTATUS\tCLIENT\tREFRESH\tEXPIRES\tURL\n")
  for (const row of rows) {
    process.stdout.write(
      `${terminalText(row.name)}\t${mcpAuthLabel(row.status)}\t${row.hasClient ? "있음" : "-"}\t` +
        `${row.hasRefreshToken ? "있음" : "-"}\t${mcpAuthExpiry(row.expiresAt ?? undefined)}\t${terminalText(row.url)}\n`,
    )
  }
}

async function commandMcpAuth(argv: string[]): Promise<void> {
  if (argv[0] === "list" || argv[0] === "ls") return commandMcpAuthList(argv.slice(1))
  let name: string | null = null
  let noBrowser = false
  let force = false
  let json = false
  let callbackPort: number | undefined
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string
    if (arg === "--help" || arg === "-h") {
      process.stdout.write(mcpUsage() + "\n")
      return
    }
    if (arg === "--no-browser") noBrowser = true
    else if (arg === "--force") force = true
    else if (arg === "--json") json = true
    else if (arg === "--callback-port") callbackPort = parseMcpPort(argv[++i])
    else if (arg.startsWith("--callback-port=")) callbackPort = parseMcpPort(arg.slice("--callback-port=".length))
    else if (arg.startsWith("-")) fail("usage", `알 수 없는 mcp auth 옵션이다: ${arg}`)
    else if (name === null) name = arg
    else fail("usage", "mcp auth 는 서버 이름을 하나만 받는다")
  }
  const config = loadMcpConfig(process.cwd())
  let reader: ReturnType<typeof stdinLineQueue> | null = null
  try {
    if (!name) {
      const candidates = Object.entries(config.servers).filter(
        (entry): entry is [string, Extract<McpServerConfig, { type: "remote" }>] => {
          const server = entry[1]
          return server.type === "remote" && server.oauth !== false
        },
      )
      if (!process.stdin.isTTY) {
        if (candidates.length === 0) fail("mcp_auth_missing", "OAuth를 쓸 수 있는 원격 MCP 서버가 없다")
        fail("usage", `mcp auth <이름> 형식이 필요하다: ${candidates.map(([id]) => id).join(", ")}`)
      }
      if (candidates.length === 0) fail("mcp_auth_missing", "OAuth를 쓸 수 있는 원격 MCP 서버가 없다")
      process.stdout.write("OAuth 서버:\n")
      for (const [id, server] of candidates) {
        process.stdout.write(`${terminalText(id)}\t${mcpAuthLabel(mcpAuthStatus(id, server.url))}\t${terminalText(server.url)}\n`)
      }
      reader = stdinLineQueue()
      process.stdout.write("인증할 MCP 서버 이름: ")
      name = (await reader.next())?.trim() ?? ""
      if (!name) fail("usage", "MCP 서버 이름이 필요하다")
    }
    const server = config.servers[name]
    if (!server) fail("mcp_server_missing", `MCP 서버를 찾을 수 없다: ${name}`)
    if (server.type !== "remote" || server.oauth === false) {
      fail("mcp_not_oauth", `OAuth를 쓸 수 있는 원격 MCP 서버가 아니다: ${name}`)
    }
    const before = mcpAuthStatus(name, server.url)
    if (before === "authenticated" && !force) {
      if (!process.stdin.isTTY) {
        if (json) {
          process.stdout.write(JSON.stringify({ authenticated: true, changed: false, server: name, auth: before }) + "\n")
          return
        }
        process.stdout.write(`${name} MCP OAuth는 이미 인증되어 있다. 다시 인증하려면 --force 를 쓴다.\n`)
        return
      }
      reader ??= stdinLineQueue()
      process.stdout.write(`${name} MCP OAuth는 이미 인증되어 있다. 다시 인증할까? (y/N): `)
      const answer = ((await reader.next())?.trim() ?? "").toLowerCase()
      if (answer !== "y" && answer !== "yes") {
        process.stdout.write("MCP OAuth 인증을 건너뛴다.\n")
        return
      }
    }
    try {
      await authenticateMcp(name, {
        config,
        ...(callbackPort !== undefined ? { callbackPort } : {}),
        open: !noBrowser,
        onAuthorizationUrl: (url) => {
          const line = `인증 주소: ${url}\n`
          if (json) process.stderr.write(line)
          else process.stdout.write(line)
        },
      })
    } catch (error) {
      fail("mcp_auth_failed", `MCP OAuth 인증에 실패했다: ${(error as Error).message}`)
    }
    const runtime = await connectMcp({
      config: { servers: { [name]: server }, files: [], skipped: [], errors: [] },
    })
    let connection: { state: string; tools: number; resources: number; prompts: number; error: string | null }
    try {
      const status = runtime.servers.find((item) => item.name === name)
      connection = {
        state: status?.state ?? "failed",
        tools: status?.tools ?? 0,
        resources: status?.resources ?? 0,
        prompts: status?.prompts ?? 0,
        error: status?.error ?? null,
      }
    } finally {
      await runtime.close()
    }
    const auth = mcpAuthStatus(name, server.url)
    if (json) {
      process.stdout.write(
        JSON.stringify({ authenticated: true, changed: true, server: name, auth, connection }, null, 2) + "\n",
      )
      return
    }
    process.stdout.write(`MCP OAuth 인증을 저장했다: ${name} (${mcpAuthLabel(auth)})\n`)
    process.stdout.write(
      connection.state === "connected"
        ? `MCP 서버에 연결했다: ${name} (도구 ${connection.tools}, 리소스 ${connection.resources}, 프롬프트 ${connection.prompts})\n`
        : `MCP 서버 연결 상태: ${terminalText(name)} — ${mcpStateLabel(connection.state)}${connection.error ? ` (${terminalText(connection.error)})` : ""}\n`,
    )
  } finally {
    reader?.close()
  }
}

function commandMcpLogout(argv: string[]): void {
  let name: string | null = null
  let all = false
  let json = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string
    if (arg === "--help" || arg === "-h") {
      process.stdout.write(mcpUsage() + "\n")
      return
    }
    if (arg === "--all") all = true
    else if (arg === "--json") json = true
    else if (arg.startsWith("-")) fail("usage", `알 수 없는 mcp logout 옵션이다: ${arg}`)
    else if (name === null) name = arg
    else fail("usage", "mcp logout 은 서버 이름을 하나만 받는다")
  }
  const stored = listMcpAuth()
  if (stored.length === 0) {
    if (json) process.stdout.write(JSON.stringify({ loggedOut: [] }) + "\n")
    else process.stdout.write("저장된 MCP OAuth 자격 증명이 없다.\n")
    return
  }
  let targets: string[]
  if (all) {
    targets = stored.map((item) => item.name)
  } else if (name) {
    if (!stored.some((item) => item.name === name)) {
      fail("mcp_auth_missing", `MCP OAuth 자격 증명을 찾을 수 없다: ${name}`)
    }
    targets = [name]
  } else {
    if (json) {
      process.stdout.write(JSON.stringify({ loggedOut: [], credentials: stored }, null, 2) + "\n")
      return
    }
    process.stdout.write("NAME\tSTATUS\tURL\n")
    for (const item of stored) {
      process.stdout.write(`${terminalText(item.name)}\t${mcpAuthLabel(item.status)}\t${terminalText(item.url)}\n`)
    }
    process.stdout.write("지울 서버 이름을 지정하거나 --all 을 쓴다.\n")
    return
  }
  for (const target of targets) removeMcpAuth(target)
  if (json) {
    process.stdout.write(JSON.stringify({ loggedOut: targets }, null, 2) + "\n")
    return
  }
  process.stdout.write(`${targets.join(", ")} MCP OAuth 자격 증명을 지웠다.\n`)
}

async function commandMcpDebug(argv: string[]): Promise<void> {
  let name: string | null = null
  let json = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string
    if (arg === "--help" || arg === "-h") {
      process.stdout.write(mcpUsage() + "\n")
      return
    }
    if (arg === "--json") json = true
    else if (arg.startsWith("-")) fail("usage", `알 수 없는 mcp debug 옵션이다: ${arg}`)
    else if (name === null) name = arg
    else fail("usage", "mcp debug 는 서버 이름을 하나만 받는다")
  }
  if (!name) fail("usage", "mcp debug <이름> 형식이 필요하다")
  const config = loadMcpConfig(process.cwd())
  const server = config.servers[name]
  if (!server) fail("mcp_server_missing", `MCP 서버를 찾을 수 없다: ${name}`)
  if (server.type !== "remote") fail("mcp_not_remote", `원격 MCP 서버가 아니다: ${name}`)
  if (server.oauth === false) fail("mcp_not_oauth", `OAuth가 꺼져 있다: ${name}`)
  const runtime = await connectMcp({
    config: { servers: { [name]: server }, files: [], skipped: [], errors: [] },
  })
  try {
    const status = runtime.servers.find((item) => item.name === name)
    const summary = mcpAuthSummary(name)
    const auth = mcpAuthStatus(name, server.url)
    const result = {
      server: name,
      url: server.url,
      auth,
      stored: summary
        ? {
            hasAccessToken: summary.hasAccessToken,
            hasClient: summary.hasClient,
            hasRefreshToken: summary.hasRefreshToken,
            expiresAt: summary.expiresAt ?? null,
            scope: summary.scope ?? null,
          }
        : null,
      connection: {
        state: status?.state ?? "failed",
        tools: status?.tools ?? 0,
        resources: status?.resources ?? 0,
        prompts: status?.prompts ?? 0,
        error: status?.error ?? null,
      },
    }
    if (json) {
      process.stdout.write(JSON.stringify(result, null, 2) + "\n")
      return
    }
    process.stdout.write(`MCP 서버: ${terminalText(name)}\n`)
    process.stdout.write(`URL: ${terminalText(server.url)}\n`)
    process.stdout.write(`OAuth: ${mcpAuthLabel(auth)}\n`)
    if (summary) {
      process.stdout.write(`액세스 토큰: ${summary.hasAccessToken ? "있음" : "없음"}\n`)
      process.stdout.write(`갱신 토큰: ${summary.hasRefreshToken ? "있음" : "없음"}\n`)
      process.stdout.write(`클라이언트: ${summary.hasClient ? "있음" : "없음"}\n`)
      if (summary.expiresAt !== undefined) {
        const expired = summary.expiresAt * 1000 <= Date.now()
        process.stdout.write(`만료: ${mcpAuthExpiry(summary.expiresAt)}${expired ? " (만료됨)" : ""}\n`)
      }
      if (summary.scope) process.stdout.write(`범위: ${terminalText(summary.scope)}\n`)
    } else {
      process.stdout.write("저장된 OAuth 자격 증명이 없다.\n")
    }
    const reason = result.connection.error ? ` — ${terminalText(result.connection.error)}` : ""
    process.stdout.write(
      `연결: ${mcpStateLabel(result.connection.state)} (도구 ${result.connection.tools}, ` +
        `리소스 ${result.connection.resources}, 프롬프트 ${result.connection.prompts})${reason}\n`,
    )
  } finally {
    await runtime.close()
  }
}

async function commandMcp(argv: string[]): Promise<void> {
  const [sub, ...rest] = argv
  if (sub === undefined || sub === "--help" || sub === "-h") {
    process.stdout.write(mcpUsage() + "\n")
    return
  }
  if (sub === "list" || sub === "ls") return commandMcpList(rest)
  if (sub === "add") return commandMcpAdd(rest)
  if (sub === "auth") return commandMcpAuth(rest)
  if (sub === "logout") return commandMcpLogout(rest)
  if (sub === "debug") return commandMcpDebug(rest)
  fail("usage", "mcp 는 list, add, auth, logout, debug 중 하나가 필요하다")
}

function commandAgent(argv: string[]): void {
  const [sub, ...rest] = argv
  if (sub === "list") {
    if (rest.length > 0) fail("usage", "agent list 에는 인자가 없다")
    for (const agent of listAgents(process.cwd())) {
      process.stdout.write(`${agent.name}\t${agent.mode}\t${agent.description}\n`)
    }
    return
  }
  if (sub === "create") {
    let path: string | undefined
    let name: string | undefined
    let description: string | undefined
    let mode: "all" | "primary" | "subagent" | undefined
    let permissions: string[] | undefined
    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i] as string
      const value = () => {
        const raw = rest[++i]
        if (raw === undefined) fail("usage", `${arg} 뒤에 값이 필요하다`)
        return raw as string
      }
      if (arg === "--path") path = value()
      else if (arg.startsWith("--path=")) path = arg.slice("--path=".length)
      else if (arg === "--name") name = value()
      else if (arg.startsWith("--name=")) name = arg.slice("--name=".length)
      else if (arg === "--description") description = value()
      else if (arg.startsWith("--description=")) description = arg.slice("--description=".length)
      else if (arg === "--mode") {
        const raw = value()
        if (raw !== "all" && raw !== "primary" && raw !== "subagent") {
          fail("usage", "--mode 는 all, primary, subagent 중 하나여야 한다")
        }
        mode = raw
      } else if (arg.startsWith("--mode=")) {
        const raw = arg.slice("--mode=".length)
        if (raw !== "all" && raw !== "primary" && raw !== "subagent") {
          fail("usage", "--mode 는 all, primary, subagent 중 하나여야 한다")
        }
        mode = raw
      } else if (arg === "--permissions" || arg === "--tools") {
        const raw = value()
        permissions = raw ? raw.split(",").map((item) => item.trim()).filter(Boolean) : [...AGENT_PERMISSIONS]
      } else if (arg.startsWith("--permissions=") || arg.startsWith("--tools=")) {
        const raw = arg.slice(arg.indexOf("=") + 1)
        permissions = raw ? raw.split(",").map((item) => item.trim()).filter(Boolean) : [...AGENT_PERMISSIONS]
      } else {
        fail("usage", "알 수 없는 인자다. --help를 참고하라")
      }
    }
    if (!description) fail("usage", "--description <설명> 이 필요하다")
    try {
      const file = createAgentFile({ cwd: process.cwd(), path, name, description, mode, permissions })
      process.stdout.write(file + "\n")
    } catch (error) {
      if (error instanceof AgentError) fail(error.code, error.message)
      throw error
    }
    return
  }
  fail("usage", "agent list|create 만 지원한다")
}

function commandUpgrade(argv: string[]): Promise<void> | void {
  let checkOnly = false
  let json = false
  for (const arg of argv) {
    if (arg === "--check") checkOnly = true
    else if (arg === "--json") {
      json = true
      checkOnly = true
    } else if (arg === "--help" || arg === "-h") {
      process.stdout.write(USAGE + "\n")
      return
    } else fail("usage", "알 수 없는 인자다. --help를 참고하라")
  }
  return checkUpdate({ force: true, version: VERSION })
    .then(async (status) => {
      if (json) {
        process.stdout.write(
          JSON.stringify({
            current: VERSION,
            latest: status.manifest.latest,
            minimum: status.manifest.minimum,
            kind: status.kind,
          }) + "\n",
        )
        return
      }
      if (status.kind === "current") {
        process.stdout.write("현재 최신 버전입니다.\n")
        return
      }
      const label = status.kind === "required" ? "필수" : "선택"
      process.stdout.write(`croakcode ${status.manifest.latest} 업데이트(${label})를 받는다.\n`)
      if (checkOnly) return
      const result = await installUpdate(status.manifest)
      process.stdout.write(
        result.restartRequired ? "업데이트를 받았다. croakcode를 다시 실행하라.\n" : `업데이트를 마쳤다: ${result.installed}\n`,
      )
    })
    .catch((error) => fail("update", error instanceof Error ? error.message : String(error)))
}

function commandUninstall(argv: string[]): Promise<void> | void {
  let keepConfig = false
  let keepData = false
  let dryRun = false
  let force = false
  let binary: string | undefined
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string
    if (arg === "--keep-config" || arg === "-c") keepConfig = true
    else if (arg === "--keep-data" || arg === "-d") keepData = true
    else if (arg === "--dry-run") dryRun = true
    else if (arg === "--force" || arg === "-f") force = true
    else if (arg === "--binary") {
      const value = argv[++i]
      if (!value) fail("usage", "--binary 뒤에 경로가 필요하다")
      binary = value
    } else if (arg.startsWith("--binary=")) {
      const value = arg.slice("--binary=".length)
      if (!value) fail("usage", "--binary 뒤에 경로가 필요하다")
      binary = value
    } else if (arg === "--help" || arg === "-h") {
      process.stdout.write(USAGE + "\n")
      return
    } else {
      fail("usage", "알 수 없는 인자다. --help를 참고하라")
    }
  }
  const targets = planUninstall({ keepConfig, keepData, binary })
  const home = homedir()
  const shown = (path: string) => (path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path)
  process.stdout.write("제거 대상:\n")
  for (const target of targets) {
    if (!target.exists) continue
    const mark = target.keep ? "○" : "✓"
    const keep = target.keep ? " (유지)" : ""
    process.stdout.write(`  ${mark} ${target.label}: ${shown(target.path)} (${formatSize(target.size)})${keep}\n`)
  }
  if (!targets.some((target) => target.exists && !target.keep)) {
    process.stdout.write("제거할 파일이 없다.\n")
    return
  }
  if (dryRun) {
    process.stdout.write("(dry-run) 변경하지 않았다.\n")
    return
  }
  const ask = async () => {
    if (force) return true
    if (!process.stdin.isTTY) fail("usage", "비대화형 실행에서는 --force 가 필요하다")
    const rl = createInterface({ input: process.stdin, output: process.stdout })
    try {
      const answer = await new Promise<string>((resolve) => rl.question("정말 제거할까? [y/N] ", resolve))
      return /^(y|yes|예|네)$/i.test(answer.trim())
    } finally {
      rl.close()
    }
  }
  return ask().then((ok) => {
    if (!ok) {
      process.stdout.write("취소했다.\n")
      return
    }
    const removed = removeUninstallTargets(targets)
    process.stdout.write(`제거했다: ${removed.length}개 경로\n`)
  })
}

function commandStats(argv: string[]): void {
  let days: number | undefined
  let project: string | undefined
  let json = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--json") {
      json = true
    } else if (arg === "--days") {
      const raw = argv[i + 1]
      if (raw === undefined) fail("usage", "--days 뒤에 숫자가 필요하다")
      const value = Number(raw)
      if (!Number.isSafeInteger(value) || value < 0) fail("usage", "--days 는 0 이상의 정수여야 한다")
      days = value
      i++
    } else if (arg.startsWith("--days=")) {
      const value = Number(arg.slice("--days=".length))
      if (!Number.isSafeInteger(value) || value < 0) fail("usage", "--days 는 0 이상의 정수여야 한다")
      days = value
    } else if (arg === "--project") {
      const raw = argv[i + 1]
      if (!raw) fail("usage", "--project 뒤에 경로가 필요하다")
      project = resolve(raw)
      i++
    } else if (arg.startsWith("--project=")) {
      const raw = arg.slice("--project=".length)
      if (!raw) fail("usage", "--project 뒤에 경로가 필요하다")
      project = resolve(raw)
    } else {
      fail("usage", "알 수 없는 인자다. --help를 참고하라")
    }
  }
  const stats = statsHistory(days, project)
  if (json) {
    process.stdout.write(JSON.stringify(stats, null, 2) + "\n")
    return
  }
  process.stdout.write(`세션 ${stats.sessions}  메시지 ${stats.messages}  실행 ${stats.runs}\n`)
  if (stats.earliest !== null && stats.latest !== null) {
    process.stdout.write(
      `기간 ${new Date(stats.earliest).toISOString()} ~ ${new Date(stats.latest).toISOString()}\n`,
    )
  }
  const statuses = Object.entries(stats.sessionsByStatus).sort(([a], [b]) => a.localeCompare(b))
  if (statuses.length > 0) process.stdout.write(`상태 ${statuses.map(([key, value]) => `${key}=${value}`).join(" ")}\n`)
  const agents = Object.entries(stats.sessionsByAgent).sort(([a], [b]) => a.localeCompare(b))
  if (agents.length > 0) process.stdout.write(`역할 ${agents.map(([key, value]) => `${key}=${value}`).join(" ")}\n`)
  process.stdout.write(
    `토큰 입력 ${stats.tokens.input}  출력 ${stats.tokens.output}  합계 ${stats.tokens.total}` +
      `  (추론 ${stats.tokens.reasoning}, 캐시 읽기 ${stats.tokens.cacheRead}, 쓰기 ${stats.tokens.cacheWrite})\n`,
  )
  process.stdout.write(`비용 $${stats.cost.toFixed(6)}\n`)
  for (const project of stats.projects) {
    process.stdout.write(
      `프로젝트 ${project.cwd || "(알 수 없음)"}  세션 ${project.sessions}  메시지 ${project.messages}` +
        `  실행 ${project.runs}  토큰 ${project.tokens.total}  비용 $${project.cost.toFixed(6)}\n`,
    )
  }
  const tools = Object.entries(stats.tools).sort(([a], [b]) => a.localeCompare(b))
  if (tools.length > 0) process.stdout.write(`도구 ${tools.map(([key, value]) => `${key}=${value}`).join(" ")}\n`)
  const models = Object.entries(stats.models).sort(([a], [b]) => a.localeCompare(b))
  for (const [model, value] of models) {
    process.stdout.write(`모델 ${model}  응답 ${value.messages}  토큰 ${value.tokens}  비용 $${value.cost.toFixed(6)}\n`)
  }
}

async function commandModels(argv: string[]): Promise<void> {
  let format: "table" | "json" = "table"
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string
    if (arg === "--format") {
      const value = argv[i + 1]
      if (value !== "table" && value !== "json") fail("usage", "--format 은 table 또는 json 이어야 한다")
      format = value
      i++
    } else if (arg.startsWith("--format=")) {
      const value = arg.slice("--format=".length)
      if (value !== "table" && value !== "json") fail("usage", "--format 은 table 또는 json 이어야 한다")
      format = value
    } else {
      fail("usage", "알 수 없는 인자다. --help를 참고하라")
    }
  }
  let gate: Gate
  try {
    gate = openGate()
  } catch (error) {
    fail("models_unavailable", (error as Error).message)
  }
  let result: Awaited<ReturnType<typeof listModels>>
  try {
    result = await listModels(gate)
  } catch (error) {
    fail("models_unavailable", (error as Error).message)
  }
  if (format === "json") {
    process.stdout.write(JSON.stringify(result, null, 2) + "\n")
    return
  }
  process.stdout.write("ALIAS\tDISPLAY\tLEVELS\tDEFAULT\tCONTEXT\tOUTPUT\n")
  for (const model of result.models) {
    const levels = model.levels.length > 0 ? model.levels.join("|") : "-"
    process.stdout.write(
      `${model.id}\t${model.display}\t${levels}\t${model.defaultLevel ?? "-"}\t${model.limits?.context ?? "-"}\t${model.limits?.output ?? "-"}\n`,
    )
  }
  if (result.source === "cache") process.stdout.write("(게이트에 닿지 않아 마지막 캐시를 썼다)\n")
}

type ProviderRow = {
  id: string
  name: string
  type: "gate" | "plugin"
  baseURL: string | null
  loggedIn: boolean
  account: string | null
  accessExpiresAt: string | null
  sessionExpiresAt: string | null
}

function providerAccount(user: Record<string, unknown> | undefined): string | null {
  if (!user) return null
  for (const key of ["username", "login", "name", "email"]) {
    const value = user[key]
    if (typeof value === "string" && value.length > 0) return value
  }
  return null
}

function pluginAccount(info: ProviderAuth | undefined): string | null {
  if (!info) return null
  if (info.type === "oauth") return info.accountId ?? null
  if (info.type === "api") {
    for (const key of ["account", "username", "login", "email"]) {
      const value = info.metadata?.[key]
      if (value) return value
    }
  }
  return null
}

function pluginExpiry(info: ProviderAuth | undefined): string | null {
  if (!info || info.type !== "oauth" || !Number.isFinite(info.expires)) return null
  try {
    return new Date(info.expires).toISOString()
  } catch {
    return null
  }
}

function providerRows(plugins: Pick<LoadedPlugins, "hooks">): ProviderRow[] {
  const session = loadAuthSession()
  const base = authUrl() ?? session?.auth_url ?? null
  const gateAuth = providerAuthGet("litellm-head")
  const rows: ProviderRow[] = [
    {
      id: "litellm-head",
      name: "Croak Gate",
      type: "gate",
      baseURL: base,
      // /auth/:id로 저장한 키도 로그인 상태로 보여야 /provider 응답과 맞는다.
      loggedIn: Boolean(session) || Boolean(gateAuth),
      account: providerAccount(session?.user) ?? pluginAccount(gateAuth),
      accessExpiresAt: session?.access_expires_at ?? pluginExpiry(gateAuth),
      sessionExpiresAt: session?.session_expires_at ?? null,
    },
  ]
  const seen = new Set(rows.map((row) => row.id))
  for (const id of [...pluginAuthProviders(plugins), ...pluginProviderIDs(plugins)]) {
    if (seen.has(id)) continue
    seen.add(id)
    const info = providerAuthGet(id)
    const expires = pluginExpiry(info)
    rows.push({
      id,
      name: id,
      type: "plugin",
      baseURL: null,
      loggedIn: hasProviderAuth(id),
      account: pluginAccount(info),
      accessExpiresAt: expires,
      sessionExpiresAt: expires,
    })
  }
  return rows
}

function providerEnv(): Array<{ name: string; value: string | null }> {
  return ["CROAK_AUTH_URL", "CROAK_CA_FILE", "CROAK_CONFIG_DIR", "LITELLM_BASE_URL"].map((name) => {
    const value = process.env[name]?.trim()
    return { name, value: value ? value : null }
  })
}

async function commandProvidersList(argv: string[]): Promise<void> {
  let format: "table" | "json" = "table"
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string
    if (arg === "--format") {
      const value = argv[i + 1]
      if (value !== "table" && value !== "json") fail("usage", "--format 은 table 또는 json 이어야 한다")
      format = value
      i++
    } else if (arg.startsWith("--format=")) {
      const value = arg.slice("--format=".length)
      if (value !== "table" && value !== "json") fail("usage", "--format 은 table 또는 json 이어야 한다")
      format = value
    } else {
      fail("usage", "알 수 없는 인자다. --help를 참고하라")
    }
  }
  let plugins: LoadedPlugins = emptyPlugins()
  try {
    plugins = await loadPlugins({ cwd: process.cwd() })
  } catch {
    // 플러그인 로드 실패는 게이트 자격 증명 표시를 막지 않는다.
  }
  const rows = providerRows(plugins)
  const environment = providerEnv()
  if (format === "json") {
    process.stdout.write(
      JSON.stringify(
        {
          authFile: sessionFile(),
          providers: rows,
          environment: environment.map((item) => ({ name: item.name, set: item.value !== null })),
        },
        null,
        2,
      ) + "\n",
    )
    return
  }
  process.stdout.write(`자격 증명 ${sessionFile()}\n`)
  process.stdout.write("PROVIDER\tTYPE\tACCOUNT\tEXPIRES\n")
  for (const row of rows) {
    const expiry = row.sessionExpiresAt ?? row.accessExpiresAt ?? "-"
    process.stdout.write(`${row.id}\t${row.type}\t${row.loggedIn ? (row.account ?? "로그인됨") : "-"}\t${expiry}\n`)
  }
  const active = environment.filter((item) => item.value !== null)
  if (active.length > 0) {
    process.stdout.write("환경\n")
    for (const item of active) process.stdout.write(`${item.name}\t${item.value}\n`)
  }
}

function readStdinLine(): Promise<string | null> {
  const rl = createInterface({ input: process.stdin, terminal: false })
  return new Promise((resolve) => {
    let settled = false
    rl.once("line", (line) => {
      settled = true
      rl.close()
      resolve(line)
    })
    rl.once("close", () => {
      if (!settled) resolve(null)
    })
  })
}

function normalizeAuthBase(raw: string): string {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    fail("usage", "로그인 서버 주소가 올바르지 않다")
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") fail("usage", "로그인 서버는 http(s) 주소여야 한다")
  if (url.username || url.password) fail("usage", "로그인 서버 주소에 사용자 정보를 넣을 수 없다")
  return url.toString().replace(/\/+$/, "")
}

/** 여러 프롬프트가 파이프 입력을 순서대로 읽도록 줄을 큐에 쌓는다. */
function stdinLineQueue(): { next(): Promise<string | null>; close(): void } {
  const lines: string[] = []
  const waiters: Array<(line: string | null) => void> = []
  let closed = false
  const rl = createInterface({ input: process.stdin, terminal: false })
  rl.on("line", (line) => {
    const waiter = waiters.shift()
    if (waiter) waiter(line)
    else lines.push(line)
  })
  rl.on("close", () => {
    closed = true
    for (const waiter of waiters.splice(0)) waiter(null)
  })
  return {
    next() {
      const line = lines.shift()
      if (line !== undefined) return Promise.resolve(line)
      if (closed) return Promise.resolve(null)
      return new Promise((resolve) => waiters.push(resolve))
    },
    close() {
      rl.close()
    },
  }
}

function authPromptApplies(prompt: PluginAuthPrompt, inputs: Record<string, string>): boolean {
  if (prompt.when) {
    const equal = inputs[prompt.when.key] === prompt.when.value
    if (prompt.when.op === "eq" ? !equal : equal) return false
  }
  if (prompt.condition && !prompt.condition(inputs)) return false
  return true
}

async function collectPluginAuthInputs(
  method: PluginAuthMethod,
  reader: ReturnType<typeof stdinLineQueue>,
): Promise<Record<string, string>> {
  const inputs: Record<string, string> = {}
  for (const prompt of method.prompts ?? []) {
    if (!authPromptApplies(prompt, inputs)) continue
    if (process.stdin.isTTY) {
      process.stdout.write(`${prompt.message}${prompt.type === "text" && prompt.placeholder ? ` (${prompt.placeholder})` : ""}: `)
    }
    if (prompt.type === "select" && process.stdin.isTTY) {
      for (const [index, option] of prompt.options.entries()) {
        process.stdout.write(`${index + 1}) ${option.label}${option.hint ? ` — ${option.hint}` : ""}\n`)
      }
    }
    const raw = (await reader.next())?.trim() ?? ""
    if (!raw) fail("provider_auth_input", `인증 입력이 필요하다: ${prompt.message}`)
    if (prompt.type === "text") {
      if (prompt.validate) {
        const error = prompt.validate(raw)
        if (error) fail("provider_auth_input", error)
      }
      inputs[prompt.key] = raw
      continue
    }
    const numbered = Number(raw)
    const choice =
      prompt.options.find((option) => option.value === raw) ??
      prompt.options.find((option) => option.label.toLowerCase() === raw.toLowerCase()) ??
      (Number.isInteger(numbered) && numbered > 0 ? prompt.options[numbered - 1] : undefined)
    if (!choice) fail("provider_auth_input", `선택지가 올바르지 않다: ${raw}`)
    inputs[prompt.key] = choice.value
  }
  return inputs
}

function providerAuthFromHook(result: PluginAuthSuccess): ProviderAuth {
  if ("key" in result) {
    return { type: "api", key: result.key, ...(result.metadata ? { metadata: result.metadata } : {}) }
  }
  return {
    type: "oauth",
    refresh: result.refresh,
    access: result.access,
    expires: result.expires,
    ...(result.accountId ? { accountId: result.accountId } : {}),
    ...(result.enterpriseUrl ? { enterpriseUrl: result.enterpriseUrl } : {}),
  }
}

function savePluginAuthResult(provider: string, result: PluginAuthSuccess): string {
  const target = result.provider ?? provider
  providerAuthSet(target, parseProviderAuth(providerAuthFromHook(result)))
  return target
}

async function commandPluginProviderLogin(
  hook: NonNullable<ReturnType<typeof pluginAuthHook>>,
  provider: string,
  options: {
    method: number | null
    key: string | null
    code: string | null
    noBrowser: boolean
    json: boolean
  },
): Promise<void> {
  const index = options.method ?? 0
  const method = hook.methods[index]
  if (!method) fail("provider_auth_method", `인증 방법을 찾을 수 없다: ${index}`)
  const reader = stdinLineQueue()
  try {
    const inputs = await collectPluginAuthInputs(method, reader)
    if (method.type === "oauth") {
      let authorization: PluginAuthOAuthResult
      try {
        authorization = await method.authorize(inputs)
      } catch (error) {
        fail("provider_auth_failed", (error as Error).message)
      }
      process.stdout.write(`로그인 주소: ${authorization.url}\n`)
      if (authorization.instructions) process.stdout.write(`${authorization.instructions}\n`)
      if (!options.noBrowser) openBrowser(authorization.url)
      let code = options.code
      if (authorization.method === "code" && !code) {
        if (process.stdin.isTTY) process.stdout.write("확인 코드: ")
        code = (await reader.next())?.trim() ?? ""
        if (!code) fail("provider_auth_code", "OAuth 확인 코드가 필요하다")
      }
      let result: PluginAuthSuccess | { type: "failed" }
      try {
        result =
          authorization.method === "code"
            ? await authorization.callback(code as string)
            : await authorization.callback()
      } catch (error) {
        fail("provider_auth_failed", (error as Error).message)
      }
      if (!result || result.type !== "success") fail("provider_auth_failed", "OAuth 인증에 실패했다")
      const saved = savePluginAuthResult(provider, result)
      if (options.json) {
        const stored = providerAuthGet(saved)
        const account = stored?.type === "oauth" ? stored.accountId ?? null : null
        process.stdout.write(
          JSON.stringify({ loggedIn: true, provider: saved, type: "oauth", account }, null, 2) + "\n",
        )
        return
      }
      process.stdout.write(`${saved} OAuth 로그인을 저장했다.\n`)
      return
    }

    let apiKey = options.key
    if (!apiKey) {
      if (process.stdin.isTTY) process.stdout.write("API 키: ")
      apiKey = (await reader.next())?.trim() ?? ""
      if (!apiKey) fail("provider_auth_key", "API 키가 필요하다")
    }
    let result: { type: "success"; key: string; provider?: string; metadata?: Record<string, string> } | { type: "failed" } | undefined
    if (method.authorize) {
      try {
        result = await method.authorize(inputs)
      } catch (error) {
        fail("provider_auth_failed", (error as Error).message)
      }
      if (result && result.type !== "success") fail("provider_auth_failed", "API 키 인증에 실패했다")
    }
    const metadata = {
      ...(Object.keys(inputs).length > 0 ? inputs : {}),
      ...(result && result.type === "success" ? result.metadata ?? {} : {}),
    }
    const success = result && result.type === "success" ? result : null
    const saved = success?.provider ?? provider
    providerAuthSet(saved, {
      type: "api",
      key: success?.key ?? apiKey,
      ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
    })
    if (options.json) {
      process.stdout.write(JSON.stringify({ loggedIn: true, provider: saved, type: "api" }, null, 2) + "\n")
      return
    }
    process.stdout.write(`${saved} API 키를 저장했다.\n`)
  } finally {
    reader.close()
  }
}

async function commandProvidersLogin(argv: string[]): Promise<void> {
  let base: string | null = null
  let code: string | null = null
  let provider: string | null = null
  let method: number | null = null
  let key: string | null = null
  let noBrowser = false
  let json = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string
    if (arg === "--url") {
      base = normalizeAuthBase(argv[i + 1] ?? "")
      i++
    } else if (arg.startsWith("--url=")) {
      base = normalizeAuthBase(arg.slice("--url=".length))
    } else if (arg === "--code") {
      code = (argv[i + 1] ?? "").trim()
      if (!code) fail("usage", "--code 뒤에 확인 코드가 필요하다")
      i++
    } else if (arg.startsWith("--code=")) {
      code = arg.slice("--code=".length).trim()
      if (!code) fail("usage", "--code 뒤에 확인 코드가 필요하다")
    } else if (arg === "--provider") {
      provider = (argv[i + 1] ?? "").trim()
      if (!provider) fail("usage", "--provider 뒤에 공급자 id가 필요하다")
      i++
    } else if (arg.startsWith("--provider=")) {
      provider = arg.slice("--provider=".length).trim()
      if (!provider) fail("usage", "--provider 뒤에 공급자 id가 필요하다")
    } else if (arg === "--method") {
      const value = Number(argv[i + 1])
      if (!Number.isSafeInteger(value) || value < 0) fail("usage", "--method 는 0 이상의 정수여야 한다")
      method = value
      i++
    } else if (arg.startsWith("--method=")) {
      const value = Number(arg.slice("--method=".length))
      if (!Number.isSafeInteger(value) || value < 0) fail("usage", "--method 는 0 이상의 정수여야 한다")
      method = value
    } else if (arg === "--key") {
      key = argv[i + 1] ?? ""
      if (!key) fail("usage", "--key 뒤에 API 키가 필요하다")
      i++
    } else if (arg.startsWith("--key=")) {
      key = arg.slice("--key=".length)
      if (!key) fail("usage", "--key 뒤에 API 키가 필요하다")
    } else if (arg === "--no-browser") {
      noBrowser = true
    } else if (arg === "--json") {
      json = true
    } else if (!arg.startsWith("-") && provider === null) {
      provider = arg.trim()
    } else {
      fail("usage", "알 수 없는 인자다. --help를 참고하라")
    }
  }
  if (provider) {
    let plugins: LoadedPlugins = emptyPlugins()
    try {
      plugins = await loadPlugins({ cwd: process.cwd() })
    } catch {
      // 플러그인 로드 실패는 게이트 로그인 경로를 막지 않는다.
    }
    const hook = pluginAuthHook(plugins, provider)
    if (hook) {
      return commandPluginProviderLogin(hook, provider, { method, key, code, noBrowser, json })
    }
    if (provider !== "litellm-head" && provider !== "croak" && provider !== "croak-gate") {
      fail("provider_not_found", `공급자를 찾을 수 없다: ${provider}`)
    }
  }
  if (base) process.env.CROAK_AUTH_URL = base
  let loginUrl: string
  let verifier: string
  try {
    const value = pkce()
    verifier = value.verifier
    loginUrl = `${authUrl() ?? fail("login_unconfigured", "로그인 서버 주소가 없다. --url 이나 CROAK_AUTH_URL 을 설정하라")}/auth/login?challenge=${encodeURIComponent(value.challenge)}`
  } catch (error) {
    if (error instanceof CliError) throw error
    fail("login_unconfigured", (error as Error).message)
  }
  if (!noBrowser) openBrowser(loginUrl)
  process.stdout.write(`로그인 주소: ${loginUrl}\n`)
  if (!code) {
    if (process.stdin.isTTY) process.stdout.write("확인 코드: ")
    code = (await readStdinLine())?.trim() ?? ""
    if (!code) fail("login_code_required", "확인 코드가 필요하다")
  }
  let session: Awaited<ReturnType<typeof exchangeAuthCode>>
  try {
    session = await exchangeAuthCode(code, verifier)
  } catch (error) {
    fail("login_failed", `로그인하지 못했다: ${(error as Error).message}`)
  }
  const account = providerAccount(session.user)
  if (json) {
    process.stdout.write(
      JSON.stringify(
        {
          loggedIn: true,
          account,
          user: session.user ?? null,
          accessExpiresAt: session.access_expires_at ?? null,
          sessionExpiresAt: session.session_expires_at ?? null,
        },
        null,
        2,
      ) + "\n",
    )
    return
  }
  process.stdout.write(`${account ?? "사용자"}님, 로그인했다.\n`)
}

async function commandProvidersLogout(argv: string[]): Promise<void> {
  let json = false
  let provider: string | null = null
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string
    if (arg === "--json") json = true
    else if (arg === "--provider") {
      provider = (argv[i + 1] ?? "").trim()
      if (!provider) fail("usage", "--provider 뒤에 공급자 id가 필요하다")
      i++
    } else if (arg.startsWith("--provider=")) {
      provider = arg.slice("--provider=".length).trim()
      if (!provider) fail("usage", "--provider 뒤에 공급자 id가 필요하다")
    } else if (!arg.startsWith("-") && provider === null) {
      provider = arg.trim()
    } else fail("usage", "알 수 없는 인자다. --help를 참고하라")
  }
  if (provider && provider !== "litellm-head" && provider !== "croak" && provider !== "croak-gate") {
    let plugins: LoadedPlugins = emptyPlugins()
    try {
      plugins = await loadPlugins({ cwd: process.cwd() })
    } catch {
      // 플러그인 로드 실패는 자격 증명 삭제를 막지 않는다.
    }
    const known =
      pluginAuthHook(plugins, provider) !== null ||
      pluginProviderIDs(plugins).includes(provider) ||
      hasProviderAuth(provider)
    if (!known) fail("provider_not_found", `공급자를 찾을 수 없다: ${provider}`)
    if (!hasProviderAuth(provider)) {
      if (json) {
        process.stdout.write(JSON.stringify({ loggedOut: false, provider }, null, 2) + "\n")
        return
      }
      process.stdout.write(`${provider} 로그인 상태가 아니다.\n`)
      return
    }
    providerAuthRemove(provider)
    if (json) {
      process.stdout.write(JSON.stringify({ loggedOut: true, provider }, null, 2) + "\n")
      return
    }
    process.stdout.write(`${provider} 자격 증명을 지웠다.\n`)
    return
  }
  const had = await logoutAuthSession()
  if (json) {
    process.stdout.write(JSON.stringify({ loggedOut: had }, null, 2) + "\n")
    return
  }
  process.stdout.write(had ? "로그아웃했다.\n" : "로그인 상태가 아니다.\n")
}

async function commandProviders(argv: string[]): Promise<void> {
  const [sub, ...rest] = argv
  if (sub === "list" || sub === "ls") return commandProvidersList(rest)
  if (sub === "login") return commandProvidersLogin(rest)
  if (sub === "logout") return commandProvidersLogout(rest)
  fail("usage", "providers 는 list, login, logout 중 하나가 필요하다")
}

type ExternalResult = { code: number; stdout: string; stderr: string }

function runExternal(argv: string[], cwd: string): ExternalResult {
  let proc: ReturnType<typeof Bun.spawnSync>
  try {
    proc = Bun.spawnSync(argv, { cwd, stdout: "pipe", stderr: "pipe", env: globalThis.process.env })
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === "ENOENT") fail("command_missing", `명령을 찾을 수 없다: ${argv[0]}`)
    fail("command_failed", `${argv[0]} 실행에 실패했다: ${(error as Error).message}`)
  }
  return {
    code: proc.exitCode ?? 1,
    stdout: new TextDecoder().decode(proc.stdout).trim(),
    stderr: new TextDecoder().decode(proc.stderr).trim(),
  }
}

function gitRoot(cwd: string): string {
  const result = runExternal(["git", "rev-parse", "--show-toplevel"], cwd)
  if (result.code !== 0) fail("not_git_repo", "git 저장소 안에서 실행해야 한다")
  const root = result.stdout.split("\n")[0]?.trim()
  if (!root) fail("not_git_repo", "git 저장소 루트를 찾을 수 없다")
  return root
}

function gitBranch(cwd: string): string {
  const result = runExternal(["git", "rev-parse", "--abbrev-ref", "HEAD"], cwd)
  if (result.code !== 0) fail("not_git_repo", "PR 을 만들려면 git 저장소 안에서 실행해야 한다")
  const branch = result.stdout.trim()
  if (!branch || branch === "HEAD") fail("github_branch_required", "PR 을 만들 현재 브랜치를 찾을 수 없다. --head 로 지정하라")
  return branch
}

function parsePrNumber(raw: string): number {
  const match = /(?:^#?|\/pull\/)(\d+)\/?$/.exec(raw)
  if (!match) fail("usage", "PR 번호가 필요하다")
  const value = Number(match[1])
  if (!Number.isSafeInteger(value) || value <= 0) fail("usage", "PR 번호는 1 이상의 정수여야 한다")
  return value
}

async function commandPr(argv: string[]): Promise<void> {
  let pr: number | null = null
  let branch: string | null = null
  let noSession = false
  let agent: string | undefined
  let model: string | undefined
  let forceTui = false
  let forceNoTui = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string
    if (arg === "--branch") {
      branch = argv[i + 1] ?? ""
      if (!branch.trim()) fail("usage", "--branch 뒤에 이름이 필요하다")
      i++
    } else if (arg.startsWith("--branch=")) {
      branch = arg.slice("--branch=".length)
      if (!branch.trim()) fail("usage", "--branch 뒤에 이름이 필요하다")
    } else if (arg === "--no-session") {
      noSession = true
    } else if (arg === "--agent") {
      agent = argv[i + 1] ?? ""
      if (!agent) fail("usage", "--agent 뒤에 역할이 필요하다")
      i++
    } else if (arg === "--model" || arg === "-m") {
      model = argv[i + 1] ?? ""
      if (!model) fail("usage", "--model 뒤에 모델 별칭이 필요하다")
      i++
    } else if (arg === "--tui") {
      forceTui = true
    } else if (arg === "--no-tui") {
      forceNoTui = true
    } else if (arg.startsWith("-")) {
      fail("usage", "알 수 없는 인자다. --help를 참고하라")
    } else if (pr === null) {
      pr = parsePrNumber(arg)
    } else {
      fail("usage", "PR 번호는 하나만 지정할 수 있다")
    }
  }
  if (pr === null) fail("usage", "PR 번호가 필요하다")
  const root = gitRoot(process.cwd())
  const localBranch = branch ?? `pr/${pr}`
  process.stdout.write(`PR #${pr} 체크아웃: ${localBranch}\n`)
  const checkout = runExternal(["gh", "pr", "checkout", String(pr), "--branch", localBranch, "--force"], root)
  if (checkout.code !== 0) {
    fail(
      "pr_checkout_failed",
      `PR #${pr}를 체크아웃하지 못했다. gh CLI 설치·로그인을 확인하라${checkout.stderr ? `: ${checkout.stderr}` : ""}`,
    )
  }

  const view = runExternal(
    [
      "gh",
      "pr",
      "view",
      String(pr),
      "--json",
      "number,title,url,isCrossRepository,headRepository,headRepositoryOwner,headRefName,body",
    ],
    root,
  )
  let title: string | null = null
  let url: string | null = null
  let body = ""
  if (view.code === 0 && view.stdout) {
    let info: Record<string, any>
    try {
      info = JSON.parse(view.stdout) as Record<string, any>
    } catch {
      fail("pr_invalid_response", "gh pr view 응답이 올바른 JSON이 아니다")
    }
    title = typeof info.title === "string" ? info.title : null
    url = typeof info.url === "string" ? info.url : null
    body = typeof info.body === "string" ? info.body : ""
    const owner = info.headRepositoryOwner?.login
    const repo = info.headRepository?.name
    const headRef = info.headRefName
    if (
      info.isCrossRepository === true &&
      typeof owner === "string" &&
      typeof repo === "string" &&
      typeof headRef === "string" &&
      /^[A-Za-z0-9_.-]+$/.test(owner)
    ) {
      const remotes = runExternal(["git", "remote"], root)
      if (remotes.code === 0 && !remotes.stdout.split("\n").includes(owner)) {
        const added = runExternal(["git", "remote", "add", owner, `https://github.com/${owner}/${repo}.git`], root)
        if (added.code !== 0) fail("pr_remote_failed", `포크 원격을 추가하지 못했다: ${added.stderr}`)
        process.stdout.write(`포크 원격 추가: ${owner}\n`)
      }
      const upstream = runExternal(["git", "branch", `--set-upstream-to=${owner}/${headRef}`, localBranch], root)
      if (upstream.code !== 0) {
        fail("pr_remote_failed", `포크 브랜치를 추적하도록 설정하지 못했다: ${upstream.stderr}`)
      }
    }
  } else if (view.stderr) {
    process.stderr.write(`경고: PR 정보를 읽지 못했다: ${view.stderr}\n`)
  }

  if (title) process.stdout.write(`${title}\n`)
  if (url) process.stdout.write(`${url}\n`)
  process.stdout.write(`브랜치 ${localBranch} 준비 완료\n`)
  if (noSession) return

  const share = /(https?:\/\/[^\s)]+\/share\/[A-Za-z0-9_-]+)/.exec(body)?.[1]
  if (share) {
    try {
      const raw = await readImportUrl(share)
      const loaded = importHistory(raw, root)
      process.stdout.write(`공유 세션 가져옴: ${loaded.id}\n`)
      process.chdir(root)
      const launch: string[] = ["--session", loaded.id]
      if (agent) launch.push("--agent", agent)
      if (model) launch.push("--model", model)
      launch.push(forceTui ? "--tui" : "--no-tui")
      await commandResume(launch)
      return
    } catch (error) {
      process.stderr.write(`경고: 공유 세션을 가져오지 못했다: ${(error as Error).message}\n`)
    }
  }

  process.chdir(root)
  const launch: string[] = []
  if (agent) launch.push("--agent", agent)
  if (model) launch.push("--model", model)
  if (forceTui) launch.push("--tui")
  if (forceNoTui) launch.push("--no-tui")
  await commandSession(launch)
}

function commandGithubInstall(argv: string[]): void {
  let path: string | null = null
  let command: string | null = null
  let force = false
  let stdout = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string
    if (arg === "--path") {
      path = argv[i + 1] ?? ""
      if (!path.trim()) fail("usage", "--path 뒤에 파일 경로가 필요하다")
      i++
    } else if (arg.startsWith("--path=")) {
      path = arg.slice("--path=".length)
      if (!path.trim()) fail("usage", "--path 뒤에 파일 경로가 필요하다")
    } else if (arg === "--command") {
      command = argv[i + 1] ?? ""
      if (!command.trim()) fail("usage", "--command 뒤에 실행 명령이 필요하다")
      i++
    } else if (arg.startsWith("--command=")) {
      command = arg.slice("--command=".length)
      if (!command.trim()) fail("usage", "--command 뒤에 실행 명령이 필요하다")
    } else if (arg === "--force") {
      force = true
    } else if (arg === "--stdout") {
      stdout = true
    } else {
      fail("usage", "알 수 없는 인자다. --help를 참고하라")
    }
  }
  const yaml = githubWorkflow(command?.trim() || undefined)
  if (stdout) {
    process.stdout.write(yaml)
    return
  }
  const root = gitRoot(process.cwd())
  const target = path ? resolve(root, path) : join(root, GITHUB_WORKFLOW_FILE)
  if (existsSync(target) && !force) fail("github_workflow_exists", `이미 있다: ${target} (--force 로 덮어쓴다)`)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, yaml)
  process.stdout.write(`워크플로를 썼다: ${target}\n`)
  process.stdout.write(`저장소 시크릿 CROAK_AUTH_URL, CROAKCODE_SESSION 을 설정하고 커밋·푸시하라.\n`)
}

async function commandGithubRun(argv: string[]): Promise<void> {
  let eventRaw: string | null = null
  let eventName: string | null = null
  let prompt: string | null = null
  let mentions: string | undefined
  let model: string | undefined
  let agent: string | undefined
  let dryRun = false
  let comment = false
  let createPr = false
  let useGithubToken = false
  let exchangeToken: string | undefined
  let head: string | undefined
  let base: string | undefined
  let title: string | undefined
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string
    if (arg === "--event") {
      eventRaw = argv[i + 1] ?? ""
      if (!eventRaw.trim()) fail("usage", "--event 뒤에 JSON 또는 파일 경로가 필요하다")
      i++
    } else if (arg.startsWith("--event=")) {
      eventRaw = arg.slice("--event=".length)
      if (!eventRaw.trim()) fail("usage", "--event 뒤에 JSON 또는 파일 경로가 필요하다")
    } else if (arg === "--event-name") {
      eventName = argv[i + 1] ?? ""
      if (!eventName.trim()) fail("usage", "--event-name 뒤에 이벤트 이름이 필요하다")
      i++
    } else if (arg.startsWith("--event-name=")) {
      eventName = arg.slice("--event-name=".length)
      if (!eventName.trim()) fail("usage", "--event-name 뒤에 이벤트 이름이 필요하다")
    } else if (arg === "--prompt") {
      prompt = argv[i + 1] ?? ""
      if (!prompt.trim()) fail("usage", "--prompt 뒤에 프롬프트가 필요하다")
      i++
    } else if (arg.startsWith("--prompt=")) {
      prompt = arg.slice("--prompt=".length)
      if (!prompt.trim()) fail("usage", "--prompt 뒤에 프롬프트가 필요하다")
    } else if (arg === "--mentions") {
      mentions = argv[i + 1] ?? ""
      i++
    } else if (arg.startsWith("--mentions=")) {
      mentions = arg.slice("--mentions=".length)
    } else if (arg === "--model") {
      model = argv[i + 1] ?? ""
      if (!model) fail("usage", "--model 뒤에 별칭이 필요하다")
      i++
    } else if (arg === "--agent") {
      agent = argv[i + 1] ?? ""
      if (!agent) fail("usage", "--agent 뒤에 역할이 필요하다")
      i++
    } else if (arg === "--comment") {
      comment = true
    } else if (arg === "--create-pr") {
      createPr = true
    } else if (arg === "--use-github-token") {
      useGithubToken = true
    } else if (arg === "--token") {
      exchangeToken = argv[i + 1] ?? ""
      if (!exchangeToken.trim()) fail("usage", "--token 뒤에 교환 토큰이 필요하다")
      i++
    } else if (arg.startsWith("--token=")) {
      exchangeToken = arg.slice("--token=".length)
      if (!exchangeToken.trim()) fail("usage", "--token 뒤에 교환 토큰이 필요하다")
    } else if (arg === "--head") {
      head = argv[i + 1] ?? ""
      if (!head.trim()) fail("usage", "--head 뒤에 브랜치 이름이 필요하다")
      i++
    } else if (arg.startsWith("--head=")) {
      head = arg.slice("--head=".length)
      if (!head.trim()) fail("usage", "--head 뒤에 브랜치 이름이 필요하다")
    } else if (arg === "--base") {
      base = argv[i + 1] ?? ""
      if (!base.trim()) fail("usage", "--base 뒤에 브랜치 이름이 필요하다")
      i++
    } else if (arg.startsWith("--base=")) {
      base = arg.slice("--base=".length)
      if (!base.trim()) fail("usage", "--base 뒤에 브랜치 이름이 필요하다")
    } else if (arg === "--title") {
      title = argv[i + 1] ?? ""
      if (!title.trim()) fail("usage", "--title 뒤에 PR 제목이 필요하다")
      i++
    } else if (arg.startsWith("--title=")) {
      title = arg.slice("--title=".length)
      if (!title.trim()) fail("usage", "--title 뒤에 PR 제목이 필요하다")
    } else if (arg === "--dry-run") {
      dryRun = true
    } else {
      fail("usage", "알 수 없는 인자다. --help를 참고하라")
    }
  }
  const source = eventRaw ?? process.env.GITHUB_EVENT_PATH ?? null
  if (!source) fail("github_event_required", "--event 나 GITHUB_EVENT_PATH 가 필요하다")
  let text: string
  if (source.trim().startsWith("{")) {
    text = source
  } else {
    let size = 0
    try {
      size = statSync(source).size
    } catch {
      fail("github_event_invalid", "이벤트 파일을 읽을 수 없다")
    }
    if (size > MAX_IMPORT_BYTES) fail("github_event_invalid", "이벤트 파일이 너무 크다")
    text = readFileSync(source, "utf8")
  }
  let payload: Record<string, any>
  try {
    payload = JSON.parse(text) as Record<string, any>
  } catch {
    fail("github_event_invalid", "이벤트 JSON이 올바르지 않다")
  }
  const name = eventName ?? process.env.GITHUB_EVENT_NAME
  if (!name) fail("github_event_required", "--event-name 이나 GITHUB_EVENT_NAME 이 필요하다")
  let userPrompt: string
  try {
    userPrompt = githubPrompt({ eventName: name, payload, mentions, prompt: prompt ?? undefined })
  } catch (error) {
    if (error instanceof GithubError) fail(error.code, error.message)
    throw error
  }
  if (dryRun) {
    process.stdout.write(userPrompt + "\n")
    return
  }
  let context: GithubEventContext | null = null
  if (comment || createPr) {
    try {
      context = githubEventContext(name, payload)
    } catch (error) {
      if (error instanceof GithubError) fail(error.code, error.message)
      throw error
    }
    if (comment && !context.issueNumber) fail("github_issue_required", "이 이벤트에는 댓글을 달 이슈/PR 번호가 없다")
  }
  const input = new PassThrough()
  const session = await startSession({
    name: `github-${process.pid}`,
    cwd: process.cwd(),
    agent,
    model,
    input,
    output: process.stdout,
  })
  let response = ""
  try {
    await session.handleLine(userPrompt)
    response = session.lastAssistantText()?.trim() ?? ""
  } finally {
    await session.interrupt()
  }
  if (!context) return
  let token: string
  try {
    token = (
      await resolveGithubToken({
        useGithubToken,
        token: exchangeToken,
        owner: context.owner,
        repo: context.repo,
      })
    ).token
  } catch (error) {
    if (error instanceof GithubError) fail(error.code, error.message)
    throw error
  }
  const rest = { token, owner: context.owner, repo: context.repo }
  const body = response || "(응답 본문이 없다)"
  try {
    if (comment && context.issueNumber) {
      const posted = await createGithubComment({ ...rest, issueNumber: context.issueNumber, body })
      process.stdout.write(`댓글을 게시했다: ${posted.html_url ?? posted.id}\n`)
    }
    if (createPr) {
      const headBranch = head?.trim() || gitBranch(process.cwd())
      const baseBranch = base?.trim() || context.baseRef || (await getGithubDefaultBranch(rest))
      if (headBranch === baseBranch) fail("github_branch_invalid", "PR head 와 base 브랜치가 같다")
      const prTitle = title?.trim() || response.split("\n").find((line) => line.trim())?.trim() || body
      const number = await createGithubPullRequest({
        ...rest,
        head: headBranch,
        base: baseBranch,
        title: prTitle.slice(0, 120),
        body,
      })
      process.stdout.write(`PR #${number} 를 게시했다\n`)
    }
  } catch (error) {
    if (error instanceof GithubError) fail(error.code, error.message)
    throw error
  }
}

async function commandGithub(argv: string[]): Promise<void> {
  const [sub, ...rest] = argv
  if (sub === "install") return commandGithubInstall(rest)
  if (sub === "run") return commandGithubRun(rest)
  fail("usage", "github 는 install, run 중 하나가 필요하다")
}

function commandDb(argv: string[]): void {
  const sub = argv[0]
  if (!sub) fail("usage", "db path|migrate|<query> 중 하나가 필요하다")
  if (sub === "path") {
    if (argv.length > 1) fail("usage", "db path 에는 인자가 없다")
    process.stdout.write(databasePath() + "\n")
    return
  }
  if (sub === "migrate") {
    if (argv.length > 1) fail("usage", "db migrate 에는 인자가 없다")
    migrateDb()
    process.stdout.write("마이그레이션 완료\n")
    return
  }
  let format: "json" | "tsv" = "tsv"
  const rest: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string
    if (arg === "--format") {
      const value = argv[i + 1]
      if (value !== "json" && value !== "tsv") fail("usage", "--format 은 json 또는 tsv 이어야 한다")
      format = value
      i++
    } else if (arg.startsWith("--format=")) {
      const value = arg.slice("--format=".length)
      if (value !== "json" && value !== "tsv") fail("usage", "--format 은 json 또는 tsv 이어야 한다")
      format = value
    } else {
      rest.push(arg)
    }
  }
  if (rest.length !== 1) fail("usage", "SQL 쿼리는 하나만 지정할 수 있다")
  try {
    const output = queryDb(rest[0] as string, format)
    if (output.length > 0) process.stdout.write(output.endsWith("\n") ? output : output + "\n")
  } catch (error) {
    fail("db_query_failed", (error as Error).message)
  }
}

const COMPLETION_COMMANDS = "run session resume sessions models pr github providers auth export import agent stats db serve web acp attach debug completion send generate console tui-thread"

function commandCompletion(argv: string[]): void {
  const shell = argv[0] ?? "bash"
  if (argv.length > 1) fail("usage", "completion 은 셸 이름 하나만 받는다")
  if (shell === "bash") {
    process.stdout.write(`###-begin-croakcode-next-completions-###
_croakcode_next_completions() {
  local cur="\${COMP_WORDS[COMP_CWORD]}"
  local commands="${COMPLETION_COMMANDS}"
  COMPREPLY=( $(compgen -W "$commands" -- "$cur") )
}
complete -F _croakcode_next_completions croakcode-next
###-end-croakcode-next-completions-###
`)
    return
  }
  if (shell === "zsh") {
    process.stdout.write(`#compdef croakcode-next
_croakcode_next() {
  local -a commands
  commands=(${COMPLETION_COMMANDS})
  _describe 'command' commands
}
_croakcode_next "$@"
`)
    return
  }
  if (shell === "fish") {
    process.stdout.write(`${COMPLETION_COMMANDS.split(" ").map((name) => `complete -c croakcode-next -f -n '__fish_use_subcommand' -a '${name}'`).join("\n")}\n`)
    return
  }
  fail("usage", "지원하는 셸은 bash, zsh, fish 다")
}

type LaunchOptions = {
  name: string
  agent?: string
  model?: string
  cwd?: string
  history?: Message[]
  /** 파일 스냅샷을 묶을 영속 세션 id(재개 시 기존 id). */
  snapshotID?: string
  toolJournal?: HistoryStore
  onAppend?: (message: Message) => void
  onCheckpoint?: (messages: Message[]) => void
  onTurnOutcome?: (outcome: TurnOutcome) => void
  onReplace?: (messages: Message[]) => void
  onAgent?: (name: string) => void
  onTitle?: (title: string) => void
  title?: string
  /** 세션을 연 직후 보낼 첫 프롬프트. */
  prompt?: string
  /** `--dangerously-skip-permissions`: 도구 승인 질문을 자동 승인한다. */
  approveShell?: boolean
  /** 프로젝트 전환으로 현재 실행을 떠날 때 호출된다. 이전 저장소를 닫는 데 쓴다. */
  onSwitchAway?: () => void
  forceTui: boolean
  forceNoTui: boolean
  /** 빈 세션 시작 안내를 끈다. */
  launchpad?: boolean
}

type LaunchOutcome = { project: string } | { fork: LoadedHistory } | { open: LoadedHistory }

/** TUI 플러그인을 로드하고 로드 중 발생한 토스트·오류를 TUI 로그로 흘린다. */
async function startTuiPlugins(write: (line: string) => void, permissionMode?: () => string) {
  const early: TuiPluginToast[] = []
  const plugins = await loadTuiPlugins({ toast: (toast) => early.push(toast), permissionMode })
  for (const toast of early) {
    write(`(플러그인) ${toast.title ? `${toast.title}: ` : ""}${toast.message}`)
  }
  for (const error of plugins.errors) write(`(플러그인 오류) ${error.file}: ${error.message}`)
  for (const skip of plugins.skipped) {
    if (skip.reason === "untrusted") {
      write(`(플러그인 건너뜀) ${skip.file}: 프로젝트 TUI 플러그인은 CROAKCODE_TRUST_PROJECT_PLUGINS=1 일 때만 로드한다`)
    } else if (skip.reason === "jsx_unsupported" && process.env.CROAKCODE_TUI_PLUGIN_DEBUG) {
      // upstream opentui(.tsx/.jsx) 플러그인은 next TUI가 그릴 수 없어 조용히 건너뛴다.
      write(`(플러그인 건너뜀) ${skip.file}: JSX/Solid TUI 플러그인은 이 버전에서 지원하지 않는다`)
    }
  }
  return plugins
}

async function launchSessionOnce(options: LaunchOptions): Promise<LaunchOutcome | null> {
  let switched: string | null = null
  let forked: LoadedHistory | null = null
  let openedHistory: LoadedHistory | null = null
  const finish = (outcome: LaunchOutcome | null): LaunchOutcome | null => {
    // 세션을 이어서 열 수 있게 종료 직후 복사할 수 있는 명령을 남긴다.
    if (!outcome && options.snapshotID) {
      process.stdout.write(`\n세션을 다시 열려면: croakcode resume --session ${options.snapshotID}\n`)
    }
    return outcome
  }
  const useTui = options.forceTui || (!options.forceNoTui && Boolean(process.stdin.isTTY && process.stdout.isTTY))
  const common = {
    name: options.name,
    agent: options.agent,
    model: options.model,
    cwd: options.cwd,
    history: options.history,
    snapshotID: options.snapshotID,
    toolJournal: options.toolJournal,
    onAppend: options.onAppend,
    onCheckpoint: options.onCheckpoint,
    onTurnActivity: (turn: { turnOutcome?: TurnOutcome }) => {
      if (turn.turnOutcome) options.onTurnOutcome?.(turn.turnOutcome)
    },
    onReplace: options.onReplace,
    onAgent: options.onAgent,
    onTitle: options.onTitle,
    title: options.title,
    modelTitle: true,
    approveShell: options.approveShell,
    onSwitchProject: (cwd) => {
      switched = cwd
    },
    onFork: (fork) => {
      forked = fork
    },
    onOpenSession: (history) => {
      openedHistory = history
    },
    input: process.stdin,
    output: process.stdout,
    interactive: true,
  }
  if (!useTui) {
    const session = await startSession(common)
    const shutdown = () => {
      session.interrupt().finally(() => process.exit(0))
    }
    process.on("SIGINT", shutdown)
    process.on("SIGTERM", shutdown)
    try {
      if (options.prompt) await session.handleLine(options.prompt)
      // 입력이 끝나거나 /quit 이 처리될 때까지 기다린다.
      await session.stop()
    } finally {
      process.off("SIGINT", shutdown)
      process.off("SIGTERM", shutdown)
    }
    return finish(openedHistory ? { open: openedHistory } : forked ? { fork: forked } : switched ? { project: switched } : null)
  }

  const pluginNotices: string[] = []
  const tuiPlugins = await startTuiPlugins(
    (line) => pluginNotices.push(line),
    () => (options.approveShell ? "auto" : "ask"),
  )
  const tui = createTui(
    process.stdin,
    process.stdout,
    {
      name: options.name,
      inbound: "hold",
      activity: "idle",
      peers: 1,
      todos: { done: 0, total: 0 },
      model: options.model ?? DEFAULT_MODEL,
    },
    { config: loadTuiConfig(), plugins: tuiPlugins, launchpad: options.launchpad, autoApprove: options.approveShell },
  )
  // 상태줄의 피어 수는 주기적으로 레지스트리에서 다시 센다.
  tui.setStatusProvider(() => ({ peers: Math.max(1, listPeers().length) }))
  const session = await startSession({
    ...common,
    tui,
    approve: (request) => tui.approve(request),
    onPluginEvent: (event) => tuiPlugins.emitEvent(event),
  })
  tui.start(session)
  for (const line of pluginNotices) tui.writeLine(line)
  // 첫 프롬프트는 TUI가 입력 처리를 시작한 뒤 보낸다.
  if (options.prompt) void session.handleLine(options.prompt)
  const shutdown = () => {
    tui.close()
    session.interrupt().finally(() => process.exit(0))
  }
  process.on("SIGINT", shutdown)
  process.on("SIGTERM", shutdown)
  try {
    await session.stop()
  } finally {
    process.off("SIGINT", shutdown)
    process.off("SIGTERM", shutdown)
    tui.close()
  }
  return finish(openedHistory ? { open: openedHistory } : forked ? { fork: forked } : switched ? { project: switched } : null)
}

/**
 * 세션을 실행한다. TUI에서 프로젝트를 전환하거나 포크하면 현재 세션을 닫고,
 * 새 프로젝트의 작업 디렉터리에 새 이력 저장소를 만들어 이어서 띄운다.
 */
async function launchSession(options: LaunchOptions): Promise<void> {
  let current = options
  let owned: ReturnType<typeof createHistoryStore> | null = null
  try {
    while (true) {
      const outcome = await launchSessionOnce(current)
      if (!outcome) return
      owned?.setStatus("closed")
      owned?.close()
      // 첫 전환에서는 호출자가 넘긴 원래 저장소를 닫는다. 이후 전환은 위 owned가 맡는다.
      current.onSwitchAway?.()
      if ("fork" in outcome) {
        const fork = outcome.fork
        const store = createHistoryStore(fork.cwd, fork.id, fork.agent ?? undefined)
        owned = store
        current = {
          ...options,
          name: store.id,
          agent: fork.agent ?? options.agent,
          cwd: fork.cwd,
          history: fork.messages,
          snapshotID: fork.id,
          toolJournal: store,
          title: fork.title ?? undefined,
          onAppend: (message) => store.persist(message),
          onCheckpoint: (messages) => store.persistBatch(messages),
          onTurnOutcome: store.setTurnOutcome,
          onReplace: (messages) => store.replace(messages),
          onAgent: (next) => store.setAgent(next),
          onTitle: (title) => store.setTitle(title),
          onSwitchAway: undefined,
          prompt: undefined,
        }
        continue
      }
      if ("open" in outcome) {
        let history = outcome.open
        // 기존 croakcode 세션이면 next 저장소로 가져온 뒤 이어서 연다.
        if (history.source === "legacy") {
          const cwd = history.cwd && existsSync(history.cwd) ? history.cwd : current.cwd
          history = importLegacyHistory(history.id, cwd) ?? history
        }
        const cwd = history.cwd && existsSync(history.cwd) ? history.cwd : current.cwd
        let agent = current.agent
        try {
          agent = resolveAgent(history.agent ?? current.agent, cwd).name
        } catch {
          // 세션을 만든 역할이 없으면 기존 이름을 그대로 넘기고 세션 쪽에서 처리한다.
        }
        const store = createHistoryStore(cwd, history.id, agent)
        owned = store
        current = {
          ...options,
          name: store.id,
          agent,
          cwd,
          history: history.messages.filter((message) => message.role !== "system"),
          snapshotID: history.id,
          toolJournal: store,
          onAppend: (message) => store.persist(message),
          onCheckpoint: (messages) => store.persistBatch(messages),
          onTurnOutcome: store.setTurnOutcome,
          onReplace: (messages) => store.replace(messages),
          onAgent: (next) => store.setAgent(next),
          onTitle: (title) => store.setTitle(title),
          onSwitchAway: undefined,
          title: history.title ?? undefined,
          prompt: undefined,
        }
        continue
      }
      const switched = outcome.project
      let agent = current.agent
      try {
        agent = resolveAgent(current.agent, switched).name
      } catch {
        // 새 프로젝트에 같은 역할이 없으면 기존 이름을 그대로 넘기고 세션 쪽에서 처리한다.
      }
      const store = createHistoryStore(switched, undefined, agent)
      owned = store
      current = {
        ...options,
        name: store.id,
        agent,
        cwd: switched,
        history: undefined,
        snapshotID: store.id,
        toolJournal: store,
        onAppend: (message) => store.persist(message),
        onCheckpoint: (messages) => store.persistBatch(messages),
        onTurnOutcome: store.setTurnOutcome,
        onReplace: (messages) => store.replace(messages),
        onAgent: (next) => store.setAgent(next),
        onTitle: (title) => store.setTitle(title),
        onSwitchAway: undefined,
        title: undefined,
        prompt: undefined,
      }
    }
  } finally {
    if (owned) {
      owned.setStatus("closed")
      owned.close()
    }
  }
}

function legacyWriteDisabled(): boolean {
  const value = process.env.CROAKCODE_LEGACY_WRITE?.trim().toLowerCase()
  return value === "0" || value === "false" || value === "no" || value === "off"
}

async function commandResume(argv: string[]): Promise<void> {
  if (process.platform !== "linux") fail("platform_unsupported", "현재 Linux만 지원한다")
  let byLast = false
  let list = false
  let fork = false
  let at: number | null = null
  let maxCount = 20
  let sessionId: string | null = null
  let name: string | null = null
  let agent: string | null = null
  let model: string | null = null
  let forceTui = false
  let forceNoTui = false
  let launchpad = true
  let prompt: string | undefined
  let approveShell = false
  let all = false
  let projectPath: string | undefined
  let listFormat: "table" | "json" = "table"
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--last" || arg === "-l") {
      byLast = true
    } else if (arg === "--list") {
      list = true
    } else if (arg === "--all") {
      all = true
    } else if (arg === "--project") {
      projectPath = argv[i + 1] ?? ""
      if (!projectPath) fail("usage", "--project 뒤에 디렉터리가 필요하다")
      i++
    } else if (arg.startsWith("--project=")) {
      projectPath = arg.slice("--project=".length)
      if (!projectPath) fail("usage", "--project 뒤에 디렉터리가 필요하다")
    } else if (arg === "--format") {
      const value = argv[i + 1]
      if (value !== "table" && value !== "json") fail("usage", "--format 은 table 또는 json 이어야 한다")
      listFormat = value
      i++
    } else if (arg.startsWith("--format=")) {
      const value = arg.slice("--format=".length)
      if (value !== "table" && value !== "json") fail("usage", "--format 은 table 또는 json 이어야 한다")
      listFormat = value
    } else if (arg === "--fork") {
      fork = true
    } else if (arg === "--at") {
      at = parseSeq(argv[i + 1])
      i++
    } else if (arg.startsWith("--at=")) {
      at = parseSeq(arg.slice("--at=".length))
    } else if (arg === "--max-count" || arg === "-n") {
      maxCount = parseCount(argv[i + 1])
      i++
    } else if (arg.startsWith("--max-count=")) {
      maxCount = parseCount(arg.slice("--max-count=".length))
    } else if (arg === "--session" || arg === "-s") {
      sessionId = argv[i + 1] ?? ""
      if (!sessionId) fail("usage", "--session 뒤에 세션 id가 필요하다")
      i++
    } else if (arg === "--name") {
      name = argv[i + 1] ?? ""
      if (!name) fail("usage", "--name 뒤에 이름이 필요하다")
      i++
    } else if (arg === "--agent") {
      agent = argv[i + 1] ?? ""
      if (!agent) fail("usage", "--agent 뒤에 역할이 필요하다")
      i++
    } else if (arg === "--model" || arg === "-m") {
      model = argv[i + 1] ?? ""
      if (!model) fail("usage", "--model 뒤에 모델 별칭이 필요하다")
      i++
    } else if (arg === "--tui") {
      forceTui = true
    } else if (arg === "--no-tui") {
      forceNoTui = true
    } else if (arg === "--no-launchpad") {
      launchpad = false
    } else if (arg === "--prompt") {
      prompt = argv[i + 1] ?? ""
      if (!prompt.trim()) fail("usage", "--prompt 뒤에 프롬프트가 필요하다")
      i++
    } else if (arg === "--dangerously-skip-permissions") {
      approveShell = true
    } else {
      fail("usage", "알 수 없는 인자다. --help를 참고하라")
    }
  }

  if (at !== null && !fork) fail("usage", "--at 은 --fork 와 함께 써야 한다")
  if (all && projectPath) fail("usage", "--all 과 --project 는 함께 쓸 수 없다")
  if ((all || projectPath) && !list && !byLast) {
    fail("usage", "--all/--project 는 --list 또는 --last 와 함께 써야 한다")
  }
  if (listFormat !== "table" && !list) fail("usage", "--format 은 --list 와 함께 써야 한다")
  if (list && (byLast || sessionId)) fail("usage", "--list 는 --last/--session 과 함께 쓸 수 없다")

  const scope = historyScope(projectPath, all)
  if (list) {
    if (fork) fail("usage", "--fork 와 --list 는 함께 쓸 수 없다")
    const rows = scopedHistory(maxCount, scope)
    if (listFormat === "json") {
      process.stdout.write(
        JSON.stringify(
          rows.map((row) => ({
            id: row.id,
            title: row.title,
            status: row.status,
            updated: row.updatedAt,
            created: row.createdAt,
            messages: row.messages,
            kind: row.kind,
            parentId: row.parentId,
            agent: row.agent,
            directory: row.cwd,
            source: row.source,
          })),
          null,
          2,
        ) + "\n",
      )
      return
    }
    if (rows.length === 0) {
      process.stdout.write("저장된 세션이 없다.\n")
      return
    }
    for (const row of rows) {
      const when = new Date(row.updatedAt || row.createdAt).toISOString()
      process.stdout.write(
        `${row.id}\t${row.status}\t${when}\t${row.messages}개\t${row.title ?? "-"}\t${row.cwd || "-"}\n`,
      )
    }
    return
  }

  if (byLast && sessionId) fail("usage", "--last 와 --session 은 함께 쓸 수 없다")
  const latest = byLast || !sessionId ? scopedHistory(1, scope)[0] : null
  const loaded = sessionId ? loadHistory(sessionId) : latest ? loadHistory(latest.id) : null
  if (!loaded) fail("usage", sessionId ? `세션을 찾을 수 없다: ${sessionId}` : "저장된 세션이 없다")

  const cwd = loaded.cwd && existsSync(loaded.cwd) ? loaded.cwd : process.cwd()
  let chosenAgent: string
  try {
    chosenAgent = resolveAgent(agent ?? loaded.agent ?? undefined, cwd).name
  } catch (error) {
    fail("agent_unknown", (error as Error).message)
  }
  if (at !== null && at > loaded.messages.length) {
    fail("usage", `--at 범위를 벗어났다: ${loaded.messages.length}개 메시지 중에서 골라야 한다`)
  }
  const target = fork
    ? forkHistory(loaded.id, cwd, chosenAgent, at ?? undefined)
    : loaded.source === "legacy"
      ? (importLegacyHistory(loaded.id, cwd) ?? loaded)
      : loaded
  // run 이력의 인공 시스템 프롬프트는 대화형 세션에 물려주지 않는다.
  const history = target.messages.filter((message) => message.role !== "system")
  const disabled = legacyWriteDisabled()
  const existingLegacy = disabled ? null : legacySessionFile(target.id)
  const legacyFile = existingLegacy ?? (disabled ? null : legacyMirrorFile())
  const store = createHistoryStore(
    cwd,
    target.id,
    chosenAgent,
    legacyFile
      ? {
          legacyFile,
          legacyCreate: !existingLegacy,
          legacyTitle: name ?? `resume-${target.id.replace(/^ses_/, "").slice(0, 8)}`,
          legacyParentId:
            target.parentId && legacySessionFile(target.parentId) ? target.parentId : null,
          legacySeed: existingLegacy ? undefined : history,
        }
      : undefined,
  )
  try {
    await launchSession({
      name: name ?? `resume-${process.pid}`,
      agent: chosenAgent,
      model: model ?? undefined,
      cwd,
      history,
      snapshotID: target.id,
      toolJournal: store,
      onAppend: (message) => store.persist(message),
      onCheckpoint: (messages) => store.persistBatch(messages),
      onTurnOutcome: store.setTurnOutcome,
      onReplace: (messages) => store.replace(messages),
      onAgent: (next) => store.setAgent(next),
      onTitle: (title) => store.setTitle(title),
      onSwitchAway: () => store.setStatus("closed"),
      title: target.title ?? undefined,
      prompt,
      approveShell,
      forceTui,
      forceNoTui,
      launchpad,
    })
    store.setStatus("closed")
  } catch (error) {
    store.setStatus("error")
    throw error
  } finally {
    store.close()
  }
}

function commandSessions(): void {
  const peers = listPeers().map((p) => p.info)
  if (peers.length === 0) {
    process.stdout.write("실행 중인 세션이 없다.\n")
    return
  }
  for (const p of peers) {
    process.stdout.write(`${p.name}\t${p.status}\t${p.id}\t${p.cwd}\n`)
  }
}

function debugRequireNoArgs(sub: string, argv: string[]): void {
  if (argv.length > 0) fail("usage", `debug ${sub} 는 인자를 받지 않는다`)
}

function commandDebugPaths(): void {
  const entries: Array<[string, string]> = [
    ["data", dataDir()],
    ["db", dbFile()],
    ["config", configFile()],
    ["tui", tuiFile()],
    ["auth", sessionFile()],
    ["auth-ca", caFile()],
    ["peers", peersDir()],
    ["repos", repoCacheDir()],
    ["sockets", socketDir()],
  ]
  for (const file of legacyDbFiles()) entries.push(["legacy", file])
  for (const [key, value] of entries) process.stdout.write(`${key.padEnd(10)} ${value}\n`)
}

function commandDebugInfo(): void {
  const termProgram = [process.env.TERM_PROGRAM, process.env.TERM_PROGRAM_VERSION].filter(Boolean).join(" ")
  const terminal = [termProgram, process.env.TERM].filter(Boolean).join(" / ") || "unknown"
  const legacy = legacyDbFiles().filter((file) => existsSync(file))
  process.stdout.write(`croakcode-next version: ${VERSION}\n`)
  process.stdout.write(`os: ${osType()} ${release()} ${arch()}\n`)
  process.stdout.write(`terminal: ${terminal}\n`)
  process.stdout.write(`data: ${dataDir()}\n`)
  process.stdout.write(`database: ${dbFile()}\n`)
  process.stdout.write(`legacy: ${legacy.length > 0 ? legacy.join(", ") : "none"}\n`)
  process.stdout.write(`gate: ${authUrl() ?? "(not set)"}\n`)
  process.stdout.write(`auth: ${loadAuthSession() ? "logged in" : "logged out"}\n`)
}

function commandDebugConfig(): void {
  const { themes, ...tui } = loadTuiConfig()
  process.stdout.write(
    JSON.stringify({ settings: loadSettings(), tui: { ...tui, themes: Object.keys(themes).sort() } }, null, 2) + "\n",
  )
}

function commandDebugSkill(): void {
  process.stdout.write(JSON.stringify(discoverSkills(process.cwd()), null, 2) + "\n")
}

function commandDebugAgent(argv: string[]): void {
  if (argv.length !== 1) fail("usage", "debug agent <역할> 형식이 필요하다")
  const name = argv[0]!
  const agent = listAgents(process.cwd()).find((item) => item.name === name)
  if (!agent) {
    fail(
      "agent_not_found",
      `에이전트를 찾을 수 없다: ${name} (사용 가능: ${listAgents(process.cwd()).map((item) => item.name).join(", ")})`,
    )
  }
  process.stdout.write(JSON.stringify(agent, null, 2) + "\n")
}

function commandDebug(argv: string[]): void {
  const [sub, ...rest] = argv
  switch (sub) {
    case "paths":
      debugRequireNoArgs("paths", rest)
      commandDebugPaths()
      return
    case "info":
      debugRequireNoArgs("info", rest)
      commandDebugInfo()
      return
    case "config":
      debugRequireNoArgs("config", rest)
      commandDebugConfig()
      return
    case "startup":
      debugRequireNoArgs("startup", rest)
      process.stdout.write(`${performance.now()}\n`)
      return
    case "skill":
      debugRequireNoArgs("skill", rest)
      commandDebugSkill()
      return
    case "agent":
      commandDebugAgent(rest)
      return
    default:
      fail("usage", "debug 는 paths, info, config, startup, skill, agent <역할> 만 지원한다")
  }
}

type ServerArgs = {
  hostname: string
  port: number
  cors: string[]
  noOpen: boolean
}

function parseServerArgs(argv: string[], allowNoOpen: boolean): ServerArgs {
  let hostname = "127.0.0.1"
  let port = 4096
  let noOpen = false
  const cors: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string
    if (arg === "--port" || arg.startsWith("--port=")) {
      const raw = arg === "--port" ? argv[++i] : arg.slice("--port=".length)
      if (raw === undefined) fail("usage", "--port 뒤에 숫자가 필요하다")
      const value = Number(raw)
      if (!Number.isSafeInteger(value) || value < 0 || value > 65535) {
        fail("usage", "--port 는 0 이상 65535 이하의 정수여야 한다")
      }
      port = value
    } else if (arg === "--hostname" || arg.startsWith("--hostname=")) {
      const value = arg === "--hostname" ? argv[++i] : arg.slice("--hostname=".length)
      if (!value) fail("usage", "--hostname 뒤에 주소가 필요하다")
      hostname = value
    } else if (arg === "--cors" || arg.startsWith("--cors=")) {
      const value = arg === "--cors" ? argv[++i] : arg.slice("--cors=".length)
      if (!value) fail("usage", "--cors 뒤에 origin이 필요하다")
      for (const origin of value.split(",")) {
        const trimmed = origin.trim()
        if (trimmed) cors.push(trimmed)
      }
    } else if (arg === "--print-logs") {
      continue
    } else if (allowNoOpen && arg === "--no-open") {
      noOpen = true
    } else {
      fail("usage", "알 수 없는 인자다. --help를 참고하라")
    }
  }
  return { hostname, port, cors, noOpen }
}

function warnUnsecured(hostname: string): void {
  if (
    !process.env.CROAKCODE_SERVER_PASSWORD &&
    hostname !== "127.0.0.1" &&
    hostname !== "localhost" &&
    hostname !== "::1"
  ) {
    process.stderr.write("croakcode-next: 경고: CROAKCODE_SERVER_PASSWORD 없이 외부 인터페이스에 바인딩한다\n")
  }
}

/** 브라우저 실행은 실패해도 서버를 계속 쓸 수 있으므로 조용히 무시한다. */
function openBrowser(url: string): void {
  try {
    Bun.spawn(["xdg-open", url], { stdout: "ignore", stderr: "ignore" }).unref()
  } catch {
    // xdg-open이 없는 환경(서버, CI)에서는 URL만 출력한다.
  }
}

async function waitForStop(handle: ServeHandle): Promise<void> {
  await new Promise<void>((resolvePromise) => {
    const stop = () => {
      process.off("SIGINT", stop)
      process.off("SIGTERM", stop)
      void handle.stop().then(
        () => resolvePromise(),
        () => resolvePromise(),
      )
    }
    process.once("SIGINT", stop)
    process.once("SIGTERM", stop)
  })
}

async function runServer(args: ServerArgs, web: boolean): Promise<void> {
  warnUnsecured(args.hostname)
  const handle = await startServer({
    version: VERSION,
    hostname: args.hostname,
    port: args.port,
    cors: args.cors,
    web,
  })
  if (web) {
    const display =
      handle.hostname === "0.0.0.0" || handle.hostname === "::"
        ? `http://localhost:${handle.port}`
        : handle.url
    process.stdout.write(`croakcode-next web interface on ${display}\n`)
    if (!args.noOpen) openBrowser(display)
  } else {
    process.stdout.write(`croakcode-next server listening on ${handle.url}\n`)
  }
  await waitForStop(handle)
}

async function commandServe(argv: string[]): Promise<void> {
  await runServer(parseServerArgs(argv, false), false)
}

async function commandWeb(argv: string[]): Promise<void> {
  await runServer(parseServerArgs(argv, true), true)
}

type AttachArgs = {
  url: string
  session?: string
  directory?: string
  password?: string
  username?: string
  shouldContinue: boolean
  fork: boolean
  forceTui: boolean
  forceNoTui: boolean
}

function parseAttachArgs(argv: string[]): AttachArgs {
  let url: string | undefined
  let session: string | undefined
  let directory: string | undefined
  let password: string | undefined
  let username: string | undefined
  let shouldContinue = false
  let fork = false
  let forceTui = false
  let forceNoTui = false
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index] as string
    const takeValue = (name: string): string => {
      const value = argv[++index]
      if (value === undefined || value === "") fail("usage", `${name} 뒤에 값이 필요하다`)
      return value
    }
    if (arg === "--session" || arg === "-s") {
      session = takeValue(arg)
    } else if (arg.startsWith("--session=")) {
      session = arg.slice("--session=".length)
      if (!session) fail("usage", "--session 뒤에 값이 필요하다")
    } else if (arg === "--dir" || arg === "-d") {
      directory = takeValue(arg)
    } else if (arg.startsWith("--dir=")) {
      directory = arg.slice("--dir=".length)
      if (!directory) fail("usage", "--dir 뒤에 값이 필요하다")
    } else if (arg === "--password" || arg === "-p") {
      password = takeValue(arg)
    } else if (arg.startsWith("--password=")) {
      password = arg.slice("--password=".length)
    } else if (arg === "--username" || arg === "-u") {
      username = takeValue(arg)
    } else if (arg.startsWith("--username=")) {
      username = arg.slice("--username=".length)
      if (!username) fail("usage", "--username 뒤에 값이 필요하다")
    } else if (arg === "--continue" || arg === "-c") {
      shouldContinue = true
    } else if (arg === "--fork") {
      fork = true
    } else if (arg === "--tui") {
      forceTui = true
    } else if (arg === "--no-tui") {
      forceNoTui = true
    } else if (arg === "--dangerously-skip-permissions" || arg === "--print-logs") {
      // 원격 서버 정책을 따르므로 클라이언트에서는 받기만 한다.
    } else if (arg.startsWith("-")) {
      fail("usage", "알 수 없는 인자다. --help를 참고하라")
    } else if (url === undefined) {
      url = arg
    } else {
      fail("usage", "서버 URL은 하나만 지정할 수 있다")
    }
  }
  if (!url || !url.trim()) fail("usage", "attach 에는 서버 URL이 필요하다")
  if (session !== undefined && shouldContinue) fail("usage", "--session 과 --continue 는 함께 쓸 수 없다")
  if (fork && !session && !shouldContinue) fail("usage", "--fork 는 --session 또는 --continue 와 함께 써야 한다")
  return {
    url,
    session,
    directory,
    password,
    username,
    shouldContinue,
    fork,
    forceTui,
    forceNoTui,
  }
}

async function commandAttach(argv: string[]): Promise<void> {
  const args = parseAttachArgs(argv)
  if (args.directory) {
    try {
      if (statSync(args.directory).isDirectory()) args.directory = resolve(args.directory)
    } catch {
      // 원격 경로일 수 있으므로 존재하지 않으면 그대로 서버에 넘긴다.
    }
  }
  const useTui = args.forceTui || (!args.forceNoTui && Boolean(process.stdin.isTTY && process.stdout.isTTY))
  if (!useTui) {
    const remote = await createRemoteSession({
      url: args.url,
      session: args.session,
      continue: args.shouldContinue,
      fork: args.fork,
      directory: args.directory,
      password: args.password,
      username: args.username,
      output: (line) => process.stdout.write(`${line}\n`),
    })
    await remote.loadHistory().catch((error: unknown) => {
      process.stderr.write(`croakcode-next: ${safeErrorReason(error)}\n`)
    })
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: false })
    const shutdown = () => {
      void remote.interrupt().finally(() => {
        rl.close()
        process.exit(0)
      })
    }
    process.once("SIGINT", shutdown)
    process.once("SIGTERM", shutdown)
    try {
      for await (const line of rl) {
        await remote.handleLine(line)
        if (remote.closed) break
      }
    } finally {
      process.off("SIGINT", shutdown)
      process.off("SIGTERM", shutdown)
      rl.close()
      await remote.interrupt()
    }
    return
  }

  const pluginNotices: string[] = []
  const tuiPlugins = await startTuiPlugins((line) => pluginNotices.push(line))
  const tui = createTui(
    process.stdin,
    process.stdout,
    {
      name: "attach",
      inbound: "remote",
      activity: "idle",
      peers: 0,
    },
    { plugins: tuiPlugins },
  )
  let started = false
  let pendingStatus: Partial<Status> | null = null
  const remote = await createRemoteSession({
    url: args.url,
    session: args.session,
    continue: args.shouldContinue,
    fork: args.fork,
    directory: args.directory,
    password: args.password,
    username: args.username,
    output: (line) => tui.writeLine(line),
    approve: (request) => tui.approve(request),
    onStatus: (patch) => {
      if (started) tui.setStatus(patch)
      else pendingStatus = { ...(pendingStatus ?? {}), ...patch }
    },
  })
  tui.start(remote)
  started = true
  for (const line of pluginNotices) tui.writeLine(line)
  if (pendingStatus) tui.setStatus(pendingStatus)
  void remote.loadHistory().catch((error: unknown) => {
    tui.writeLine(`(오류) ${safeErrorReason(error)}`)
  })
  const shutdown = () => {
    void remote.interrupt().finally(() => {
      tui.close()
      process.exit(0)
    })
  }
  process.once("SIGINT", shutdown)
  process.once("SIGTERM", shutdown)
  await remote.stop()
  process.off("SIGINT", shutdown)
  process.off("SIGTERM", shutdown)
  tui.close()
}

type AcpArgs = {
  cwd: string
}

function parseAcpArgs(argv: string[]): AcpArgs {
  let cwd = process.cwd()
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index] as string
    if (arg === "--cwd") {
      const value = argv[++index]
      if (!value) fail("usage", "--cwd 뒤에 경로가 필요하다")
      cwd = value
    } else if (arg.startsWith("--cwd=")) {
      const value = arg.slice("--cwd=".length)
      if (!value) fail("usage", "--cwd 뒤에 경로가 필요하다")
      cwd = value
    } else if (arg === "--print-logs" || arg === "--dangerously-skip-permissions") {
      // 프로토콜 로그를 stdout에 섞지 않는다. 인자는 받기만 한다.
    } else if (arg === "--port" || arg === "--hostname") {
      // 업스트림 호환 인자. next/ ACP는 내부 HTTP 서버를 열지 않는다.
      if (argv[++index] === undefined) fail("usage", `${arg} 뒤에 값이 필요하다`)
    } else if (arg.startsWith("--port=") || arg.startsWith("--hostname=")) {
      // 호환 인자.
    } else {
      fail("usage", "알 수 없는 인자다. --help를 참고하라")
    }
  }
  return { cwd: resolve(cwd) }
}

async function commandAcp(argv: string[]): Promise<void> {
  const args = parseAcpArgs(argv)
  process.env.CROAKCODE_CLIENT = "acp"
  await runAcp({
    cwd: args.cwd,
    version: VERSION,
    input: process.stdin,
    output: process.stdout,
  })
}

async function commandSend(): Promise<void> {
  fail("usage", "메시지 보내기는 세션 안에서 /send 로 수행한다. 세션을 열려면 session 명령을 사용하라")
}

function main(argv: string[]): void | Promise<void> {
  const args = [...argv]
  while (args.length > 0) {
    const flag = args[0] as string
    if (flag === "--version" || flag === "-v") {
      process.stdout.write(VERSION + "\n")
      return
    }
    if (flag === "--print-logs") {
      args.shift()
      continue
    }
    if (flag === "--log-level") {
      const level = args[1]
      if (level !== "DEBUG" && level !== "INFO" && level !== "WARN" && level !== "ERROR") {
        fail("usage", "--log-level 은 DEBUG, INFO, WARN, ERROR 중 하나여야 한다")
      }
      args.splice(0, 2)
      continue
    }
    if (flag.startsWith("--log-level=")) {
      const level = flag.slice("--log-level=".length)
      if (level !== "DEBUG" && level !== "INFO" && level !== "WARN" && level !== "ERROR") {
        fail("usage", "--log-level 은 DEBUG, INFO, WARN, ERROR 중 하나여야 한다")
      }
      args.shift()
      continue
    }
    if (flag === "--pure") {
      process.env.CROAKCODE_PURE = "1"
      args.shift()
      continue
    }
    break
  }
  if (args.length === 0) {
    // 기존 croakcode처럼 인자 없이 실행하면 TUI를 연다. 파이프/비TTY에서는 사용법을 보여 준다.
    if (process.stdin.isTTY && process.stdout.isTTY) return commandSession([])
    process.stdout.write(USAGE + "\n")
    return
  }
  if (args[0] === "--help" || args[0] === "-h") {
    process.stdout.write(USAGE + "\n")
    return
  }
  const [command, ...rest] = args
  switch (command) {
    case "run": {
      if (rest.length === 0) fail("usage", "프롬프트나 파일 이름이 필요하다")
      return commandRun(rest)
    }
    case "session":
      return commandSession(rest)
    case "resume":
      return commandResume(rest)
    case "sessions":
      commandSessions()
      return
    case "models":
      return commandModels(rest)
    case "pr":
      return commandPr(rest)
    case "github":
      return commandGithub(rest)
    case "providers":
    case "auth":
      return commandProviders(rest)
    case "export":
      commandExport(rest)
      return
    case "import":
      return commandImport(rest)
    case "agent":
      commandAgent(rest)
      return
    case "plugin":
    case "plug":
      return commandPlugin(rest)
    case "mcp":
      return commandMcp(rest)
    case "upgrade":
      return commandUpgrade(rest)
    case "uninstall":
      return commandUninstall(rest)
    case "stats":
      commandStats(rest)
      return
    case "db":
      commandDb(rest)
      return
    case "serve":
      return commandServe(rest)
    case "web":
      return commandWeb(rest)
    case "acp":
      return commandAcp(rest)
    case "attach":
      return commandAttach(rest)
    case "debug":
      commandDebug(rest)
      return
    case "completion":
      commandCompletion(rest)
      return
    case "send":
      return commandSend()
    case "generate":
      commandGenerate(rest)
      return
    case "console":
      return commandConsole(rest)
    case "tui-thread":
      return commandTuiThread(rest)
    default:
      // 업스트림의 `$0 [project]`처럼, 명령이 아닌 첫 인자는 기본 TUI의 프로젝트 경로/옵션이다.
      return commandTuiThread(args)
  }
}

if (import.meta.main) {
  process.umask(0o077)
  try {
    const result = main(process.argv.slice(2))
    if (result instanceof Promise) {
      result.catch((error: unknown) => {
        const reason = safeErrorReason(error)
        process.stderr.write(`croakcode-next: ${reason}\n`)
        process.exitCode = usageExitCode(error)
      })
    }
  } catch (error) {
    const reason = safeErrorReason(error)
    process.stderr.write(`croakcode-next: ${reason}\n`)
    process.exitCode = usageExitCode(error)
  }
}
