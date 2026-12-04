import { describe, expect, test } from "bun:test"
import {
  createGithubComment,
  createGithubPullRequest,
  exchangeGithubAppToken,
  getGithubDefaultBranch,
  githubEventContext,
  githubOidcToken,
  githubWorkflow,
  resolveGithubToken,
} from "./github"

type Call = { url: string; init: RequestInit | undefined }

function fakeFetch(handler: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = []
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const call = { url: String(input), init }
    calls.push(call)
    return handler(call)
  }
  return { calls, fetch }
}

describe("github app auth", () => {
  test("Actions OIDC 토큰을 audience 와 함께 요청한다", async () => {
    const { calls, fetch } = fakeFetch(() => Response.json({ value: "oidc-token" }))
    const token = await githubOidcToken({
      fetch,
      env: {
        ACTIONS_ID_TOKEN_REQUEST_URL: "https://actions.example/token?api-version=2",
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request-token",
      },
    })
    expect(token).toBe("oidc-token")
    const url = new URL(calls[0]!.url)
    expect(url.origin + url.pathname).toBe("https://actions.example/token")
    expect(url.searchParams.get("audience")).toBe("croakcode-github-action")
    expect((calls[0]!.init?.headers as Record<string, string>).Authorization).toBe("Bearer request-token")
  })

  test("OIDC 환경이 없으면 안내 코드로 실패한다", async () => {
    try {
      await githubOidcToken({ env: {} })
      throw new Error("expected failure")
    } catch (error) {
      expect((error as { code?: string }).code).toBe("github_oidc_unavailable")
    }
  })

  test("OIDC 토큰은 App 토큰 교환 엔드포인트를 쓴다", async () => {
    const { calls, fetch } = fakeFetch(() => Response.json({ token: "app-token" }))
    const token = await exchangeGithubAppToken("oidc-token", {
      authUrl: "https://api.example/",
      owner: "acme",
      repo: "widgets",
      fetch,
    })
    expect(token).toBe("app-token")
    expect(calls[0]!.url).toBe("https://api.example/exchange_github_app_token")
    expect(calls[0]!.init?.method).toBe("POST")
    expect((calls[0]!.init?.headers as Record<string, string>).Authorization).toBe("Bearer oidc-token")
    expect(calls[0]!.init?.body).toBeUndefined()
  })

  test("PAT 는 owner/repo 와 함께 with_pat 엔드포인트로 교환한다", async () => {
    const { calls, fetch } = fakeFetch(() => Response.json({ token: "app-token" }))
    await exchangeGithubAppToken("github_pat_secret", {
      authUrl: "https://api.example",
      owner: "acme",
      repo: "widgets",
      fetch,
    })
    expect(calls[0]!.url).toBe("https://api.example/exchange_github_app_token_with_pat")
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({ owner: "acme", repo: "widgets" })
  })

  test("교환 실패는 상태와 서버 오류를 담는다", async () => {
    const { fetch } = fakeFetch(() => Response.json({ error: "installation not found" }, { status: 404 }))
    try {
      await exchangeGithubAppToken("oidc-token", { authUrl: "https://api.example", fetch })
      throw new Error("expected failure")
    } catch (error) {
      expect((error as { code?: string }).code).toBe("github_token_exchange_failed")
      expect((error as Error).message).toContain("installation not found")
    }
  })

  test("--use-github-token 은 GITHUB_TOKEN 을 그대로 쓴다", async () => {
    const result = await resolveGithubToken({
      useGithubToken: true,
      env: { GITHUB_TOKEN: "gh-token" },
    })
    expect(result).toEqual({ token: "gh-token", source: "github_token" })
  })

  test("이벤트 payload 에서 저장소·이슈/PR·기준 브랜치를 뽑는다", () => {
    const issue = githubEventContext("issue_comment", {
      repository: { full_name: "acme/widgets" },
      issue: { number: 12 },
      sender: { login: "octo" },
    })
    expect(issue).toMatchObject({
      owner: "acme",
      repo: "widgets",
      issueNumber: 12,
      isPullRequest: false,
      actor: "octo",
      baseRef: null,
    })

    const pr = githubEventContext("pull_request_review_comment", {
      repository: { full_name: "acme/widgets" },
      pull_request: { number: 7, base: { ref: "main" } },
    })
    expect(pr).toMatchObject({ issueNumber: 7, isPullRequest: true, baseRef: "main" })
  })
})

describe("github rest posting", () => {
  test("이슈/PR 에 댓글을 게시한다", async () => {
    const { calls, fetch } = fakeFetch(() => Response.json({ id: 99, html_url: "https://github.com/acme/widgets/pull/7#issuecomment-99" }))
    const posted = await createGithubComment({
      token: "app-token",
      owner: "acme",
      repo: "widgets",
      issueNumber: 7,
      body: "결과",
      baseUrl: "https://api.github.example/",
      fetch,
    })
    expect(posted.id).toBe(99)
    expect(calls[0]!.url).toBe("https://api.github.example/repos/acme/widgets/issues/7/comments")
    expect(calls[0]!.init?.method).toBe("POST")
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({ body: "결과" })
    const headers = calls[0]!.init?.headers as Record<string, string>
    expect(headers.Authorization).toBe("Bearer app-token")
    expect(headers.Accept).toBe("application/vnd.github+json")
  })

  test("기본 브랜치를 읽고 열린 PR 이 있으면 새로 만들지 않는다", async () => {
    const { calls, fetch } = fakeFetch((call) => {
      if (call.url.endsWith("/pulls?state=open&head=acme%3Afeature&base=main")) {
        return Response.json([{ number: 42 }])
      }
      if (call.url.endsWith("/repos/acme/widgets")) return Response.json({ default_branch: "main" })
      return new Response("not found", { status: 404 })
    })
    const rest = { token: "app-token", owner: "acme", repo: "widgets", fetch }
    expect(await getGithubDefaultBranch(rest)).toBe("main")
    const number = await createGithubPullRequest({
      ...rest,
      head: "feature",
      base: "main",
      title: "변경",
      body: "본문",
    })
    expect(number).toBe(42)
    expect(calls.some((call) => call.init?.method === "POST")).toBe(false)
  })

  test("열린 PR 이 없으면 POST 로 만든다", async () => {
    const { calls, fetch } = fakeFetch((call) => {
      if (call.init?.method === "POST") return Response.json({ number: 43 })
      return Response.json([])
    })
    const number = await createGithubPullRequest({
      token: "app-token",
      owner: "acme",
      repo: "widgets",
      head: "feature",
      base: "main",
      title: "변경",
      body: "본문",
      fetch,
    })
    expect(number).toBe(43)
    const post = calls.find((call) => call.init?.method === "POST")!
    expect(JSON.parse(String(post.init?.body))).toEqual({
      title: "변경",
      head: "feature",
      base: "main",
      body: "본문",
    })
  })
})

describe("github workflow", () => {
  test("설치 워크플로는 OIDC 권한과 기본 댓글 게시를 포함한다", () => {
    const yaml = githubWorkflow()
    expect(yaml).toContain("id-token: write")
    expect(yaml).toContain("croakcode-next github run --comment")
  })
})
