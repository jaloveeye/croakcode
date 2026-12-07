// GitHub Actions 코멘트에서 에이전트 프롬프트를 만들고, 설치용 워크플로 템플릿을 제공한다.
// 업스트림 `cli/cmd/github.ts`의 이벤트 라우팅 중 로컬 CLI로 재현 가능한 부분만 옮겼다.
import { join } from "node:path"

export const GITHUB_MENTIONS = "/croak,/oc,/opencode"
export const GITHUB_WORKFLOW_FILE = join(".github", "workflows", "croakcode.yml")
export const GITHUB_COMMENT_EVENTS = ["issue_comment", "pull_request_review_comment"] as const
export const GITHUB_PROMPT_EVENTS = ["issues", "pull_request", "schedule", "workflow_dispatch"] as const
const SUPPORTED_EVENTS = [...GITHUB_COMMENT_EVENTS, ...GITHUB_PROMPT_EVENTS] as const

export class GithubError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

type Json = Record<string, any>

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

export type GithubPromptInput = {
  eventName: string
  payload: Json
  /** 쉼표로 구분한 트리거 문구. 기본 `GITHUB_MENTIONS`. */
  mentions?: string
  /** 있으면 이벤트 본문 대신 그대로 쓴다. */
  prompt?: string
}

export function parseMentions(raw: string | undefined): string[] {
  const list = (raw ?? GITHUB_MENTIONS)
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean)
  return list.length > 0 ? list : GITHUB_MENTIONS.split(",")
}

function reviewContext(payload: Json): string | null {
  const comment = payload.comment
  if (!comment || typeof comment !== "object") return null
  const file = typeof comment.path === "string" ? comment.path : null
  if (!file) return null
  const line = comment.line ?? comment.original_line ?? null
  const diff = typeof comment.diff_hunk === "string" ? comment.diff_hunk : ""
  return [`File: ${file}`, line === null ? null : `Lines: ${line}`, diff ? `\nDiff context:\n${diff}` : null]
    .filter(Boolean)
    .join("\n")
}

/** 세션 REPL 이 슬래시 명령으로 오해하지 않도록 맨 앞 트리거만 뗀다. */
function stripLeadingMention(body: string, mentions: string[]): string {
  const lower = body.toLowerCase()
  for (const mention of [...mentions].sort((a, b) => b.length - a.length)) {
    if (!lower.startsWith(mention)) continue
    const rest = body.slice(mention.length)
    if (rest === "" || /^\s/.test(rest)) return rest.trim()
  }
  return body
}

/** 이벤트 이름·payload에서 에이전트에 보낼 프롬프트를 만든다. 트리거가 없으면 GithubError. */
export function githubPrompt(input: GithubPromptInput): string {
  const { eventName, payload } = input
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new GithubError("github_event_invalid", "GitHub 이벤트 payload가 올바른 객체가 아니다")
  }
  if (!(SUPPORTED_EVENTS as readonly string[]).includes(eventName)) {
    throw new GithubError("github_event_unsupported", `지원하지 않는 GitHub 이벤트다: ${eventName}`)
  }
  const custom = input.prompt?.trim()
  if (custom) return custom

  if (eventName === "issues" || eventName === "schedule" || eventName === "workflow_dispatch") {
    throw new GithubError("github_prompt_required", `${eventName} 이벤트에는 --prompt 가 필요하다`)
  }
  if (eventName === "pull_request") return "Review this pull request"

  const comment = payload.comment
  const body = typeof comment?.body === "string" ? comment.body.trim() : ""
  if (!body) throw new GithubError("github_prompt_required", "코멘트 본문이 비어 있다")
  const mentions = parseMentions(input.mentions)
  const lower = body.toLowerCase()
  const context = reviewContext(payload)
  if (mentions.some((mention) => lower === mention)) {
    return context
      ? `Review this code change and suggest improvements for the commented lines:\n\n${context}`
      : "Summarize this thread"
  }
  if (mentions.some((mention) => lower.includes(mention))) {
    const text = stripLeadingMention(body, mentions)
    return context ? `${text}\n\nContext: You are reviewing a comment on:\n${context}` : text
  }
  throw new GithubError(
    "github_mention_required",
    `코멘트에 ${mentions.map((mention) => "`" + mention + "`").join(" 또는 ")} 가 필요하다`,
  )
}

/** 설치 명령이 쓰는 워크플로 YAML. `command` 는 실행할 CLI 명령이다. */
export function githubWorkflow(command = "bunx croakcode-next github run --comment"): string {
  const run = command
    .split("\n")
    .map((line) => `          ${line}`)
    .join("\n")
  return `name: croakcode

on:
  issue_comment:
    types: [created]
  pull_request_review_comment:
    types: [created]

jobs:
  croakcode:
    if: |
      contains(github.event.comment.body, '/croak') ||
      startsWith(github.event.comment.body, '/croak') ||
      contains(github.event.comment.body, '/oc') ||
      startsWith(github.event.comment.body, '/oc') ||
      contains(github.event.comment.body, '/opencode') ||
      startsWith(github.event.comment.body, '/opencode')
    runs-on: ubuntu-latest
    permissions:
      id-token: write
      contents: write
      issues: write
      pull-requests: write
    steps:
      - name: Checkout repository
        uses: actions/checkout@v6
        with:
          persist-credentials: false

      - name: Setup Bun
        uses: oven-sh/setup-bun@v2

      - name: Write croak session
        shell: bash
        run: |
          mkdir -p "$HOME/.config/croak"
          printf '%s' "$CROAKCODE_SESSION" > "$HOME/.config/croak/session.json"
          chmod 600 "$HOME/.config/croak/session.json"
        env:
          CROAKCODE_SESSION: \${{ secrets.CROAKCODE_SESSION }}

      - name: Run croakcode
        shell: bash
        run: |
${run}
        env:
          CROAK_AUTH_URL: \${{ secrets.CROAK_AUTH_URL }}
          GITHUB_TOKEN: \${{ secrets.GITHUB_TOKEN }}
`
}

/* ------------------------------------------------------------------ *
 * GitHub App 인증과 REST 게시
 * ------------------------------------------------------------------ */

export type GithubRequestOptions = {
  token: string
  /** REST API 기본 URL. 기본값은 `GITHUB_API_URL` 또는 `https://api.github.com`. */
  baseUrl?: string
  fetch?: FetchLike
}

export type GithubTokenOptions = {
  /** `GITHUB_TOKEN` 을 그대로 쓴다(워크플로 권한으로 제한). */
  useGithubToken?: boolean
  /** OIDC/PAT 교환 토큰을 직접 지정한다. 없으면 Actions OIDC 환경에서 가져온다. */
  token?: string
  owner?: string
  repo?: string
  /** App 토큰 교환 서버. 기본값은 `CROAK_AUTH_URL`. */
  authUrl?: string
  env?: Record<string, string | undefined>
  fetch?: FetchLike
}

export type GithubTokenSource = "github_token" | "pat" | "oidc"

export type GithubEventContext = {
  owner: string
  repo: string
  issueNumber: number | null
  isPullRequest: boolean
  actor: string | null
  baseRef: string | null
}

function trimBase(value: string): string {
  return value.trim().replace(/\/+$/, "")
}

function githubApiBase(value: string | undefined): string {
  const base = trimBase(value ?? process.env.GITHUB_API_URL ?? "https://api.github.com")
  if (!base) throw new GithubError("github_api_unconfigured", "GitHub API 주소가 비어 있다")
  return base
}

function exchangeBase(value: string | undefined): string {
  const base = trimBase(value ?? process.env.CROAK_AUTH_URL ?? "")
  if (!base) throw new GithubError("github_auth_unconfigured", "GitHub App 토큰 교환에는 CROAK_AUTH_URL 이 필요하다")
  return base
}

function errorMessage(value: unknown): string {
  if (!value || typeof value !== "object") return ""
  const record = value as Record<string, unknown>
  for (const key of ["error", "message", "error_description"]) {
    if (typeof record[key] === "string" && (record[key] as string).trim()) return (record[key] as string).trim()
  }
  return ""
}

/** Actions 런타임에서 OIDC 토큰을 받아온다. `id-token: write` 권한이 필요하다. */
export async function githubOidcToken(
  options: { env?: Record<string, string | undefined>; fetch?: FetchLike; audience?: string } = {},
): Promise<string> {
  const env = options.env ?? process.env
  const requestUrl = env.ACTIONS_ID_TOKEN_REQUEST_URL?.trim()
  const requestToken = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN?.trim()
  if (!requestUrl || !requestToken) {
    throw new GithubError(
      "github_oidc_unavailable",
      "OIDC 토큰을 받을 수 없다. 워크플로에 `id-token: write` 를 추가하거나 --use-github-token 을 쓴다.",
    )
  }
  const url = new URL(requestUrl)
  url.searchParams.set("audience", options.audience ?? env.CROAKCODE_OIDC_AUDIENCE?.trim() ?? "croakcode-github-action")
  const response = await (options.fetch ?? globalThis.fetch)(url, {
    headers: { Authorization: `Bearer ${requestToken}` },
  })
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>
  if (!response.ok) {
    throw new GithubError("github_oidc_failed", `OIDC 토큰 요청 실패: ${response.status} ${errorMessage(data)}`.trim())
  }
  const value = typeof data.value === "string" ? data.value.trim() : ""
  if (!value) throw new GithubError("github_oidc_failed", "OIDC 응답에 토큰이 없다")
  return value
}

/** OIDC 또는 GitHub PAT 를 Croak App 설치 토큰으로 교환한다. */
export async function exchangeGithubAppToken(
  token: string,
  options: {
    authUrl?: string
    owner?: string
    repo?: string
    fetch?: FetchLike
  } = {},
): Promise<string> {
  const value = token.trim()
  if (!value) throw new GithubError("github_token_required", "교환할 GitHub 토큰이 비어 있다")
  const pat = value.startsWith("github_pat_")
  const base = exchangeBase(options.authUrl)
  const route = pat ? "exchange_github_app_token_with_pat" : "exchange_github_app_token"
  const body = pat && options.owner && options.repo ? JSON.stringify({ owner: options.owner, repo: options.repo }) : undefined
  const response = await (options.fetch ?? globalThis.fetch)(`${base}/${route}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${value}`,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body,
  })
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>
  if (!response.ok) {
    throw new GithubError(
      "github_token_exchange_failed",
      `App 토큰 교환 실패: ${response.status} ${response.statusText}${errorMessage(data) ? ` - ${errorMessage(data)}` : ""}`,
    )
  }
  const appToken = typeof data.token === "string" ? data.token.trim() : ""
  if (!appToken) throw new GithubError("github_token_exchange_failed", "교환 응답에 토큰이 없다")
  return appToken
}

/** 실행에 쓸 GitHub 토큰을 고른다. 기본은 Actions OIDC → App 토큰 교환이다. */
export async function resolveGithubToken(
  options: GithubTokenOptions = {},
): Promise<{ token: string; source: GithubTokenSource }> {
  const env = options.env ?? process.env
  if (options.useGithubToken) {
    const token = env.GITHUB_TOKEN?.trim()
    if (!token) throw new GithubError("github_token_required", "--use-github-token 에는 GITHUB_TOKEN 이 필요하다")
    return { token, source: "github_token" }
  }
  const exchangeToken = options.token?.trim() || (await githubOidcToken({ env, fetch: options.fetch }))
  const token = await exchangeGithubAppToken(exchangeToken, {
    authUrl: options.authUrl,
    owner: options.owner,
    repo: options.repo,
    fetch: options.fetch,
  })
  return { token, source: exchangeToken.startsWith("github_pat_") ? "pat" : "oidc" }
}

/** 이벤트 payload 에서 저장소·이슈/PR 번호·기준 브랜치를 뽑는다. */
export function githubEventContext(
  eventName: string,
  payload: Json,
  env: Record<string, string | undefined> = process.env,
): GithubEventContext {
  const fullName =
    (typeof payload.repository?.full_name === "string" && payload.repository.full_name) ||
    (typeof env.GITHUB_REPOSITORY === "string" && env.GITHUB_REPOSITORY) ||
    ""
  const [owner, repo] = fullName.split("/")
  if (!owner || !repo) throw new GithubError("github_repo_required", "GitHub 저장소(owner/repo)를 찾을 수 없다")
  const candidate =
    eventName === "issue_comment" || eventName === "issues"
      ? payload.issue?.number
      : eventName === "pull_request" || eventName === "pull_request_review_comment"
        ? payload.pull_request?.number
        : null
  const issueNumber = typeof candidate === "number" && Number.isInteger(candidate) && candidate > 0 ? candidate : null
  const actor =
    (typeof payload.sender?.login === "string" && payload.sender.login) ||
    (typeof env.GITHUB_ACTOR === "string" && env.GITHUB_ACTOR) ||
    null
  return {
    owner,
    repo,
    issueNumber,
    isPullRequest:
      eventName.startsWith("pull_request") || Boolean(payload.issue?.pull_request) || Boolean(payload.pull_request),
    actor,
    baseRef: typeof payload.pull_request?.base?.ref === "string" ? payload.pull_request.base.ref : null,
  }
}

async function githubApi<T>(
  path: string,
  options: GithubRequestOptions,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${options.token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "croakcode-next",
  }
  if (init.body !== undefined) headers["content-type"] = "application/json"
  const response = await (options.fetch ?? globalThis.fetch)(`${githubApiBase(options.baseUrl)}${path}`, {
    method: init.method ?? "GET",
    headers,
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  })
  const text = await response.text()
  let data: unknown = null
  if (text.trim()) {
    try {
      data = JSON.parse(text)
    } catch {
      data = text
    }
  }
  if (!response.ok) {
    throw new GithubError(
      "github_api_failed",
      `GitHub API 실패: ${response.status} ${response.statusText}${errorMessage(data) ? ` - ${errorMessage(data)}` : ""}`,
    )
  }
  return data as T
}

export async function getGithubDefaultBranch(
  options: GithubRequestOptions & { owner: string; repo: string },
): Promise<string> {
  const repo = await githubApi<{ default_branch?: string }>(
    `/repos/${encodeURIComponent(options.owner)}/${encodeURIComponent(options.repo)}`,
    options,
  )
  const branch = repo?.default_branch?.trim()
  if (!branch) throw new GithubError("github_api_failed", "저장소 기본 브랜치를 찾을 수 없다")
  return branch
}

export async function createGithubComment(
  options: GithubRequestOptions & { owner: string; repo: string; issueNumber: number; body: string },
): Promise<{ id: number; html_url?: string }> {
  return githubApi<{ id: number; html_url?: string }>(
    `/repos/${encodeURIComponent(options.owner)}/${encodeURIComponent(options.repo)}/issues/${options.issueNumber}/comments`,
    options,
    { method: "POST", body: { body: options.body } },
  )
}

export async function findOpenGithubPullRequest(
  options: GithubRequestOptions & { owner: string; repo: string; head: string; base: string },
): Promise<number | null> {
  const query = new URLSearchParams({ state: "open", head: `${options.owner}:${options.head}`, base: options.base })
  const list = await githubApi<Array<{ number?: number }>>(
    `/repos/${encodeURIComponent(options.owner)}/${encodeURIComponent(options.repo)}/pulls?${query.toString()}`,
    options,
  )
  const number = list.find((item) => typeof item.number === "number")?.number
  return number ?? null
}

/** 열린 PR 이 있으면 그 번호를, 없으면 새 PR 을 만들어 번호를 돌려준다. */
export async function createGithubPullRequest(
  options: GithubRequestOptions & {
    owner: string
    repo: string
    head: string
    base: string
    title: string
    body: string
  },
): Promise<number> {
  const existing = await findOpenGithubPullRequest(options)
  if (existing !== null) return existing
  const created = await githubApi<{ number?: number }>(
    `/repos/${encodeURIComponent(options.owner)}/${encodeURIComponent(options.repo)}/pulls`,
    options,
    {
      method: "POST",
      body: {
        title: options.title,
        head: options.head,
        base: options.base,
        body: options.body,
      },
    },
  )
  if (typeof created?.number !== "number") throw new GithubError("github_api_failed", "PR 생성 응답에 번호가 없다")
  return created.number
}
