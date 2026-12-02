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
export function githubWorkflow(command = "bunx croakcode-next github run"): string {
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
