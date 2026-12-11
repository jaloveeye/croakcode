// next/ 서버의 HTTP API를 OpenAPI 3.1 문서로 만든다.
// 업스트림 `generate` 명령처럼 SDK 생성기가 읽을 수 있는 최소 계약을 제공한다.

import { TURN_OUTCOMES } from "./turn-timing"

export type OpenApiDocument = {
  openapi: string
  info: { title: string; version: string; description?: string }
  servers: Array<{ url: string }>
  tags: Array<{ name: string; description?: string }>
  paths: Record<string, Record<string, unknown>>
  components: {
    securitySchemes: Record<string, unknown>
    schemas: Record<string, unknown>
  }
}

type Operation = {
  method: "get" | "post" | "put" | "patch" | "delete"
  path: string
  operationId: string
  summary: string
  tag: string
  body?: string
  response?: string
  query?: string[]
  params?: string[]
  status?: number
  noContent?: boolean
  hidden?: boolean
}

const json = (schema: string) => ({ "application/json": { schema: { $ref: `#/components/schemas/${schema}` } } })
const ok = (schema = "Json", status = 200) => ({ [String(status)]: { description: "성공", content: json(schema) } })
const noContent = { "204": { description: "내용 없음" } }

const OPERATIONS: Operation[] = [
  { method: "get", path: "/global/health", operationId: "global.health", summary: "서버 상태", tag: "global", response: "Health" },
  { method: "get", path: "/global/config", operationId: "global.config.get", summary: "전역 설정 조회", tag: "global", response: "Config" },
  { method: "patch", path: "/global/config", operationId: "global.config.update", summary: "전역 설정 갱신", tag: "global", body: "Config", response: "Config" },
  { method: "get", path: "/path", operationId: "path.list", summary: "경로 정보", tag: "global", response: "Paths" },
  { method: "get", path: "/event", operationId: "event.subscribe", summary: "SSE 이벤트 구독", tag: "event", response: "Event" },
  { method: "get", path: "/agent", operationId: "agent.list", summary: "에이전트 목록", tag: "agent", response: "AgentList" },
  { method: "get", path: "/skill", operationId: "skill.list", summary: "스킬 목록", tag: "skill", response: "SkillList" },
  { method: "get", path: "/models", operationId: "model.list", summary: "모델 목록", tag: "model", response: "ModelList" },
  { method: "get", path: "/model", operationId: "model.listAlias", summary: "모델 목록 별칭", tag: "model", response: "ModelList", hidden: true },
  { method: "get", path: "/provider", operationId: "provider.list", summary: "공급자 목록", tag: "provider", response: "ProviderList" },
  { method: "get", path: "/provider/auth", operationId: "provider.auth", summary: "공급자 인증 방법", tag: "provider", response: "Json" },
  { method: "post", path: "/provider/{providerID}/oauth/authorize", operationId: "provider.oauth.authorize", summary: "OAuth 인증 시작", tag: "provider", params: ["providerID"], body: "Json", response: "Json" },
  { method: "post", path: "/provider/{providerID}/oauth/callback", operationId: "provider.oauth.callback", summary: "OAuth 인증 완료", tag: "provider", params: ["providerID"], body: "Json", response: "Json" },
  { method: "put", path: "/auth/{providerID}", operationId: "auth.set", summary: "공급자 자격 증명 저장", tag: "provider", params: ["providerID"], body: "Auth", response: "Json" },
  { method: "delete", path: "/auth/{providerID}", operationId: "auth.remove", summary: "공급자 자격 증명 삭제", tag: "provider", params: ["providerID"], response: "Json" },
  { method: "get", path: "/file", operationId: "file.list", summary: "디렉터리 목록", tag: "file", query: ["path"], response: "FileList" },
  { method: "get", path: "/file/content", operationId: "file.content", summary: "파일 내용", tag: "file", query: ["path"], response: "FileContent" },
  { method: "get", path: "/file/status", operationId: "file.status", summary: "수정 파일 상태", tag: "file", response: "FileStatus" },
  { method: "get", path: "/find", operationId: "find.text", summary: "텍스트 검색", tag: "find", query: ["pattern", "include"], response: "FindText" },
  { method: "get", path: "/find/file", operationId: "find.files", summary: "파일 이름 검색", tag: "find", query: ["query", "limit"], response: "FileList" },
  { method: "get", path: "/find/symbol", operationId: "find.symbols", summary: "심볼 검색", tag: "find", response: "FindText" },
  { method: "get", path: "/session", operationId: "session.list", summary: "세션 목록", tag: "session", query: ["limit", "search", "directory"], response: "SessionList" },
  { method: "post", path: "/session", operationId: "session.create", summary: "세션 생성", tag: "session", body: "SessionCreate", response: "Session", status: 201 },
  { method: "get", path: "/session/status", operationId: "session.status", summary: "세션 상태", tag: "session", response: "SessionStatus" },
  { method: "get", path: "/session/{id}", operationId: "session.get", summary: "세션 조회", tag: "session", params: ["id"], response: "Session" },
  { method: "delete", path: "/session/{id}", operationId: "session.delete", summary: "세션 삭제", tag: "session", params: ["id"], response: "Json" },
  { method: "get", path: "/session/{id}/message", operationId: "session.messages", summary: "메시지 목록", tag: "session", params: ["id"], query: ["limit"], response: "MessageList" },
  { method: "get", path: "/session/{id}/message/{messageID}", operationId: "session.message.get", summary: "메시지 조회", tag: "session", params: ["id", "messageID"], response: "Message" },
  { method: "post", path: "/session/{id}/message", operationId: "session.prompt", summary: "프롬프트 실행", tag: "session", params: ["id"], body: "Prompt", response: "Message" },
  { method: "post", path: "/session/{id}/prompt_async", operationId: "session.prompt.async", summary: "프롬프트 비동기 실행", tag: "session", params: ["id"], body: "Prompt", noContent: true },
  { method: "post", path: "/session/{id}/abort", operationId: "session.abort", summary: "실행 중단", tag: "session", params: ["id"], response: "Json" },
  { method: "post", path: "/session/{id}/fork", operationId: "session.fork", summary: "세션 분기", tag: "session", params: ["id"], body: "SessionFork", response: "Session", status: 201 },
  { method: "get", path: "/session/{id}/children", operationId: "session.children", summary: "하위 세션 목록", tag: "session", params: ["id"], response: "SessionList" },
  { method: "get", path: "/session/{id}/todo", operationId: "session.todo", summary: "할 일 목록", tag: "session", params: ["id"], response: "TodoList" },
  { method: "get", path: "/session/{id}/permission", operationId: "session.permission", summary: "세션 승인 요청", tag: "permission", params: ["id"], response: "PermissionList" },
  { method: "get", path: "/permission", operationId: "permission.list", summary: "승인 요청 목록", tag: "permission", query: ["sessionID"], response: "PermissionList" },
  { method: "post", path: "/permission/{requestID}/reply", operationId: "permission.reply", summary: "승인 응답", tag: "permission", params: ["requestID"], body: "PermissionReply", response: "PermissionReplyResult" },
  { method: "get", path: "/tui/control/next", operationId: "tui.control.next", summary: "다음 TUI 제어 요청", tag: "tui", response: "Json" },
  { method: "post", path: "/tui/control/response", operationId: "tui.control.response", summary: "TUI 제어 응답", tag: "tui", body: "Json", response: "Json" },
  { method: "post", path: "/tui/append-prompt", operationId: "tui.appendPrompt", summary: "입력줄에 텍스트 추가", tag: "tui", body: "TuiText", response: "Json" },
  { method: "post", path: "/tui/submit-prompt", operationId: "tui.submitPrompt", summary: "입력 제출", tag: "tui", response: "Json" },
  { method: "post", path: "/tui/clear-prompt", operationId: "tui.clearPrompt", summary: "입력 지우기", tag: "tui", response: "Json" },
  { method: "post", path: "/tui/execute-command", operationId: "tui.executeCommand", summary: "TUI 명령 실행", tag: "tui", body: "TuiCommand", response: "Json" },
  { method: "post", path: "/tui/show-toast", operationId: "tui.showToast", summary: "토스트 표시", tag: "tui", body: "TuiToast", response: "Json" },
  { method: "post", path: "/tui/publish", operationId: "tui.publish", summary: "TUI 이벤트 발행", tag: "tui", body: "Json", response: "Json" },
  { method: "post", path: "/tui/select-session", operationId: "tui.selectSession", summary: "세션 선택", tag: "tui", body: "TuiSelectSession", response: "Json" },
  { method: "post", path: "/tui/open-help", operationId: "tui.openHelp", summary: "도움말 열기", tag: "tui", response: "Json" },
  { method: "post", path: "/tui/open-sessions", operationId: "tui.openSessions", summary: "세션 목록 열기", tag: "tui", response: "Json" },
  { method: "post", path: "/tui/open-themes", operationId: "tui.openThemes", summary: "테마 목록 열기", tag: "tui", response: "Json" },
  { method: "post", path: "/tui/open-models", operationId: "tui.openModels", summary: "모델 목록 열기", tag: "tui", response: "Json" },
  { method: "get", path: "/api/model", operationId: "v2.model.list", summary: "v2 모델 목록", tag: "v2", response: "ModelList" },
  { method: "get", path: "/api/provider", operationId: "v2.provider.list", summary: "v2 공급자 목록", tag: "v2", response: "ProviderList" },
  { method: "get", path: "/api/provider/{id}", operationId: "v2.provider.get", summary: "v2 공급자 조회", tag: "v2", params: ["id"], response: "Provider" },
  { method: "get", path: "/api/session", operationId: "v2.session.list", summary: "v2 세션 목록", tag: "v2", query: ["search", "directory", "path", "workspace", "roots", "start", "limit", "order", "cursor"], response: "V2SessionPage" },
  { method: "post", path: "/api/session/{id}/prompt", operationId: "v2.session.prompt", summary: "v2 프롬프트 실행", tag: "v2", params: ["id"], body: "Prompt", response: "V2Message" },
  { method: "get", path: "/api/session/{id}/message", operationId: "v2.session.messages", summary: "v2 메시지 목록", tag: "v2", params: ["id"], query: ["limit", "order", "cursor"], response: "V2MessagePage" },
  { method: "get", path: "/api/session/{id}/context", operationId: "v2.session.context", summary: "v2 컨텍스트 메시지", tag: "v2", params: ["id"], response: "V2MessageList" },
  { method: "post", path: "/api/session/{id}/wait", operationId: "v2.session.wait", summary: "v2 실행 대기", tag: "v2", params: ["id"] },
  { method: "post", path: "/api/session/{id}/compact", operationId: "v2.session.compact", summary: "v2 압축", tag: "v2", params: ["id"] },
]

const SCHEMAS: Record<string, unknown> = {
  Json: { type: "object", additionalProperties: true },
  Health: { type: "object", properties: { healthy: { type: "boolean" }, version: { type: "string" }, pid: { type: "number" } }, required: ["healthy", "version"] },
  Config: { type: "object", properties: { inbound: { type: "string", enum: ["accept", "hold", "refuse"] }, thinking: { type: "string", enum: ["show", "hide"] } }, additionalProperties: true },
  Paths: { type: "object", additionalProperties: { type: "string" } },
  Event: { type: "string", description: "text/event-stream" },
  AgentList: { type: "array", items: { $ref: "#/components/schemas/Agent" } },
  Agent: { type: "object", properties: { name: { type: "string" }, description: { type: "string" }, mode: { type: "string" } }, additionalProperties: true },
  SkillList: { type: "array", items: { type: "object", additionalProperties: true } },
  ModelList: { type: "object", additionalProperties: true },
  Provider: { type: "object", additionalProperties: true },
  ProviderList: { type: "object", properties: { all: { type: "array", items: { $ref: "#/components/schemas/Provider" } }, default: { type: "object" }, connected: { type: "array", items: { type: "string" } } }, additionalProperties: true },
  Auth: { type: "object", properties: { type: { type: "string", enum: ["api", "oauth", "wellknown"] } }, additionalProperties: true },
  FileList: { type: "array", items: { $ref: "#/components/schemas/FileNode" } },
  FileNode: { type: "object", properties: { name: { type: "string" }, path: { type: "string" }, absolute: { type: "string" }, type: { type: "string", enum: ["file", "directory"] }, ignored: { type: "boolean" } }, required: ["name", "path", "type"] },
  FileContent: { type: "object", properties: { type: { type: "string" }, content: { type: "string" } }, required: ["type", "content"] },
  FileStatus: { type: "array", items: { type: "object", properties: { path: { type: "string" }, status: { type: "string" }, added: { type: "number" }, removed: { type: "number" } } } },
  FindText: { type: "array", items: { type: "object", additionalProperties: true } },
  Session: { type: "object", properties: { id: { type: "string" }, title: { type: "string" }, time: { type: "object", additionalProperties: { type: "number" } } }, additionalProperties: true },
  SessionList: { type: "array", items: { $ref: "#/components/schemas/Session" } },
  SessionCreate: { type: "object", properties: { title: { type: "string" }, agent: { type: "string" }, directory: { type: "string" } }, additionalProperties: true },
  SessionFork: { type: "object", properties: { messageID: { type: "string" } }, additionalProperties: true },
  SessionStatus: {
    type: "object",
    additionalProperties: {
      type: "object",
      properties: {
        type: { type: "string", enum: ["idle", "busy", "error"] },
        turnOutcome: { type: "string", enum: TURN_OUTCOMES },
        error: { type: "string" },
      },
    },
  },
  Message: { type: "object", properties: { info: { type: "object", additionalProperties: true }, parts: { type: "array", items: { type: "object", additionalProperties: true } } }, additionalProperties: true },
  MessageList: { type: "array", items: { $ref: "#/components/schemas/Message" } },
  Prompt: { type: "object", properties: { prompt: { oneOf: [{ type: "string" }, { type: "object", additionalProperties: true }] }, agent: { type: "string" }, model: { type: "string" } }, additionalProperties: true },
  TodoList: { type: "array", items: { type: "object", additionalProperties: true } },
  PermissionList: { type: "array", items: { $ref: "#/components/schemas/Permission" } },
  Permission: { type: "object", properties: { id: { type: "string" }, sessionID: { type: "string" }, permission: { type: "string" }, title: { type: "string" }, createdAt: { type: "number" } }, required: ["id", "sessionID"] },
  PermissionReply: { type: "object", properties: { reply: { type: "string", enum: ["once", "always", "reject"] }, approved: { type: "boolean" } }, additionalProperties: true },
  PermissionReplyResult: { type: "object", properties: { ok: { type: "boolean" }, requestID: { type: "string" }, sessionID: { type: "string" } } },
  TuiText: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  TuiCommand: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
  TuiToast: { type: "object", properties: { message: { type: "string" }, variant: { type: "string", enum: ["info", "success", "warning", "error"] }, title: { type: "string" }, duration: { type: "number" } }, required: ["message", "variant"] },
  TuiSelectSession: { type: "object", properties: { sessionID: { type: "string" } }, required: ["sessionID"] },
  V2SessionPage: { type: "object", properties: { items: { type: "array", items: { $ref: "#/components/schemas/Session" } }, cursor: { type: "object", additionalProperties: { type: "string" } } } },
  V2Message: { type: "object", properties: { id: { type: "string" }, type: { type: "string" }, time: { type: "object", additionalProperties: { type: "number" } } }, additionalProperties: true },
  V2MessageList: { type: "array", items: { $ref: "#/components/schemas/V2Message" } },
  V2MessagePage: { type: "object", properties: { items: { $ref: "#/components/schemas/V2MessageList" }, cursor: { type: "object", additionalProperties: { type: "string" } } } },
}

const TAGS = ["global", "event", "agent", "skill", "model", "provider", "file", "find", "session", "permission", "tui", "v2"]

export function openapiDocument(version: string): OpenApiDocument {
  const paths: OpenApiDocument["paths"] = {}
  for (const item of OPERATIONS) {
    if (item.hidden) continue
    const pathItem = (paths[item.path] ??= {})
    const parameters = [
      ...(item.params ?? []).map((name) => ({
        name,
        in: "path",
        required: true,
        schema: { type: "string" },
      })),
      ...(item.query ?? []).map((name) => ({
        name,
        in: "query",
        required: false,
        schema: { type: "string" },
      })),
    ]
    pathItem[item.method] = {
      operationId: item.operationId,
      summary: item.summary,
      tags: [item.tag],
      ...(parameters.length > 0 ? { parameters } : {}),
      ...(item.body ? { requestBody: { required: true, content: json(item.body) } } : {}),
      responses: item.noContent
        ? noContent
        : item.method === "post" && !item.body && !item.response
          ? noContent
          : ok(item.response, item.status),
    }
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "croakcode-next",
      version,
      description: "croakcode-next serve API. 업스트림 SDK 생성기가 읽을 수 있는 최소 OpenAPI 계약이다.",
    },
    servers: [{ url: "http://127.0.0.1:4096" }],
    tags: TAGS.map((name) => ({ name })),
    paths,
    components: {
      securitySchemes: {
        basic: { type: "http", scheme: "basic" },
        bearer: { type: "http", scheme: "bearer" },
      },
      schemas: SCHEMAS,
    },
  }
}

/** 업스트림 generate 명령처럼 각 작업에 SDK 호출 예시를 붙인다. */
export function withCodeSamples(document: OpenApiDocument): OpenApiDocument {
  for (const item of Object.values(document.paths)) {
    for (const operation of Object.values(item) as Array<Record<string, unknown>>) {
      const id = typeof operation.operationId === "string" ? operation.operationId : null
      if (!id) continue
      operation["x-codeSamples"] = [
        {
          lang: "js",
          source: [
            `import { createOpencodeClient } from "@croakcode/sdk"`,
            ``,
            `const client = createOpencodeClient()`,
            `await client.${id}({`,
            `  ...`,
            `})`,
          ].join("\n"),
        },
      ]
    }
  }
  return document
}
