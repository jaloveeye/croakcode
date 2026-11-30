import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { fetchWeb, htmlToMarkdown, htmlToText } from "./webfetch"

const HTML = `<!doctype html><html><head><title>Demo</title><style>.x{color:red}</style></head>
<body><h1>안녕</h1><p>Hello &amp; bye</p><ul><li>하나</li><li>둘</li></ul>
<a href="https://example.com/x">링크</a><script>alert("bad")</script></body></html>`

let server: ReturnType<typeof Bun.serve> | null = null
let base = ""
let previous: string | undefined

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === "/html") return new Response(HTML, { headers: { "content-type": "text/html; charset=utf-8" } })
      if (url.pathname === "/json") {
        return new Response('{"ok":true}', { headers: { "content-type": "application/json" } })
      }
      if (url.pathname === "/redirect") return Response.redirect(`${base}/html`, 302)
      if (url.pathname === "/binary") return new Response("x", { headers: { "content-type": "application/octet-stream" } })
      if (url.pathname === "/large") {
        return new Response("x".repeat(5 * 1024 * 1024 + 1), { headers: { "content-type": "text/plain" } })
      }
      return new Response("not found", { status: 404, headers: { "content-type": "text/plain" } })
    },
  })
  base = `http://127.0.0.1:${server.port}`
})

afterAll(() => {
  server?.stop(true)
})

beforeEach(() => {
  previous = process.env.CROAKCODE_ALLOW_PRIVATE_FETCH
  process.env.CROAKCODE_ALLOW_PRIVATE_FETCH = "1"
})

afterEach(() => {
  if (previous === undefined) delete process.env.CROAKCODE_ALLOW_PRIVATE_FETCH
  else process.env.CROAKCODE_ALLOW_PRIVATE_FETCH = previous
})

describe("html conversion", () => {
  test("text는 스크립트·스타일을 버리고 엔티티를 푼다", () => {
    const text = htmlToText(HTML)
    expect(text).toContain("안녕")
    expect(text).toContain("Hello & bye")
    expect(text).toContain("하나")
    expect(text).not.toContain("alert")
    expect(text).not.toContain("color:red")
  })

  test("markdown은 제목·목록·링크를 남긴다", () => {
    const markdown = htmlToMarkdown(HTML)
    expect(markdown).toContain("# 안녕")
    expect(markdown).toContain("- 하나")
    expect(markdown).toContain("[링크](https://example.com/x)")
    expect(markdown).not.toContain("alert")
  })
})

describe("webfetch", () => {
  test("HTML을 기본 markdown으로 바꾸고 출처를 알린다", async () => {
    const result = await fetchWeb(`${base}/html`)
    expect(result.contentType).toContain("text/html")
    expect(result.text).toContain("외부 콘텐츠")
    expect(result.text).toContain("# 안녕")
    expect(result.text).toContain("Hello & bye")
    expect(result.text).not.toContain("alert(")
  })

  test("format=text, html, JSON 원문을 지원한다", async () => {
    expect((await fetchWeb(`${base}/html`, { format: "text" })).text).toContain("Hello & bye")
    expect((await fetchWeb(`${base}/html`, { format: "html" })).text).toContain("<h1>안녕</h1>")
    expect((await fetchWeb(`${base}/json`)).text).toContain('{"ok":true}')
  })

  test("리다이렉트를 같은 규칙으로 따라간다", async () => {
    expect((await fetchWeb(`${base}/redirect`)).url).toBe(`${base}/html`)
  })

  test("사설 URL은 기본적으로 거부하고, 명시적 허용 시에만 연다", async () => {
    delete process.env.CROAKCODE_ALLOW_PRIVATE_FETCH
    await expect(fetchWeb(`${base}/html`)).rejects.toMatchObject({ code: "url_private" })
    await expect(fetchWeb("http://[::ffff:127.0.0.1]/")).rejects.toMatchObject({ code: "url_private" })
    await expect(fetchWeb("http://[::1]/")).rejects.toMatchObject({ code: "url_private" })
    process.env.CROAKCODE_ALLOW_PRIVATE_FETCH = "1"
    await expect(fetchWeb(`${base}/html`)).resolves.toBeTruthy()
  })

  test("http(s)가 아닌 URL, 자격 증명, 이진 응답, 큰 응답, HTTP 오류를 거부한다", async () => {
    await expect(fetchWeb("file:///etc/passwd")).rejects.toMatchObject({ code: "url_invalid" })
    await expect(fetchWeb(`http://user:pass@127.0.0.1:${server!.port}/html`)).rejects.toMatchObject({
      code: "url_invalid",
    })
    await expect(fetchWeb(`${base}/binary`)).rejects.toMatchObject({ code: "fetch_unsupported" })
    await expect(fetchWeb(`${base}/large`)).rejects.toMatchObject({ code: "fetch_too_large" })
    await expect(fetchWeb(`${base}/missing`)).rejects.toMatchObject({ code: "fetch_failed" })
  })
})
