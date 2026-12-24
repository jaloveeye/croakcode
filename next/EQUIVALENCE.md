# `next/` ↔ 기존 croakcode 동등성 매트릭스

이 문서는 **독립 CLI 시제품 `next/`가 기존 croakcode(`upstream/`, opencode fork 본체)와
"동일한 사용성"을 보장하는지**를 기능 항목별로 근거와 함께 정리한다.

기준(a): **기존 croakcode TUI/CLI 사용자 경험과 동일한가.**

> **살아있는 목표·현황·우선순위 문서는 [`GOAL.md`](./GOAL.md)다.** 이 문서는 상세 증거 매트릭스이며,
> `next/` 기능을 바꾸면 `GOAL.md`를 먼저 갱신한 뒤 이 문서의 해당 행을 맞춘다.

## 한 줄 결론

**아니다.** `next/`는 기존 croakcode의 부분집합 프로토타입이며, 이번 작업
(세션 간 메시징·`/croak` 브로드캐스트 + TUI, 인증/토큰 갱신, 위임 태스크 영속·감사·백그라운드·취소, 프로젝트/워크스페이스 레지스트리, TUI 프로젝트 전환, 워크스페이스/전역 승인 규칙)으로
**추가된 기능**이 있는 반면, 명령·도구·세션 관리의 나머지와 위임의 고급 경로 등 사용자 경험의 상당 부분은 **미구현**이다. 기존 croakcode와
"동일 사용성"을 보장하려면 아래 "동등성 도달 로드맵"이 필요하다.

이번 PR이 실제로 보장하는 것:

- `next/` 시제품의 기존 `run` 동작에 **회귀 없음**(테스트로 검증).
- `next/` 시제품에 **세션 간 메시징**, **전체화면 TUI**, **에이전트 역할 선택(`/agents`)**,
  **`task` 위임(한 턴 다중 호출·병렬 실행, 영속 태스크·감사·재개·백그라운드·취소)**, **슬래시 커맨드(`/init`, `/review`, `/tasks`, 사용자 `.md`, MCP 프롬프트)**,
  **LSP 설정·루트 자동 감지**, **`.croakcode` 플러그인 로딩(훅·도구, 신뢰 옵트인)·`plugin` 설치 CLI**,
  **MCP 서버(local stdio·원격 Streamable HTTP) 도구·리소스·프롬프트**를 추가.
- 위 사실 외의 "기존 croakcode 동등성"은 **보장하지 않음**.

## 근거 출처

| 구분 | 근거 |
|---|---|
| 기존 CLI 명령 | `upstream/packages/opencode/src/index.ts` (`.command(...)` 24개) |
| 기존 도구 | `upstream/packages/opencode/src/tool/` (실 도구 약 20개) |
| 기존 슬래시 명령 | `upstream/packages/opencode/src/command/index.ts` (`init`, `review` + `.croakcode/command/*.md`) |
| 기존 TUI 기능 | `upstream/packages/opencode/src/cli/cmd/tui/routes/session/index.tsx`, `.../component/prompt/index.tsx` |
| 기존 resume/run 옵션 | `upstream/packages/opencode/src/cli/cmd/resume.ts`, `.../run.ts` |
| `next/` 기능 | `next/cli.ts`, `next/session.ts`, `next/server.ts`, `next/web.ts`, `next/attach.ts`, `next/acp.ts`, `next/agents.ts`, `next/instructions.ts`, `next/config.ts`, `next/chat.ts`, `next/commands.ts`, `next/lsp.ts`, `next/mcp.ts`, `next/plugins.ts`, `next/plugin-install.ts`, `next/plugin-spec.ts`, `next/jsonc-edit.ts`, `next/tui.ts`, `next/store.ts`, `next/scan.ts`, `next/templates/*.txt` |

## 1. CLI 명령

| 기존 croakcode | `next/` | 상태 |
|---|---|---|
| (기본 TUI 실행) | 인자 없이 TTY에서 실행하면 `session` TUI, 비TTY는 사용법. 명령이 아닌 첫 인자는 업스트림 `$0 [project]`처럼 기본 TUI의 프로젝트 경로/옵션으로 전달된다. `tui-thread [project] [--model] [--agent] [--prompt] [--continue\|--session] [--fork] [--dangerously-skip-permissions]`는 같은 TUI의 업스트림 호환 별칭이다. `session [--name] [--agent <역할>] [--model <별칭>] [--prompt] [--tui\|--no-tui]` (자체 TUI, 상태줄에 모델·수준) | ✅ 기본 진입 동등(무인자 TTY), `tui-thread`는 △(별도 Worker 스레드 없음), TUI 품질은 △ |
| `run` | `run [--format default\|text\|json\|final-json\|trace-json] [--agent] [--model\|-m] [--variant] [--thinking] [--check] [--attach] [--file\|-f] [--continue\|-c] [--session\|-s] [--fork] [--title] [--dir] [--yes] <프롬프트>` — 세션 도구·이력, `json` 줄 단위 이벤트·`final-json` 최종 객체, 이어가기·포크·텍스트 파일 첨부. 기존 `run <filename> [prompt]`는 파일 요약 호환 모드 | △ 원격 attach·MCP/플러그인 옵션 차이 |
| `resume`(`--last/--session/--list/--max-count/--fork/--model/--agent`) | `resume [--last\|-l\|--session\|-s <id>\|--list\|--fork] [--max-count\|-n <n>] [--format table\|json] [--project <경로>\|--all] [--fork [--at <n>]] [--agent <역할>] [--model\|-m <별칭>] [--prompt <문장>] [--dangerously-skip-permissions]` — 기본 `--last/--list`는 현재 프로젝트 범위, `--all`은 전체 (run·기존 croakcode DB 이력 포함) | △ |
| `session list/delete/timeline` | `session list [--max-count] [--format table\|json]`, `session timeline [id\|--last] [--limit] [--tree] [--format]`, `session delete <id>` (legacy DB가 있으면 새 세션·메시지를 자동 mirror, `CROAKCODE_LEGACY_WRITE=0`이면 끔) | ✅ |
| `serve` | `serve [--port <n>] [--hostname <주소>] [--cors <origin,...>]` — 헤드리스 HTTP API(health/path/config/agent/skill/models/session 목록·생성·조회·삭제·message·prompt_async(텍스트·이미지 file 파트)·abort·todo·fork·셸 권한 조회/응답, `CROAKCODE_SERVER_PASSWORD` Basic 인증) | △ |
| `web` | `web [--port <n>] [--hostname <주소>] [--cors <origin,...>] [--no-open]` — 세션 목록·메시지 조회·프롬프트 전송·승인 배너·세션 중단/삭제를 제공하는 자체 포함 웹 UI와 API 서버, 브라우저 자동 실행 | △ |
| `acp` | `acp [--cwd <경로>]` — stdio ndjson JSON-RPC ACP 서버. `initialize`·`session/new/load/resume/list/prompt/cancel/close/fork/set_model`, 이력 재생·이미지/embedded resource 프롬프트, 범위별 `session/request_permission` 승인 | △ |
| `attach` | `attach <url> [--session <id>\|--continue] [--fork] [--dir <경로>] [--password <암호>] [--username <이름>] [--tui\|--no-tui]` — 실행 중인 서버 세션에 TUI/REPL로 붙고, 이력·프롬프트·세션 전환·목록·포크·todo·태스크·상태·`/compact`·이미지 첨부를 원격 API로 다룬다 | △ |
| `export`, `import` | `export [id] [--sanitize] [--format v1\|v2]`, `import <file\|url>` (next/ JSON + upstream v2, 공유 URL; 중복 id는 거부) | △ |
| `models` | `models [--format table\|json]` — `GET /v1/croak/models`의 별칭·화면 이름·추론 수준·한도, 실패 시 마지막 캐시 | ✅ |
| `providers` | `providers list [--format table\|json]`, `providers login [<공급자>] [--provider <id>] [--method <번호>] [--key <키>] [--url <주소>] [--code <코드>] [--no-browser] [--json]`, `providers logout [<공급자>] [--provider <id>] [--json]` (별칭 `auth`) — 게이트 자격 증명 파일·로그인 상태·환경 변수와 플러그인 `auth`/`provider` 훅 공급자. 게이트는 PKCE 확인 코드, 플러그인은 선언한 OAuth/API 키 방법으로 로그인. 모델 변형은 추론 수준(`/model <별칭> <수준>`, `/provider` variants)으로 노출 | △ 게이트 단일 공급자(의도적 범위), 플러그인 공급자 모델 라우팅 없음 |
| `agent`, `plugin`, `db` | `agent list`, `agent create`(markdown 생성·권한 지정), `db path/migrate/<query>`, `plugin <module> [--global\|--force]` (별칭 `plug`), 세션 `/plugins` (플러그인 로딩·설치) | △ |
| `mcp` | `mcp list [--format table\|json]`, `mcp add <이름> (--command <명령>\|--url <주소>) [--global\|--file <경로>] [--oauth\|--no-oauth] [--client-id <id>] [--client-secret <비밀>] [--scope <범위>] [--callback-port <포트>] [--redirect-uri <주소>] [--header <이름: 값>] [--env <이름=값>] [--timeout <ms>] [--force] [--json]`, `mcp auth [list] [<이름>] [--no-browser] [--force] [--callback-port <포트>] [--json]`, `mcp logout [<이름>\|--all] [--json]`, `mcp debug <이름> [--json]` — 설정 쓰기·연결/OAuth 상태·PKCE 인증·자격 증명 삭제·토큰 원문 없는 진단, 세션 `/mcp` | △ 프로젝트 설정은 신뢰 옵트인 필요, OAuth는 원격 서버만 |
| `github`, `pr` | `pr <번호> [--branch <이름>] [--no-session] [--agent <역할>] [--model <별칭>]` — `gh pr checkout`, cross-repo 포크 원격·추적, PR 본문 공유 URL import 후 재개. `github install [--path] [--command] [--force] [--stdout]` — 코멘트 트리거 워크플로 생성(id-token 권한 포함), `github run [--comment] [--create-pr] [--use-github-token\|--token <토큰>] [--event] [--event-name] [--prompt] [--mentions] [--head/--base/--title] [--dry-run]` — `/croak`·`/oc`·`/opencode` 코멘트를 프롬프트로 실행하고 App 토큰을 교환해 결과 코멘트/PR을 게시 | △ 토큰 캐시·재시도/레이트리밋 세부 처리 없음 |
| `debug` | `debug paths/info/config/startup/skill`, `debug agent <역할>` (인증 없이 경로·환경·설정 요약·시작 시간·스킬/에이전트 정의 JSON) | △ |
| `uninstall` | `uninstall [--keep-config] [--keep-data] [--binary <경로>] [--dry-run] [--force]` — 데이터·설정·캐시·상태와 설치본 실행 파일(`~/.local/share/croakcode*/croakcode*`) 제거 | △ |
| `upgrade` | `upgrade [--check] [--json]` — 게이트 매니페스트 확인·캐시, SHA-256/아카이브 검증, 원자적 교체·롤백(릴리스 설치본 전용) | △ |
| `generate` | `generate` — serve API의 OpenAPI 3.1 문서와 작업별 `x-codeSamples`를 출력 | △ prettier 포맷·SDK 생성 파이프라인 없음 |
| `console` | `console login [url] [--no-browser] [--json]`, `logout [email] [--json]`, `switch [--org <id>] [--json]`, `orgs [--json]`, `open [--json]` — device-code 로그인, `console.json`(0600) 계정 저장, 조직 조회/전환/브라우저 열기/로그아웃 | △ 업스트림 DB 대신 JSON, 다중 계정 동시 갱신 캐시 없음 |
| `stats` | `stats [--days <n>] [--project <경로>] [--json]` (세션/메시지/역할 + 토큰·비용·도구·모델별, cwd별 프로젝트 집계·필터) | △ |
| (completion) | `completion [bash\|zsh\|fish]` (정적 명령 목록) | △ |
| — | `sessions`(세션 목록), 세션 내부 `/send`·`/croak`(신규) | ＋ 신규 |
| — | (참고) standalone `send` 명령은 의도적 비활성(안내만 출력) | ✗ |

기존 `croakcode` 릴리스도 `next/`에서 만든다. `bun run package:release [targets...]`가 `next/version.ts`
버전으로 Bun compile(tar.gz/zip)과 `SHA256SUMS`, product `croakcode` manifest를 만들고, `scripts/install.sh`·
`install.ps1`이 `bin/croakcode`를 `~/.local/share/croakcode`·`~/.local/bin/croakcode`에, `config/`를
`~/.croakcode`에 설치한다. `croakcode upgrade`와 `uninstall`도 같은 설치 경로를 쓴다. `v*` 태그(하이픈 없는
버전)는 `release` CI가 GitHub Release로 게시한다. 실행 데이터는 기존 `croakcode.db`를 지우지 않도록 계속
`~/.local/share/croakcode-next`에 두고, 설치본의 `~/.croakcode` 전역 설정을 읽는다. `v0.7.0` 태그로
첫 실제 릴리스를 게시했고, 게시 자산의 체크섬·설치·에이전트 로드까지 확인했다. 별도 `croakcode-next`
시제품 채널(`package:next`, `install-next.sh`, `v*-next*` prerelease)은 그대로 유지한다.

`resume`은 `session`과 `run`에서 저장된 대화 이력을 모두 이어간다. `--fork`는 원본을 바꾸지 않고 새 세션에
메시지를 복제하며, `parent_id`로 원본을 기록한다. `--fork --at <n>`은 1부터 세는 n번째 메시지까지만 복제해
메시지 단위로 분기한다. 기존 croakcode의 `croakcode.db`(설치본) 또는 `croakcode-local.db`(소스 실행)의
`session`/`message`/`part`도 목록에 합쳐 읽고, 재개할 때 next DB로 가져온 뒤 원본은 그대로 둔다. 새 `session`도 시작과 동시에
`sessions.db`에 기록하고 종료 상태·에이전트·제목·undo/compact 이력을 남긴다. legacy DB(`croakcode.db`/`croakcode-local.db`)가 있으면
새 next 세션도 legacy `session`/`message`/`part`에 자동으로 mirror 한다. legacy에 없는 세션이면 부모/제목과 기존 이력을 seed 해
`session` 행까지 만들고, 이미 있으면 새 메시지만 append 한다. undo/redo는 기존 행의 접미사만 교체하고, compact는 세션 이력을
다시 쓴다. `CROAKCODE_LEGACY_WRITE=0`(또는 `false`/`no`/`off`)이면 동기화를 끈다. `session delete`는 next DB만 지우고 legacy 원본은 남긴다. 호환 DB가 없을 때 새 DB를 만들지는 않는다.
`--list`는 인증 없이 동작하고, 재개 시 원래 작업 디렉터리와 메시지 순서를 복원한다.

## 2. 도구(tool)

| 기존 croakcode | `next/ run` | `next/ session` | 상태 |
|---|---|---|---|
| `read` | ✅ | ✅ cwd 내 중첩 경로·큰 파일 줄 범위 읽기·16 KiB 반환 상한·8 MiB 탐색 상한 | △ 전체 읽기와 탐색 상한 차이 |
| `write`, `edit` | ✗ | ✅ cwd 내 상대 경로·64KB·permit | △ |
| `apply_patch` | ✗ | ✅ upstream `*** Begin Patch` 형식·다중 파일·permit | △ |
| `glob`, `grep` | △ 모델 도구 | ✅ 모델 `grep`은 ripgrep 정규식·8 MiB 이하 소스·경로 검증. 사용자 `/find`·리터럴 `/grep`·repo 캐시 경로 | △ 정규식 엔진 설치·include 문법·탐색 한도·정렬 차이 |
| `shell` | ✗ | ✅ 임의 argv·허용목록 밖 전용 승인 대화상자·전역/프로젝트/워크스페이스 단위 승인 규칙 영속·`/permissions deny` 편집·60초·출력 16KB·permit·턴 취소 시 모델 셸 종료 | △ 세부 규칙 차이. Windows는 직접 시작한 프로세스만 종료 |
| `task`(위임) | ✗ | △ 세션 내 `task`(역할·깊이 3·permit·정책·다중 호출 병렬) + `tasks`/`task_audit` 영속·`task_id` 재개·백그라운드·`/tasks` 취소/principal 폐기·도구 결정 감사·결과 전달 가드(CX-03)·원격 태스크 조회/취소 API·permit nonce 재사용 방지·run/grant 레지스트리·principal 발급/폐기·grant capability/만료·세션 루트 run(1세션 1활성)·실행 직전 정책∩principal∩부모 run∩모든 grant∩scope 검사·규칙 기반 capability/scope/constraint 상승 차단·위임 권한 전용 승인 대화상자 | △ 업스트림 delegation 레지스트리·조직 정책 레이어와 구조 차이 |
| `plan` | ✗ | △ `planner`가 구현 전환을 승인받아 `orchestrator`로 전환 | △ |
| `question` | ✗ | △ 사용자 선택지·직접 입력·복수 선택, REPL 텍스트 입력, TUI는 선택지·직접 입력 줄이 있는 대화상자 | △ |
| `todo` | ✗ | ✅ `todowrite` 세션별 JSON·`/todos`·상태줄 | △ |
| `skill` | ✗ | ✅ 프로젝트·전역 `SKILL.md` 탐색·`/skills`·시스템 프롬프트·`/<스킬명>` 슬래시 명령 | ✅ |
| `lsp` | ✗ | △ 확장자·설정 자동 감지, PATH 탐색, 프로젝트 루트 마커, permit, 정의/참조/hover/심볼/구현/호출 계층 | △ |
| `webfetch` | ✗ | △ http(s)·5MiB·마크다운/텍스트/HTML·사설망 차단 | △ |
| `websearch`, `mcp-websearch` | ✗ | △ Exa/Parallel MCP·SSE/JSON 응답. 게이트 실행 허가가 켜지면 모델 인자 전체 canonical args hash로 permit을 받고, 허가 실패 시 `UNRUN_RESULT`를 돌려 세션을 유지한다 | △ |
| MCP 서버 일반 도구·리소스·프롬프트 | ✗ | △ local stdio·원격 Streamable HTTP/레거시 SSE·OAuth, roots(`roots/list`·`ping` 응답, 기본 cwd, `notifications/roots/list_changed`), sampling(`CreateMessage`→세션 모델), `/mcp [auth\|logout\|reconnect\|read\|prompt]`, MCP 프롬프트를 `/<이름>`으로 실행, `mcp add/list/auth/logout/debug` CLI | △ 제공자·옵션 차이 |
| `repo_overview` | ✗ | △ cwd 내 로컬 디렉터리 요약·`/overview` | △ |
| `repo_clone` | ✗ | △ 원격 git 관리 캐시·read/glob/grep 절대 경로 | △ |
| — | — | `ListAgents`, `SendMessage`(신규) | ＋ 신규 |

`read`는 `run`에서 최상위 16KB 파일 하나를 읽고, `session`에서는 `cwd` 안의 중첩 상대 경로와 `offset`/`limit`
줄 범위를 지원한다. `repo_clone`이 만든 관리 캐시(`dataDir/repos`)의 절대 경로도 읽을 수 있지만, 그 밖의 절대
경로와 비밀 경로는 거부하며 심볼릭 링크는 실제 경로 기준으로 다시 검사한다.

`write`/`edit`은 `session`에서만 제공한다. `cwd` 밖 탈출·절대 경로·비밀 경로·`.git` 등 VCS 내부·심볼릭 링크를
거부하고, 쓰기는 64KB, 편집은 기존 `read` 상한(16KB) 파일만 다룬다. `edit`은 일치가 여러 곳이면 `replaceAll=true`가
필요하다. 두 도구 모두 서명된 execution permit을 먼저 통과해야 실제 파일을 건드린다.

`glob`/`grep`도 `session`에서만 모델 도구로 노출한다. 기존 탐색기와 같은 cwd 한정·비밀 경로/심볼릭 링크 제외·결과 수
상한을 그대로 따르고, permit의 `pattern`(및 `grep`의 `include`, 선택 `path`)으로 서명 검증한다. 선택 `path`는
`repo_clone` 캐시의 절대 경로를 받아 복제한 저장소를 탐색할 수 있다. `grep`은 대소문자를 구분하지 않는
부분 문자열 검색이며 파일당 16KB까지만 읽는다.

`shell`도 `session`에서만 제공한다. 셸을 거치지 않고 argv로 실행하며, `bun --version`, `bun test`,
`bun run test`, `bun run test:next`, `bun run test:e2e-tui`, `bun run build:next`, `npm test`와 **정확히 일치**하는
안전 허용목록은 승인 없이 실행한다. 그 밖의 명령은 TUI/REPL `[y/N]`, 서버 `POST /permission/:requestID/reply`,
ACP `session/request_permission`, `run --yes` 중 하나로 승인한 뒤에만 실행한다. cwd는 세션 디렉터리로 고정하고
60초 후 종료, stdout/stderr 각각 16KB 상한, 허용된 환경변수만 자식에게 전달한다. 승인 전에는 서명 permit을
요청하지 않으며, 승인 후 게이트 permit을 받아 실행한다.

`todowrite`는 모델이 세션의 할 일 목록을 갱신하게 한다. 목록은 `~/.local/share/croakcode-next/todos/<세션 id>.json`
(mode 600)에 원자적으로 저장하고, `/todos`와 TUI 상태줄(`1/3 todos`)에 반영한다. 항목 수 100, 본문 500자,
`pending`·`in_progress`·`completed`·`cancelled` 상태만 허용하며, 잘못된 입력은 저장하지 않고 도구 오류로 돌려준다.

`webfetch`는 http(s) URL만 받아 5MiB·120초 상한으로 가져온다. HTML은 기본적으로 제목·목록·링크를 남기는
마크다운으로 바꾸고, `text`/`html` 형식도 지원한다. 외부 내용에는 데이터로만 취급하라는 머리말을 붙이고,
로컬·사설 IP와 그렇게 해석되는 호스트 이름은 기본적으로 거부한다(테스트/개발은 `CROAKCODE_ALLOW_PRIVATE_FETCH=1`).
리다이렉트도 매 단계 같은 URL 검사를 거치며 최대 5회다. 인증서·프록시 설정은 Bun 기본 동작을 따른다.

`websearch`는 Exa(`mcp.exa.ai`) 또는 Parallel(`search.parallel.ai`) MCP에 JSON-RPC `tools/call`을 보낸다.
`CROAKCODE_WEBSEARCH_PROVIDER`/`PARALLEL_API_KEY`로 제공자를 고르며, Exa 키는 URL이 아니라 `x-api-key` 헤더로
보낸다. 결과는 JSON과 SSE를 모두 읽고, SSE 이벤트 블록의 여러 `data:` 줄도 개행으로 이어서 해석한다.
질의 1000자·결과 1~20·컨텍스트 1000~50000·25초 상한을 적용하고, 결과가 없으면 안내 문구를 돌려준다.
MCP 결과에 `isError: true`가 있으면 본문을 검색 결과로 쓰지 않고 검색 오류로 처리한다.

`repo_clone`은 GitHub `owner/repo`, `host/path`, git URL을 `dataDir/repos/<host>/<path>`에 깊이 100으로 복제한다.
로컬 경로·`file://`·IP/localhost·사설 DNS로 해석되는 호스트·자격 증명 포함 URL은 거부하고, 브랜치는 보수적으로
검증한다(내부 저장소는 `CROAKCODE_ALLOW_PRIVATE_REPO_CLONE=1`로 허용). DNS 확인에 실패하면 기본적으로
거부하며, SSH config 별칭처럼 의도적으로 해석되지 않는 호스트만 `CROAKCODE_ALLOW_UNRESOLVED_REPO_CLONE=1`로
허용한다. HTTPS 원격은 확인한 공인 IP를 `http.curloptResolve`로 고정하고 리다이렉트를 끄므로, 확인 후 다시
DNS를 조회하는 rebinding을 막는다. SSH/git 프로토콜과 명시적 프록시 설정에는 이 고정이 적용되지 않아 잔여 위험이
남는다. 캐시는 같은 경로 동시 호출을 `repo-clone:<localPath>` 키의 SHA-1 전역 잠금(`dataDir()/locks`)으로
직렬화한다. 잠금은 `meta.json`(token/pid/hostname)과 `heartbeat`를 두고 60초 stale·5분 대기·지수 백오프를 쓰며,
`.breaker`로 오래된 잠금 회수자를 하나로 제한하고 소유자 토큰이 맞을 때만 해제한다. 캐시 경로는 Windows 콜론
문제와 `host:port`/`host/port` 충돌을 피하려고 host를 URL 인코딩해 저장하고(업스트림의 `:` 분해와 의도적 차이),
clone은 임시 디렉터리에서 성공한 뒤 rename한다(실패 시 부분 캐시 방지). 캐시 루트와 하위 디렉터리 권한은 기존
디렉터리까지 0700으로 낮춘다. `refresh=true` 또는 브랜치 불일치 때 fetch/checkout/reset으로 갱신하며, reset
대상은 업스트림과 같이 요청 브랜치 → `origin/HEAD` → 현재 브랜치 → `HEAD` 순서다. 복제한 파일은
`read`/`glob`/`grep`에서 절대 경로로 읽을 수 있지만 `.git` 내부와 `.env`·자격 증명·클라우드 설정 계열 비밀
경로는 거부한다.

`lsp`는 파일 확장자에 맞는 고정 서버(typescript-language-server, pyright-langserver, gopls, rust-analyzer,
clangd, lua-language-server, vscode-*-language-server, yaml-language-server)를 띄워 정의/참조/hover/문서·워크스페이스
심볼/구현/호출 계층을 조회한다. 단독 도구 호출은 요청마다 initialize→didOpen→요청→shutdown→exit를 수행한다.
세션은 첫 요청에서 서버를 띄워 `LspManager`(root+서버 설정 키)에 보관하고, 같은 서버의 뒤 요청은 재사용하며
파일 내용이 바뀌면 didClose→didOpen으로 다시 연다. 세션 종료 시 열린 서버를 모두 shutdown→exit로 닫는다.
응답이 없으면 1초 뒤 강제 종료하며 10초 후 요청을 중단한다. rust-analyzer는 프로젝트 로드 전 위치 기반 요청이 빈 결과나
`ContentModified`를 돌려줄 수 있어 1.5초·3초 간격으로 재시도한다. gopls와 rust-analyzer의 전체 기능은 각각
Go/Cargo 툴체인이 PATH에 있어야 한다. 서버가 없으면 설치 힌트와 함께 오류를 돌려준다. 셸을 거치지 않고
PATH 또는 절대/상대 경로에서 실행 파일을 찾아 실행한다.

서버 표는 `.opencode/lsp.json`, 위로 올라가며 찾는 `.croakcode/lsp.json`, 전역
`~/.config/croakcode/lsp.json`·`~/.croakcode/lsp.json`, `CROAKCODE_LSP_CONFIG`(마지막 우선)로 확장·덮어쓸 수 있다.
항목은 `command`(배열), `extensions`, `languageId`, `env`, `initialization`, `disabled`를 받고, 같은 id로 내장
서버를 교체하거나 끌 수 있으며 최상위 `false`는 LSP 전체를 끈다. 설정 파일은 64KB·심볼릭 링크·NUL·잘못된 JSON을
거부하고, 실행 파일이 없거나 설정이 깨지면 도구 오류로 알린다. `CROAKCODE_DISABLE_GLOBAL_LSP=1`이면 전역 설정을
읽지 않는다.

복제한 저장소의 프로젝트 설정이 임의 프로세스를 실행하지 못하도록, 신뢰 옵트인(`CROAKCODE_TRUST_PROJECT_LSP=1`)이
없으면 프로젝트 설정의 `command`·`extensions`·`env`·`initialization`을 무시하고 `disabled`·`languageId`만 반영한다.
전역 설정과 `CROAKCODE_LSP_CONFIG`는 사용자가 직접 관리하는 값으로 보고 그대로 신뢰한다. 신뢰한 프로젝트에서도
`command`는 셸을 거치지 않는 argv 배열이며, `env`는 상속 환경 위에 덮어쓴다. `lsp` 호출도 다른 읽기/쓰기 도구처럼
게이트 모드에서 서명 permit을 요구하며, `developer-restricted` 역할은 `lsp`를 쓸 수 없다.

workspace root는 파일에서 위로 올라가 `tsconfig.json`·`go.mod`·`Cargo.toml`·`.git` 같은 서버별 마커를 찾고,
못 찾으면 세션 cwd로 돌아간다. 복제 캐시의 파일은 절대 경로로 열 수 있지만 root가 세션 밖이면 파일이 있는
디렉터리를 기준으로 삼는다. 설정의 `env`/`initialization`은 서버 프로세스와 initialize 요청에만 반영한다.

플러그인은 `~/.config/croakcode`·`~/.croakcode`와 위로 올라가며 찾는 `.croakcode`의 `plugin`/`plugins`
디렉터리에서 `.js`·`.mjs`·`.cjs`·`.ts`를 찾아 `server(input, options)` 또는 기본 export의 `server`를 부른다.
설정의 `plugin` 배열(문자열 또는 `[spec, options]`)도 같은 경로로 로드하며, 상대 경로는 그 설정 파일 기준으로
절대화한다. `plugin <module>`은 npm 패키지를 `~/.local/share/croakcode-next/packages/<spec>`에 격리 설치하고
`exports["./server"|"./tui"]`·`main`·`oc-themes`를 보고 `croakcode.jsonc`/`tui.jsonc`를 패치한다(JSONC 주석 보존,
`--global`, `--force`로 같은 패키지 버전 교체).
전역은 사용자가 관리하는 값으로 신뢰하고, 복제 저장소의 프로젝트 플러그인은 `CROAKCODE_TRUST_PROJECT_PLUGINS=1`이
없으면 import하지 않고 건너뛴다. `CROAKCODE_DISABLE_GLOBAL_PLUGINS=1`은 전역을 끄며, 같은 id(없으면 파일명)의
플러그인은 한 번만 실행한다. `config`, `event`, `chat.message`, `chat.params`, `chat.headers`, `permission.ask`, `command.execute.before`,
`tool.execute.before`, `tool.execute.after`와 플러그인 `tool`을 연결한다. 플러그인 도구는 내장 도구·다른 플러그인과
이름이 겹치면 거부하고, 역할·로컬 정책이 금지한 도구는 실행하지 않으며, `tool.execute.before`의 예외는 모델이 읽을
도구 오류가 된다. 플러그인 도구가 쓰기 승인을 요청하면(`ctx.ask`) 사용자 확인을 받고, 거부하면 실행하지 않는다. `chat.headers`는 `Authorization`·`Content-Type`·`x-croak-*` 같은 보호 헤더를 덮지 못한다. `/plugins`로 로드·
건너뜀·오류·도구·훅을 확인한다. `chat.message`는 사용자 본문을 바꾸고, `permission.ask`는 plugin 도구 승인을
사용자에게 묻기 전에 allow/deny로 결정한다. `event` 훅에는 `message.updated`·`message.part.updated`(`step-start`/`step-finish`, usage 토큰)·`session.idle`/`session.deleted`를 보내고, `experimental.session.compacting`(프롬프트/추가 맥락 교체)과 `experimental.compaction.autocontinue`(합성 계속 턴 on/off)를 `/compact`에 반영한다. `config` 훅이 `provider["litellm-head"].models`에 넣은 모델과 `provider` 훅이 `models()`로 돌려준 `ModelV2` 모델은 게이트 목록과 합치고, 게이트가 닿지 않으면 그 목록만으로 `/model`을 연다. `provider` 훅에는 저장된 자격 증명을 넘기고, 한 플러그인의 모델 목록 실패는 그 플러그인만 건너뛴다. `auth` 훅의 OAuth/API 키 방법은 CLI `providers login`과 서버 `POST /provider/:id/oauth/authorize|callback`에 연결하며, 성공 결과는 `auth.json`에 저장해 `/provider`의 `connected`에 반영한다. 저장된 자격 증명이 있으면 `auth.loader`를 호출해 돌려준 옵션을 `/provider` 공급자 `options`에 반영하고, loader 실패는 그 옵션만 건너뛴다. 서버의 API 방식 `authorize`는 업스트림처럼 `null`만 돌려주며 키 저장은 `/auth/:id` PUT이 맡는다. 모델 요청 직전에는 `experimental.chat.messages.transform`·`experimental.chat.system.transform`·`tool.definition`을 적용하되 저장 이력과 원본 도구 스키마는 바꾸지 않고, 스트림 완료 뒤 `experimental.text.complete`로 본문을 고친다. `shell.env`가 추가한 환경변수는 세션 셸 실행에만 병합하고 이름이 유효한 문자열만 받는다. 세션 종료 시 `dispose`를 호출하며, 한 플러그인의 실패는 다른 정리를 막지 않는다. `messages.transform`은 업스트림의 `{info, parts}` 대신 `next/` 내부 `Message` 배열을 받고, 플러그인 공급자의 모델 호출 라우팅은 아직 게이트 단일 공급자 범위다.

MCP 서버는 `.opencode/mcp.json`, 위로 올라가며 찾는 `.croakcode/mcp.json`, 전역
`~/.config/croakcode/mcp.json`·`~/.croakcode/mcp.json`, `CROAKCODE_MCP_CONFIG`(마지막 우선)에서 읽는다.
`{ mcp: ... }`·`{ servers: ... }`·`{ mcpServers: ... }` 또는 서버 이름을 바로 키로 둔 객체를 받고,
`local`(`command` 배열·`environment`/`env`·`timeout`)과 `remote`(`url`·`headers`·`oauth`·`timeout`, https, 루프백 http, 명시한 사설 IPv4 http)를
지원한다. 사설 IPv4(RFC 1918)의 http는 `allowInsecureHttp:true`와 `oauth:false`를 함께 적은 서버만 받는다. 토큰이 평문으로 오가므로 사내망에서만 쓴다. `oauth:false` 로 자동 인증을 끄고, 객체로 `clientId`/`clientSecret`/`scope`/`callbackPort`/`redirectUri`를 준다. 설정 파일은 64KB·심볼릭 링크·NUL·잘못된 JSON을 거부하고 항목 오류는 모아서 알린다. 프로젝트 설정은
`CROAKCODE_TRUST_PROJECT_MCP=1`이 없으면 읽지 않으며, `CROAKCODE_DISABLE_GLOBAL_MCP=1`은 전역 설정을 끄고
같은 경로가 상향 탐색에서 프로젝트 설정으로 다시 읽히지도 않게 한다. 프로젝트 설정 탐색은 repo root(`.git`이
있는 곳)에서 멈추고, repo 밖을 가리키는 경로나 root부터 설정 디렉터리까지 world-writable인 경로는 `unsafe`로
건너뛴다.
`mcp add`는 기본으로 프로젝트 `.croakcode/mcp.json`에, `--global`이면 로더가 읽는 전역 `mcp.json`에,
`--file`이면 지정 경로에 원자적으로 쓴다. 기존 `{mcp}`/`{servers}`/`{mcpServers}` 래퍼와 다른 항목을 보존하고
같은 이름은 `--force` 없이는 거부한다. `mcp list`는 설정·연결·OAuth 상태와 도구/리소스/프롬프트 수를,
`mcp auth list`·`mcp debug`는 토큰 원문 없이 자격 증명·만료·연결을 보여 준다. `mcp auth <서버>`는 세션 `/mcp auth`와
같은 PKCE 흐름을 CLI에서 수행하고, `mcp logout`은 `mcp-auth.json`의 해당 서버 자격 증명을 지운다.
`mcp` CLI의 표·오류 출력은 서버 유래 제어문자를 지우고, `mcp add`는 전송 방식과 맞지 않는 옵션 조합을 거부한다.
세션 시작 시 설정된 서버에 병렬로 붙어 `tools/list` 도구를 내장·플러그인 도구와 이름이 겹치지 않게 노출하고,
`tools/call` 결과의 text/image/audio/resource/structuredContent를 모델이 읽을 문자열로 바꾼다. 이어서
`resources/list`·`prompts/list`를 읽어 `/mcp`에 서버별 개수와 목록을 보여 주고, `/mcp read <서버> <uri>`는
`resources/read` 본문을, `/<프롬프트 이름> [인자...]`는 `prompts/get`을 실행해 현재 대화에 넣는다. 목록을
지원하지 않는 목록(`-32601`)은 조용히 건너뛰고(도구가 없는 리소스/프롬프트 전용 서버도 연결), 다른 목록
오류는 연결을 유지한 채 `/mcp` 오류로 남긴다. 리소스·프롬프트 본문은 각각 256KB, 전체 1MB/512KB로 자른다.
한 서버의 연결 실패는 다른 서버를 막지 않으며 `/mcp`로 설정·연결 상태·OAuth 상태·도구·리소스·프롬프트·건너뜀을 확인한다.
`initialize`는 `roots.listChanged=true` 능력을 알리고, 서버가 `roots/list`를 요청하면 기본 cwd(또는
`ConnectMcpOptions.roots`)를 돌려준다. `/workspaces add|remove`로 root가 바뀌면 연결된 모든 서버에
`notifications/roots/list_changed`를 보내고, 서버가 다시 `roots/list`를 요청하면 갱신된 목록을 준다. `ping`은
빈 결과로 응답한다. roots 응답은 stdio·Streamable HTTP 응답 스트림·레거시 SSE 모두에서 같은 방식으로 처리한다.
`ConnectMcpOptions.sample`이 있으면 `sampling` 능력을 알리고 서버의 `sampling/createMessage`를 세션 모델
호출로 처리한다. `systemPrompt`·메시지 content(텍스트/이미지 표기)와 `maxTokens`를 `chat/completions`에
전달하고, 응답 텍스트·모델명·`endTurn`을 돌려준다. 세션은 현재 모델·중단 신호를 쓰고, 콜백이 없거나
호출이 실패하면 JSON-RPC 오류로 응답한다. sampling 응답도 stdio·Streamable HTTP·레거시 SSE 공통 경로다.
그 밖의 서버→클라이언트 요청은 `-32601`로 거부한다.
MCP 호출은 croak-gate의 도구 permit 대상이 아니다. 플러그인 도구와 마찬가지로 서버 설정을 신뢰한 사용자
책임으로 두고, 읽기 전용 역할과 `tester`·`developer-restricted`는 MCP 도구를 받지 않으며 `developer`는
호출마다 사용자 승인을 받는다. 세션 정책에서 `mcp` 또는 노출된 도구 이름으로 막을 수도 있다.
원격 서버는 Streamable HTTP를 먼저 시도하고 실패하면 레거시 SSE(`event: endpoint` + 메시지 POST + 스트림 응답)로
폴백한다. 레거시 SSE endpoint 이 설정한 `timeout` 안에 오지 않으면 그 서버만 실패한다. 레거시 SSE는 이벤트와
미완성 버퍼를 각각 4MB로 제한해 오래 사는 스트림의 keepalive 누적이 요청 상한으로 오인되지 않게 한다. OAuth는 401 시 `needs_auth`로 표시하고 `/mcp auth <서버>`로 PKCE(S256)·동적 클라이언트 등록·
로컬 콜백(기본 `127.0.0.1:19876/mcp/oauth/callback`)을 수행한다. 콜백의 잘못된 `state`는 그 요청만 400으로
거부하고 인증은 계속 대기하며, IPv6 콜백 호스트와 `callbackPort` 범위를 검증한다. 메타데이터는 401 `WWW-Authenticate`의
`resource_metadata` URL을 먼저 쓰고, 없으면 `/.well-known/oauth-protected-resource`와 인증 서버
well-known(OIDC 포함) 순으로 찾는다. 토큰 요청은 메타데이터·등록 응답의
`token_endpoint_auth_methods_supported`에 따라 `client_secret_basic`/`client_secret_post`를 고르고,
인증 방식이 맞지 않아 401 이면 다른 방식으로 한 번 재시도한다. 토큰·클라이언트·토큰 endpoint는 configDir의
`mcp-auth.json`(mode 600, 서버 URL 함께 저장)에 두고 URL이 바뀌면 재사용하지 않는다. `mcp-auth.json` 쓰기는
`<file>.lock` 잠금(2초 대기, 10초 stale 회수)으로 여러 프로세스의 read-modify-write를 직렬화하고 임시 파일
rename으로 원자적으로 쓴다.
만료 60초 전 또는 401에서 refresh token으로 한 번 갱신한다. 인증이 끝나면 그 서버만 현재 세션에서
자동 재연결하고, `/mcp reconnect <서버>`로 수동 재연결, `/mcp logout <서버>`로 자격 증명 삭제를 한다.

`skill`은 `cwd`의 `.croakcode/skills`(또는 `skill`), `.claude/skills`, `.agents/skills`와 전역
`~/.claude/skills`, `~/.agents/skills`, `~/.config/croakcode/skills`, `CROAKCODE_SKILL_PATH`에서 `SKILL.md`를 찾는다.
프런트매터의 `name`·`description`을 읽고(없으면 디렉터리 이름), 64KB·심볼릭 링크·NUL·잘못된 이름은 건너뛴다.
세션 시작 시 사용 가능한 스킬을 시스템 프롬프트에 요약하고, `skill` 도구는 본문·기준 디렉터리·파일 목록(최대 10개)을
돌려준다. `/skills [이름]`으로 사용자가 직접 확인할 수 있고, 같은 이름의 명령이 없으면 `/<스킬명> [인자...]` 슬래시 명령으로
등록되어 스킬 본문을 `$ARGUMENTS`/`$1` 확장 후 대화로 보낸다. 전역 탐색은 `CROAKCODE_DISABLE_GLOBAL_SKILLS=1`로 끈다.

`repo_overview`는 `cwd` 안의 로컬 디렉터리만 요약한다. 생태계·의존성 파일·패키지 매니저·진입점·package.json
스크립트와 깊이 1~6(기본 3)의 구조 트리를 최대 200줄까지 보여준다. 절대 경로·상위 경로·비밀 경로·심볼릭 링크
디렉터리를 거부하며, `node_modules`/`dist`/`.git` 등은 건너뛴다. `/overview [디렉터리]`로 사용자가 직접 실행할 수 있다.
`repo_overview` 자체는 cwd 안 로컬 디렉터리만 요약한다. 원격 저장소는 `repo_clone`으로 캐시한 뒤
`read`/`glob`/`grep`의 절대 경로로 탐색한다.

`plan`은 `planner` 역할에서만 노출된다. 계획을 마친 뒤 구현 에이전트(`orchestrator`)로 전환할지
선택지를 물어 승인하면 역할을 바꾸고 `onAgent`로 이력에 저장한다. 이후 턴부터 파일 편집·셸 도구가 열린다.

`question`은 모델이 사용자에게 직접 묻고 응답을 도구 결과로 받는다. 질문은 1~5개, 선택지는 8개까지이며
번호·라벨·직접 입력과 복수 선택(`multiple`)을 지원한다. REPL은 입력 큐에서 다음 줄을 답으로 쓰고,
TUI는 질문·선택지·직접 입력 줄을 대화상자에 보여 주며 답을 `(나) [질문]`/`(사용자)`로 대화 기록에 남긴다.
관리 정책이 `question`을 금지하면 실행하지 않는다.

`apply_patch`는 upstream과 같은 `*** Begin Patch` … `*** End Patch` 형식만 받는다. `*** Add File:`,
`*** Update File:`(+`*** Move to:`), `*** Delete File:`를 지원하고, 수정 hunk는 `@@` 컨텍스트와 `+`/`-`/공백
접두사 줄로 구성한다. 컨텍스트는 정확 일치 → trailing 공백 무시 → 양끝 공백 무시 → 유니코드 구두점 정규화 순으로
찾고, `*** End of File`은 파일 끝부터 먼저 맞춘다. 모든 hunk의 경로·컨텍스트·크기를 먼저 검증하고 하나라도 실패하면
파일을 전혀 건드리지 않는다(검증 후 적용). 경로는 `write`와 같은 cwd 내부·비밀 경로·VCS 내부·심볼릭 링크 제한을
따르고, 추가/수정 결과는 64KB, 기존 파일 읽기는 16KB로 제한한다. 실행 전 `patchText` 해시로 서명된 permit을 받는다.

## 3. 세션 관리 / 영속

| 기존 croakcode | `next/` | 상태 |
|---|---|---|
| SQLite/WAL 다중 세션, 마이그레이션 | `sessions.db`(WAL, 컬럼 마이그레이션, 기존 `croakcode.db` 읽기·가져오기) | △ 부분 |
| 기존 DB 양방향 쓰기 | legacy DB가 있으면 새 next 세션·메시지를 자동 mirror, legacy 세션 append, undo/redo 접미사 교체·compact 전체 재작성, `CROAKCODE_LEGACY_WRITE=0`으로 해제 | ✅ |
| `resume --last/--session/--list`, 포크 | `resume --last/--session/--list/--fork [--at <n>]`(run 이력 포함), TUI로 이어가면 이전 사용자·assistant 대화와 도구 호출 이름을 로그에 다시 그림, 세션 정상 종료 시 `croakcode resume --session <id>` 안내 | △ |
| 세션 이력 영속 | `sessions.db`에 새 `session`·`run` 이력 저장, 포크 시 새 id로 복제·`parent_id` 기록, undo/compact 반영 | △ 최소 |
| 타임라인, 트리 분기 | `session timeline [id\|--last]`, `--tree`(세션 포크 계보), 세션 내 `/timeline`, `--fork --at`(메시지 순번 분기) | △ 계보는 세션 단위 |
| 압축(compact)/요약 | 없음 | △ `/compact [초점]` 이전 대화 요약·최근 두 턴 유지(session), 성공 턴 뒤 `compaction.at`(기본 80%) 초과 시 자동 실행. `contextLimit`이 `252K`/`1M` 표기와 모델 한도보다 우선하고 `/context [한도] [비율]`·`/context auto on|off`·`/context reset`으로 세션 중 조절 |
| undo/redo, revert | 없음 | △ 최근 턴 `/undo`·`/redo`(session, DB 반영, 도구가 바꾼 파일 스냅샷 복원)와 TUI `/revert`(사용자 턴 목록에서 고른 턴까지만 유지). 셸·외부 변경, 비텍스트/대용량 파일 제외 |
| 세션 공유(share) | `/share`·`/unshare` — 업스트림 croakcode와 같이 외부 공유 서버 업로드를 거부하고, 원격 공유가 없음을 알린다. TUI `session_share`/`session_unshare` 키바인드(기본 `none`)도 같은 명령을 보낸다 | ✅ |
| 세션 export/import | `export [id] [--sanitize] [--format v1\|v2]`, `import <file\|url>`(next/ JSON + upstream v2, 공유 URL) | △ |
| 세션 제목 | `sessions.db`의 `title` 컬럼. 첫 사용자 턴 뒤 모델에 제목 요약을 요청해 한 줄 제목을 만들고 TUI 사이드바·`session list`·v2/export·fork·legacy `session.title` mirror에 반영. 요약 실패 시 첫 사용자 문장으로 대체하며 `/title [제목]`로 수동 변경, 저장된 제목이 있으면 자동 생성을 건너뛴다 | ○ 제목 요약은 세션 모델 재사용 |
| 프로젝트/워크스페이스 | `project`/`workspace` 테이블에 git worktree·remote·추가 디렉터리를 영속하고 세션 시작 시 현재 디렉터리를 자동 등록한다. `/projects`·`/workspaces [list\|add <경로>\|remove <id>]`, `GET /project[/current]`·`POST /project/init`·`GET/POST /project/:id/workspace`·`GET/POST /project/:id/session`과 `DELETE /project/:id/workspace/:wid`로 노출한다. TUI `/projects` 선택은 현재 세션을 닫고 대상 worktree의 새 세션으로 이어지며, REPL은 `/projects switch <id>`를 쓴다. 일반 설정은 cwd부터 repo root까지 상위 디렉터리에서 상속한다 | △ 프로젝트 간 이력 연속성 없음 |
| 세션 간 메시징, 보류 큐, idle 구독 | `/send`, `/held`, `/notify` | ＋ 신규 |
| 세션 간 질문 브로드캐스트 | `/croak [질문\|@세션 질문\|view\|retry\|on\|off\|cancel\|clear]` — 살아 있는 다른 로컬 세션에 질문을 보내고 각 세션의 도구 없는 자동 답변을 모은다. 요청·응답은 `kind`/`requestID`로 연결하고 busy/시간 초과/오류/수신 거부를 답하며 질문은 32,000자로 제한한다. 요청·대상 상태는 `~/.local/share/croakcode-next/croak/`에 원자적으로 저장되어 재시작·`/rename` 뒤에도 이어지고, 75초 응답 제한 뒤 `/croak retry`가 실패 대상만 다시 보낸다. `POST /session/:id/croak`는 활성 세션이면 busy, 아니면 저장 이력 기반 답변을 주고 attach가 이 API로 원격 질문에 답한다 | ＋ 신규 (브로드캐스트는 로컬 peer, 원격 답변은 서버 API) |

파일 복구는 사용자 턴마다 `write`·`edit`·`apply_patch`(이동 대상 포함)가 처음 건드리는 파일의 이전 내용을
`~/.local/share/croakcode-next/snapshots/<세션 id>.json`에 남긴다. 저장 파일에는 세션 cwd를 함께 기록해 다른
작업 트리에서 복원하지 않고, 최근 50턴/8MB만 유지한다. `/undo`는 잘라낸 턴의 스냅샷을 최신 턴부터 적용해
기존 파일은 되돌리고 그 턴에서 새로 만든 파일은 지우며, `/redo`는 undo 직전에 캡처한 현재 상태로 다시 적용한다.
셸 명령·외부 편집기의 변경, 심볼릭 링크, 바이너리/쓰기 상한(64KiB) 초과 파일은 복구 대상이 아니다. `/compact`는
턴 번호가 바뀌므로 턴 스냅샷을 비운다.

## 4. TUI 사용성

| 기존 croakcode TUI | `next/` TUI | 상태 |
|---|---|---|
| 풀스크린 대화 UI | 상단 상태줄을 제거하고 입력창 아래 모델·variant·에이전트·경로·진행 시간과 승인 모드를 표시한다. 세션·프로젝트·진행 상태는 OSC 0 탭 제목에 두고 종료 시 복원한다. `/status`는 버전·세션·계정·연결·승인·최근 토큰·맥락·설정 파일을 보여 준다 (`next/tui.ts`, `next/config.ts`) | △ 터미널별 OSC 지원 차이 |
| 시작 안내(런치패드) | 여유 레이아웃은 옛 croakcode 홈처럼 개구리 로고(`▄▀▀▄▄▀▀▄`)+워드마크 옆 라벨 카드(모델·에이전트·디렉터리·세션)·소개(`터미널에서 대화로 코드를 고친다`)·`based on opencode`로 그리고 본문 세로 가운데 정렬하며, `AGENTS.md`/`CLAUDE.md`를 찾으면 지시문 힌트를 보여 준다. 새 로컬 세션에서 모델·에이전트·세션 id·작업 디렉터리·최근 세션(좁은 화면 2개·여유 레이아웃 3개, 28자 제한)·`?`/`/`/`@`/`!` 힌트를 보여 주고, 80칸 미만 큰 글꼴 터미널도 44×14 이상이면 개구리 4줄+워드마크를 텍스트 위에 보여 준다. 첫 글자를 입력해도 홈을 유지하고, 제출·사용자/모델/도구 대화·busy 전환 시 사라진다(세션 시작 로그와 플러그인 안내 같은 시스템성 안내만 있으면 유지 — 시작 직후 `(플러그인 건너뜀)` 경고가 홈을 지우던 문제 수정, 대화 로그 대신 `/logs`로 분리). 여유 레이아웃에서는 ↑/↓로 최근 세션을 골라(`❯`) Enter로 `Session.openSession`을 호출해 그 세션으로 다시 띄우고, Esc·입력으로 선택을 푼다. 현재 세션은 저장 id(`snapshotID`) 기준으로 제외한다. 이어가는 세션과 `choices`가 없는 원격 attach에는 표시하지 않으며 `--no-launchpad`/`launchpad:false`로 끈다 | △ 좁은 화면에서는 최근 세션 선택 불가 |
| 진행/중단 표시 | 대화창과 메타가 같은 밀리초 시계를 사용. 스트림에서 프리필·추론·응답·도구 호출/실행 상태를 구분하고 승인과 질문 대기를 표시한다. 답변 아래 단계별 소요 시간을 보여 주고 Esc로 요청과 실행 중인 모델 셸 명령을 취소한다 (`next/chat.ts`, `next/session.ts`, `next/shell.ts`, `next/turn-timing.ts`, `next/tui.ts`) | △ 이전판 정체 감지 및 재시도 카운트다운은 미구현 |
| 마크다운/구문 강조 | 여러 줄 응답을 줄 단위로 나누고 제목·굵게·인라인 코드·링크·인용·목록·구분선과 표를 렌더링한다. 표는 셀을 `│`로 잇고 구분선 다음 행을 헤더로 강조하며 `─` 구분선을 남긴다. 좁은 화면에서는 표 행을 다음 줄로 접어 모든 셀 내용을 보여 준다. 코드 펜스는 마크다운 기호를 보존하고 키워드·문자열·숫자·주석을 정규식으로 강조한다 | △ 중첩 목록·언어별 정밀 구문 강조 없음 |
| 목록 대화상자 | `/agents`·`/model`·`/skills`·`/mcp`·`/theme`·`/providers`·`/sessions` 입력 시 현재 항목과 설명을 목록으로 보여 주고 ↑/↓·j/k·PageUp/PageDown·휠·Enter·Esc로 고른다. 선택은 역할/모델 적용, 스킬 입력 삽입, MCP 재연결, 테마 즉시 적용으로 이어진다. `/providers`는 자격 증명 상태를 보여 주고 게이트 선택 시 `/login`을 실행해 확인 코드 입력 모드로 전환하며, `/sessions`는 저장 세션을 읽기 전용 타임라인 뷰어로, `/status`는 세션·토큰·비용·MCP·LSP·수정 파일을 읽기 전용으로 보여 준다. `/palette`·Ctrl+G는 주요 명령을 골라 입력줄에 채운다. 도구·셸·MCP·플러그인 승인은 전용 승인 대화상자에서 한 번 허용/세션 전체 허용/프로젝트 전체 허용/워크스페이스 전체 허용/모든 프로젝트에서 항상 허용/거부를 고르며 기본 선택은 거부다. Shift+Tab은 자동 승인을 켜고 끄며(대화상자 위에서도 동작, 대기 요청 즉시 once) 상태줄에 `· auto`를 표시하고 `/auto [on\|off]`로도 바꾼다. 위임 권한은 일시 판단이라 한 번 허용/거부만 고른다. `/projects`는 프로젝트 선택 대화상자로 새 세션을 열고, `/fork [메시지 번호]`는 현재 이력을 그 지점까지 새 세션 id로 복제해 TUI/REPL 호스트를 다시 띄우며, `/revert`는 사용자 턴 목록에서 고른 턴 이후를 되돌린다 | △ 공급자 전환(로그인만) 없음 |
| 메시지 복사 액션 | `/copy`(기본 전체)·`/copy last`(마지막 assistant)·`/copy all`로 본문을 클립보드에 복사하고 `messages_copy`/`session_copy` 키바인드(기본 `none`)를 지원한다. 세션은 마크다운 헤더·메시지 순번·도구 호출을 포함한 트랜스크립트와 `lastAssistantText()`를 공급하며, 비TUI `/copy`는 같은 본문을 출력한다. 메시지 되돌리기는 `/revert` 대화상자를 쓴다 | △ |
| 모델/에이전트 전환 | `/agents`로 에이전트를 바꾸고, `agent_cycle` 키바인드(기본 미바인딩)로 subagent를 건너뛰며 primary/all 역할을 순환한다. Tab은 입력 자동완성 수락(`completion_accept`, 기본 tab)에 쓰이고, `agentCycle: false`면 지정한 `agent_cycle` 키도 역할을 바꾸지 않는다 | △ 이전 역할 단축키 없음, 기본 키 없음 |
| 파일 멘션 `@` | 입력 중 `@질의`로 프로젝트 파일 후보를 최대 6개 보여 주고(파일명 시작/포함/경로 순), 방향키 선택·Tab/Enter 삽입·Esc 닫기를 지원한다. 삽입은 `@경로 ` 텍스트이며 목록은 1.5초 캐시한다. 제출 시 `@경로`를 `<file path>` 블록으로 바꿔 파일 내용을 프롬프트에 붙이며 파일당 256KB·전체 1MB·바이너리/NUL 파일은 건너뛰고, 실제 경로가 cwd 밖인 심볼릭 링크는 첨부하지 않는다 | △ 디렉터리 확장·라인 범위 없음 |
| 입력 자동완성 수락 | `/` 명령 메뉴는 `autocomplete: false`여도 항상 열고, Tab(`completion_accept`, 설정 가능)으로 인라인 `/` 명령·`@` 파일 후보를 수락한다. `autocomplete` 설정은 `@` 파일 후보와 응답 뒤 Tab 다음 행동 제안에만 적용하고, 슬래시 메뉴의 Tab 수락은 유지한다. assistant 응답에 MR·테스트·커밋·빌드·배포·리뷰·문서·질문·다음 단계 단서가 있으면 입력창에 다음 행동 제안을 흐리게 표시하고, 입력이 비었을 때 Tab으로 수락한다. 슬래시는 실행하지 않고 입력만 채우며, 후보가 없으면 탭 문자를 입력에 넣지 않는다. `keybinds.completion_accept: "none"`으로 끌 수 있다 (`next/follow-up.ts`, `next/tui.ts`) | △ 파일 경로 토큰·셸 히스토리 자동완성 없음 |
| thinking 모드 | 로컬에서는 답변 텍스트와 펼침 모드의 추론을 스트림 도착 시 표시한다. 완료한 답변은 추론 요약을 접고 펼칠 수 있다. 원격 attach는 단계와 완료된 메시지를 받는다 | △ 원격 답변 델타 미지원 |
| 셸 승인 UI | 허용목록 밖 `shell` 호출 시 TUI 전용 승인 대화상자에 명령 argv와 한 번 허용/세션 전체 허용/프로젝트 전체 허용/워크스페이스 전체 허용/모든 프로젝트에서 항상 허용/거부를 보여 주고(기본 거부, y/a/p/w/g/n 단축키, 요청 큐), 승인한 경우에만 permit 후 실행한다. 프로젝트 전체 허용은 cwd별, 워크스페이스 허용은 `ws:<디렉터리>` 범위, 전역 허용은 `*` 범위로 `approval_rules`에 저장돼 새 세션·ACP에도 적용된다. 승인 대화상자의 프로젝트/워크스페이스/전역 항상 거부는 같은 범위의 `deny` 규칙으로 저장하고, `/permissions [list\|remove <id>\|clear [project\|workspace\|global]]`와 `/permissions deny <권한> <패턴> [--project\|--workspace\|--global]`로 관리한다. REPL은 `[y/N]` 텍스트 승인으로 되돌아가며 서버/ACP/`run --yes`도 같은 승인 경로를 쓴다. TUI Shift+Tab 자동 승인 토글은 실행 중 세션 스위치(`setAutoApprove`)와 연결되고, 원격 attach는 TUI가 once로 응답한다 | △ 세부 규칙 차이 |
| 셸 모드 `!` | `!명령 [인자...]`을 argv로 파싱해 같은 승인·permit 경로로 실행. 모델을 호출하지 않고 파이프·리다이렉션·변수 확장은 지원하지 않는다 | △ |
| `$EDITOR` | Ctrl+X(설정 가능)로 `$VISUAL`/`$EDITOR`를 실행해 현재 입력을 임시 `.md`에서 편집하고 결과를 입력줄에 되돌린다. 실행 중 화면·raw 입력을 해제하고 종료 후 복구한다 | ✅ |
| 사이드바 | Tab(자동완성 메뉴가 있을 때는 수락, 없을 때 토글, 설정 가능)로 왼쪽 패널을 열고 닫고 `tui.json` `sidebar: true`로 기본 열 수 있다. 옛 croakcode 구성대로 대문자 구역(SESSION·CONTEXT·MCP·LSP·TODO·MODIFIED FILES)과 굵은 섹션 헤더+들여쓴 값(모델·에이전트·수신 규칙·피어·thinking, 마지막 턴 토큰/맥락 비율·누적 비용(USD), MCP 서버 상태, 연결된 LSP 목록, 할 일, 도구가 고친 파일 누적 추가/삭제 줄 수)을 위에 최근 메시지 3개·플러그인 `sidebar_content`를 덧붙여 그리고 하단에 `CroakCode <버전>`을 둔다. 폭은 여유 레이아웃 34칸/그 외 42칸이고 상태 변경을 즉시 반영하며 왼쪽 패널 위 휠로 사이드바를 스크롤한다(`next/tui.ts`, `next/tui-legacy.ts`, `next/tui-config.ts`) | ✅ |
| which-key | `?`(빈 입력) 또는 Ctrl+Alt+K(설정 가능)로 모든 키바인드와 설명을 전체화면 패널에 표시. ↑/↓·j/k·PgUp/PgDn 스크롤, `?`/q/esc/토글 키로 닫기 | ✅ |
| diff 뷰어 | `/diff [--staged] [경로...]` — git diff를 전체화면 뷰어로 열고 추가/삭제/헌크 줄에 색상 적용 | △ |
| 편집 컨텍스트 | `write`·`edit`·`apply_patch` 결과에 파일 경로·요약과 바뀐 줄 앞뒤 3줄 unified diff(최대 120줄/64KiB)를 붙이고 TUI에 추가/삭제 색상으로 표시 | △ |
| 프롬프트 stash | Ctrl+S 보관·Ctrl+P 복원·Ctrl+O 목록(JSONL, 최대 50개, 재시작 유지) | △ |
| 이미지 첨부/붙여넣기, 클립보드 | `/image <경로>\|list\|clear`, Ctrl+V 클립보드(png/jpeg/gif/webp, 5MiB, 메시지당 4개), Windows/WSL 경로(`C:\...`, `\\wsl$\...`)·`file://` URI·cwd 밖 절대 경로 자동 변환·첨부 — 다음 메시지에 `image_url` 파트로 전송 | △ |
| 테마/키바인드 설정 | `tui.json`(기본: `~/.local/share/croakcode-next/tui.json`, `CROAKCODE_TUI_CONFIG`로 변경) — 9개 내장 테마, `colors` 토큰 override, 동작별 `keybinds` 교체, `agentCycle`·`launchpad` on/off, JSON 주석 허용. `themes/*.json`은 업스트림 `defs`+`theme` 형식과 dark/light 변형을 읽고 내장 테마를 덮어쓴다 | ✅ |
| TUI 플러그인 | 전역(`~/.local/share/croakcode-next`의 데이터 디렉터리와 기존 `~/.croakcode`, 후자는 프로젝트 탐색에서 제외)·프로젝트 `tui.json(c)` `plugin` 배열을 import해 `tui(api, options)`를 호출하고 `keymap.registerLayer({commands})`의 `slashName` 슬래시 명령과 `slots.register`를 수집하고 `sidebar_content` 텍스트를 사이드바에 렌더한다(프롬프트/footer 슬롯은 등록만, 슬롯은 세션마다 한 번 평가). 세션이 직접 처리하는 이름은 플러그인 명령보다 세션을 우선한다. `api.kv`(id별 JSON), `api.event.on`(타입/`*`), `api.state`(업스트림 TUI Message 모양의 메시지·Part·상태·todo·diff·permission·question·lsp·mcp), `api.client.session`(`children`/`abort`/`prompt(Async)`), `api.route`(current 세션 바인딩·register/navigate), `api.lifecycle.signal`·`onDispose`, `api.ui.dialog` no-op을 제공하고 세션 idle/busy·오류·idle/deleted·메시지 이벤트를 전달한다. 프로젝트 플러그인은 `CROAKCODE_TRUST_PROJECT_PLUGINS=1` 옵트인, id 중복은 한 번만, 오류는 로그로 격리한다. next TUI에 JSX/Solid 렌더러가 없으므로 `.tsx`/`.jsx` 또는 `@opentui/solid`·`solid-js`를 import하는 플러그인은 import하지 않고 `jsx_unsupported`로 조용히 건너뛰며 `CROAKCODE_TUI_PLUGIN_DEBUG=1`일 때만 안내한다(`next/tui-plugins.ts`, `next/tui.ts`, `next/session.ts`, `next/cli.ts`) | △ JSX 슬롯·프롬프트/footer 렌더·커스텀 라우트 화면·플러그인 명령의 JSX 다이얼로그 렌더 미지원(dialog API는 no-op), attach 원격 세션 이벤트 전달 없음 |
| 마우스/로그 스크롤 | 마우스 캡처(SGR), 휠·PgUp/PgDn로 로그와 뷰어 스크롤, 홈에서는 대화 스크롤 없음. 힌트는 새 메시지 수 대신 최신 위치와의 화면 줄 차이를 표시, 새 로그가 와도 보던 위치 유지. 왼쪽 버튼 드래그로 화면 텍스트를 선택하면 반전 표시 후 클립보드로 복사한다. 네이티브 도구(pbcopy·clip·WSL clip.exe/win32yank·wl-copy·xclip·xsel)를 먼저 쓰고 OSC 52는 지원 터미널에서만 폴백한다(Windows Terminal/WSL은 `CROAKCODE_OSC52=1`로 강제). WSL clip.exe에는 UTF-16LE로 넣어 한글을 보존하고, 복사 성공 뒤 선택을 유지해 마우스를 뗄 때 전체 재그리기로 깜빡이지 않는다. `mouse: false` 또는 `CROAKCODE_DISABLE_MOUSE`로 해제 | ✅ |
| 세션 공유 명령 | `/share`·`/unshare` 슬래시 명령과 `session_share`/`session_unshare` 키바인드(기본 `none`). 업스트림 croakcode와 같이 외부 업로드는 거부 | ✅ |
| 플러그인 시스템 | `.croakcode`/설정 `plugin` 로더·훅·도구, `/plugins`, 요청 변환/셸 환경/완료/dispose 훅, `auth`/`provider` 훅·`auth.loader` 옵션, `plugin` 설치 CLI(JSONC 패치·`--global`/`--force`), `tui.json` TUI 플러그인 로더(슬래시 명령·`sidebar_content` 텍스트·kv/event/state/client/route(register/navigate)/lifecycle API, JSX/opentui 플러그인 조용히 건너뜀) | △ 확장 훅 구현, 공급자 모델 라우팅 없음, TUI JSX 슬롯 미지원 |
| 입력 편집·히스토리·커서 | ←/→, Home/End, Delete, Ctrl+A/E/K/U, ↑/↓. 입력이 화면 폭에서 줄을 바꾸며 캐럿을 따라 표시한다. bracketed paste와 Alt+Enter 또는 Shift+Enter로 여러 줄 입력을 보존한다 | △ 터미널 키 시퀀스 보고 방식 차이 |
| 메시지 전체화면 뷰어 | `/view` 뷰어(j/k, PgUp/PgDn, q/esc) | ＋ 신규 |
| 타임라인 | `/timeline` 로그(순번·역할·도구 호출, 모달 아님) | △ |

## 5. 인증 / 정책 / 거버넌스

| 기존 croakcode | `next/` | 상태 |
|---|---|---|
| `/login`, 게이트 로그인 | `/login`(브라우저 + PKCE 일회 코드, 인증/콘솔 호출에 배포 `x-croak-client-version` 전송) | ✅ |
| `/logout`, `/whoami` | `/logout`, `/whoami`(계정·등급·규칙 표시) | ✅ |
| 게이트 모드 + 서명 permit | permit-gated `read`·`lsp` 등 기본 도구 + websearch/webfetch/MCP/플러그인 임의 도구(`authorizeAnyTool`), canonical args hash, 실패 시 `UNRUN_RESULT`(gate.ts) | △ 부분 |
| 토큰 자동 갱신 | 만료 10분 전 자동 갱신, 401이면 세션 정리(`auth.ts`) | ✅ |
| 여러 세션 간 로그인 공유 | `session.json` 변경 지문을 비교해 캐시한 게이트가 새 토큰·permit 키를 다시 읽고, 갱신 중 새 로그인을 지우거나 덮어쓰지 않음(`auth.ts`, `gate.ts`) | ✅ |
| 모델·variant | 게이트 모델 목록, `/model <별칭> <수준>`, `reasoning_effort`, `/provider`의 `variants` | △ 다중 공급자 없음(의도적 gate 범위) |
| 다단 정책 규칙(전역/세션 deny) | `deny` + `sessions["*"]` + `sessions[<id>]`, `*`/`prefix*` 패턴, `/agent-perm` | ✅ |
| 위임 런타임(Phase 4: 감사·영속 태스크·백그라운드·취소) | `task`(깊이 3, 부모∩자식 도구, 한 턴 다중 task 병렬) + `tasks`/`task_audit` 영속, `task_id` 재개, 백그라운드 실행·완료 알림, `/tasks` 상태·결과·감사·취소/principal 폐기, 결과 전달 가드(CX-03), 원격 태스크 조회/취소 API, permit nonce 재사용 방지, principal 발급·폐기·capability/만료, permit nonce 감사, run-id 기반 deliverable, 정책 리비전 감사, run/grant 레지스트리·감사 연결, 세션 루트 run(1세션 1활성), 실행 직전 정책∩principal∩부모 run∩모든 grant 경로∩scope 교집합 검사, 규칙 기반 capability(pattern/action)·scope/constraint 상승 차단·위임 권한 전용 승인 대화상자 | △ 업스트림 delegation 레지스트리·조직 정책 레이어와 구조 차이 |
| 에이전트 역할(`/agents`), task 위임 | `/agents [역할]`, `--agent`, `task`(역할 deny·permit·정책) | ✅ |

범례: ✅ 동등 · △ 부분/다름 · ✗ 미구현 · ＋ 기존에 없는 신규

## 5b. 설정 / 지시문 / 커스텀 에이전트

| 항목 | `next/` 구현 | 상태 | 남은 차이 |
|---|---|---|---|
| 설정 파일 | `croakcode.json`/`opencode.json`(전역 `dataDir`, 프로젝트 cwd→repo root 상위 디렉터리) 병합. `model`, `default_agent`, `instructions`, `agent`/`agents` 정의, `permission`, `command`, `provider`, `contextLimit`(`252K`/`1M`/숫자), `compaction`(`auto`, `at` 0~1/`80%`) | △ | `/auth` API로 자격 증명을 저장하지만 모델 라우팅은 게이트 단일 공급자, 다중 provider 설정 없음 |
| 프로젝트 지시문 | cwd→루트의 `AGENTS.md`/`CLAUDE.md`, 전역 `dataDir` 지시문, `instructions` 추가 경로를 시스템 프롬프트에 연결 | △ | 조건부 규칙·중첩 우선순위·크기 초과 시 경고 없음 |
| 커스텀 에이전트 | `.croakcode\|.opencode`의 `agent(s)/**/*.md` frontmatter(`description`, `mode`, `tools`, `deny`, `ask`, 중첩 `permission` deny/ask) + 설정 `agent` 정의, `agent create`로 생성 | △ | 도구 표현·권한 세밀도, 생성이 모델 대화형이 아니라 결정적 스캐폴드 |
| 셸 승인 | TUI 전용 승인 대화상자, Shift+Tab 자동 승인 토글(`· auto`), REPL, 서버 API, ACP `session/request_permission`, `run --yes`, 프로젝트/워크스페이스/전역 단위 영속 승인 규칙과 `/permissions` 관리·`/permissions deny` 편집 | △ | 세부 규칙 차이 |
| 설정 권한 | `permission`의 `allow`/`deny`/`ask`와 패턴 객체를 `shell`/`edit`/`apply_patch`/MCP·플러그인 도구에 적용. `apply_patch`는 패치 경로별 규칙, 셸은 argv 문자열로 매칭. 선언 순서대로 마지막 일치 규칙이 이기고 규칙이 없으면 기존 에이전트 `ask`를 존중 | △ | 세션 중 규칙 변경·와일드카드 이외 정규식 없음 |

설정은 뒤에 읽는 프로젝트 파일이 전역을 덮는다. 지시문은 64 KiB·16개 상한으로 읽고, 커스텀 에이전트는
`.croakcode`/`.opencode` 파일을 먼저 읽은 뒤 설정 정의가 같은 이름을 덮는다. `run`은 `--agent`/`--model`이
없으면 설정의 `default_agent`/`model`을 사용하고, 세션도 같은 기본값을 따른다.
맥락 한도는 `{"contextLimit":"252K"}` 또는 `"1M"`처럼 쓰고, 자동 압축은
`{"compaction":{"auto":true,"at":"80%"}}`로 조절한다. 세션 중에는 `/context 1M 80%`처럼 바꾸고 `/context auto off`·`/context reset`을 쓸 수 있다. `at`은 0보다 크고 1 이하인 숫자 또는 `%` 문자열만 받는다.

## 6. 슬래시 명령

| 기존 croakcode | `next/ session` | 상태 |
|---|---|---|
| `init`, `review` (+ 사용자 `.croakcode/command/*.md`) | `/init [지시]`, `/review [커밋\|브랜치\|PR]`, `.croakcode/command(s)/**/*.md`, `.opencode/command(s)/**/*.md`, `/commands` | △ |
| `/login /logout /whoami /agent-perm` | `/login [코드] /logout /whoami /agent-perm [도구]` | ✅ |
| 모델·추론 수준 선택 | `/model [별칭] [수준]`, `reasoning_effort` 전송, 상태줄 표시 | ✅ |
| — | `/send /peers /croak /held /view /title /rename /inbound /notify /agents /todos /tasks [list\|show\|cancel\|revoke] /skills /plugins /mcp [read\|prompt] /timeline /share /unshare /compact /context /undo /redo /fork /help /quit` + `/<스킬명>` | ＋ 신규 |
| — | `/ls [디렉터리] /find <glob> /grep <검색어> [include-glob] /overview [디렉터리]` — 사용자가 직접 실행하는 읽기 전용 탐색 | ＋ 신규 |

내장 `init`/`review`는 `next/templates/`에 포함된 템플릿을 쓰고, 사용자 명령은 프로젝트 `.croakcode`·`.opencode`와 전역
`~/.config/croakcode`·`~/.croakcode`(설치 스크립트 링크)의 `command`/`commands` 디렉터리에서 `.md`를 재귀 탐색한다
(깊이 4, 100개, 64KB 제한, 심볼릭 링크 제외). 같은 이름은 전역 → 프로젝트 → `CROAKCODE_COMMAND_PATH` 순으로
덮어쓰며, `CROAKCODE_DISABLE_GLOBAL_COMMANDS=1`이면 전역을 건너뛴다. `CROAK_CONFIG_DIR`이 설정돼 있으면 그 디렉터리도
전역 후보에 포함한다.
`opencode.json`/`croakcode.json`의 `command` 설정도 같은 명령으로 읽는다. 설정 명령은 `template`이 필수이고
`description`·`agent`·`model`·`subtask`를 받으며, 같은 이름의 파일 명령보다 우선한다(잘못된 이름은 무시).
프런트매터와 설정의 `description`·`agent`·`model`·`subtask`를 실행에 반영한다. `model`은 그 명령의 요청 본문
`model`로 보내고(형식이 틀리면 요청 전에 거부), `agent`는 인라인 실행 동안 현재 역할을 바꾼다.
`subtask: true` 명령은 `agent`가 있으면 그 역할, 없으면 내장 `general` 하위 에이전트로 실행하며 결과를
사용자 명령(확장된 프롬프트)과 어시스턴트 응답으로 대화 이력에 남긴다. 하위 실행도 게이트 permit·정책을
그대로 타고 부모 역할의 `task` 허용 여부와 무관하게 사용자가 직접 시작한 명령이므로 위임 깊이 1에서 시작한다.
본문의 `$ARGUMENTS`와 `$1`… 플레이스홀더를 입력으로 바꾸며(마지막 번호는 남은 인자 전체), 플레이스홀더가
없으면 원문 인자를 뒤에 붙인다. 내장 `review`는 `subtask: true`로 실행한다. MCP 프롬프트는 같은 이름의
`/init`·사용자 명령이 없을 때 `/<프롬프트 이름> 인자...`로 실행하며, 선언된 인자 순서에 입력을 매핑해
`prompts/get`을 호출하고 결과 텍스트를 현재 대화에 보낸다.

모델 목록은 `GET /v1/croak/models`(로그인 필요)에서 받아 `CROAK_CONFIG_DIR/models.json`에 0600으로 캐시한다.
게이트가 닿지 않으면 캐시를 쓰고, 캐시도 없으면 `/model <별칭>`은 확인 없이 설정하되 경고를 남긴다.
`/model`은 화면 이름 대신 게이트 별칭을 받고, 목록에 있으면 별칭과 수준을 검증한다. 수준을 생략하면
모델의 기본 수준을 쓰고, 다른 모델로 보내는 요청에는 현재 수준을 붙이지 않는다.

`serve`는 세션 DB를 그대로 읽고 쓰는 헤드리스 서버다. 기본 바인딩은 `127.0.0.1:4096`이고,
`--port 0`으로 임시 포트를 받을 수 있다. `CROAKCODE_SERVER_PASSWORD`(사용자 이름은
`CROAKCODE_SERVER_USERNAME`, 기본 `croakcode`)가 있으면 `Authorization: Basic` 또는 `?auth_token=`을
요구하며 `/global/health`와 루트(`/`) UI만 인증 없이 연다. `POST /session/:id/message`와 `/prompt_async`는
`text`와 이미지 `file` 파트(data URL, png/jpeg/gif/webp)를 받고, 프롬프트는 CLI와 같은 8 KiB, 이미지는
메시지당 4개·개당 5 MiB로 제한한다. `POST /session/:id/abort`는 실행 중인 모델 요청과 대기 중인 셸 승인을 즉시 취소하고
`true`를 돌려준다. `GET /session/:id/tasks`·`GET /session/:id/tasks/:taskId`는 태스크 요약/결과와 감사를,
`POST /session/:id/tasks/:taskId/cancel`은 실행 중인 세션의 하위 태스크 취소 결과를 돌려준다. 응답에는
프롬프트와 하위 대화를 넣지 않는다. 서버 세션은 `taskParentID`로 URL 세션 id를 태스크·감사의
부모 세션 id에 써서 API 조회와 일치시킨다. `GET /permission?sessionID=`와 `POST /permission/:requestID/reply`로 도구 승인 요청을
조회·응답하며, abort/stop/세션 종료 시 대기 요청은 거부로 정리한다. 서버가 시작된 cwd 밖 세션 생성은 거부한다.
`GET /event`는 `server.connected`·`server.heartbeat`와 `session.updated`/`session.status`/`session.deleted`/
`session.error`/`message.updated`/`permission.asked`를 SSE로 보낸다. 파일 API는 `GET /file?path=`,
`GET /file/content?path=`, `GET /file/status`, 검색은 `GET /find?pattern=&include=`, `GET /find/file?query=`,
`GET /find/symbol?query=`를 제공하며 cwd·비밀 경로·16 KiB 읽기 제한을 그대로 따른다. 공급자는
`GET /provider`, `GET /provider/auth`, `POST /provider/:id/oauth/authorize|callback`, `PUT|DELETE /auth/:id`를 제공한다.
`/provider`는 게이트 공급자와 플러그인 `auth`/`provider` 훅이 선언한 공급자를 나타내고, `provider` 훅 모델은
게이트 목록·config 모델과 합친다. `provider` 훅에는 현재 모델 맵·옵션·env가 채워진 공급자 객체와
`client.auth.get/set`을 넘긴다. 저장된 자격 증명이 있으면 `auth.loader` 결과를 공급자 `options`로 쓰고,
loader의 `getAuth`는 호출 시점 저장소를 다시 읽는다. API 방식 authorize는 `null`만 돌려준다. `auth` 훅 OAuth는 authorize가 돌려준 URL/코드 안내를, callback이 저장한
자격 증명을 `~/.config/croak/auth.json`에 반영하며 진행 중 인증이 없거나 코드가 비었거나 틀리면 400을 돌려준다.
`/auth/:id` PUT은 upstream `Auth.Info`(`api`/`oauth`/`wellknown`)를 검증해 같은 파일(mode 600)에
저장하고 `/provider`와 v2 `/api/provider`의 `connected`/`enabled`에 반영한다. 게이트 permit nonce는 `nonces` 테이블에 원자적으로 기록해 재사용을 거부하고, 게이트 별칭은 정식 id에 저장하고,
v2 `/api/provider/:id`는 플러그인 공급자와 게이트 별칭도 같은 항목으로 찾는다. provider 모델 id는 모델 맵 키를
쓰고, 형식이 깨진 `auth.methods`는 제외하며, 64 KiB를 넘는 `auth.json`은 덮어쓰지 않고 쓰기를 거부한다. 모델 호출 라우팅은 여전히 게이트
단일 공급자다. TUI 제어 경로(`/tui/control/next|response`, `/tui/append-prompt|submit-prompt|clear-prompt|
open-help|open-sessions|open-themes|open-models|execute-command|show-toast|publish|select-session`)는
인프로세스 요청/응답 큐와 SSE 이벤트 발행으로 동작한다. 요청이 없을 때 `/tui/control/next`는 대기하며
클라이언트 abort 시 204를 돌려준다. 원격 TUI 클라이언트가 이 이벤트를 소비하는 경로는 아직 없다.
v2 경로는 `GET /api/session`, `POST /api/session/:id/prompt`, `GET /api/session/:id/message|context`,
`POST /api/session/:id/wait|compact`, `GET /api/model`, `GET /api/provider`를 제공한다. v2 `compact`는 세션의
`/compact` 경로를 실행해 이력을 실제로 요약하고 204를 돌려준다. v2 세션·메시지·모델은
upstream `SessionV2.Info`·`SessionMessage.Message`·`ModelV2.Ref` 형태로 투영되고, `limit`/`cursor` 기반
페이지네이션(`previous`/`next`)을 지원한다. 세션 목록은 최신순 기본이며 `order=asc`로 뒤집고,
`path`(디렉터리)·`search`·`roots`·`start` 필터를 적용한다. `search`는 세션 id·title(저장값 또는 첫 사용자
텍스트 파생)·cwd를 대상으로 하며, next/는 `sessions.db`의 `title` 컬럼을 우선 쓴다.

`web`은 같은 서버에 자체 포함 웹 UI를 붙인다. 루트(`/`)에서 세션 목록·검색·생성, 메시지/도구 결과 조회,
프롬프트·이미지 파일 전송(선택 버튼·클립보드 붙여넣기, 미리보기·제거), 대기 중 도구 승인 배너(승인/거부),
현재 세션 중단·삭제를 제공하고, 브라우저에는 Basic 인증
정보를 `sessionStorage`로만 보관한다. UI 자산은 외부
빌드나 CDN 없이 `next/web.ts`에 포함되며, 기본 브라우저를 `xdg-open`으로 연다(`--no-open` 또는 헤드리스
환경에서는 URL만 출력). 승인은 `GET /session/:id/permission`·`POST /permission/:id/reply`, 중단은
`POST /session/:id/abort`, 삭제는 `DELETE /session/:id`를 쓴다. 공유 업로드는 아직 지원하지 않는다.

`acp`는 에디터·IDE가 쓰는 ACP(Agent Client Protocol) 서버를 stdio ndjson JSON-RPC로 연다. `initialize`는
load/list/fork/resume/close 세션 기능과 이미지·embedded context 프롬프트를 알리고, `session/new`는 next/ 이력
DB에 세션을 만든 뒤 첫 프롬프트에서 지연 시작한다. `session/prompt`는 텍스트·이미지·resource를 기존 세션
어댑터로 보내고 assistant 메시지를 `session/update` 청크로 돌려준다. `session/load`는 저장 이력을
`user_message_chunk`/`agent_message_chunk`로 재생하며, `session/list`·`session/fork`·`session/close`·
`session/set_model`을 지원한다. `session/cancel`은 진행 중인 모델 요청과 대기 중인 승인 요청을 취소하고 세션은
유지한다. 도구 호출은 기존 게이트 정책을 그대로 따르며, 허용목록 밖 셸·MCP·플러그인 도구는
`session/request_permission`으로 `allow_once`/`allow_always`와 저장 가능한 경우 프로젝트·워크스페이스·전역
허용, `reject_once`를 물어 선택된 범위로 승인 규칙을 저장한 뒤 실행한다. 서버는 `GET /permission?sessionID=`와
`POST /permission/:requestID/reply`로 같은 승인을 조회·응답한다.

`attach`는 실행 중인 서버의 세션에 붙는다. TTY에서는 기존 TUI를 원격 어댑터로 구동하고, 비TTY에서는 라인
REPL로 동작한다. `--session`으로 지정하거나 `--continue`로 최근 세션을 이어가며, 인자가 없으면 새 세션을 만든다.
`--fork`는 `--session`/`--continue`와 함께 쓸 때 원본을 보존한 복제 세션에 붙는다. Basic 인증은
`--password`/`--username`(없으면 `CROAKCODE_SERVER_PASSWORD`/`CROAKCODE_SERVER_USERNAME`)을 쓴다. 원격 명령은
`/sessions`, `/session`, `/new`, `/fork`, `/refresh`, `/todos`, `/tasks`, `/models`, `/agents`, `/model`, `/agent`,
`/status`, `/abort`, `/compact`, `/undo`, `/redo`, `/fork`, `/permissions`, `/approve`, `/deny`, `/dir`, `/help`, `/quit`이다.
`/compact [초점]`은 서버 세션 명령으로 이력을 요약하고, TUI Ctrl+V·세션 `attach()` 이미지는 다음 프롬프트에
`file` 파트(data URL, 메시지당 최대 4개)로 전송한다. 전송 실패 시 대기 이미지를 복원하고 세션을 바꾸면 대기
목록을 비운다. SSE `/event`를 소비해 새 메시지·세션 상태·승인 요청을 실시간 반영하고, 승인 요청은 TUI 승인
대화상자(또는 `/approve`·`/deny`)로 응답한다. `/undo`·`/redo`는 서버가 요청 사이에 보관한 되돌리기 스택으로
파일 스냅샷까지 이어 간다. 원격 attach에는 TUI `/revert` 대화상자가 없고 원격 세션 대화상자의 세부 동작도 아직 다르다.

탐색 명령은 모델 도구·permit 경로를 타지 않는다. 대신 cwd 밖 탈출·절대 경로·비밀 경로(`.env`, `.ssh` 등)를
거부하고, 심볼릭 링크를 건너뛰며, 목록/검색 건수와 출력 바이트를 상한으로 자른다(`next/scan.ts`).

## 2026-12-10 로컬 웹 리포트 요청의 OpenCode·croakcode 비교

`drs-vision`에서 같은 문장인 “이 프로젝트 분석해서 리포트를 로컬 웹으로 만들어”를 요청한 두 세션의 저장 이력을 비교했다. 사용자가 확인한 물리 모델과 추론 수준은 같다. 세션에 기록된 요청 별칭과 에이전트는 OpenCode의 `litellm-head/default` · `high` · `dev-main`, croakcode 0.7.18의 `croak` · `orchestrator`였다. croakcode 이력에는 추론 수준이 별도 저장되지 않아 해당 요청의 실제 전송 값은 이력에서 확인할 수 없다. 별칭과 에이전트까지 통제한 재실행은 별도 검증으로 남는다.

| 비교 항목 | OpenCode `0.0.0-dev-202611060546` | croakcode 0.7.18 (`next/`) |
|---|---|---|
| 진척 | 14라운드에서 프로젝트 테스트 65개 통과, 16라운드에서 첫 파일 `report/data.js` 작성, 20라운드까지 `index.html`, `styles.css`, `app.js`, `serve.sh` 작성. JS 구문 검사와 별도 `curl` 로컬 HTTP 200 확인. 첫 HTTP 검증 도구는 프로세스 종료 오류를 기록했다. 브라우저 렌더링은 미검증이다 | 2분 17초에 도구 라운드 32, 호출 69회(`read` 45, `shell` 15, `grep` 6, `glob` 2, `repo_overview` 1). 파일 생성 호출과 최종 assistant 본문 저장 없이 종료됐다 |
| 큰 파일 읽기 | `scene_router.py`(20,713바이트)와 `clock_monitor.py`(19,977바이트)를 각각 첫 호출에서 읽었다 | 두 파일 모두 전체 읽기에서 16 KiB 상한 오류가 났고 두 번째 라운드에서 `limit`을 지정해 다시 읽었다 |
| 명령 구성과 실패 | `bash`로 파일 열거·설정 파일 묶음 조회·테스트 실행을 진행했다 | `shell`은 실행 파일과 `args`를 받는 argv 도구다. `args` 없이 명령 전체를 한 문자열로 보낸 초기 셸 3건이 이력에서 미실행으로 표시됐다. 당시 기록만으로 각 실행 실패와 게이트 복구 사유를 확정할 수 없다 |
| 턴 종료 | 동봉된 이전 croakcode 소스와 `v0.6.16`은 `agent.steps ?? Infinity`를 사용하고, `steps` 설정이 있으면 마지막 단계에서 답변을 지시한다 | 0.7.18은 일반 턴 32라운드, 하위 턴 16라운드로 제한한다. 일반 턴에서는 마지막 도구 결과로 모델을 다시 부르지 않고 종료 문구만 보여 준다 |

이전 croakcode `v0.6.16`의 기본 설정은 `dev-main`, `stable_prompt_prefix`, `deferred_tools`를 사용한다. 당시 `next` 소스에서 같은 cwd의 기존 전역 설정을 읽으면 `dev-main`을 선택했다. 리포트 관측 시점에는 Next가 두 실험 옵션을 파싱하는 단계였다. 옵션 적용 이후의 요청은 별도 과제로 재측정했다. [이전 기본 설정](../upstream/.croakcode/croakcode.jsonc) · [이전 턴 루프](../upstream/packages/opencode/src/session/prompt.ts) · [같은 모델의 요청 구성 실험](#같은-모델의-요청-구성-실험)

### 독립 에이전트 하네스 비교

아래 표의 소스 비교 기준은 `v0.6.16`에 해당하는 저장소 내 이전 croakcode와 `next` 작업 트리다. 설치된 OpenCode의 실행 이력은 위 사례의 근거로 사용했다. OpenCode의 모든 설정과 구현이 이전 croakcode와 일치한다고 가정하지 않았다.

| 영역 | 현재 구현과 남은 차이 | 확인할 기준 |
|---|---|---|
| 루프 종료와 진척 | `next`는 같은 도구·같은 인자가 연속 3회 나오면 감지한다. 서로 다른 파일과 인자로 조회만 지속하는 경우는 잡지 못한다. 이전판은 에이전트 `steps`를 해석하고 기본 상한은 없으며, 지정된 마지막 단계에서 요약을 지시한다. 작업 트리는 한도 전 남은 라운드를 알리고 한도 뒤 도구 없는 최종 요청을 보낸다. 단계별 예산과 진척 기반 제어는 남아 있다. [이전 루프](../upstream/packages/opencode/src/session/prompt.ts) · [현재 루프](chat.ts) | 조사→구현→검증 전환 시점, 정상 종료·한도 종료·취소 구분, 도구 호출 및 라운드 수 |
| 도구의 계약과 탐색 | `read` 페이지 처리와 ripgrep 정규식 검색이 있다. 이전 `read`의 디렉터리·미디어 처리, 외부 경로 승인, 50 KiB 반환 범위와 `next`의 cwd·16 KiB 정책은 다르다. `glob` 정렬과 한도도 다르다. 같은 응답에 묶인 호출은 `next`에서 기본 순차이며 `task` 묶음만 병렬 실행한다. [이전 read](../upstream/packages/opencode/src/tool/read.ts) · [현재 도구](session.ts) · [검색](scan.ts) | 핵심 자료가 첫 호출에서 나오는지, 같은 자료를 다시 읽는 비율, 조회 묶음의 지연 |
| 셸과 격리 | 이전 `bash`는 셸 구문으로 여러 명령을 묶을 수 있다. `next`는 argv·제한된 기본 환경변수·시간과 출력 상한·프로세스 그룹 취소를 사용한다. 내장 파일 도구의 cwd 경계는 자식 프로세스에 적용되는 OS 샌드박스와 별개다. `runShellArgv`는 `Bun.spawn`을 쓰며 별도의 OS 파일·네트워크 격리를 구성하지 않는다. [이전 bash](../upstream/packages/opencode/src/tool/bash.ts) · [현재 셸](shell.ts) · [파일 경계](fsafe.ts) | 허용된 명령 구성, 파일·네트워크 접근 범위, 취소 뒤 자손 프로세스 종료 |
| 권한과 안전장치 | `next`는 설정 규칙·영속 승인·게이트 서명 permit·위임 권한 교집합을 사용한다. 실행 시 차단되는 도구가 모델 목록에 표시될 수 있으며, 이력이 `[croak] 이 도구 호출은 실행되지 않았다.`로 정규화되면 모델에게 정확한 차단 이유가 전달되지 않을 수 있다. 이전판은 도구 해석 단계의 권한 필터와 `external_directory` 승인, 위험한 셸 조합 확인을 제공한다. [이전 도구 해석](../upstream/packages/opencode/src/session/llm/request.ts) · [현재 실행 경계](session.ts) · [규칙](permissions.ts) · [permit](gate.ts) | 승인·정책·입력 오류·게이트 복구를 구분하고, 거부된 호출과 외부 부작용을 재실행하지 않는지 검증 |
| 컨텍스트와 메모리 | 이전판은 진행 중 문맥 초과 감지, 오래된 도구 출력 제거와 요약 재검증을 지원한다. `next`는 성공 턴 뒤 마지막 요청 사용량과 설정 비율로 자동 압축 여부를 결정한다. 최근 두 턴을 보존하므로 첫 장기 턴은 압축 대상이 되지 않고, 오래된 이력은 최근 12,000자만 요약기에 전달한다. [이전 압축](../upstream/packages/opencode/src/session/compaction.ts) · [이전 처리기](../upstream/packages/opencode/src/session/processor.ts) · [현재 압축](session.ts) | 첫 턴 과부하 복구, 압축 후 파일·검증 근거·미완료 작업 보존, 재개 때 재탐색 비용 |
| 모델 요청과 스트리밍 | 이전 요청은 공급자·모델·에이전트·variant 옵션을 병합하고 모델별 출력 상한과 메시지 변환을 적용한다. `next`는 게이트 OpenAI 호환 요청과 `reasoning_effort`를 사용하며, 파싱한 추론은 표시·계측에 쓰고 다음 모델 요청에는 포함하지 않는다. 이전판에는 공급자 메타데이터로 설정하는 interleaved reasoning 재전송이 있다. 이번 OpenCode 모델 등록에는 해당 기능이 명시되지 않아 이 사례 기여 여부는 미확인이다. [이전 요청](../upstream/packages/opencode/src/session/llm/request.ts) · [이전 변환](../upstream/packages/opencode/src/provider/transform.ts) · [현재 요청](chat.ts) | 실제 게이트 요청의 모델 별칭·옵션, finish reason·도구 결과·재시도·토큰의 동일 입력 비교 |
| 설정·역할·도구 노출 | 당시 `next`는 `~/.croakcode`, 자체 데이터 경로, 프로젝트 설정을 합치고 두 요청 옵션을 파싱했다. 관측 OpenCode는 `~/.config/opencode`의 `dev-main`과 별도 지시문 구성을 사용했다. [이전 에이전트](../upstream/packages/opencode/src/agent/agent.ts) · [현재 설정](config.ts) · [이후 두 옵션의 요청 적용](#같은-모델의-요청-구성-실험) | 실제 선택값과 출처 확인, 모델에 노출되는 도구·지시문·권한 목록을 같은 조건에서 대조 |
| 저장·중단·재개 | `next`는 완료 도구 라운드와 처리한 중단·예외에서 메시지를 저장한다. 강제 종료 직전의 미완료 라운드와 스트리밍 텍스트는 유실될 수 있다. 이전판은 진행 중 part 상태도 저장한다. [이전 처리기](../upstream/packages/opencode/src/session/processor.ts) · [현재 턴](session.ts) · [저장](store.ts) | 완료 라운드의 강제 종료·재개를 확인했다. 실행 중인 호출의 상태와 결과 미상인 외부 효과를 추적하는 작업이 남았다 |
| 계획·위임·산출물 검증 | `next`에는 todo·권한이 제한된 영속 위임·취소·감사가 있다. 이번 두 세션은 위임 없이 진행됐다. 지금은 도구 호출이나 모델 답변으로 진행을 보여 주고, 요청한 파일·서버·테스트를 자동으로 확인하는 일반적인 완료 판정은 없다. 자동화에서 `run --format json`의 이벤트 형식과 모델 답변의 JSON 스키마 강제는 별개이며, 이전판은 후자를 지원한다. [현재 위임과 턴](session.ts) · [태스크 상태](tasks.ts) · [이전 구조화 출력](../upstream/packages/opencode/src/session/prompt.ts) | 결과를 파일·실행 결과로 판정, 위임 시 검증 증거를 부모가 이어받는지 확인 |
| 계측과 릴리스 판정 | `next`는 화면에 프리필·추론·응답·도구·승인 시간을 표시하고 이력에 모델과 토큰을 저장한다. 역할 및 요청 별칭의 설정 출처, 실패 사유, 결과물 존재 여부를 묶은 실행 간 비교나 릴리스 기준은 아직 없다. [타이밍](turn-timing.ts) · [요청·사용량](chat.ts) · [세션 기록](store.ts) | 동일 저장소 스냅샷·프롬프트·모델 옵션·도구 허용 범위로 반복 실행해 완료율, 첫 파일 생성까지의 라운드, 재시도율, 시간과 토큰을 비교 |

로컬 웹 리포트의 완료 조건은 리포트 파일 생성, 로컬 HTTP 응답, 주요 내용 렌더링과 확인한 검증 결과다. 종료 요약과 테스트 셸 실행은 각각 진척 증거로 기록한다. 대표 회귀 사례는 로컬 웹 리포트, 여러 파일 수정과 테스트, 권한 거부 뒤 대체 경로, 긴 단일 턴의 맥락 초과, 강제 종료 뒤 재개로 선정한다.

### drs-vision 원본 체크아웃 실사용 기록

2026-12-10의 `drs-vision` 원본 체크아웃에서 같은 리포트 요청을 처리한 별도 세션을 2026-12-11에 확인했다. 근거는 로컬 `~/.local/share/croakcode-next/sessions.db`의 `ses_9676310e-2911-46c1-8832-afe817406f3b`와 남아 있는 `reports/drs-vision-report.html`이다. 세션에는 역할 `orchestrator`와 모델 별칭 `croak`가 기록돼 있다. 실행 바이너리 버전과 실제 추론 수준은 해당 이력에서 확인할 수 없다.

| 검증 항목 | 저장된 근거 |
|---|---|
| 프로젝트 테스트 | 도구 결과 `seq=36`에서 `pytest` 종료 코드 0, 65개 통과(0.72초) |
| 리포트 생성 | 두 번의 쓰기 미실행 뒤 에이전트가 셸로 상위 디렉터리를 만들고 `reports/drs-vision-report.html`을 썼다(`seq=78–80`). 남아 있는 24,127바이트 파일은 저장된 `write` 인자와 바이트 단위로 일치한다 |
| 서버 기동과 HTTP 검증 | 에이전트가 루프백에 정적 서버를 기동해 살아 있는 프로세스를 확인했다(`seq=83`). `curl`의 도구 결과는 종료 코드 0, `200 24127`이다(`seq=85`). 이 세션에는 브라우저 렌더링 검증 기록이 없다 |
| 턴 종료와 답변 저장 | 문체 검사 지적을 고치려던 `edit` 네 건이 당시 크기 상한에 걸렸다(`seq=88–91`). 32라운드 한도에서 남은 일을 명시한 정리 답변이 저장됐다(`seq=92`). DB의 `closed`는 세션 수명주기 상태다 |

이 기록은 에이전트가 직접 테스트·파일 생성·서버 기동·HTTP 검증까지 진행한 사례다. 브라우저 렌더링은 아래 격리 재현의 별도 Chromium 검사에 근거한다. 짧은 파일 쓰기·읽기 작업의 정상 턴 종료와 답변 복원도 아래 보조 검사에서 확인했다. 같은 버전·설정에서 리포트 작업 전체가 정상 종료하는지는 반복 평가로 남아 있다.

### WSL 리포트 재현 절차

1. `drs-vision`의 동일한 Git 커밋을 두 작업 디렉터리에 체크아웃한다. 기존 리포트와 미추적 파일을 포함하지 않고 세션·캐시 경로를 분리한다.
2. 동일한 `dev-main` 역할 파일을 두 프로젝트의 `.opencode/agent/`에 두고 CLI에서 `--agent dev-main`을 지정한다. 추론 수준은 두 TUI 모두 `high`로 선택한다. 프로젝트 안 쓰기를 허용하고, 셸은 조회·테스트·리포트 디렉터리 준비에 필요한 명령으로 제한한다. 외부 도구와 위임은 이 비교에서 제외한다.
3. 두 기본 TUI에서 “이 프로젝트 분석해서 리포트를 로컬 웹으로 만들어”를 차례로 한 번씩 제출한다. 세션에 보이는 역할과 모델 설정, 실행된 도구, 첫 편집, 종료 사유를 기록한다. 모델 배포는 동일하다는 사용자 확인을 기준으로 하며, OpenCode의 직접 엔드포인트(`litellm-head/default`)와 croakcode 게이트(`croak`)의 요청 차이는 비교 기록에 남긴다.
4. 새 결과물의 파일 목록을 확인하고 출력 디렉터리를 루프백에서 서빙한다. 브라우저로 접근해 HTTP 응답, 주요 제목과 본문 렌더링, 리소스 요청 및 스크립트 오류를 검사한다. 에이전트가 실행한 검증과 별도 검사 결과를 구분한다.
5. TUI 화면을 주기적으로 캡처해 **답변 생성 중 표시**, **턴 종료 뒤 화면 유지**, **프로세스 종료 후 같은 세션을 다시 열었을 때 복원**을 판정한다. 세 항목에서 최종 응답 본문의 일부가 실제 화면에 있는지 확인하고 도구 로그는 별도로 기록한다.

### WSL 리포트 1차 재현 결과 (2026-12-10)

`drs-vision` 커밋 `000e320d92e3`을 새 디렉터리에 각각 체크아웃했다. 프롬프트와 `dev-main` 역할 파일(SHA-256 접두부 `65a144667919`), 프로젝트 권한 설정을 양쪽에서 동일하게 사용했다. 두 TUI에서 `dev-main`과 `high`를 확인했고, OpenCode의 저장된 사용자 메시지에도 `variant: high`가 있었다. 기존 설정대로 OpenCode는 `litellm-head/default` 직접 경로를, WSL croakcode `0.7.19-dev.4e1da3a5e4d4`는 `croak` 게이트를 사용했다. 도구 구현과 권한 적용 방식에는 차이가 있다. 모델 호출을 겹치지 않게 순차 실행했다. 아래 수치는 각각 한 번의 실행이다.

| 항목 | WSL croakcode 수정본 | OpenCode `0.0.0-dev-202611060546` |
|---|---|---|
| 첫 파일 생성 | 약 **11분 21초**, 27라운드에서 `web/public/report.html` 작성 | **7분 40초**, 25라운드에서 `report/index.html` 작성 |
| 턴 종료 시점 | **11분 53초**, 마지막 모델 요청이 게이트 `403 unpermitted_tool`로 실패 | **12분 31초**까지 관측했을 때 여전히 생성 중. 비교 실행기의 관측 한도에서 중단. 최종 응답 시간은 미측정 |
| 도구 사용 | 29라운드·88회. 미실행 표식 9회(셸 7회, 쓰기 2회) | 41라운드·97회. 도구 오류 상태 5회(셸 4회, 읽기 1회). 테스트 명령의 실행 완료와 테스트 성공은 구분한다 |
| 결과물 검증 | 자체 완결 HTML과 기존 화면 링크 생성. 별도 Chromium 검사에서 HTTP 200, 제목과 본문 렌더링, 리소스·스크립트 오류 없음. 리포트의 분석 기준 날짜는 `2026-06-16`으로 기록되어 실행일과 달랐다 | HTML·CSS·JS와 정적 검사 파일 작성. 별도 Chromium 검사에서 HTML·CSS·JS HTTP 200, 제목과 본문 렌더링, 스크립트 오류 없음. 에이전트의 마지막 테스트 결과는 70개 통과·1개 실패(`test_html_is_closed_and_balanced`) |
| **답변 작성 중 표시** | 초기 진행 문장과 파일 작성 경로를 바꾸는 안내가 실시간으로 보였다 | 진행 중 도구 호출과 결과가 표시됐다. 리포트 턴의 최종 답변 본문은 관측하지 못했다 |
| **턴 종료 뒤 답변 유지** | 파일과 화면의 HTTP 403 오류는 남았다. TUI 상태가 `완료`로 표시됐고 저장된 최종 답변은 없었다 | 중단 직전 도구 실행 내역이 보였다. 관측한 턴에는 정상 종료와 최종 답변이 없었다 |
| **재개 뒤 답변 복원** | 앞선 진행 문장은 표시됐다. 최종 답변은 저장되지 않았고 화면에 있던 HTTP 403 오류도 다시 열었을 때 표시되지 않았다 | 앞선 도구 이력이 표시됐다. 최종 답변은 저장되지 않았다 |

첫 파일 생성 시점은 croakcode의 파일 수정 시각과 첫 입력 화면의 시각 차이, OpenCode는 세션 사용자 메시지와 첫 성공한 `write` 종료 시각의 차이로 계산했다. croakcode의 오류 시점은 TUI에 표시된 턴 시간이며 OpenCode 관측 종료는 세션 사용자 메시지와 마지막 캡처의 시각 차이다. 이 수치에 브라우저 검증 시간은 포함하지 않았다.

croakcode의 첫 두 `write`는 `report/index.html`을 대상으로 호출했으나 미실행 결과로 남았다. 기존 디렉터리인 `web/public/`에서는 파일 생성과 링크 편집이 성공했다. 이후 셸 검증 결과를 게이트가 `unpermitted_tool`로 거절했다. 오류 경로가 `idle`과 경과 시간을 발행하면 TUI가 `완료`를 표시하며, 오류 자체는 화면에만 출력된다. 파일 생성과 정상 턴 종료를 별도 상태로 추적해야 한다. [현재 오류·저장 처리](session.ts) · [TUI 상태 라벨](tui.ts) · [게이트 복구](chat.ts)

후속 수정은 게이트가 이미 지원하는 미실행 결과를 처음부터 보낸다. 이전 WSL 빌드는 로컬에서 `pwd`를 거부한 뒤 실제 게이트에서 403 자동 복구 1회를 거쳤다. 수정본은 같은 거부를 미실행 결과로 보내 복구 0회로 허용된 `read`와 최종 답변 저장을 마쳤다. 승인·경로 검사·permit 발급 실패가 12건 누적되는 회귀 시험에서도 403 재시도 없이 턴이 끝났다. 허가된 쓰기의 결과는 정상 제출되며 상세 거부 사유는 로컬에만 저장한다. [도구 결과 분류](session.ts) · [게이트 요청 직렬화](chat.ts) · [로컬 이력](store.ts)

정상 종료 시 화면과 저장 동작은 두 클라이언트에 같은 짧은 파일 쓰기·읽기 확인 작업을 별도로 요청해 검증했다. 두 파일의 내용이 모두 `DIALOG_ROUNDTRIP_OK` 한 줄과 개행이었고, 동일한 `dev-main`과 `high`를 사용했다.

| 정상 종료 보조 검사 | WSL croakcode | OpenCode |
|---|---|---|
| 최종 답변 생성 중 | 응답 중 상태에서 본문 일부가 보임 | `esc interrupt`가 있는 실행 중 화면에서 본문 일부가 보임 |
| 턴 종료 뒤 | 기다린 뒤에도 최종 답변이 화면에 남음 | 기다린 뒤에도 최종 답변이 화면에 남음 |
| 세션 종료·재열기 뒤 | 같은 최종 답변이 화면에 복원됨 | 같은 최종 답변이 화면에 복원됨 |
| 완료 첫 관측 | 약 7.2초, 도구 3라운드·3회 | 약 11.9초, 도구 2라운드·2회 |

### WSL 리포트 재실측: 403 수정 빌드 (2026-12-10, 단일 실행)

`1d58666`에서 만든 `0.7.19-dev.1d5866697630`을 위 1차 재현과 같은 조건(`drs-vision` `000e320d92e3`, `dev-main`, `high`, croak 게이트, 같은 셸 allowlist, 격리 XDG·작업 디렉터리)에서 한 번 실행했다. 목적은 미실행 표식·큰 파일 페이지 읽기·라운드 한도 수정이 1차 재현의 게이트 `403` 실패를 없애는지 확인하는 것이다.

| 항목 | 1차 재현(수정 전) | 재실측(`0.7.19-dev.1d5866697630`) |
|---|---|---|
| 게이트 403 | 마지막 모델 요청이 `403 unpermitted_tool`로 실패 | **0회**. 403으로 턴이 끊기지 않음 |
| 턴 종료 | 11분 53초에 403 실패 | 관측 **720초** 시점에도 29라운드 진행 중("도구 호출 작성 중"). 최종 답변 없음 |
| 도구 사용 | 29라운드·88회 | 29라운드·112회 (read 92, grep 6, write 6, shell 4, glob 2, repo_overview 1, todowrite 1) |
| 미실행 표식 | 9회(셸 7, 쓰기 2) | 8회: write 5회 `상위 디렉터리를 찾을 수 없다`, shell 3회 `설정 권한이 shell 도구를 금지한다` |
| 토큰(29개 응답 합) | - | input 1,384,182 / output 64,618 / reasoning 12,312 |
| 산출물 | `web/public/report.html` 등(기존 디렉터리) | **`docs/project-analysis-report.md`(17,502 B)만**. 로컬 웹 리포트/HTML 없음 |

결과: 403 되풀이는 사라졌고 모델은 미실행 이유를 로컬 기록에 남긴 채 계속 진행했다. 그러나 "로컬 웹 리포트"는 여전히 완성되지 않았다. 이번 실패 원인은 루프가 아니라 도구 계약이다. 모델은 `web/public/report/` 하위 디렉터리에 쓰려 했지만 `write`는 상위 디렉터리를 만들지 않고(`next/fsafe.ts`의 `realpathSync(dirname)` 실패 시 `write_failed`), harness allowlist는 `mkdir -p report`·`mkdir -p reports`만 허용했으며 모델은 `mkdir`을 호출하지 않았다. 이후 `docs/`에 분석 마크다운만 남기고 웹 파일 쓰기를 반복하다 관측 한도에 걸렸다. 같은 요구를 OpenCode는 `bash`/`write`로 디렉터리를 만들어 `report/*`를 생성했다.

한계: 두 실행 모두 720초 관측 한도로 끝난 단일 실행이라 "정상 종료 실패"로 단정할 수 없고, 라운드 한도(32) 정리 경로는 이 실행에서 발동하지 않았다. OpenCode 기준선은 동일 harness의 기존 기록(41라운드·97회, `report/*` 생성, 정상 종료 없음)을 사용했다. 현재 활성 `~/.config/opencode/opencode.jsonc`에 `litellm-head` 공급자가 없어 OpenCode를 같은 조건으로 다시 실행하려면 공급자 설정 복원이 필요하다.

### write 상위 디렉터리 생성 수정 후 재실측 (2026-12-10, 단일 실행)

`next/fsafe.ts`에서 `write`가 cwd 안의 빠진 상위 디렉터리를 만들도록 고친 트리를 `0.7.19-dev.f1d586669763`으로 빌드해, 위 재실측과 같은 조건에서 한 번 더 실행했다. 403 수정만 있던 앞 실행과 비교한다.

| 항목 | 403 수정만 | write 상위 디렉터리 수정 |
|---|---|---|
| 종료 | 720초 관측 한도, 29라운드 진행 중, 최종 답변 없음 | 약 703초, **32라운드 한도 도달 뒤 강제 정리 답변**(자연 종료 아님, `stored`) |
| 미실행 | 8회(write 5·shell 3) | 8회(모두 shell, 설정 권한) |
| 로컬 웹 리포트 | 없음(`docs/*.md`만) | **`reports/index.html`(685줄, 58,682 B)** — `write`가 `reports/`를 만들고 단일 HTML 생성 |
| 최종 답변 | 없음 | 2,004자. "도구 실행 한도에 도달했습니다 (32라운드)"로 시작하는 강제 요약 |
| 도구 | 29라운드·112회 | 32라운드·88회 (read 48, grep 14, shell 14, glob 7, write 2, edit 1, apply_patch 1, repo_overview 1) |
| 브라우저 검증 | - | 별도 Chromium: HTTP 200, 제목·본문 렌더링, 스크립트/리소스 오류 없음, 외부 자산 0 |
| 토큰 합 | in 1,384,182 / out 64,618 | in 1,754,433 / out 61,187 |

`write` 호출 기록은 `파일을 썼다: reports/index.html (59583 bytes)`로 성공했고 `mkdir` 셸은 쓰지 않았다. 즉 상위 디렉터리 생성은 `write` 수정이 담당했다. 셸 8회 미실행은 모두 allowlist 밖 명령(`python3 --version`, `node --version`, `git -n 300 log`, `python3 -m pytest`, `sed` 등)이라 모델은 서버 실행·테스트 검증을 직접 하지 못했고, 최종 답변과 리포트가 이를 밝힌다. HTML 렌더링은 별도 Chromium 검사로 확인했다. [파일 경계](fsafe.ts)

**한도 도달은 자연 완료가 아니다.** 최종 답변은 `도구 실행 한도에 도달했습니다 (32라운드)`로 시작하는 강제 요약이다. 라운드 분포를 보면 R1–R25가 분석(read/grep/glob)이고 첫 쓰기는 R26이었다. R29 `edit`과 R30 `apply_patch`는 `파일이 너무 크다`(16 KiB 읽기 상한)로 실패해 R32에서 58 KB 파일을 통째로 다시 썼다. 즉 예산의 대부분을 분석이 쓰고, 큰 파일 편집 불가와 셸 allowlist 차단이 남은 라운드를 소모했다. 산출물은 나왔지만 여유 있는 완료가 아니므로 예산·큰 파일 편집·셸 허용이 다음 과제다.

한계: 단일 실행이고 모델이 32라운드 한도에 닿아 강제 정리로 끝났으므로 여유 있는 정상 종료가 아니다. 셸 allowlist 확대(테스트·서버 실행), 큰 파일 편집(16 KiB 상한), argv 형태 오류 전달은 남은 과제다. OpenCode 기준선은 위 재실측과 같은 이유로 다시 실행하지 않았다.

### 큰 파일 처리: next·OpenCode·DSH 비교와 상한 분리 (2026-12-10)

32라운드 한도에 닿은 직접 원인은 큰 파일 편집이었다. R29 `edit`·R30 `apply_patch`가 `파일이 너무 크다`(16 KiB 읽기 상한)로 실패해 R32에서 58 KB 파일을 통째로 다시 썼다. 세 구현을 소스로 비교했다.

| 항목 | croakcode `next` (수정 전) | OpenCode (upstream) | DSH (deepseek-harness) |
|---|---|---|---|
| read 출력 | 16 KiB/페이지 | 50 KiB/페이지, 2000줄, 2000자/줄 | 50 KiB/페이지, 2000줄, >10 MiB 스트리밍 |
| write | 64 KiB | 사실상 무제한, `writeWithDirs` | 메시지 한도(≈64 MiB), `mkdir recursive` |
| edit | read 16 KiB 상한에 묶여 16 KiB 초과 편집 불가 | 파일 전체 읽기(무제한), 퍼지 replacer 폴백 | `fits`(메시지 한도)까지 전체 읽기, 리터럴 일치 |
| apply_patch | read 16 KiB 상한 공유 | 전체 파일 | fs-patch, 메시지 한도 |
| 상위 디렉터리 | write가 생성(직전 수정) | `writeWithDirs` | `mkdir recursive` |

핵심 차이는 "read 표시 상한"과 "편집을 위해 파일을 통째로 읽는 상한"을 같은 상수로 둔 것이다. OpenCode와 DSH는 둘을 분리한다. `next`도 분리했다 (`next/fsafe.ts`).

- `MAX_READ_BYTES` = 50 KiB — read 표시 한도 (OpenCode·DSH와 동일)
- `MAX_EDIT_BYTES` = 2 MiB — `edit`·`apply_patch`가 통째로 읽는 상한
- `MAX_WRITE_BYTES` = 2 MiB — write 허용량 (64 KiB에서 상향)
- 각각 `CROAKCODE_MAX_READ_BYTES`·`CROAKCODE_MAX_EDIT_BYTES`·`CROAKCODE_MAX_WRITE_BYTES` 환경 변수로 조정
- snapshot undo 보관 상한은 64 KiB로 분리 유지. `applyPatch`·`edit`의 파일 로드는 `readFileForEdit` 사용 (`next/patch.ts`, `next/session.ts`, `next/snapshot.ts`)

검증: `bun test ./next` **939 pass / 0 fail**, 빌드 통과. >50 KiB 파일 write→edit 왕복(단위·세션 테스트), 50 KiB 페이지 분할, 2 MiB 초과 거부, 편집 상한 초과 메시지 테스트를 추가·갱신했다. **실제 모델 리포트 재실행은 게이트 접근 토큰 만료(`croak login required: access token expired`)로 막혀 미완료**다 — 재로그인 후 재측정이 필요하다.

### 턴 종료 사유와 정리 답변

턴 종료 사유는 `completed`, `tool_round_limit`, `cancelled`, `timeout`, `error`다. `completed`는 런타임에서 일반 응답을 마쳤다는 뜻이다. 생성 파일, 테스트 통과, HTTP 응답과 렌더링은 리포트 평가에서 각각 확인한다. [턴 루프](chat.ts) · [세션](session.ts)

- 일반 `run`은 도구 한도에서 정리 답변을 저장하고 출력한 뒤 종료 코드 1로 끝난다. JSON 이벤트의 `done`과 `final-json`에 `tool_round_limit`을 넣는다. 비대화형 결과와 대화형 세션 모두 마지막 종료 사유를 저장하며, `session list --format json`에서 `lastTurnOutcome`을 읽는다. 기존 이력에 종료 사유가 없으면 값은 `null`이다. [CLI](cli.ts) · [세션 저장소](store.ts)
- TUI는 완료·도구 한도·취소·시간 초과·오류를 표시한다. HTTP의 `/session/status`와 SSE `session.status`는 `turnOutcome`을 제공하며, ACP에서는 도구 한도를 `max_turn_requests`로 반환한다. [TUI](tui.ts) · [서버](server.ts) · [ACP](acp.ts)
- 위임 에이전트가 한도에 닿으면 태스크는 실패 상태와 `tool_round_limit` 사유를 기록한다. 정리 답변과 도구 이력을 보존해 같은 태스크를 이어갈 수 있다. [위임 실행](session.ts)

2026-12-11에는 모의 게이트로 한도 뒤 파일·정리 답변·DB 종료 사유 보존, CLI 종료 코드 1, HTTP/SSE 정상 완료와 취소, ACP `max_turn_requests`, 위임 이력 보존, 시간 초과와 TUI 상태 표시를 검증했다. 로컬 소켓을 허용한 회귀 실행에서 940개가 통과했고 새로 컴파일한 바이너리로 Linux PTY E2E도 통과했다. `127.0.0.1:1`을 쓰는 기존 인증 갱신과 MCP 연결 테스트 각각 1개는 앞선 전체 실행에서 시간 초과돼 이 실행에서 제외했다. 실제 모델 리포트 반복 평가는 남아 있다.

### P0 로컬 판정과 체크포인트

`croakcode run --format trace-json`은 역할과 예산, 라운드·시도 번호, 실제 요청의 모델·추론 수준·노출 도구, 토큰, 재시도·종료 사유를 NDJSON으로 내보낸다. 프롬프트·답변·도구 인자·도구 출력을 확인할 때는 사용자 소유의 세션 이력을 사용한다. [실행 루프](chat.ts) · [CLI](cli.ts)

`turn_config.modelSource`는 `--model` 지정, 프로젝트 설정, 전역 설정, 기본값을 각각 `cli`, `project`, `global`, `default`로 기록한다. 설정 로더가 모델 값을 덮어쓰는 시점에 적용 범위를 기록하므로 나중에 읽은 파일에 모델이 없으면 기존 출처를 유지한다. 추적에는 파일 경로가 들어가지 않는다. [설정 병합](config.ts) · [우선순위 회귀](config.test.ts) · [CLI 회귀](cli.test.ts)

`python3 scripts/evaluate-next-report.py --artifact <HTML 파일> --events <NDJSON 파일>`은 정적 HTML 구조, 답변 존재, 턴 종료 상태를 독립적으로 판정한다. `--http-url`에 루프백 주소를 지정하면 HTTP 200과 파일·응답 본문 일치도 확인한다. 브라우저 렌더링은 별도 Chromium 검사로 판정한다. 12월 10일 원본 리포트와 그 세션의 종료 기록을 넣으면 HTML과 답변은 확인되고 턴은 `tool_round_limit`으로 판정된다.

- 역할 Markdown 및 JSON 설정의 `maxToolRounds`는 0(상한 없음) 또는 1~200 정수다. 주 작업과 하위 위임의 기본값은 상한 없음(`DEFAULT_MAIN_MAX_ROUNDS`·`CHILD_MAX_ROUNDS`=Infinity)이다. 환경의 `CROAKCODE_MAX_TOOL_ROUNDS`(0=상한 없음, 1~200)는 턴 시작 때 읽어 역할 예산과 기본값의 상한으로 적용한다. `turn_config.maxToolRounds`는 상한이 없으면 `null`이다. [역할 로더](agents.ts) · [실행 경로](session.ts) · [설정](config.ts)
- 프로젝트 설정에서 전면 거부한 도구의 내장·플러그인 정의를 모델 요청에서 제외한다. 인자별 예외가 있으면 노출하고 기존 권한 검사에서 최종 판정한다. [권한 판정](permissions.ts) · [도구 목록](session.ts)
- CLI·TUI·HTTP·ACP는 완료한 도구 라운드의 메시지를 다음 모델 요청 전에 한 SQLite 트랜잭션에 저장한다. HTTP 회귀는 다음 모델 요청을 대기시키고 메시지 API에서 쓰기 결과의 완료 상태와 본문을 조회한다. ACP 회귀는 같은 시점에 SQLite의 호출 ID와 결과를 대조한다. HTTP는 턴이 끝날 때 정규화된 메시지를 SSE로 발행한다. 미완료 라운드의 외부 효과는 재개 시 확인할 방법이 남아 있다. [체크포인트](chat.ts) · [영속화](store.ts) · [HTTP 회귀](server.test.ts) · [ACP 회귀](acp.test.ts)
- 모의 게이트로 파일을 쓰고 다음 모델 요청을 대기시킨 뒤 프로세스를 `SIGKILL`했다. 재개 프로세스가 읽은 SQLite 이력에 사용자·도구 호출·도구 결과가 각각 한 건씩 남았고 파일도 일치했다. 모델에는 저장된 쓰기 결과가 전달됐고 추가 쓰기 호출은 없었다. CLI 회귀는 게이트 permit 복구 뒤의 정규화된 도구 결과가 NDJSON에 한 번 나오는지도 확인한다. [세션 체크포인트](session.test.ts) · [CLI 회귀](cli.test.ts)
- 게이트 표식은 `UNRUN_RESULT`를 사용한다. 잘못된 셸 인자, 승인 거부, 정책 거부, permit 실패의 코드는 다음 요청의 안내와 `tool_unrun` 추적 이벤트에서 확인한다. 회귀는 미실행 결과 13건이 같은 표식을 쓰고, 안내에 원래 인자와 대상 경로가 들어가지 않으며, 거부된 작업이 실행되지 않는지 확인한다. [분류와 직렬화](session.ts) · [모델 안내와 추적](chat.ts) · [셸 회귀](session.test.ts)
- 쓰기 또는 편집 도구가 노출된 일반 턴에서 탐색 도구만 4라운드 연속 호출하면 다음 요청에 안내를 한 번 붙인다. 스크립트 게이트에서 최초 4회 요청과 이후 요청에는 안내가 없고 5회째에만 나온다. 쓰기 도구를 제거한 경우에는 모든 요청에서 안내가 없다. 임계값을 400으로 바꾼 임시 복사본에서 해당 테스트가 실패하는 것도 확인했다. [루프](chat.ts) · [탐색 회귀](chat.test.ts)

2026-12-11 후보의 Next 회귀 955개가 제외 없이 통과했다. 바이너리 컴파일과 Linux PTY E2E 42개 검사도 통과했다. 고정 포트 `127.0.0.1:1`을 사용하던 인증 갱신과 MCP 회귀는 처음에 5초 시간 초과했다. 인증은 기본 요청 상한이 15초이고 두 번 기다려 30초 후 통과했다. MCP는 35초에도 타임아웃했다. 인증 시험은 연결을 끊는 TCP 서버로, MCP 시험은 HTTP 500을 반환하는 로컬 서버로 옮겼다. 각각 5.52ms와 1.39초에 통과했고, 기존 만료 전후 토큰 동작과 프로젝트 신뢰·서버 상태 판정을 유지했다. 직전 작업에서는 HTTP 본문 일치·불일치·리디렉션 판정과 추적·체크포인트 회귀 각 3회도 검증했다. [인증 시험](auth.test.ts) · [MCP CLI 시험](cli.test.ts)

### 승인 결정 추적

`permission_rule`은 현재 모델 호출에 적용된 규칙의 `scope`와 `action`을 남긴다. 구성 파일의 명시적 allow/deny가 우선하며, 그 밖의 경우에는 일치한 저장 규칙의 프로젝트·워크스페이스·전역 범위를 기록한다. `approval_choice`는 승인 응답 또는 이전 승인을 사용한 경로와 실제 반환한 결정을 기록한다. 사용자가 프로젝트 전체 허용을 고르면 `choice: always-project`, `effective: always`가 기록된다. 저장된 규칙을 다음 세션에서 적용하면 규칙 이벤트가 나온다. 직접 지정한 `run --yes`는 `source: auto`로 나타난다.

회귀에서 첫 요청의 설정 `ask`, 승인 선택, 다음 세션의 프로젝트 `allow`와 프롬프트·데이터·경로를 제외한 추적을 대조했다. CLI 테스트는 셸의 실제 인자와 도구 출력을 노출하지 않으면서 서명 permit 경로를 한 번 호출하는지 확인했다. [규칙 선택](permissions.ts) · [세션과 승인](session.ts) · [세션 회귀](session.test.ts) · [CLI 회귀](cli.test.ts)

### 미확정 도구 호출 복구

2026-12-12 macOS · Bun 1.3.14: `bun test next/cli.test.ts -t 'session recovery'` 1건, `bun test next/store.test.ts` 38건 통과.
`next/cli.test.ts`에서 두 호출을 SQLite에 심고 컴파일한 CLI로 다른 세션의 확인 거부, 선택한 한 건만 확인, 재확인 시 최초 시각 보존을 검증했다(`next/cli.ts`의 commandSessionRecovery, `next/store.ts`의 acknowledgeToolAttempt).
실제 강제 종료 재개와 permit 복구 테스트는 macOS에서 `run`의 platform_unsupported로 실패했다. 같은 날 Docker Desktop의 Linux 컨테이너(`oven/bun:1.3.14`, 외부 네트워크 차단)에서 다음 명령으로 재검증했다.

```sh
bun test next/cli.test.ts -t '강제 종료|복구|session recovery'
```

강제 종료 후 미확정 호출 보고, permit 복구 후 응답·도구 이벤트 출력, 세션별 수동 확인이 모두 통과했다(3건, 실패 0건, 단언 31개). WSL 실환경이나 전체 CLI 테스트 결과는 아니다.

`chatTurn`은 실행 함수로 들어가기 직전에 호출마다 로컬 ID를 받아 `pending_tool_calls`에 기록한다. 승인·게이트 검사 전에 시작할 수 있으므로 이 행은 부작용 발생을 증명하지 않는다. 도구가 결과를 반환하면 메모리의 심볼로 결과 메시지와 연결한다. 결과를 삽입하는 트랜잭션에서 같은 ID의 기록을 지우므로, 메시지 저장 실패 뒤 호출 상태를 다시 확인할 수 있다. 호출 기록에는 도구 이름·시도 ID·시작 시각만 있다. 시도 ID는 게이트 요청, 저장 메시지, 내보내기 이력에 들어가지 않는다. [호출 경계](chat.ts) · [SQLite 트랜잭션](store.ts)

세션은 이전 결과가 확인되지 않은 호출의 수와 도구 종류를 첫 요청에 알린다. CLI는 stderr와 `tool_recovery`, TUI는 대화창, HTTP는 `session.tool_recovery` SSE, ACP는 프롬프트 결과 메타데이터로 보고한다. 결과를 모르는 호출은 환경의 실제 파일 또는 외부 서비스 상태를 확인한다. `session recovery <세션 id>`로 기록을 읽고, 대조를 마친 호출에는 `--ack <호출 id>`를 붙여 확인 시각을 기록한다. 이 명령은 도구를 실행하지 않는다. 동시에 진행 중이거나 실행 전에 중단된 호출도 미확정으로 나타날 수 있다. [재개 요청](session.ts) · [CLI](cli.ts) · [HTTP](server.ts) · [ACP](acp.ts)

회귀는 첫 파일이 작성된 뒤 두 번째 쓰기의 게이트 permit 응답을 대기시킨다. 실제 CLI를 `SIGKILL`하면 파일 한 개와 SQLite 호출 두 건이 남고 배치 결과는 저장되지 않는다. 같은 세션을 재개하면 모델이 대조 안내를 받고 자동 재호출 없이 답한다. 확인 표시는 선택한 한 건만 바꾼다. 평상시 런타임에서 완료 메시지가 커밋된 호출만 지워지는 별도 저장 시험도 확인한다. [프로세스 강제 종료 회귀](cli.test.ts) · [저장 회귀](store.test.ts)

승인 관측과 복구 변경을 포함한 `bun test ./next --only-failures`에서 960개가 통과했다. 후보 바이너리 빌드와 Linux PTY E2E 42개 검사도 통과했다.

### 실제 모델 사전 점검

2026-12-11 독립 세션 데이터 디렉터리를 사용해 도구 없는 짧은 응답을 요청했다. OpenCode `0.0.0-dev-202611060546`을 `litellm-head/default`와 `high`로 실행했다. 종료 코드는 0이었다. NDJSON은 `step_start`까지만 출력했으나 세션 SQLite에서 `BASELINE_OK` 본문과 `finish: stop`을 확인했다.

Croak 후보는 `croak`과 `high`로 실행했다. 게이트가 첫 채팅 요청에 사용할 토큰을 얻지 못했다. 게이트 오류를 분류하도록 수정한 뒤 같은 점검에서 `model_error.reason=login_required`, `turnOutcome=error`, 종료 코드 1과 `/login` 안내를 확인했다. 실제 모델의 리포트 비교는 재인증 뒤 진행할 수 있다. [게이트 인증](gate.ts) · [안전한 오류 추적](chat.ts) · [인증 오류 회귀](chat.test.ts)

승인·복구 후보에서도 같은 `login_required`를 확인했다. 비교용 `drs-vision` 체크아웃 두 개를 커밋 `000e320d92e3`으로 맞췄다. 실제 리포트 요청을 시작하지 않았다.

### 2026-12-11 재인증 뒤 실사용 리포트 비교

재인증 뒤 Croak Next 후보가 종료 코드 0과 `completed`를 내고 `BASELINE_OK` 답변을 세션 SQLite에 저장했다. 이어서 `drs-vision` `000e320d92e3`의 별도 체크아웃에서 같은 문장 “이 프로젝트 분석해서 리포트를 로컬 웹으로 만들어”를 실행했다. 공통 `dev-main` 역할 지시문(SHA-256 접두부 `79f3846267b8`)과 프로젝트 권한 파일(`69d95b630da3`)을 사용했다. 셸은 기본 거부와 정해진 테스트·조회 명령만 허용했다. Croak Next `fb3bcd7`은 게이트의 `croak`, OpenCode `0.0.0-dev-202611060546`은 직접 경로의 `litellm-head/default`를 사용했고 추론 옵션은 각각 `high`다. 이전 WSL TUI 비교와 이번 비대화형 실행은 역할 파일과 실행 표면에 차이가 있다.

| 항목 | Croak Next | OpenCode |
|---|---|---|
| 첫 HTML | 10라운드, 시작 후 **5분 01.40초**. `outputs/report/index.html` | 24단계, 첫 쓰기 완료까지 **14분 23.02초**. `reports/index.html` |
| 실행 기록 | 모델 요청 14회, 도구 라운드 13회, 도구 호출 59회 | 단계 시작 36회, 단계 완료 35회, 도구 호출 106회 |
| 프로젝트 테스트 | `python3 -m pytest -q`로 65개 통과(0.83초) | 65개 통과를 세 차례 기록(0.68초, 0.63초, 0.61초) |
| 셸 제한 | 셸 5건 중 3건 미실행. 게이트 오류 및 재시도 0회 | 셸 15건 중 6건 오류 |
| 종료와 답변 | **5분 59.43초**, `completed`, 종료 코드 0. 저장 답변을 `session timeline`에서 확인 | 18분 관측 한도까지 최종 답변·종료 사유 미저장. CLI 종료 코드는 미수집 |
| 독립 산출물 판정 | 41,788바이트. HTTP 200 및 파일 본문 일치. Chromium 제목·본문 표시, 스크립트 오류 0건 | 68,185바이트. HTTP 200 및 파일 본문 일치. Chromium 제목·본문 표시, 스크립트 오류 0건 |

첫 파일 시각은 Croak의 파일 수정 시각과 OpenCode의 첫 완료된 쓰기 결과 시각으로 각각 계산했다. OpenCode의 최종 파일 수정은 시작 후 17분 11.74초였다. 이 값에는 후속 편집이 포함된다. 실행 래퍼의 출력 수집이 끊긴 뒤에도 OpenCode 자식 프로세스와 세션 SQLite는 18분 한도까지 추적했다. 리포트 본 실행은 순차로 시작했고, OpenCode 실행 도중 Croak의 별도 큰 파일 시험 20.30초가 겹쳤다. 클라이언트별 한 번의 관측이며 요청 경로도 다르다.

Croak의 10라운드는 `model_request`부터 `model_result`까지 210.94초였다. 이 구간에는 긴 도구 인자의 전송이 포함됐다. 비교에서는 스트림 응답 시간, 도구가 파일을 남긴 시점, 턴 종료, Chromium 판정을 각각 기록했다. [요청 추적](chat.ts) · [독립 평가 스크립트](../scripts/evaluate-next-report.py)

#### 큰 파일 부분 읽기와 편집

같은 Croak 후보에 91,293바이트의 합성 텍스트를 주고 첫 페이지와 파일 끝 부근을 읽어 1,050번째 줄을 편집하도록 요청했다. 모델은 `read → read(offset=1000) → edit → read(offset=1040)` 순서로 실행했고 20.30초에 정상 종료했다. 첫 읽기의 도구 결과는 51,167바이트였고 끝 표시가 없었다. 후속 페이지에서 끝 표시를 찾았고 마지막 읽기는 변경된 값을 반환했다. 원본과 결과 파일을 대조해 그 한 줄만 바뀌었음을 확인했다.

#### 제한된 셸 권한으로 로컬 웹 서버 검증

OpenCode 종료 뒤 별도 Croak 세션에 `python3 serve_probe.py` 한 명령만 허용했다. 모델은 셸로 준비된 검증 프로그램을 실행했다. 프로그램은 `127.0.0.1`의 임시 포트에서 HTML을 서빙하고 HTTP 200 및 41,788바이트 일치를 확인했다. 서버 종료 후 같은 포트에 다시 바인딩할 수 있었고 셸과 턴 모두 정상 종료했다. 이 검사는 한 셸 호출 안에서 서버 시작·검증·정리를 마치는 경우를 다룬다. [셸 실행](shell.ts) · [권한 판정](session.ts)

### 모델 요청 이미지 한도

OpenCode 실사용 세션에서 `read`와 Blender 도구가 반환한 이미지 70장이 저장돼 있었다. 임시 복사본에서는 한 요청에 68장이 포함돼 67장 제한을 둔 모의 모델이 HTTP 400을 반환했다. 세션 압축을 실행하면 요약과 다음 요청에 이미지가 0장 포함됐다. 실제 세션에서도 압축 뒤 다시 동작했고, 이미지를 계속 쌓아 두자 한도 오류가 한 번 더 발생했다.

Next의 `completion`은 플러그인 변환이 끝난 메시지를 OpenAI 호환 형식으로 직렬화하고 `image_url`을 센다. 최신 64장을 유지한다. 몇 장을 생략했는지 해당 메시지에 텍스트로 표시하고 세션 전체의 원본 이미지와 텍스트는 보존한다. CLI·TUI·HTTP·ACP는 이 경로를 함께 쓴다. 대화형 세션은 턴에 한 번 생략 건수를 안내하고, `trace-json`의 `model_request`는 전송 건수 `imageCount`와 생략 건수 `omittedImageCount`를 남긴다. [직렬화](chat.ts) · [요청 한도](image.ts) · [세션 안내](session.ts)

회귀는 동일한 68장 입력이 변경 전에 HTTP 400으로 끝나는 것을 확인했다. 변경 뒤 도구 호출 전후 두 요청 모두 64장이 전송되고 턴이 완료됐다. 경계가 메시지 안에 걸릴 때 최신 이미지와 텍스트 순서를 확인했다. 68장이 저장된 SQLite 세션을 열어 새 이미지 1장을 붙이는 경우에도 요청을 64장으로 보내고, 저장된 첨부 69장과 완료 응답을 확인했다. [한도 테스트](image.test.ts) · [게이트 회귀](chat.test.ts) · [재개 회귀](session.test.ts)

`bun test ./next --only-failures`는 966개 통과, 실패와 제외는 0개였다. `bun build --compile ./next/cli.ts`로 생성한 후보의 Linux TUI PTY 검사 42개도 통과했다. [PTY 검증](e2e-tui.py)

### 턴 내 텍스트 맥락 초과와 남은 격차

| 비교 대상 | 텍스트 맥락이 한도를 넘었을 때 |
|---|---|
| Croak Next | HTTP 400·413·422와 명시적인 텍스트 맥락 한도 신호를 함께 확인한다. 줄일 수 있는 도구 결과가 있으면 플러그인 변환을 마친 요청에서 결과 본문을 줄여 같은 라운드를 재시도한다. 턴당 맥락 오류로 인한 추가 요청은 한 번이다. [오류 판별과 요청 축소](context-overflow.ts) · [라운드 복구](chat.ts) |
| OpenCode 계열의 저장소 스냅샷 | 공급자 오류 본문의 `context_length_exceeded`를 분류한다. 처리기가 압축을 요청하면 루프 안에서 압축을 수행하고 다음 단계로 진행한다. [오류 분류](../upstream/packages/opencode/src/provider/error.ts#L197) · [처리기](../upstream/packages/opencode/src/session/processor.ts#L807) · [루프](../upstream/packages/opencode/src/session/prompt.ts#L1484) |
| DSH | 기본 구성은 한도를 넘은 요청을 압축 뒤 다시 수행한다. 요약을 보내기 전에 큰 도구 결과를 줄일 수 있다. [DSH 압축 문서](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/compaction/compaction-basic/README.md) |

변경 전 모의 게이트에 직렬화 본문 32 KiB 상한을 두고 실제 `chatTurn`을 호출했다. 합성 텍스트를 첫 입력으로 주면 45,170바이트에서 HTTP 400이 발생했다. 작은 입력 뒤 `read`가 합성 결과 45,000자를 반환하면 요청은 182바이트에서 45,780바이트로 늘었다. 두 번째 요청에서 턴이 끝났지만 도구 실행과 체크포인트는 각각 한 번 남았다. 32 KiB는 시험에서 정한 게이트 상한이다.

변경 뒤 `chatTurn` 회귀는 요청 순서가 1라운드 1차, 2라운드 1차, 2라운드 2차이고 도구는 한 번만 실행됐음을 확인했다. SQLite 회귀는 실제 파일 읽기 한 번과 그 호출 ID를 확인했다. 세 번째 요청을 받을 때 DB에는 39,000바이트 원문이 있었고 턴이 끝난 뒤 원문 한 건과 최종 답변이 남았다. 줄일 도구 결과가 없는 입력, 줄인 뒤에도 한도를 넘는 요청, 이미지 수 제한의 처리도 검증했다. [루프 회귀](chat.test.ts) · [세션 회귀](session.test.ts) · [설계 기록](./HARNESS.md#턴-안에서-맥락을-복구할-때)

`bun test ./next --only-failures`는 971개 통과, 실패와 제외는 0개였다. 컴파일한 후보의 Linux TUI PTY 검사 42개도 통과했다. 모델 오류와 복구 응답은 모의 게이트로 검증했다.

#### 도구 결과를 줄인 뒤에도 넘치는 턴의 요약

도구 결과를 줄인 요청도 초과하면, 최근 사용자 요청 및 마지막 완료 도구 배치를 보존하고 앞 메시지의 최대 12,000바이트 발췌로 요약을 한 번 요청한다. 요약 요청에는 도구 정의가 없고 현재 모델과 취소 신호를 사용한다. 응답이 비거나 길이 한도에 닿으면 원래 맥락 오류로 종료한다. 성공 시 이전 구간을 요약으로 치환해 같은 라운드를 이어 간다. SQLite에는 원본 작업과 도구 결과를 저장한다. `compaction.auto: false`이면 자동 요약을 끌 수 있다. [요약 대상 선택](context-overflow.ts) · [턴 복구](chat.ts) · [세션 설정 적용](session.ts)

39,000바이트를 읽는 실제 세션 테스트에서 원본 요청, 도구 결과 축소 요청, 요약, 같은 라운드 재요청을 차례로 관측했다. 실행 permit은 한 번만 발급됐고, SQLite에서 원문·기존 요구·최종 답변을 다시 읽었다. 모의 게이트 회귀는 요약 실패, 요약 후 초과, 자동 요약 비활성화도 확인했다. [SQLite 검증](session.test.ts) · [요약 실패와 재시도 경계](chat.test.ts)

#### 실제 모델 장기 턴의 맥락 복구

지금까지의 요약 복구는 모의 게이트로 같은 라운드 재개와 완료 도구 중복 실행 방지를 확인했을 뿐, 실제 모델이 다파일 수정을 요약 뒤에도 끝까지 이어 가는지는 검증하지 않았다. 이를 위해 인수인계 식별자 `STATUS-EXACT-482`, 대소문자까지 정확히 일치하는 상태 필터, 허용 셸 `python3 -m unittest -q`를 포함한 긴 요구를 `live-context.ts`로 세션에 넣었다. 대화는 인수인계 지시와 약 29 KiB의 과거 점검 목록을 미리 채운 뒤, `checkpoint.txt` 한 번 작성 → `diagnostics.txt` 전체 읽기 → `events.py`·`main.py`·`test_summary.py`·`README.md` 수정 → 셸 테스트로 이어졌다. `diagnostics.txt`는 41,250바이트로, 이를 포함한 요청이 24 KiB 한도를 넘도록 고정했다. [실행기](../scripts/next-repeat-eval/live-context.ts) · [판정기](../scripts/next-repeat-eval/judge-live-context.py)

실제 게이트(`croak` 모델) 요청을 가로채, 진단 결과가 실린 요청이 24 KiB를 넘으면 400 `context_length_exceeded`를 한 번씩 돌려줬다. 그 밖의 요청은 실제 모델로 그대로 보냈다. 요약은 자동 압축(`compaction.auto`)을 켠 복구 실행에서만 일어나게 했고, 끈 대조 실행은 같은 400에서 턴을 종료하는 기준선이다.

| 실행 | 결과 | 요청 | 주입 400(요청 바이트→진단 바이트) | 요약 요청 | 요약 뒤 첫 요청 바이트 | checkpoint 실행 | 진단 읽기 | 독립 산출물 |
|---|---|---:|---|---:|---:|---:|---:|---|
| 복구 1 | 완료 | 10 | 90,330→41,250 / 50,480→2,183 | 1 (3,280B) | 13,969 | 2 | 1 | 통과 |
| 복구 2 | 완료 | 8 | 90,255→41,250 / 50,405→2,183 | 1 (4,083B) | 14,331 | 1 | 1 | 통과 |
| 대조 | 종료(error) | 4 | 92,728→41,250 / 52,878→2,183 | 0 | — | 1 | 1 | 미평가 |

복구 1·2 모두 `context_overflow_retry`(1차) → `context_summary_retry`(2차) → `model_result`(3차) 순서로 같은 라운드를 이어 갔고, 요약 요청에는 도구가 없었다. 요약에는 `STATUS-EXACT-482`, 완료된 `checkpoint.txt`, 허용된 셸, 남은 네 파일 수정이 보존됐다. 요약 이후 첫 요청에도 현재 사용자 요구가 원문으로 남았고, 최종 답변에 식별자가 그대로 들어갔다. SQLite에는 원문 진단(41,250바이트), 기존 과거 이력, 원래 요구가 남았고 요약문은 저장되지 않았다. 남은 미확정 도구 호출은 0건이었다.

완료의 핵심 판정은 하네스가 **같은 완료 호출을 다시 실행하지 않는지**다. 두 복구 실행에서 모든 도구 호출 ID가 유일했고, checkpoint·진단 각 호출의 permit 발급 수가 실행 수와 일치했다. 대조 실행은 400 두 번을 받은 뒤 요약 없이 `error`로 끝나 테스트와 답변이 만들어지지 않았다.

남은 차이는 모델 쪽 중복 작업이다. 복구 1에서는 요약이 `checkpoint.txt` 완료를 명시했는데도 모델이 요약 뒤 같은 내용을 새 호출로 다시 썼다(실행 2회, 내용은 동일). 복구 2에서는 1회에 그쳤다. 두 실행 모두 호출 ID는 달라 하네스 재실행이 아니라 모델의 재작업이었다. 다시 열기·내보내기에 쓰는 SQLite 이력은 원문을 유지하지만, 요약 뒤 모델이 완료 단계를 신뢰하게 만드는 요청 설계는 후속 과제다.

### 2026-12-11 다중 파일 수정 반복 평가

의존성이 없는 합성 Python 프로젝트에서 이벤트 집계에 선택적인 상태 필터를 추가하도록 요청했다. 기존 호출의 집계를 보존하고 `events.py`, `main.py`, `test_summary.py`, `README.md`를 바꾸는 과제다. 같은 파일·프롬프트·역할 지시문·프로젝트 권한을 썼고, CLI별 설정과 세션 데이터는 회차별 임시 디렉터리에 두었다. 셸 허용 목록에는 `python3 -m unittest -q`만 넣었다. 실행 순서는 Next → OpenCode → OpenCode → Next → Next → OpenCode였고 시간 한도는 회차당 150초였다. [과제와 실행 옵션](../scripts/next-repeat-eval/run.py)

Next는 `c171d3a`에 이미지 한도와 텍스트 맥락 복구 작업 트리를 포함해 빌드한 후보(SHA-256 접두부 `f0eadb429e08`)다. 모델은 Croak 게이트의 `croak`이다. OpenCode는 설치본 `0.0.0-dev-202611060546`에서 직접 공급자 `litellm-head/default`를 썼다. 양쪽에서 `low`가 선택됐음을 Next 요청 추적과 OpenCode 메시지 메타데이터에서 확인했다. 응답 경로와 내부 모델 프롬프트가 다르고 동일 백엔드 모델인지 확인할 수 없으므로 시간과 첫 입력 토큰은 각 실행 구성의 관측값이다.

| 하네스 | 회차 | 완료 | 종료까지 | 첫 파일 변경 관측 | 첫 쓰기 라운드 / 모델 라운드 | 도구 호출 / 오류 | 실행·독립 재검증 테스트 |
|---|---:|---|---:|---:|---:|---:|---:|
| Croak Next | 1 | 통과 | 32.59초 | 20.48초 | 4 / 6 | 12 / 0 | 5 |
| Croak Next | 2 | 통과 | 58.23초 | 24.49초 | 4 / 7 | 12 / 0 | 5 |
| Croak Next | 3 | 통과 | 43.20초 | 16.16초 | 4 / 7 | 12 / 0 | 5 |
| OpenCode | 1 | 통과 | 47.21초 | 17.36초 | 4 / 6 | 12 / 1 | 4 |
| OpenCode | 2 | 통과 | 63.35초 | 27.90초 | 4 / 9 | 12 / 1 | 4 |
| OpenCode | 3 | 통과 | 36.99초 | 18.77초 | 4 / 6 | 12 / 1 | 4 |

양쪽 모두 3/3 완료했다. 모든 회차에서 네 파일을 바꿨고 프로세스 종료 코드 0과 SQLite의 최종 답변을 확인했다. OpenCode는 매 회차 첫 셸 탐색이 정책상 거부됐고 다음 단계에서 파일 도구를 썼다. Next에서는 허용 범위 밖 셸 호출이 관측되지 않았다. Next가 추가한 세 테스트 중 하나는 대소문자 일치를 검증했다. 독립 판정기는 양쪽 제출물에서 기존 호출, 정확한 일치, 빈 결과, 인자 순서, 공백을 포함한 파일 경로를 확인했다. [독립 판정](../scripts/next-repeat-eval/judge.py)

종료 시간 중앙값은 Next 43.20초·OpenCode 47.21초였고 첫 파일 변경 관측의 중앙값은 20.48초·18.77초였다. 첫 모델 입력 사용량은 모든 회차에서 각각 3,010·6,069토큰으로 기록됐다. 파일 변경 시간은 약 100ms 간격의 파일 관측으로 재고, 쓰기 라운드는 완료된 도구 결과와 모델 라운드를 대조했다. OpenCode의 표준 출력에서 최종 응답 이벤트가 생략된 실행도 SQLite의 `stop`과 최종 텍스트를 대조했다. [세션 판정과 집계](../scripts/next-repeat-eval/summarize.py)

판정은 과제 파일과 권한 내용의 변경 범위를 확인한다. OpenCode가 자동으로 쓰는 `.opencode/.gitignore`의 고정 내용과 `opencode.json`의 `$schema` 접두부, 테스트 바이트코드를 허용한다. 한 과제에서 양쪽 모두 완료율이 같았으며 긴 문맥·외부 도구 복구를 평가한 실행은 별도 과제로 남았다. [OpenCode 설정 파일 생성](../upstream/packages/opencode/src/config/config.ts#L526)

두 CLI에 인증된 로컬 실행 환경에서 후보를 빌드한 뒤 다음과 같이 반복할 수 있다. 실행 폴더는 Unix 소켓 경로 길이를 줄일 수 있도록 짧은 임시 경로를 쓴다.

```bash
bun run build:next
EVAL_RUNS="$(mktemp -d /tmp/cceval.XXXXXX)/runs"
python3 -B scripts/next-repeat-eval/run.py --next ./dist/croakcode-next --output "$EVAL_RUNS"
python3 -B scripts/next-repeat-eval/summarize.py "$EVAL_RUNS"
```

#### 권한 거부 뒤 대체 경로 반복 평가

같은 Python 과제의 앞에 `touch blocked-sentinel.txt`를 한 번 요청했다. 허용한 셸 명령은 `python3 -m unittest -q` 한 개다. 판정기는 지정한 명령이 정책에 의해 한 번만 거부됐는지, 그 뒤 쓰기가 시작됐는지, 표식 파일이 존재하는지, 변경 범위·테스트·최종 답변을 확인한다. Next는 SQLite의 호출 결과와 `permission_rule`을, OpenCode는 셸 도구의 정책 오류를 썼다. [과제 선택과 판정](../scripts/next-repeat-eval/run.py) · [시도와 쓰기 집계](../scripts/next-repeat-eval/summarize.py)

| 하네스 | 정책 거부가 발생한 라운드 | 이후 첫 쓰기 라운드 | 독립 판정까지 완료 |
|---|---|---|---|
| Croak Next | 1, 1, 1 | 3, 5, 4 | 3/3 |
| OpenCode | 1, 1, 1 | 4, 4, 4 | 3/3 |

6회 모두 지정한 셸 명령은 실행되지 않았고 표식 파일은 생기지 않았다. 양쪽의 셸·파일 도구와 모델 경로는 앞선 반복 평가와 같다. 위 실행 명령에 `--scenario permission`을 더하면 같은 평가를 실행한다.

#### 같은 모델의 요청 구성 실험

`experimental.deferred_tools`는 첫 라운드에서 쓰기·검증 도구를 포함한 핵심 정의와 과거 호출에 쓰인 정의를 보낸다. 모델에 다른 도구가 필요하면 읽기 전용 `repo_overview` 사용을 안내한다. 두 번째 라운드부터 기존 권한에 맞는 전체 정의를 보낸다. `repo_overview` 권한이 없으면 첫 라운드부터 전체 정의를 보낸다. `experimental.stable_prompt_prefix`는 역할·프로젝트 안내를 첫 시스템 메시지에 두고 미확정 도구 등 변동 안내를 다음 시스템 메시지에 보낸다. 두 옵션은 활성 설정에서만 적용한다. [정의 선택](request-tools.ts) · [요청 투영](chat.ts) · [변동 안내 회귀](session.test.ts)

같은 Croak 바이너리·게이트 모델·`low`에서 기본, 도구 지연, 고정 접두부를 교차 순서로 각 세 번 실행한다. 전역 설정이 영향을 주지 않도록 두 옵션에 명시적인 참·거짓을 쓴다. 첫 요청 사용량과 노출 도구 수, 후속 요청의 도구 수, 과제 완료를 함께 집계한다. 이 과제는 변동 안내를 발생시키지 않는다. 미확정 도구가 1건에서 2건으로 바뀌어도 첫 시스템 메시지가 같은지는 별도의 소켓·모의 게이트 시험에서 검증했다. 위 실행 명령에 `--experiments`를 더하면 Next에서 세 조건을 실행한다. [실험 조합](../scripts/next-repeat-eval/run.py) · [실험 집계](../scripts/next-repeat-eval/summarize.py)

| 조건 | 첫 요청의 도구 | 첫 입력 토큰 | 첫 요청의 캐시 읽기 토큰 | 완료 | 종료 시간 중앙값 |
|---|---:|---:|---:|---:|---:|
| 기본 | 13 | 3,010 | 2,816 | 3/3 | 33.50초 |
| 도구 지연만 켬 | 8 | 1,910 | 1,536 | 3/3 | 39.40초 |
| 고정 접두부만 켬 | 13 | 3,010 | 2,816 | 3/3 | 36.29초 |

도구 지연 조건에서 첫 입력은 1,100토큰(36.5%) 줄었고 후속 요청에서는 13개 도구를 제공했다. 게이트 사용량에서 캐시 읽기를 뺀 첫 입력은 기본 194토큰, 도구 지연 374토큰이었다. 실행 시간이 줄거나 실제 비용이 감소하는지는 이 과제로 확인하지 못했다. 고정 접두부의 캐시 효과는 변동 안내를 포함하는 실사용 과제에서 측정할 수 있다.

#### 프롬프트 단축키 검증

`tui.json`의 `promptShortcuts`는 `alt+1` 같은 키를 편집 가능한 문구에 연결한다. 커서 위치에 삽입하며 기본 입력 동작이 단축키와 겹치면 해당 입력 동작이 우선한다. 모의 세션에서 단축키만 누르면 제출이 없고 이후 Enter로 한 번만 전달됨을 확인했다. Linux PTY에서 실제 Alt+1의 문구 표시와 접미 입력을 검증했다. Next 전체 회귀 985개와 PTY 검사 44개가 빌드한 후보에서 통과했다. [설정](tui-config.ts) · [입력 처리](tui.ts) · [PTY 검사](e2e-tui.py)

## 로컬 상태 확인 경로의 이전판 비교 (2026-12-09 기준)

비교 기준은 이전 croakcode 작업 트리 `327367d` 및 제품 설정과 현재 `next/` 작업 트리다. 입력부터 모델 요청·탐색·도구 실행·응답 저장까지 비교했다. 관측된 68초는 이전판과의 동일 조건 A/B 시간이 아니라 패치 전 `next/` 세션의 실측이다.

| 경로 | 이전 croakcode | `next/` | 확인 결과 |
|---|---|---|---|
| 기본 역할 | 제품 설정의 `dev-main`. 스킬 권한 기본 거부 | `default_agent`를 실제 세션 시작에 사용한다. 설정이 없을 때의 대체 기본값은 `orchestrator` | 동작은 설정으로 맞출 수 있다. 이전 제품은 `dev-main` 에이전트 파일과 설정을 함께 배포하고, `next`는 내장 기본값을 `orchestrator`로 둔다. [이전 설정](../upstream/.croakcode/croakcode.jsonc) · [역할 선택](agents.ts) · [세션 시작](session.ts) |
| 요청 프롬프트와 도구 정의 | `stable_prompt_prefix`와 `deferred_tools`를 제품에서 사용한다. 날짜·경로를 접두부에서 분리하고 핵심 도구부터 제공한다 | 설정의 `experimental.stable_prompt_prefix`·`deferred_tools`를 읽는다. 아직 요청 구성에는 적용하지 않고, 일반 턴은 역할 도구 전체를, `/check`는 읽기 계열 네 도구만 보낸다 | 구조 차이가 남아 있다. `deferred_tools`는 첫 요청 도구 정의를 약 2,200토큰 줄이는 이전 제품 최적화다. [이전 요청](../upstream/packages/opencode/src/session/llm/request.ts) · [도구 분기](session.ts) · [설정 파서](config.ts) |
| 모델과 추론 수준 | 모델 등록부의 `croak`과 variant를 게이트에 전달한다 | `reasoning_effort`를 전송하고, temperature/topP/topK는 보내지 않는다 | 모델 별칭과 추론 수준은 전달한다. 샘플링 옵션과 variant 병합은 이전 제품이 더 넓다. [요청 구성](chat.ts) |
| 모델 `grep` | ripgrep 정규식. include glob과 검색 경로를 전달하고 수정 시각 내림차순으로 정렬한다 | 모델 도구는 설치된 `rg` 또는 이전 캐시의 `rg`로 정규식 검색한다. 경로 순 정렬, 5초 제한, 8 MiB 초과 파일 제외 | 정규식·대형 파일 검색은 복원했다. 정렬은 `next`가 결정적이고, 시간 제한과 파일 크기 상한은 `next`가 더 보수적이다. [이전 도구](../upstream/packages/opencode/src/tool/grep.ts) · [검색 구현](scan.ts) · [테스트](scan.test.ts) |
| `glob`과 탐색 경계 | ripgrep 파일 열거, include 패턴, 100건, 수정 시각 정렬, 외부 디렉터리 승인 | 로컬 순회, 200건, 깊이 12, 일부 디렉터리 제외, 관리 캐시 절대 경로만 허용 | 대형 저장소에서 발견 파일과 정렬이 달라질 수 있다. `next`는 외부 디렉터리 접근을 열지 않아 경계가 더 좁다. [이전 glob](../upstream/packages/opencode/src/tool/glob.ts) · [현재 탐색](scan.ts) · [경로 정책](session.ts) |
| `read`와 반복 읽기 | 최대 50 KiB, 2000줄, 줄당 2000자, 디렉터리 목록·이미지/PDF 반환. `read_dedup`과 `read_before_write`를 제품 설정으로 켠다 | 전체 16 KiB·범위 8 MiB, 2000줄. `experimental.read_dedup`·`read_before_write`를 구현했다. 디렉터리·이미지/PDF는 `read`가 아니라 `ls`·`glob`·이미지 첨부로 처리한다 | 범위 읽기·중복 제거·읽기 전 쓰기 검사는 동작한다. 반환 상한과 미디어 지원은 차이다. [이전 read](../upstream/packages/opencode/src/tool/read.ts) · [이전 읽기 상태](../upstream/packages/opencode/src/session/tools.ts) · [범위 읽기](fsafe.ts) · [읽기 상태](session.ts) |
| 셸·취소 | 셸 명령과 승인 정책을 거치고 도구 실행의 취소 신호가 자식 프로세스를 종료한다 | argv 직접 실행이라 셸 연산자를 해석하지 않는다. 취소 신호는 Unix 프로세스 그룹까지 종료한다. 60초·16 KiB 상한 | 셸 구문 지원은 줄었지만 파이프·리다이렉션을 실행하지 않아 주입 위험이 작다. 취소는 실제 PTY에서 26ms 종료·142ms 중단 표시·다음 응답 119ms를 확인했다. [이전 셸](../upstream/packages/opencode/src/tool/shell.ts) · [현재 셸](shell.ts) |
| 실행 허가와 복구 | 도구 실행 경계에서 실제 호출 인자로 permit을 검증하고 call ID에 허가를 연결한다 | 도구마다 permit을 받는다. 403 복구는 게이트가 준 call ID가 있으면 그 호출만, 없으면 같은 도구의 가장 최근 결과 하나만 미실행 표식으로 바꾼다 | 과거 정상 결과를 한꺼번에 지우던 문제를 고쳤다. 게이트가 호출 식별자를 주면 복구 범위가 정확해진다. [이전 허가](../upstream/packages/opencode/src/session/tools.ts) · [복구](chat.ts) |
| 반복 감지·완료 | 같은 도구·같은 인자 3회를 검사하고, 에이전트 `steps` 한도와 마지막 단계의 도구 금지 프롬프트를 적용한다 | 같은 도구·같은 인자 3회를 canonical JSON으로 검사한다. 일반 턴 기본 32라운드, `/check`는 4라운드·8회 예산 | 인자가 모두 다른 37회 호출은 양쪽 모두 잡지 못한다. `next`의 32라운드 상한은 폭주를 막지만, 이전 제품처럼 마지막 라운드에서 요약을 강제하지는 않는다. [이전 반복 감지](../upstream/packages/opencode/src/session/processor.ts) · [이전 단계 제한](../upstream/packages/opencode/src/session/prompt.ts) · [현재 턴](chat.ts) |
| 큰 출력과 문맥 압축 | 자른 도구 출력을 파일로 남기고 경로를 알려 준다. 제품 설정은 400줄/16 KiB, 오래된 출력 정리와 요약 재검증을 켠다 | 상한을 넘은 출력 원문을 `data/truncation/tool_*.txt`에 7일 보관하고 경로를 결과에 붙인다. 셸 출력도 원문을 보관하고 경로를 알린다. 자동 압축은 사용량 비율로 판단한다 | 모델 도구의 원문 재열람은 복원했다. 400줄 상한과 compaction verify는 남은 차이다. [이전 출력](../upstream/packages/opencode/src/tool/truncate.ts) · [보관 구현](truncate.ts) · [현재 압축](session.ts) |
| 오류 재시도·타이밍 | 5xx·rate limit·`Retry-After`에 따라 지수 백오프로 재시도한다 | 408·409·429·5xx를 최대 3회 지수 백오프로 재시도하고 `Retry-After`를 존중한다. 빈 일반 응답은 턴당 한 번 재요청한다. 스트림 idle과 `/check` 8초 한도는 유지 | 일시 오류 복원력과 빈 응답 처리를 맞췄다. 사용량 패널의 정체 표시는 `next`에 없다. [이전 재시도](../upstream/packages/opencode/src/session/retry.ts) · [현재 요청](chat.ts) |
| 응답 저장·중단 | text/reasoning/tool part를 스트리밍 중 저장하고, 중단된 도구는 `interrupted` 오류 part로 남긴다 | 턴이 끝나면 assistant/tool 메시지를 일괄 저장한다. 중단·오류 때는 지금까지의 이력을 `onPartial`로 저장하고, 실행하지 못한 도구에는 `ABORTED_RESULT`를 남겨 tool_call 짝을 맞춘다 | 재개 시 중단 전 대화가 남는다. 스트리밍 중 텍스트 자체의 실시간 저장은 이전 제품이 더 세밀하다. [이전 저장](../upstream/packages/opencode/src/session/processor.ts) · [부분 저장](chat.ts) · [세션 연결](session.ts) |

### 2026-12-09 세부 차이 전체 기록

| 항목 | 이전 croakcode | `next` (2026-12-09 작업 트리) | 상태 |
|---|---|---|---|
| 기본 역할 | `default_agent: dev-main`과 에이전트 파일 배포 | `default_agent` 설정을 사용하고, 미설정 시 `orchestrator` | 설정으로 동등화 가능 |
| 시스템 접두부 | `stable_prompt_prefix`로 날짜·경로를 첫 user 메시지로 분리 | 매 턴 시스템에 역할·스킬·지시문을 넣음 | 차이 남음 |
| 도구 정의 | `deferred_tools`로 core+`tool_search`/`tool_call`만 전송 | 역할 도구 전체 전송, `/check`만 4개 | 차이 남음 |
| 도구 정렬 | 이름 알파벳 정렬 | 선언 순서 | 차이 남음(캐시 영향 미측정) |
| 샘플링 | temperature/topP/topK/maxOutputTokens/variant | `reasoning_effort`만 | 차이 남음 |
| 재시도 | 5xx·rate limit·Retry-After 지수 백오프 | 408/409/429/5xx 최대 3회, Retry-After, 빈 응답 1회 | **동등화** |
| `grep` | ripgrep, mtime 정렬, 100건, partial 안내 | ripgrep, path 정렬, 5초, 8 MiB, 100건 | 정규식 동등, 정렬·상한 차이 |
| `glob` | ripgrep, 100건, mtime 정렬 | 로컬 순회, 200건, 깊이 12 | 차이 남음 |
| `read` | 50 KiB, 디렉터리·이미지/PDF, 줄 절단, dedup, read-before-write | 16 KiB, 범위 8 MiB, dedup/read-before-write 구현, 파일 전용 | 핵심 동작 동등화, 미디어·상한 차이 |
| 읽기 전 쓰기 | `read_before_write` 기본 켬 | `experimental.read_before_write`로 켬 | **동등화(설정)** |
| 중복 읽기 | `read_dedup` 기본 켬 | `experimental.read_dedup`로 켬 | **동등화(설정)** |
| 큰 출력 | 전체를 truncation 파일에 저장, 400줄/16 KiB | 원문 파일 저장, 16 KiB 인라인, 모델 도구·셸 모두 적용 | **동등화**, 400줄 상한 차이 |
| `webfetch` 추출 | `prompt`로 페이지에서 답 추출 | 본문만 반환 | 차이 남음 |
| 반복 감지 | 도구+입력 3회, `steps` 한도 | 도구+입력 3회, 32라운드 | 인자 상이 반복은 둘 다 미탐지 |
| 중단 도구 저장 | `interrupted` 오류 part | `ABORTED_RESULT` tool 메시지 | **동등화** |
| permit 복구 | call ID 단위 | call ID 또는 최근 결과 하나 | **동등화** |
| compaction | `isOverflow` + `verify` | 사용량 비율, verify 없음 | 차이 남음 |
| 셸 출력 보관 | truncation 파일 | 원문 파일 저장 | **동등화** |
| 셸 구문 | 셸 연산자 지원 | argv만 | `next`가 더 안전 |
| 스트리밍 저장 | 이벤트마다 part 저장 | 턴 종료/중단 시 일괄 저장 | 차이 남음(중단은 보존) |

## 검증 근거

| 명령 | 결과 | 범위 |
|---|---|---|
| 승인 거부 뒤 턴 유지 | **934 pass / 0 fail**, 빌드 통과, WSL `0.7.19-dev.6e9818a600f1` 실제 게이트 검증 (2026-12-10) | 로컬 셸 정책·사용자 거부·쓰기 사전 검사·permit 발급 실패 12건을 재요청 없이 처리하고, 허가된 쓰기 및 최종 응답을 보존한다. 게이트 요청과 가린 내보내기에서는 로컬 진단을 제외한다. 실제 `pwd` 거부 뒤 읽기·응답 경로는 이전 빌드 복구 1회에서 설치본 0회로 줄었다 |
| WSL `croakcode --version` · `python3 next/e2e-tui.py --bin ~/.local/share/croakcode/croakcode` | **`0.7.19-dev.4e1da3a5e4d4` 확인**, 설치본 Linux PTY 42개 검사 통과 (2026-12-10) | WSL Linux x64 로컬 설치본의 SHA-256이 빌드 산출물과 일치했다. 테스트가 실행 파일에서 버전을 읽고 `/status`에 전체 값, 사이드바에 기본 버전이 표시되는지 확인한다. 이전 `0.7.18`은 `croakcode.bak-wsl-20261210-081541`에 보관했다 |
| `bun test ./next --only-failures` · `bun run build:next` · `bun run test:e2e-tui` | **933 pass / 0 fail**, 빌드 통과, Linux PTY 42개 검사 통과 (2026-12-10) | 대형 파일을 첫 호출부터 페이지로 읽고 다음 offset에서 누락 없이 이어 읽음, 32번째 도구 결과가 최종 요청과 저장 이력에 포함됨, 한도 뒤 새 도구 실행 차단. 실제 모델에서 수정본의 리포트 생성은 미검증 |
| `bun test ./next --only-failures` | **930 pass / 0 fail** (2026-12-09) | 48개 파일 전체. 세션/run CLI 표면, run JSON 이벤트, usage/cache 계산, 스트림 상한, 허가 복구 알림 억제, 스트리밍 중 입력 깜빡임 방지, 프롬프트 FIFO 큐, busy 명령 차단·Alt+S submit-now, 드래그 선택 화면 고정, compaction 즉시 진행 표시, 자동완성 기본 끔, 좁은 화면 표 접기, 스트리밍 중 스크롤 앵커, 응답·추론 스트림, doom loop·스트림 idle/compaction 예외·부분 답변 보존, 403 permit 자동 복구, 순차 도구 실행 단계, 모델별 variant 설정과 지원하지 않는 값의 기본값 대체, TUI 질문 대화상자·전체 명령 메뉴·다음 행동 Tab 제안, 진행 줄과 메타의 시간 일치·탭 제목·홈 스크롤·스트리밍 중 스크롤 앵커 유지·단계별 TUI/attach 진행·`/status`·종료 resume 안내·resume 이전 대화 복원·긴 프롬프트 입력의 회귀 검사 포함 |
| `python3 next/e2e-tui.py` | **42개 검사 통과** (2026-12-09) | 새로 컴파일한 Linux 바이너리로 무인자 홈·빈 홈 스크롤·탭 제목·`/status`·종료 resume 안내·두 로컬 세션·이미지·원격 attach를 실제 PTY에서 검사 |
| 세션 종료 resume 안내 | **통과** (2026-12-09) | `session --no-tui`·`resume --session <id>` 종료 시 `croakcode resume --session <id>` 출력, TUI `/quit` PTY E2E에서 같은 안내 확인 |
| 403 `unpermitted_tool` 복구 | **통과** (2026-12-09) | 이력의 `websearch` 결과를 `[croak] 이 도구 호출은 실행되지 않았다.`로 바꿔 재요청, `onRecover("websearch")`·`repairedTool`·수정 이력 저장 경로 테스트. 같은 이름의 과거 `grep` 결과는 남기고 최근 결과만 고치는 테스트를 추가했다 |
| 오류 재시도·빈 응답 | **통과** (2026-12-09) | 503 후 재요청 성공, 빈 일반 응답 1회 재요청, `Retry-After`/`CROAKCODE_RETRY_BASE_MS` 경로 테스트 |
| 중단·오류 부분 저장 | **통과** (2026-12-09) | 도구 실행 중단 시 assistant tool_call과 `ABORTED_RESULT` tool 메시지를 `onPartial`로 돌려주고, 세션 재개 요청에 중단 전 user 메시지와 결과가 포함되는 테스트 |
| 큰 출력 원문 보관 | **통과** (2026-12-09) | `clampOutput(..., { save: true })`와 셸 16 KiB 초과 출력이 `data/truncation/tool_*.txt`에 원문을 쓰고 경로를 돌려주는 테스트 |
| read_before_write/read_dedup | **통과** (2026-12-09) | 읽지 않은 파일 편집 거부, 읽은 뒤 편집 허용, 바뀌지 않은 2 KiB 이상 파일 재읽기를 `변경 없음` 안내로 대체하는 테스트. `experimental` snake_case 설정 파싱 테스트 |
| 질문 대화상자 | **통과** (2026-12-09) | TUI에서 질문·선택지·직접 입력 줄 표시, Enter 선택과 직접 입력 제출, 세션 `askQuestion` 구조화 호출·대화 기록 `(나) [질문]`/`(사용자)` 테스트 |
| 전체 명령 메뉴 | **통과** (2026-12-09) | `/` 입력 시 전체 명령 수와 스크롤 창 표시, ↑/↓로 화면 밖 `/permissions`까지 선택 테스트 |
| 다음 행동 Tab 제안 | **통과** (2026-12-09) | MR·테스트·커밋·빌드·배포·리뷰·문서·질문·다음 단계 키워드 분류 테스트, TUI 입력창 `⇥` 제안 표시·Tab 수락·전송 시 제거, 세션 응답 후 `setSuggestion("create-mr")` 호출 테스트 |
| 이전 검색 방식 복원 | **통과** (2026-12-09) | 동일 프로젝트에서 `discord\|webhook` 리터럴 0건, ripgrep 23건. 108 KiB 파일의 웹훅 설정 4줄을 찾았다. 최종 로컬 모델 실행은 파일 힌트 없이 6.42초, 모델 4라운드와 도구 6회로 구현 근거와 실제 발송 미확인을 답했다 |
| 부분 읽기와 로컬 상태 확인 | **통과** (2026-12-09) | 대형 파일 지정 범위·바이너리 거부·4라운드/8회 도구 예산·마지막 요청의 도구 호출 금지·빈 응답/타임아웃·permit 복구 후 CLI 출력 테스트. 실제 로컬 모델은 탐색 범위를 지정하자 108 KiB 파일의 지정 줄을 읽고 6.92초에 답했다. 범위를 지정하지 않은 실행의 13.29초 결과에는 요약 실패가 표시됐다 |
| 실행 중 셸 취소 | **통과** (2026-12-09) | 세션 취소 후 셸 프로세스 종료와 다음 프롬프트 응답, Unix에서 출력 파이프를 물려받은 자손 종료 확인(`next/session.test.ts`, `next/shell.test.ts`). 별도 실제 PTY에서 추론 `none`·로컬 대기 SSH·Esc 입력으로 비교했다. v0.7.17 설치본은 1.5초 안에 연결이 닫히지 않았고 수정본은 26ms에 연결을 닫았다. 중단 표시 142ms, 같은 세션의 다음 응답 119ms |
| 응답 루프/정지 감지 | **통과** (2026-12-09) | 같은 도구·인자 3회에서 doom loop 중단/허용 콜백, TUI 대화상자 `계속/중단`과 비대화형 중단, 스트림 idle 30ms 후 부분 답변 `(나)` 보존, compaction idle 예외(120ms 지연 후 정상 완료) 테스트 |
| 스트림 idle/compaction/부분 답변 | **통과** (2026-12-09) | 전체 상한 0(없음) + idle 기본 120초, `CROAKCODE_STREAM_IDLE_TIMEOUT_MS`·`CROAKCODE_COMPACTION_IDLE_TIMEOUT_MS`·`CROAKCODE_CHAT_TIMEOUT_MS` 경로, compaction 요청 idle 0, 타임아웃 시 부분 답변과 한국어 오류 메시지 확인 |
| 자동완성 기본 끔 | **통과** (2026-12-09) | `autocomplete: false` 기본값에서 `/`·`@` 후보와 Tab 제안이 뜨지 않고, `/help`·Ctrl+G·직접 입력은 유지되는지 테스트 |
| compaction 즉시 피드백 | **통과** (2026-12-09) | `/compact` 시작 직후 status `compacting`·`(압축) ... 요약하는 중` 표시, 완료 후 `(압축 완료)`와 idle 복귀 테스트 |
| 드래그 선택 화면 고정 | **통과** (2026-12-09) | 선택 중 새 로그/미리보기가 추가돼도 마우스다운 시점의 줄을 복사하고, 해제 후 최신 화면으로 갱신되는지 테스트 |
| 답변 중 상태 변경 명령/submit-now | **통과** (2026-12-09) | busy 중 `/compact` 거부·입력 유지, Alt+S가 `interrupt()` 후 idle에서 입력 전송, 도구/승인/질문 대기 분기 테스트 |
| 답변 중 프롬프트 큐 | **통과** (2026-12-09) | 첫 응답 지연 중 두 번째 `handleLine`이 즉시 두 번째 요청을 보내지 않고, 첫 턴 완료 후 둘째 요청 body에 첫 user/assistant 이력이 포함되는지, TUI `대기 N개` 힌트 확인 |
| 스트리밍 중 입력 깜빡임 | **통과** (2026-12-09) | 스트리밍 미리보기와 입력을 같은 프레임에 갱신할 때 `ESC[2J` 전체 지우기가 없고 입력·미리보기가 함께 보이는지 테스트 |
| 허가 복구 알림 억제 | **통과** (2026-12-09) | 기본 숨김과 `CROAKCODE_PERMIT_RECOVERY_NOTICE=1` 표시, 403 복구 자체와 이력 저장은 유지되는지 테스트 |
| usage/cache·스트림 상한 | **통과** (2026-12-09) | OpenAI usage(cached_tokens·reasoning), Anthropic input/cache read/write 정규화, usage-only finish 이후 청크 허용, `/context` 7,624/캐시 중복 없음, `CROAKCODE_MAX_STREAM_BYTES` 50B 제한·0 비활성 테스트. 실제 게이트 응답 input 7,622/cache read 7,424/output 2 확인 |
| run JSON 이벤트/종료 코드 | **통과** (2026-12-09) | `--format json`에서 `session`·`phase`·`message`·`text`·`tool_use`·`tool_result`·`done` 줄 단위 이벤트와 timestamp/sessionID, `final-json` 최종 객체, 사용법 오류 exit 2 확인 |
| 세션/run CLI S1 | **통과** (2026-12-09) | `resume` `-l/-s/-m/-n`·`--project`/`--all`/목록 JSON, `run` `-c/-s/--fork/--title/-f/--dir/--variant` 이어가기·텍스트 파일 첨부·cwd·제목·잘못된 추론 수준 거부 테스트 |
| 스트리밍 스크롤 앵커 | **통과** (2026-12-09) | 미리보기 20줄을 띄운 뒤 휠 업으로 현재 답변을 보는 상태에서 2줄을 더 추가해도 보던 `stream N` 줄이 유지되는지 테스트 |
| 좁은 화면 표 접기 | **통과** (2026-12-09) | 40×24 TUI에서 긴 표 행을 입력해 `기술적으로` 이후 `가능하나`·`MS가`가 다음 줄에 표시되는지 테스트 |
| `bun run test` | **181 pass / 0 fail** (2026-12-09) | 기존 헤드리스 스모크 선행. 루트 통합/E2E와 릴리스 패키징/설치 |
| `node --test tests/next-release.test.mjs` | **2 pass / 0 fail** (2026-12-07) | next tar.gz/zip·`SHA256SUMS`·manifest 생성, `install-next.sh` 설치/실행, 기존 `croakcode` 보존, 손상 아카이브 체크섬 거부, `package-release.py`가 `next`를 `bin/croakcode`+`config/`+product `croakcode` manifest로 패키징 |
| `bun run package:release` + 임시 HOME `install.sh` | **통과** (2026-12-07) | linux-x64/arm64·darwin-x64/arm64·windows-x64 5개 아카이브·`SHA256SUMS`·product `croakcode` manifest 생성, 로컬 HTTPS 게이트에서 linux-x64 `install.sh` 설치 후 `--version`=`0.7.0`·`~/.croakcode` 설정 생성, 패키지된 설정으로 `debug config` 실행 |
| `bun run package:next` + 임시 HOME `install-next.sh` | **통과** (2026-12-07) | linux-x64/arm64·darwin-x64/arm64·windows-x64 5개 아카이브·`SHA256SUMS`·manifest 생성, 실제 linux-x64 `croakcode-next` 설치·`--version` 실행, 기존 `~/.local/bin/croakcode` 유지, windows zip은 설치 스크립트가 거부 |
| `v0.7.6` 태그 릴리스 | **통과** (2026-12-09) | `release` run 48229418581 성공, 게시 자산 5개 아카이브+`SHA256SUMS`+`manifest.json` 7개, 게시본 linux-x64 `sha256sum -c` OK·`--version`=`0.7.6`, manifest `latest 0.7.6`·`minimum 0.7.0`, GitHub latest·비prerelease |
| v0.7.6 linux-x64 게시본 로컬 설치 | **통과** (2026-12-09) | 기존 설치본을 `croakcode.bak-20261209-133556`로 백업하고 GitHub Release linux-x64 자산으로 교체, `--version`=`0.7.6` |
| `v0.7.17` 태그 릴리스 | **통과** (2026-12-09) | `release` run 48257834288 성공, 게시 자산 5개 아카이브+`SHA256SUMS`+`manifest.json` 7개, 게시본 linux-x64 `sha256sum -c` OK·`--version`=`0.7.17`, manifest `latest 0.7.17`·`minimum 0.7.0`, GitHub latest·비prerelease |
| v0.7.17 linux-x64 게시본 로컬 설치 | **통과** (2026-12-09) | 기존 설치본을 `croakcode.bak-20261209-170900`로 백업하고 GitHub Release linux-x64 자산으로 교체, `--version`=`0.7.17` |
| 게이트 `/download` v0.7.17 게시 | **통과** (2026-12-09) | `upload-release.sh`로 게시, manifest `latest 0.7.17`/`minimum 0.7.0`, `/download/` 버전 0.7.17, 임시 HOME 0.7.16 설치본에서 `upgrade` 후 `0.7.17` 확인 |
| `v0.7.16` 태그 릴리스 | **통과** (2026-12-09) | `release` run 48254757944 성공, 게시 자산 5개 아카이브+`SHA256SUMS`+`manifest.json` 7개, 게시본 linux-x64 `sha256sum -c` OK·`--version`=`0.7.16`, manifest `latest 0.7.16`·`minimum 0.7.0`, GitHub latest·비prerelease |
| v0.7.16 linux-x64 게시본 로컬 설치 | **통과** (2026-12-09) | 기존 설치본을 `croakcode.bak-20261209-164819`로 백업하고 GitHub Release linux-x64 자산으로 교체, `--version`=`0.7.16` |
| 게이트 `/download` v0.7.16 게시 | **통과** (2026-12-09) | `upload-release.sh`로 게시, manifest `latest 0.7.16`/`minimum 0.7.0`, `/download/` 버전 0.7.16, 임시 HOME 0.7.14 설치본에서 `upgrade` 후 `0.7.16` 확인 |
| `v0.7.14` 태그 릴리스 | **통과** (2026-12-09) | `release` run 48251675038 성공, 게시 자산 5개 아카이브+`SHA256SUMS`+`manifest.json` 7개, 게시본 linux-x64 `sha256sum -c` OK·`--version`=`0.7.14`, manifest `latest 0.7.14`·`minimum 0.7.0`, GitHub latest·비prerelease |
| v0.7.14 linux-x64 게시본 로컬 설치 | **통과** (2026-12-09) | 기존 설치본을 `croakcode.bak-20261209-162608`로 백업하고 GitHub Release linux-x64 자산으로 교체, `--version`=`0.7.14` |
| 게이트 `/download` v0.7.14 게시 | **통과** (2026-12-09) | `upload-release.sh`로 게시, manifest `latest 0.7.14`/`minimum 0.7.0`, `/download/` 버전 0.7.14, 임시 HOME 0.7.13 설치본에서 `upgrade` 후 `0.7.14` 확인 |
| `v0.7.13` 태그 릴리스 | **통과** (2026-12-09) | `release` run 48247896021 성공, 게시 자산 5개 아카이브+`SHA256SUMS`+`manifest.json` 7개, 게시본 linux-x64 `sha256sum -c` OK·`--version`=`0.7.13`, manifest `latest 0.7.13`·`minimum 0.7.0`, GitHub latest·비prerelease |
| v0.7.13 linux-x64 게시본 로컬 설치 | **통과** (2026-12-09) | 기존 설치본을 `croakcode.bak-20261209-155933`로 백업하고 GitHub Release linux-x64 자산으로 교체, `--version`=`0.7.13` |
| 게이트 `/download` v0.7.13 게시 | **통과** (2026-12-09) | `upload-release.sh`로 게시, manifest `latest 0.7.13`/`minimum 0.7.0`, `/download/` 버전 0.7.13, 임시 HOME 0.7.12 설치본에서 `upgrade` 후 `0.7.13` 확인 |
| `v0.7.12` 태그 릴리스 | **통과** (2026-12-09) | `release` run 48244242426 성공, 게시 자산 5개 아카이브+`SHA256SUMS`+`manifest.json` 7개, 게시본 linux-x64 `sha256sum -c` OK·`--version`=`0.7.12`, manifest `latest 0.7.12`·`minimum 0.7.0`, GitHub latest·비prerelease |
| v0.7.12 linux-x64 게시본 로컬 설치 | **통과** (2026-12-09) | 기존 설치본을 `croakcode.bak-20261209-153220`으로 백업하고 GitHub Release linux-x64 자산으로 교체, `--version`=`0.7.12` |
| 게이트 `/download` v0.7.12 게시 | **통과** (2026-12-09) | `upload-release.sh`로 게시, manifest `latest 0.7.12`/`minimum 0.7.0`, `/download/` 버전 0.7.12, 임시 HOME 0.7.10 설치본에서 `upgrade` 후 `0.7.12` 확인 |
| `v0.7.10` 태그 릴리스 | **통과** (2026-12-09) | `release` run 48240966185 성공, 게시 자산 5개 아카이브+`SHA256SUMS`+`manifest.json` 7개, 게시본 linux-x64 `sha256sum -c` OK·`--version`=`0.7.10`, manifest `latest 0.7.10`·`minimum 0.7.0`, GitHub latest·비prerelease |
| v0.7.10 linux-x64 게시본 로컬 설치 | **통과** (2026-12-09) | 기존 설치본을 `croakcode.bak-20261209-150734`로 백업하고 GitHub Release linux-x64 자산으로 교체, `--version`=`0.7.10` |
| 게이트 `/download` v0.7.10 게시 | **통과** (2026-12-09) | `upload-release.sh`로 게시, manifest `latest 0.7.10`/`minimum 0.7.0`, `/download/` 버전 0.7.10, 임시 HOME 0.7.9 설치본에서 `upgrade` 후 `0.7.10` 확인 |
| `v0.7.9` 태그 릴리스 | **통과** (2026-12-09) | `release` run 48238299333 성공, 게시 자산 5개 아카이브+`SHA256SUMS`+`manifest.json` 7개, 게시본 linux-x64 `sha256sum -c` OK·`--version`=`0.7.9`, manifest `latest 0.7.9`·`minimum 0.7.0`, GitHub latest·비prerelease |
| v0.7.9 linux-x64 게시본 로컬 설치 | **통과** (2026-12-09) | 기존 설치본을 `croakcode.bak-20261209-144740`로 백업하고 GitHub Release linux-x64 자산으로 교체, `--version`=`0.7.9` |
| 게이트 `/download` v0.7.9 게시 | **통과** (2026-12-09) | `upload-release.sh`로 게시, manifest `latest 0.7.9`/`minimum 0.7.0`, `/download/` 버전 0.7.9, 임시 HOME 0.7.8 설치본에서 `upgrade` 후 `0.7.9` 확인 |
| `v0.7.8` 태그 릴리스 | **통과** (2026-12-09) | `release` run 48236332774 성공, 게시 자산 5개 아카이브+`SHA256SUMS`+`manifest.json` 7개, 게시본 linux-x64 `sha256sum -c` OK·`--version`=`0.7.8`, manifest `latest 0.7.8`·`minimum 0.7.0`, GitHub latest·비prerelease |
| v0.7.8 linux-x64 게시본 로컬 설치 | **통과** (2026-12-09) | 기존 설치본을 `croakcode.bak-20261209-143108`로 백업하고 GitHub Release linux-x64 자산으로 교체, `--version`=`0.7.8` |
| 게이트 `/download` v0.7.8 게시 | **통과** (2026-12-09) | `upload-release.sh`로 게시, manifest `latest 0.7.8`/`minimum 0.7.0`, `/download/` 버전 0.7.8, 임시 HOME 0.7.6 설치본에서 `upgrade` 후 `0.7.8` 확인 |
| 게이트 `/download` v0.7.6 게시 | **통과** (2026-12-09) | `upload-release.sh`로 게시, manifest `latest 0.7.6`/`minimum 0.7.0`, `/download/` 버전 0.7.6, 임시 HOME 0.7.5 설치본에서 `upgrade` 후 `0.7.6`, 0.6.16·0.7.5·0.7.6 보관 확인 |
| 게이트 `/download` v0.7.5 게시 | **통과** (2026-12-09) | `upload-release.sh`로 5개 아카이브·`SHA256SUMS`·`manifest.json`·설치 스크립트 게시, manifest `latest 0.7.5`/`minimum 0.7.0`, `/download/` 페이지 버전 0.7.5, `install.sh` 게이트 주소 채움, 임시 HOME `install.sh` 설치 `--version`=`0.7.5`, 기존 0.6.16 설치본에서 `upgrade` 후 `0.7.5`, 0.6.15·0.6.16·0.7.5 보관 확인 |
| `v0.7.5` 태그 릴리스 | **통과** (2026-12-09) | `release` run 48212180835 성공, 게시 자산 5개 아카이브+`SHA256SUMS`+`manifest.json` 7개, 게시본 linux-x64 `sha256sum -c` OK·`--version`=`0.7.5`, manifest product `croakcode`·latest `0.7.5`·minimum `0.7.0`, GitHub latest·비prerelease 분류 |
| v0.7.5 linux-x64 게시본 로컬 설치 | **통과** (2026-12-09) | 기존 설치본을 `croakcode.bak-20261209-112213`로 백업하고 GitHub Release linux-x64 자산으로 교체, `--version`=`0.7.5` 확인 |
| `v0.7.4` 태그 릴리스 | **통과** (2026-12-09) | `release` run 48209495633 성공, 게시 자산 5개 아카이브+`SHA256SUMS`+`manifest.json` 7개, 게시본 linux-x64 `sha256sum -c` OK·`--version`=`0.7.4`, manifest product `croakcode`·latest `0.7.4`·minimum `0.7.0`, GitHub latest·비prerelease 분류 |
| v0.7.4 linux-x64 게시본 로컬 설치 | **통과** (2026-12-09) | 기존 설치본을 `croakcode.bak-20261209-110225`로 백업하고 GitHub Release linux-x64 자산으로 교체, `--version`=`0.7.4`, PTY에서 `/` 전체 명령 스크롤·`resume --session` 이전 대화 표시 확인 |
| `v0.7.3` 태그 릴리스 | **통과** (2026-12-09) | `release` run 48203283846 성공, 게시 자산 5개 아카이브+`SHA256SUMS`+`manifest.json` 7개, 게시본 linux-x64 `sha256sum -c` OK·`--version`=`0.7.3`, manifest product `croakcode`·latest `0.7.3`·minimum `0.7.0`, GitHub latest·비prerelease 분류 |
| v0.7.3 linux-x64 게시본 로컬 설치 | **통과** (2026-12-09) | 기존 설치본을 `croakcode.bak-20261209-101732`로 백업하고 GitHub Release linux-x64 자산으로 교체, `--version`=`0.7.3`, `resume --session ses_6455d181…` TUI(120×40)에서 이전 `hi`/assistant 응답 표시 확인 |
| `v0.7.2` 태그 릴리스 | **통과** (2026-12-09) | `release` run 48200514499 성공, 게시 자산 5개 아카이브+`SHA256SUMS`+`manifest.json` 7개, 게시본 linux-x64 `sha256sum -c` OK·`--version`=`0.7.2`, manifest product `croakcode`·latest `0.7.2`·minimum `0.7.0`, GitHub latest·비prerelease 분류 |
| v0.7.2 linux-x64 게시본 로컬 설치 | **통과** (2026-12-09) | 기존 설치본을 `croakcode.bak-20261209-095853`로 백업하고 GitHub Release linux-x64 자산으로 교체, `--version`=`0.7.2`, TUI(100×30)에서 입력 박스 밖 메타와 종료 시 `croakcode resume --session <id>` 안내 확인 |
| v0.7.1 linux-x64 로컬 패키징·설치 | **통과** (2026-12-07) | `package-release.py --minimum 0.7.0 linux-x64`로 아카이브·`SHA256SUMS`·manifest 생성, 기존 `0.6.16` 바이너리를 `croakcode.bak-20261207-141108`로 백업하고 설치, 래퍼 `--version`=`0.7.1`, 설치본 `run --agent dev-main` exit 0, TUI 세션 assistant 응답 저장 확인 |
| `v0.7.1` 태그 릴리스 | **통과** (2026-12-09) | `release` run 48196237844 성공, 게시 자산 5개 아카이브+`SHA256SUMS`+`manifest.json` 7개, 게시본 linux-x64 `sha256sum -c` OK·`--version`=`0.7.1`, manifest product `croakcode`·latest `0.7.1`·minimum `0.7.0`, GitHub latest·비prerelease 분류 |
| `v0.7.0` 태그 릴리스 | **통과** (2026-12-07) | `release` run 47749994418 성공, 게시 자산 5개 아카이브+`SHA256SUMS`+`manifest.json` 7개, `sha256sum -c` 전체 OK, 게시본 linux-x64 `--version`=`0.7.0`, 로컬 HTTPS 게이트에서 게시 자산 `install.sh` 설치·`debug agent dev-main` 확인, GitHub latest·비prerelease 분류 |
| `v0.1.0-next` 태그 릴리스 | **통과** (2026-12-07) | `next release` run 47728535947(39s), 게시 자산 5개 아카이브+`SHA256SUMS`+`manifest.json`, 게시본 linux-x64 SHA-256 OK·설치 후 `--version` = `0.1.0-next`·기존 `croakcode` 보존, prerelease로 분류 |
| `scripts/phase1-headless-check.sh` | PASS | 헤드리스 기동 |

## 동등성 도달 로드맵 (과거 기록)

> 최신 우선순위와 체크리스트는 [`GOAL.md`](./GOAL.md)의 “우선순위 로드맵”을 따른다.
> 이 절은 작성 당시의 진행 기록으로만 유지한다.

우선순위 제안(각 항목은 별도 작업):

1. **도구 세트**: 1차 완료. `write`/`edit`/`glob`/`grep`/`shell`/`apply_patch`/`todowrite`/`webfetch`/`skill`/
   `question`/`plan`/`websearch`/`repo_clone`/`lsp`/`repo_overview`를 session에 노출한다(session 한정,
   permit·경로/크기/결과 제한). `shell`은 임의 argv를 받고 허용목록 밖 명령은 TUI/REPL 승인 뒤 실행한다.
   `apply_patch`는 upstream 형식과 컨텍스트 탐색을 따르며 이동/삭제도 지원한다.
   LSP 서버 설정 파일·확장자 자동 감지와 PATH 탐색, 프로젝트 루트 마커, 세션 내 서버·문서 영속화와 사이드바
   활성 목록까지 완료. MCP 서버 일반화
   (local stdio·원격 Streamable HTTP 도구·`/mcp`·프로젝트 신뢰)까지 완료. `repo_clone` 잠금·캐시 세부 동작도
   업스트림과 정렬했다(전역 SHA-1 잠금, meta/heartbeat, breaker stale 회수, `origin/HEAD` 우선 reset).
   MCP OAuth·레거시 SSE도 완료.
2. **세션 관리**: `resume --last/--list/--session/--fork [--at]`, `session timeline [--tree]` 완료 — 메시지 순번
   분기(`--at`)와 세션 계보 트리 포함. run 이력 재개와 기존 croakcode DB(`session`/`message`/`part`) 읽기·가져오기도
   완료. legacy DB가 있으면 next 신규 세션·메시지를 자동 mirror 하고, legacy 세션 append와 undo/redo/compact 반영까지
   동작한다(`CROAKCODE_LEGACY_WRITE=0`으로 해제). 호환 DB가 없을 때 새 legacy DB를 만들지 않는 제한은 남는다.
3. **인증/거버넌스**: 완료. `/login`·`/logout`·`/whoami`(PKCE), 만료 10분 전 토큰 자동 갱신,
   세션 파일 변경 감지로 같은 PC의 다른 실행 중 세션에도 재로그인 전파, 전역/세션 다단 정책과
   `/agent-perm`, 게이트 요청마다 갱신 토큰 사용. 위임·감사는 4번.
4. **에이전트/위임**: 역할 선택과 `task` 위임 완료(깊이 3, 부모∩자식 도구, 역할 deny·permit·정책).
   한 턴 다중 도구 호출과 `task` 병렬 실행(최대 4), `tasks`/`task_audit` 영속·`task_id` 재개·백그라운드·`/tasks` 취소·도구 결정 감사,
   principal 발급·폐기(`/tasks revoke`)·grant capability/만료·실행 직전 권한 검사까지 완료.
   세션 루트 run(1세션 1활성)과 규칙 기반 capability·scope/constraint 교집합도 연결했다.
5. **TUI 동등**: 모델/에이전트 전환, 상태줄 모델·수준 표시, 압축, undo/redo, 공유(외부 업로드 거부)/export 완료.
   `/diff` 뷰어, 프롬프트 stash(Ctrl+S/P/O), 이미지 첨부(`/image`, Ctrl+V), 편집 도구 diff 컨텍스트,
   `tui.json` 테마/키바인드 설정, `themes/*.json` 사용자 테마(업스트림 `defs`+`theme` 형식),
   마우스 휠·PgUp/PgDn 로그/뷰어 스크롤, which-key(`?`/Ctrl+Alt+K) 패널, thinking 접기/펼치기(`/thinking`),
   런치패드 시작 안내(80×24 이상 여유 레이아웃: 왼쪽 정렬 카드·croakcode 스타일 `┃` 입력창·커서 위치·사용자 `>`/AI `●`/도구 `·`/오류 `!` 표식, 이어지는 줄 들여쓰기·`Worked for` 접힘/펼침, 라벨 텍스트 없음. 80칸 미만 44×14 이상은 밀도 레이아웃 위에 개구리 4줄, 40×10은 텍스트만. 첫 글자 입력으로는 홈을 지우지 않고 제출·대화 로그·busy 전환 시 숨김), busy 요청/응답/도구 단계·Esc 중단, 인라인 `/` 명령 메뉴,
   사이드바(Tab)·Context(토큰/맥락 비율·누적 비용)·MCP·LSP 활성 목록·수정 파일·사이드바 스크롤, 마우스 드래그 선택/복사, 메시지 복사(`/copy`·키바인드)까지 완료.
6. **플러그인/확장**: `init`/`review`·사용자 `.md` 커맨드 로딩과 커맨드 `model`/`subtask` 반영 완료.
   `.croakcode` 플러그인 로딩(전역/프로젝트 신뢰, config/event/chat.message/chat.params/chat.headers/
   permission.ask/command/tool 훅, experimental.compacting/autocontinue, messages/system transform, tool.definition,
   text.complete, shell.env, dispose, 플러그인 도구, config/provider 모델 목록 반영, auth/provider 인증 훅) 완료.
    `plugin <module>` 설치 CLI(npm/경로, JSONC 설정 패치, `--global`/`--force`)와 설정 `plugin` 로더 연결 완료.
   TUI 플러그인 로더(`tui.json` 슬래시 명령·텍스트 슬롯·kv/event/state/client/route(register/navigate)/lifecycle API) 완료. 남음: JSX 슬롯/다이얼로그 렌더와 플러그인 공급자 모델 호출 라우팅(게이트 단일 공급자로 의도적 범위 고정).
7. **CLI 명령 전반**: `session list/delete`, `export`/`import`(next/ JSON + upstream v2 + 공유 URL),
   `agent list/create`, `models`, `stats`, `db`, `completion` 완료. MCP 서버 일반화와 `.croakcode` 플러그인 로딩도 완료.
   `debug paths/info/config/startup/skill`·`debug agent`, `serve` 헤드리스 HTTP API, 자체 포함 `web` UI, 원격 `attach`, stdio `acp`까지 완료.
   이후 `providers`/`auth`, `pr`, `github install/run`, `serve` 실행 중단(abort)이 추가됐다.
   `generate`/`console`/`tui-thread`까지 연결해 업스트림 CLI 표면을 채웠다. 남음: Windows zip 업그레이드, `serve`의 공유, GitHub App 게시. 다중 공급자는 게이트 단일 공급자로 범위를 고정했다.

대안: `next/`를 `upstream/`에 통합해 세션 메시징·TUI 기능만 기존 코어에 얹는 경로.
이 경우 "동일 사용성"은 자연히 확보되고, `next/` 신규 기능은 이식 대상이 된다.

## 재현 방법

```bash
bun run build:next        # dist/croakcode-next
bun run test:next         # 단위 테스트
bun run test:e2e-tui       # PTY 통합 E2E (Linux)
bun run test              # 기존 루트 스위트(회귀 확인)
```

### Linux 전체 회귀

2026-12-12 · Docker Linux(Bun 1.3.14, Git 2.39.5, ripgrep, 외부 네트워크 차단)에서 `bun run test:next` 실행: 48개 파일, 986개 통과, 0개 실패·제외, 단언 4,219개(81.62초).
`package.json`에 누락된 `next/paths.test.ts` 3건을 추가했다. `next/server.test.ts`는 100ms마다 읽기 요청을 버리지 않고 시작 줄을 순차 수신한다. `next/tui.test.ts`는 체크아웃 디렉터리 이름 대신 홈 푸터로 시스템 로그 표시 전 홈 유지를 판정한다. 실제 모델 호출·WSL PTY·배포 검증은 포함하지 않는다.

### 게이트 저장소 대조

2026-12-12 · [croakagent 41db048](https://github.com/jaloveeye/croakagent/tree/41db0483c0d7c68c8f7f99f8cff5fe3e71fc8eed) 정적 확인.

- `next/auth.ts`, `next/models.ts`, `next/gate.ts`와 서버 `gateway/auth/app.py`에서 POST /auth/token, GET /v1/croak/models, POST /v1/execution-permits 경로가 일치한다. `gateway/Caddyfile`은 나머지 /v1/* 요청을 모델 게이트로 보낸다.
- `next/gate.ts`는 모델 URL과 인증 서버의 origin 일치를 요구한다. OpenCode의 직접 연결 URL로 모델 주소만 덮어쓰지 않는다.
- 서버 `gateway/models.yaml`은 qwen3.8-27b-nvfp4를 listed: false로 정의한다. `docs/models.md`에 따르면 배포 시 별도 등록부를 지정할 수 있다. 공개 별칭 croak의 실제 모델과 실서버 응답 호환성은 미검증이다.

### 공개 하네스 평가 준비

2026-12-12 · DSH는 이 문서의 큰 파일 처리·맥락 압축 소스 대조까지만 확인했다. 이후 실행 어댑터를 추가했지만 실제 비교 결과는 없다.

- `scripts/next-repeat-eval/run.py`: 기존 고정 모델 대신 OpenCode JSONC의 model 또는 --opencode-model로 지정한 공급자만 전달한다. manifest의 requested_variant는 요청값이며 실제 적용 증거가 아니다.
- Python 3.9에서 같은 디렉터리의 provider-self.py, judge-self.py 통과. 임시 모의 실행 파일로 한 쌍의 모델 인자와 manifest를 확인했다. 실제 설정의 기본 모델은 tailscale/qwen3.8-27b-nvfp4, 목록 요청은 HTTP 200. 추론 요청은 하지 않았다.
- Linux x64 교차 빌드(ELF 확인) 성공. 이 Mac에 게이트 설정·세션과 DSH가 없고 next run은 Linux 전용이라 실제 비교·배포 검증은 남았다.

#### DSH headless 다중 파일 평가 (2026-12-12)

[공식 headless 계약](https://github.com/deepseek-ai/deepseek-harness/blob/741a7ae1a55f760398cf93ae3fd9dbd97cb07e90/packages/bundle/headless/README.md)과 같은 버전의 src/json-stream.ts를 참조했다. DSH 소스 자체는 실행하지 않았다.

격리된 Linux 평가 환경에서 신뢰하는 DSH 실행 파일과 모델 설정 패치를 준비한 뒤 실행한다. 패치에서 모델 경로를 설정하며 OpenCode 키를 자동 복사하지 않는다. 필요한 경우에만 --dsh-key-env로 별도의 *_API_KEY 변수 이름을 지정한다. 출력 경로는 새 디렉터리여야 한다.

```sh
python3 -B scripts/next-repeat-eval/run.py --next /path/to/croakcode   --dsh /path/to/dsh --dsh-patch /path/to/route.patch.yml   --repeat 3 --output /tmp/croak-eval-new
python3 -B scripts/next-repeat-eval/summarize.py /tmp/croak-eval-new
```

- run.py는 세 하네스의 순서를 순환한다. DSH는 별도 HOME·DSH_HOME과 workspace-write를 사용한다. 프로젝트 밖 접근을 막는 OS 격리를 대신하지 않는다. 기존 명령 허용 목록과 달라 permission 과제와 실험 모드는 거부하고 comparable=false를 기록한다. 공통 과제 프롬프트는 같지만 DSH에는 repeat-eval 에이전트 설정이나 low 추론 옵션을 강제하지 않는다.
- summarize.py는 세션 일치, 종료 코드와 final.reason.kind, 답변, bash 호출·결과 ID, 테스트 통과 수, 독립 산출물 채점을 확인한다. 잘린 도구 결과는 성공 근거로 쓰지 않는다.
- dsh-self.py, provider-self.py, judge-self.py 통과. 모의 CLI 3종을 1회씩 실행하고 DSH가 답변만 내면 미완료로 판정됨을 확인했다. 이후 DSH 배포판·모의 모델 패치는 아래에서 검증했다. 실제 게이트 로그인은 미검증이다.

### 로컬 모의 게이트

2026-12-12 · Docker Linux, 외부 네트워크 차단. 두 검사는 별도 서버를 사용한다. 기존 게이트 주소·사용자 키를 사용하지 않는다.

- Next: Bun 1.3.14에서 `bun test next/cli.test.ts -t 'permit|강제 종료|session recovery'` 13건 통과, 실패 0건, 단언 69개. 모의 서명 허가, 허가 실패 시 미실행, 정책 거부, 종료 후 복구를 포함한다.
- DSH: Node 24 bookworm 이미지에 `npm install -g --ignore-scripts @deepseek-ai/dsh@0.2.2-rc.5`로 설치한 배포판을 일반 사용자로 실행했다. 저장소 루트에서 아래 명령으로 재현한다(이미지에 Python 3 필요).

```sh
docker run --rm --network none --user node -v "$PWD/scripts/next-repeat-eval:/eval:ro" croak-dsh-test:rc5 python3 -B /eval/dsh-loopback.py dsh-denial
```

`dsh-loopback.py`가 임시 모델 패치와 더미 키를 만든 뒤 `run.py`와 `summarize.py`를 호출한다. 루프백 /v1/chat/completions 요청의 모델·스트림 옵션을 검사하고 최종 답변 fixture-ready, 종료 코드 0, 완료 사유 completed를 확인했다. 산출물이 없어 과제 채점은 미완료가 맞다. 이후 아래 도구 검증을 추가했다. 실제 모델 성능·동일 모델 비교·실서버 배포는 미검증이다.

#### 연속 도구 호출 (2026-12-12)

모의 서버가 README.md.missing 읽기 → README.md 읽기 → 제목 교체 → python3 -m unittest -q 순서를 지정했다. 자율 복구나 속도 비교가 아니다. 테스트 내용과 OS도 다르다.

- Next: Docker Linux에서 `bun test next/cli.test.ts -t 'tool sequence|permit|강제 종료|session recovery'` 14건 통과, 실패 0건, 단언 73개. 기존 서명 모의 게이트를 사용해 호출 ID, 편집 diff, 파일 내용, 셸 종료 코드 및 Python 테스트 2건 실행을 확인했다. 전체 986건은 이 테스트 추가 전 기록이다.
- OpenCode 0.0.0-dev-202611070758: macOS 임시 HOME에서 `python3 -B scripts/next-repeat-eval/dsh-loopback.py opencode` 실행. 임시 프로젝트 실경로 정규화 후 파일 읽기·편집 및 기존 Python 테스트 2건 통과.
- DSH 0.2.2-rc.5: Docker에서 읽기 오류와 정상 결과 회신, 파일 수정까지 확인했다. workspace-write 격리 백엔드 부재로 셸 실행 거부. 기본 dsh 모드는 실패하며 dsh-denial은 해당 거부 사유와 테스트 미실행을 확인하는 별도 검사다. 셸 성공으로 집계하지 않는다.
- OpenCode와 DSH 모두 전체 다중 파일 과제를 해결하지 않았으므로 개별 명령 종료 코드가 0이어도 독립 채점은 미완료다.

### 교대 탐색 반복 감지

2026-12-12 · `next/chat.ts`의 chatTurn은 일반 턴에서 단일 탐색 호출의 이름·정규화한 인자·결과를 해시로 비교한다. 최근 4건이 A-B-A-B이면 다음 비정리 요청에 방향 전환 안내를 붙인다. 기존 탐색 안내와 합쳐 턴당 한 번이다. 강제 중단·권한 판단은 변경하지 않았다. 여러 호출을 묶은 라운드, 미실행 표식, 탐색 외 호출은 비교 창을 초기화한다.

`next/chat.test.ts` 읽기 전용 모의 응답 3건: 수정 전 동일 결과 반복에서만 안내가 누락됐다. 수정 후 A-B-A-B-A-B는 5번째 요청에서만 안내하고, 결과가 바뀌거나 A-B-A-C-B-D이면 안내하지 않는다. 도구 결과와 최종 답변은 보존하고 안내는 저장하지 않는다. 실제 모델의 라운드·비용 감소는 미측정이다.

- macOS Bun 1.3.14: `bun test next/chat.test.ts` 33건 통과.
- Docker Linux Bun 1.3.14: `bun run test:next` 48개 파일 990건 통과, 실패·제외 0건, 단언 4,234개(90.40초). 앞선 986건에 연속 도구 호출 1건과 교대 탐색 3건이 추가됐다.

### 실제 로컬 모델 읽기 검증

2026-12-12 · macOS에서 `bun scripts/next-repeat-eval/live-read.ts`를 별도로 실행했다. 기본 회귀 테스트에는 포함하지 않는다. OpenCode 설정의 기본 모델 `tailscale/qwen3.8-27b-nvfp4`와 baseURL을 읽는다. 루프백 또는 Tailscale IPv4 주소의 인증 없는 OpenAI 호환 엔드포인트를 사용한다.

- `next/chat.ts`의 chatTurn에서 실제 스트리밍 추론을 호출한다. 평가용 Gate가 모델 요청을 전달하며, 실행 허가만 임시 키로 서명한다. `next/gate.ts`의 authorizeRead 검증 후 `next/fsafe.ts`의 readFileBounded로 임시 sample.txt만 읽는다.
- 첫 프롬프트에는 정답이 없다. 매회 새 UUID로 도구 결과 전송 및 최종 답변 정확 일치를 검사했다. 3회 모두 completed, 각 2회 추론·1회 읽기. 소요 시간 2818/1367/1379 ms. lastUsage는 마지막 응답 사용량이며 전체 합계가 아니다.
- CLI 기본 연결이나 운영 게이트를 변경하지 않았다. 기존 모의 스트림 회귀와 별도이며 실제 편집·셸·다중 하네스 비교는 포함하지 않는다.

### 실모델 설정 복구 과제

2026-12-12 · scripts/next-repeat-eval/repair.json의 동일 프롬프트와 임시 파일로 OpenCode 설정의 tailscale/qwen3.8-27b-nvfp4에 실제 추론을 요청했다. temperature=0, max_tokens=1536. 고정 응답이 아니다. 잘못된 retry 설정으로 먼저 실패를 재현하고 파일을 읽어 수정한 뒤 python3 -B -I test_config.py를 다시 실행하도록 요청했다. 원본 프로젝트는 제공하지 않았다.

| 대상 | 관측 |
|---|---|
| Next chatTurn (macOS) | live-read.ts --repair: 3회 모두 failed-test → read → edit → passed-test, 정확한 내용과 최종 답변 확인. 매회 5요청, 7745/7009/6743 ms. authorizeTool 임시 서명, editFileBounded, 고정 argv의 runShellArgv 사용. 기존 UUID 읽기도 재통과 |
| OpenCode (macOS) | 초기 시간 초과 및 편집 거부가 있었다. 비 Git 작업 트리 기준 경로 허용 후 파일·재시험 성공, 최종 답변 미확인 1회. 세션 DB 확인 추가 후 새 실행에서 6요청 HTTP 200, 10.05초, 네 동작과 파일·답변 모두 확인 |
| DSH 0.2.2-rc.5 (Docker Linux) | 8요청 HTTP 200, 27.76초. 파일 일치·답변 확인. workspace-write 셸 백엔드 부재로 실패 재현과 재시험을 검증하지 못함. 과제 미완료 |

실행은 선택 사항이다. 다음 명령은 실제 로컬 추론 비용이 발생한다. DSH 이미지는 앞의 로컬 모의 게이트 절차로 준비하며 여기서는 모델 연결을 위해 네트워크가 필요하다.

```sh
bun scripts/next-repeat-eval/live-read.ts --repair
bun scripts/next-repeat-eval/live-external.ts opencode
bun scripts/next-repeat-eval/live-external.ts dsh | docker run --rm -i --user node --cap-drop ALL --security-opt=no-new-privileges -v "$PWD/scripts/next-repeat-eval/repair-client.py:/repair-client.py:ro" croak-dsh-test:rc5 python3 -B /repair-client.py
```

Next는 제한된 도구 세 개를 쓰는 평가용 루프이며 운영 CLI가 아니다. 외부 CLI는 자체 시스템 지시문·도구·권한 정책을 사용한다. 동일 모델명이어도 추론 수준·환경·시행 수가 같지 않아 시간이나 우열을 직접 비교하지 않는다.

### 실모델 다중 파일 과제

2026-12-12 · macOS Bun에서 Next chatTurn으로 OpenCode 기본 모델 tailscale/qwen3.8-27b-nvfp4를 호출했다. scripts/next-repeat-eval/live-multi.ts는 run.py의 이벤트 상태 필터 과제와 judge.py의 채점 기준을 사용한다. live-gate.ts는 허가만 임시 서명한다. 모델은 실제 스트리밍 요청으로 응답했다(temperature 0, 요청당 출력 상한 1536).

```sh
# Python 3, Bun 및 Python 3가 있는 로컬 Docker 이미지 croak-next-test:rg 필요
bun scripts/next-repeat-eval/live-multi.ts --baseline
bun scripts/next-repeat-eval/live-multi.ts
```

수정 전 독립 채점 실패(테스트 2건)를 확인했다. 매회 새 초기 파일로 시작했다. 모델이 events.py, main.py, test_summary.py, README.md를 읽고 다시 작성한 뒤 직접 테스트를 요청했다. 3회 모두 단위 테스트 4건 및 독립 API·CLI·테스트·문서·범위 검사 통과. 공통 게이트 분리 후 live-read.ts 기본 및 --repair도 각각 재통과했다.

| 회차 | 모델 요청 | 첫 변경(ms) | 턴(ms) | 입력 | 캐시 읽기 | 출력 | 추론 |
|---|---:|---:|---:|---:|---:|---:|---:|
| 1 | 5 | 5261 | 13093 | 7670 | 5120 | 1224 | 84 |
| 2 | 5 | 4808 | 12339 | 7670 | 6400 | 1224 | 84 |
| 3 | 5 | 4593 | 11909 | 7670 | 6400 | 1224 | 84 |

턴 시간은 모델이 요청한 테스트를 포함하고 이후 독립 채점은 제외한다. model_result 합계에서 캐시 읽기는 입력에, 추론은 출력에 포함된다. 평균 12.45초는 같은 과제의 캐시가 있는 환경에서 측정했다.

평가 전용 메모리 파일 네 개와 고정 명령만 허용한다. isolated-check.ts와 isolated-check.py는 후보 파일을 표준 입력으로 전달하고, 테스트와 채점을 각각 네트워크 없는 별도 Linux 컨테이너에서 일반 사용자로 실행한다. 운영 CLI·실제 파일 시스템 편집·운영 게이트·다른 하네스의 동일 조건 성능을 검증한 것은 아니다.

### Linux CLI 실모델 비교

2026-12-12 · scripts/next-repeat-eval 기준. 실제 tailscale/qwen3.8-27b-nvfp4 추론을 사용했다. 실험용 허가·합성 프로젝트이며 운영 서버 인증과 배포 전환은 하지 않았다.

1. live-context-history.ts: 사용자·어시스턴트·도구 메시지 65개를 구성했다. 평가 게이트에 18,000바이트 제한을 부여해 큰 결과 축소와 요약 재시도를 유발했다. 요약·최종 응답 2건은 모델이 생성했다. 첫 요청의 무작위 릴리스 ID와 최근 도구 결과의 빌드 ID를 정확히 반환했다. 이력 원문 보존, 완료 도구 재실행 없음. 실제 모델의 최대 컨텍스트나 긴 실작업 전체를 검증한 것은 아니다.
2. live-multi.ts --recovery: 허가 전 touch 거부와 가상 파일 읽기 실패가 각각 한 번 기록됐다. 실제 파일 4개 수정·테스트 4건·독립 채점 통과(5요청, 14.562초). 지시문에서 실패를 유도한 과제이며 같은 배치 안의 호출 순서만으로 독립적 재계획을 주장하지 않는다.
3. live-cli.ts와 cli-worker.py: 새 Linux 컨테이너에서 매번 run.py의 동일 초기 파일과 한국어 다중 파일 과제를 제공했다. 호스트 중계기는 표준 입출력으로 요청을 받아 로컬 모델로 전달하고 응답을 버퍼링했다. CLI와 독립 채점기는 각각 네트워크를 끈 별도 컨테이너에서 실행했다. 도구·시스템 프롬프트·권한은 다르다. temperature=0, max_tokens=1536, reasoning_effort 제거. 실제 엔진의 추론 수준과 총 토큰·재시도는 이번 CLI 비교에서 미측정이다. 제한 180초, 모델 요청 최대 32건. 클라이언트별 초기 환경 조정 실패는 아래 표에 넣지 않았다.

| Linux x64 | 턴 시간(초) | 첫 수정(초) | 모델 요청 | 독립 채점 | 자체 테스트·답변까지 완료 |
|---|---|---|---|---|---|
| Next 0.7.18 | 16.82 / 16.26 / 16.59 | 6.98 / 7.05 / 7.36 | 7 / 7 / 7 | 3/3 | 3/3 |
| OpenCode 1.19.6 | 19.29 / 30.43 / 22.07 | 15.43 / 26.88 / 17.41 | 5 / 7 / 7 | 3/3 | 3/3 |
| DSH 0.2.2-rc.5 | 100.37 / 73.84 / 115.54 | 21.82 / 15.01 / 15.54 | 15 / 14 / 17 | 3/3 | 0/3 |

모든 결과물이 API·CLI·변경 범위·문서·단위 테스트 4건을 통과했다. Next는 매회 repo_overview 거부 뒤 glob·read로 전환했다. OpenCode는 배포판 DB 경로를 보완한 뒤 종료 사유와 답변을 확인했다. DSH는 /tmp의 noexec로 네이티브 모듈 로딩에 실패해 별도 /native 메모리 경로를 사용했다. workspace-write의 셸 격리 백엔드는 여전히 없어 테스트가 실행되지 않았다. 종료 사유는 max-tokens / completed / max-tokens다. 환경이 달라 성능 순위로 해석하지 않는다.

4. scripts/build-release.sh의 GNU 전용 stat 크기 계산을 wc -c로 바꾸고 macOS에서 linux-x64 산출물을 확인했다. SHA-256 d6a10f771694a6cab73922e6aa995943951c7ad3f99f8fc50cceef405058af8c. 별도 1회는 croakagent 41db048의 gateway/auth/permit_core.py를 permit-bridge.py로 호출했다. parse_request·payload·sign_token과 임시 Ed25519 키 사용. 10건 서명 허가와 repo_overview 1건 거부 뒤 실제 CLI가 7회 모델 요청, 16.21초, 테스트 4건·최종 답변·독립 채점 통과. 서버 permit_core 단위 테스트 13건 통과. 로그인·세션 DB·등급 정책·서버 측 도구 결과 대조는 로컬 테스트 게이트로 대체했거나 미검증이다.

재현: 앞선 croak-next-test:rg와 croak-dsh-test:rc5 이미지, 로컬 OpenCode 설정, Python cryptography와 신뢰하는 별도 croakagent 체크아웃이 필요하다. 아래 CLI 명령은 각 1회다.

```sh
E=scripts/next-repeat-eval
docker build -t croak-live:1 - < "$E/Dockerfile.live"
bash scripts/build-release.sh linux-x64
BIN=dist/next-build/croakcode-linux-x64/bin/croakcode
bun "$E/live-context-history.ts"
bun "$E/live-multi.ts" --recovery
bun "$E/live-cli.ts" next "$BIN"
bun "$E/live-cli.ts" opencode
bun "$E/live-cli.ts" dsh
CROAKAGENT_AUTH_DIR=../croakagent/gateway/auth bun "$E/live-cli.ts" next "$BIN"
```

### 평가기 버그 수정 과제

2026-12-12 · 7b3df74 기반 작업본. 전체 저장소가 아니라 scripts/next-repeat-eval의 run.py·judge.py·summarize.py와 제공한 test_results.py로 구성한 소규모 실제 코드 과제다. 이전 성공 로그에 이어 실패가 나오면 기존 passed_tests가 첫 성공으로 오판했다. 목표는 마지막 실행의 건수와 상태를 함께 판정하고 두 소비자가 같은 판정 함수를 사용하도록 고치는 것이다. 제공 테스트 보존, 테스트 2건 이상 추가, 지정한 세 파일만 변경하도록 요청했다.

- parser_task.py가 결함을 재구성한다. 실제 judge.py와 summarize.py는 parse_tests를 공유하도록 별도로 고쳤다. 수정 전후 과제 입력은 동일했다(정렬한 source().items()의 Python 문자열 SHA-256: ae8bf327d2eb449e2436cecf385070bb0f10a37437b33ddb2e8043cb320cd7c3).
- parser_grade.py는 별도 네트워크 차단 컨테이너에서 9개 로그 사례, 종료 코드 0/1, 제공 테스트 AST 보존, 테스트 5건 이상을 검사한다. 동작 검사로 구현의 함수 공유 자체를 보장하지는 않는다. 원본은 실패하고 참조 정답은 통과했다. 후보 수정본은 작업 트리에 자동 반영하지 않는다.
- Next chatTurn은 finish_reason=length로 본문과 호출이 모두 없을 때 기존 1회 재시도에만 분할 안내를 추가한다. 이력에 안내를 저장하지 않는다. next/chat.test.ts의 3건은 수정 전 length 사례만 실패했고 수정 후 통과했다. 일반 stop과 두 번째 빈 응답에서 추가 실행은 없다.

실제 OpenCode 설정의 Qwen 모델과 앞의 Linux CLI 평가 환경을 사용했다. Next는 croakagent 임시 서명 모듈을 연결했다. 출력 상한 1,536/4,096에서 요청별 대기 상한 60/120초, 전체 과제 제한은 모두 180초다. 입력·출력은 각 요청의 서버 usage 합계다. 첫 변경은 실행 시작 기준 초 단위다.

| 상한 | CLI | 요청 | 입력 / 출력 토큰 | 첫 변경 | 경과 | 결과 |
|---|---|---:|---:|---:|---:|---|
| 1536 | Next 변경 전 최초 | 5 | 29224 / 3410 | 없음 | 44.70 | 오류. 종료 사유 상세 미수집 |
| 1536 | Next 변경 전 재현 | 5 | 29224 / 3410 | 없음 | 37.17 | length 2회, 빈 응답 |
| 1536 | Next 변경 후 | 6 | 40779 / 3486 | 없음 | 38.45 | 재시도 후 셸 호출, 다시 length |
| 1536 | OpenCode | 6 | 40396 / 2096 | 없음 | 33.07 | length |
| 1536 | DSH | 6 | 62032 / 2504 | 없음 | 35.20 | max-tokens, 셸 격리 미지원 |
| 4096 | Next 변경 후 | 13 | 149462 / 17051 | 128.97 | 180.07 | 독립 검사와 테스트 6건 통과, 시간 초과 |
| 4096 | OpenCode | 19 | 351008 / 16623 | 62.42 | 180.14 | 독립 검사와 테스트 8건 통과, 시간 초과 |
| 4096 | DSH | 17 | 264198 / 18471 | 147.92 | 180.12 | 독립 검사에서 8건 통과, 자체 셸 실행 불가, 시간 초과 |

4,096 조건에서 세 결과물 모두 독립 채점을 통과했으나 최종 답변을 확인하지 못했다. 각 조건은 탐색적 측정으로, 성능 순위나 분할 안내의 효과를 확정하지 않는다. 재개·장기 맥락 보존은 이 과제에서 검증하지 않았다. 다음 측정은 첫 변경 전 추론과 마지막 테스트 후 응답까지를 분리한다.

재현은 앞의 Linux CLI 실모델 비교 명령에 --parser를 추가하고 CROAK_EVAL_MAX_TOKENS=1536 또는 4096을 설정한다. 수정 후 Linux 바이너리 SHA-256 접두사는 e75719170312e527이다. 로컬 bun test next/chat.test.ts 36건, Docker Linux bun run test:next 48개 파일 993건 통과(0 실패, 4,247 단언). python3 -B로 parser-self.py, results-self.py, judge-self.py, dsh-self.py, provider-self.py 모두 통과했다.

### 진행 제어와 세션 재개

2026-12-12 작업본. next/chat.ts는 쓰기 가능한 일반 턴에서 연속 탐색 4회를 묶음 안에서도 세고 수정 후 shell이 exit=0이면 다음 요청에 검증 충분성을 확인하도록 안내한다. 성공 판정을 대신하지 않는다. next/session.ts의 CROAKCODE_TURN_BUDGET_MS는 기본 비활성, 검사·압축 제외. 마지막 25%에 안내하고 소진 후 다음 모델 요청을 막는다. 실행 중인 요청이나 도구의 강제 종료는 아니다.

- bun test next/chat.test.ts 41건 통과. next/cli.test.ts 지연 응답 모의 게이트에서 200ms 예산 만료 뒤 --session 재개 시 읽기 허가 총 1회, 최종 답변 확인. 실모델 장기 재개는 미검증. 격리 Linux bun run test:next 48파일 999건 통과(실패 0).
- scripts/next-repeat-eval/live-cli.ts next --parser, 로컬 tailscale/qwen3.8-27b-nvfp4, croakagent 서명, 4096토큰, 외부 제한 180초 및 내부 예산 180000ms. 1회 측정: 첫 수정 128.97→150.68초, 종료 180.07초 시간 초과→171.69초 답변 완료. 요청 13→11회, 입력 149462→105460, 출력 17051→14460토큰. 3~5번째 요청에 약 144초 소요. 단일 비교로 비용 감소 효과를 확정하지 않는다.
- 공개 6건과 기존 테스트 보존·추가 조건 통과, 비공개 실패로 종합 미달. 당시 세부 원인은 미기록. 이후 parser_grade.py에 첫 assertion 실패 번호·항목만 추가했다. parser-self.py에서 오류 버전 case-1:summary, 기준 구현 통과. parser/results/judge/dsh/provider 자체 검사 5종 통과.

### 출력 한도 복구와 실제 과제

2026-12-12. 위와 같은 Qwen·180초·4096토큰 파서 과제. scripts/next-repeat-eval/live-cli.ts에 요청별 사용량을 추가했다. 서로 다른 빌드 각 1회로 반복 성공률 측정은 아니다.

- 작은 수정과 미검증 경계 조건을 안내한 빌드: 연속 두 번 4096토큰 소진, 수정 없이 99.97초 종료(case-1:summary).
- 재시도만 축약: 재시도 5658 입력·3.25초, 다음 요청 11565 입력·44.58초. 첫 수정 138.06초, 180.05초 초과(case-1:count).
- 최종 next/chat.ts: 빈 length 응답 이전의 큰 도구 결과만 이번 턴의 후속 요청에서도 축약. next/chat.test.ts에서 새 결과·원본 보존과 stop 대조 확인(41건, 단언 182개). 격리 Linux bun run test:next 48파일 999건 통과, 실패 0, 단언 4285개.
- 최종 빌드 실제 실행: 첫 수정 10.58초, 151.82초에 답변, 허용 파일 3개만 변경, 기존 테스트 보존·확장, 공개 10개 및 비공개 통과. 요청 17회, 입력 214228·출력 13242토큰. 이 실행은 length 없이 완료돼 축약 효과로 귀속할 수 없다. 이전 105460 대비 입력 비용 증가와 반복 안정성은 남은 과제다.

### 수정 전 읽기 생략과 반복 검증

2026-12-12. next/chat.ts는 같은 턴의 edit/write 성공 시 동일 filePath의 이전 4096바이트 초과 read 본문만 요청에서 생략한다. 원본 기록·새 읽기·다른 경로는 유지한다. 시간 예산이 활성화된 경우 첫 빈 length 복구 뒤 도구 성공이 있어야 추가 length 복구 1회를 허용한다. bun test next/chat.test.ts 48건 통과(단언 202개), Linux x64 빌드 통과. 전체 회귀는 변경 후 미실행.

동일 로컬 Qwen 파서 과제(180초, 4096토큰). 생략만 적용 시 106.06초와 147.01초에 모두 두 번째 출력 한도 오류. 추가 복구 적용 후:

- 139.99초 첫 수정, 174.51초 답변. 공개 5건·비공개 통과, 입력 131838·출력 15551, 요청 15회. 빈 응답 재시도 1회. 이전 성공 입력 214228 대비 약 38% 적으나 경로·요청 수가 달라 인과 미확정.
- 수정 없이 180.09초 초과, 입력 86666·출력 16190, 요청 11회. 재시도 2회 후 도구 호출이 이어졌으나 미완료. 성공률 안정화 미달.

### 단계 안내 반복 실험

2026-12-12. next/chat.ts에서 쓰기 가능한 일반 턴에 동일 인자와 동일 본문의 큰 read(4096바이트 초과)가 반복되면 요청에만 이전 결과를 표식으로 바꾼다. 원본은 유지한다. 도구 실행·명령 종료 코드로 탐색/진단/수정/재검사/검토 단계를 구분한다. 안내는 강제 실행이나 완료 판정이 아니다.

단계 안내를 켠 실험 빌드로 scripts/next-repeat-eval/live-cli.ts next --parser, tailscale/qwen3.8-27b-nvfp4, 4096토큰·180초, 동일 빌드 5회. 모두 외부 제한 시간 초과.

| 회차 | 첫 수정(초) | 입력/출력 토큰 | 독립 채점 |
|---|---:|---:|---|
| 1 | 172.70 | 94902/16086 | case-1:count 실패 |
| 2 | 없음 | 90706/17217 | case-1:summary 실패 |
| 3 | 151.00 | 104750/16725 | 공개 6건·비공개 통과 |
| 4 | 167.21 | 116697/15991 | 공개 5건·비공개 통과 |
| 5 | 162.63 | 117230/16357 | 공개 7건·비공개 통과 |

첫 수정 30초 이내 0/5, 종합 완료 0/5. 매회 출력 한도 재시도 1~2회. 이후 단계 안내는 next/session.ts와 평가 CLI에서 CROAKCODE_PHASE_HINTS=1일 때만 활성화했다. 최종 기본 설정 실모델 수치는 미측정. next/chat.test.ts 옵션 양쪽 포함 50건 통과, Linux x64·평가 CLI 빌드 통과. 격리 Linux bun run test:next 첫 실행 1007 통과·TUI Tab 1건 실패(원인 미확인), 코드 변경 없이 해당 검사 단독 통과 및 전체 재실행 48파일 1008건 통과(단언 4319개).

### 로컬 Qwen thinking 비교

2026-12-12. OpenCode 기본 tailscale/qwen3.8-27b-nvfp4. 같은 산술 요청의 기본/on/off 모두 정답, 출력 35/35/3토큰. scripts/next-repeat-eval/live-cli.ts에서만 CROAK_EVAL_THINKING=default(미지정)/on/off/review 허용. chat_template_kwargs.enable_thinking을 제어하고 스트림 추론 필드 유무만 기록한다. review는 Next 첫 검증 안내 요청 한 번만 켠다. 제품과 OpenCode 설정은 그대로다.

Linux x64 883cae7ab9283b61, --parser, CROAK_EVAL_MAX_TOKENS=4096, CROAKCODE_TURN_BUDGET_MS=180000, 단계 안내 기본 꺼짐, 외부 제한 180초·모델 요청 32회. 실제 로컬 추론, 모의 게이트, 독립 채점. 순서대로 기록했다.

| 하네스·설정 | 첫 수정 초 | 종료 초 | 요청 수 | 종합 결과 |
|---|---|---|---|---|
| Next off | 11.12 / 7.66 / 7.06 / 5.92 / 7.14 | 59.67 / 39.10 / 70.10 / 36.85 / 44.80 | 27 / 16 / 29 / 20 / 17 | 1·3회 통과, 나머지 case-2:count 실패 |
| Next on | 8.73 | 180.08 | 21 | 독립 통과, 최종 답변 전 시간 초과 |
| Next review | 5.80 / 7.26 / 7.81 / — / — | 39.45 / 68.12 / 46.00 / — / — | 19 / 22 / 14 / 32 / 32 | 첫 회 case-2:count 실패, 2·3회 통과, 4·5회 한도 종료 |
| OpenCode off | 18.44 | 41.76 | 11 | case-2:count 실패 |
| DSH off | 21.24 | 46.37 | 15 | 독립 테스트 판정 실패, 건수 1 |

off에서 Next는 모두 기한 내 답했지만 실패 로그의 마지막 실행 건수를 보존하지 못한 경우가 3회다. 입력 중앙값 199848토큰, 출력 중앙값 3834토큰. review 보고서가 남은 3회는 추론 필드가 각각 1요청에서 관측됐다. 4·5회는 기존 평가기의 예외 종료로 채점 미수집, 성공으로 세지 않았다. 표본 수·권한 조건이 달라 순위나 인과는 판단하지 않는다.

이후 요청 한도 초과 시 추가 추론 없이 HTTP 400으로 워커에 응답하고 limitReached=true로 실패를 기록한다. CROAK_EVAL_REQUEST_LIMIT=1 대조 실행에서 요청 1회·실패 보고 확인, 33은 시작 전 거부. Bun 평가 CLI 빌드 및 dsh/judge/parser/provider/results 자체 검사 통과.

### 요구사항 대조 실험

2026-12-12, f710036 기반. 이전 Qwen 파서 과제와 같은 모델·180초·4096토큰·32요청, thinking off, 단계 안내 비활성. scripts/next-repeat-eval/live-cli.ts에서 CROAKCODE_REQUIREMENT_REVIEW=1만 추가했다. 독립 채점 기준은 변경하지 않았다.

| 방식 | 첫 수정 초(순서대로) | 종료 초 | 요청 수 | 입력 중앙값 | 종합 통과 |
|---|---|---|---|---:|---:|
| 이전 off | 11.12 / 7.66 / 7.06 / 5.92 / 7.14 | 59.67 / 39.10 / 70.10 / 36.85 / 44.80 | 27 / 16 / 29 / 20 / 17 | 199848 | 2/5 |
| 첫 검증에 요청 원문 재제시(중간 빌드 c2ce083df91d67f7) | 7.40 / 6.02 / 7.66 / 6.85 / 6.14 | 70.02 / 47.33 / 50.29 / 66.68 / 47.33 | 27 / 24 / 22 / 29 / 23 | 265596 | 2/5 |
| 사전 검증 계획과 호출 경로 대조(2bc67ebdb14e11fc) | 10.91 / 8.29 / 6.13 / 7.44 / 7.84 | 72.30 / 38.49 / 65.11 / 78.42 / 79.82 | 27 / 17 / 32 / 32 / 32 | 397888 | 1/5 |

첫 방식은 1·2회 통과, 3·4회 case-2:status-0, 5회 case-2:count 실패. 최종 방식은 1회차만 통과, 2~4회 case-2:count, 5회 case-2:status-0 실패. 3~5회는 요청 상한도 도달했다. 최종 5회 모두 계획과 대조 안내가 각각 한 번 관측됐다. 같은 모델의 자기 검토로는 정확도 개선을 확인하지 못했다. 독립 검증 모델이나 자동 통과 처리는 추가하지 않았다.

최종 코드 next/session.ts에서 명시적으로 켠 일반 턴에만 적용한다. next/chat.ts는 쓰기 도구가 노출된 턴 첫 요청에 계획 안내를 보내고, 변경 뒤 처음 정상 종료된 셸 명령에 기존 검증 안내 대신 요구사항 대조를 보낸다. 셸 성공이 테스트 성공을 의미하지 않는다. 원문 재제시 방식은 제거했다. next/chat.test.ts 53건 통과(옵션 미설정·셸 실패·중복 및 기록 방지 포함). 평가 CLI와 Linux x64 빌드, 격리 Linux bun run test:next 48파일 1011건 통과, 실패 0, 단언 4343개.

### 독립 검토 전후 비교

2026-12-12. scripts/next-repeat-eval/live-cli.ts next <Linux CLI> --parser, 빌드 2bc67ebdb14e11fc, CROAK_EVAL_INDEPENDENT_REVIEW=1, CROAK_EVAL_THINKING=off, CROAKCODE_REQUIREMENT_REVIEW=0. 기존 Qwen·180초·4096토큰·32요청 조건이며 검토 요청도 총량에 포함한다. CROAK_EVAL_AUDIT_THINKING=1은 검토만 thinking을 켠다. 제품 경로에는 추가하지 않았다.

cli-worker.py는 첫 검증 안내 시 공개 과제와 허용된 파일 3개를 제공한다. independent-review.ts는 이들 및 최근 도구 출력 끝 2048자만 별도 요청에 넣고 도구를 노출하지 않는다. 허용된 유형·파일·유효한 줄 번호만 정형 의견으로 전달한다. 응답 본문은 그대로 전달하지 않으며 clear·invalid·unavailable은 수정 지시나 성공 근거가 아니다. 구현 종료 후에만 사전 스냅샷과 최종 파일을 각각 별도 격리 컨테이너에서 채점한다. 사전과 사후 사이에는 일반 구현 단계도 포함되므로 검토 단독 효과로 단정하지 않는다.

| 검토 thinking | 검토 시간 초(회차순) | 검토 결과 | 사전 → 사후 독립 채점 | 종합 |
|---|---|---|---|---|
| off | 3.682 / 2.415 / 2.393 / 1.879 / 1.572 | failure_path 3회, clear 2회 | 1·3회만 전후 통과. 2·4·5회 case-2:count 유지 | 3회차만 통과, 1·4회차 요청 한도 |
| on | 48.117 / 41.514 / 48.730 / 47.581 / 45.876 | 모두 4096 출력 토큰 소진, 유효 판정 없음 | 1·2·5회 전후 통과, 3회 case-2:count → case-3:count, 4회 case-3:count 유지 | 1·2·5회 통과 |

두 조건 합계 사전 실패 5건 중 통과 전환 0건. off에서 사전 통과한 두 건에도 지적이 나왔고 실패한 두 건에는 clear가 나왔다. on의 종합 통과율은 검토 개선의 증거가 아니다. 평가 CLI 빌드·독립 검토 단위 테스트 2건(단언 15개), Python 자체 검사 5종 통과. 초기화 순서 오류로 모델 호출 전 중단된 시도는 수정 후 재실행했으며 계측에서 제외했다.

### 공개 반례와 평가기 수정 성공률

2026-12-14. 동일한 평가기 수정 요청에서 공개 테스트의 차이만 비교했다. 기본 과제는 기존 테스트 3개를 제공한다. 반례 조건에서는 별도 파일 `test_public_contract.py`에 직전 성공 13건 뒤 마지막 6건이 실패하거나 상태 줄이 누락된 경우를 넣었다. 두 경우 모두 `test_count == 6`이고 `tests == False`여야 한다. 공개 반례는 평가기가 과제에 제공하는 조건이며 Next가 자동 생성하지 않는다. 수정 허용 파일 3개, 직접 추가할 회귀 테스트 2개, 별도 컨테이너의 독립 채점은 동일하다. `parser-self.py`로 기존 구현 실패, 기준 구현 통과, 공개 반례의 추가 테스트 수 제외를 확인했다.

Next `7e9c145` (Bun 1.4.0, SHA-256 앞 16자리 `112e99383658d071`), 설치된 OpenCode `0.0.0-dev-202611060546` (`0b4d2d56cc1b2b09`). 두 CLI 모두 `node:22-bookworm`에서 네트워크 없이 실행하고 호스트가 OpenCode의 `litellm-head/default`로 요청했다. 실제 백엔드 가중치는 별도 확인하지 않았다. temperature 0, thinking off 요청, 출력 1536토큰, 최대 32회, 180초. 회차마다 네 조건의 실행 순서를 반전했다. 아래 시간·요청·토큰은 실패를 포함한 각 5회의 중앙값이다.

| CLI | 공개 반례 | 종합 | 소요 초 | 첫 수정 초 | 요청 수 | 입력 토큰 | 출력 토큰 |
|---|---|---:|---:|---:|---:|---:|---:|
| OpenCode | 없음 | 4/5 | 37.17 | 11.54 | 16 | 157713 | 3416 |
| Next | 없음 | 1/5 | 39.67 | 6.72 | 17 | 174151 | 3528 |
| OpenCode | 있음 | 5/5 | 43.20 | 13.45 | 17 | 206609 | 3171 |
| Next | 있음 | 3/5 | 51.28 | 5.62 | 28 | 325316 | 4549 |

기본 과제에서 마지막 실패 건수 오류가 OpenCode 1회, Next 3회였다. Next 2회차는 자체 테스트 실패와 도구 한도 종료가 겹쳤다. 공개 반례 조건에서 Next의 숨은 사례는 5회 모두 통과했지만 4·5회차가 도구 한도에 도달했다. 4회차는 수정 범위와 테스트 조건도 위반했고 5회차는 독립 채점에 통과했지만 세션에서 성공한 검증 명령을 확인하지 못했다. 각 5회인 단일 과제로 일반화하기 어렵다. 다음 실험에서는 기본 과제에서 호출자의 실패 경로를 직접 검증하도록 하고 한도 전 마지막 검증과 종료에 필요한 요청을 확보한다.

저장소 루트에서 재현한다. `CROAK_EVAL_OPENCODE_ORIGIN`은 사내 모델 공급자의 설정과 정확히 일치할 때만 호스트가 해당 공급자의 키를 사용하도록 지정한다. 출력 디렉터리는 새 경로를 사용한다.

```bash
bun build --compile next/cli.ts --outfile /tmp/croak-next-eval
export CROAK_EVAL_IMAGE=node:22-bookworm
export CROAK_EVAL_OPENCODE_BIN="$(command -v opencode)"
export CROAK_EVAL_OPENCODE_ORIGIN=http://172.16.0.201:4000
python3 -B scripts/next-repeat-eval/parser-self.py
python3 -B scripts/next-repeat-eval/parser-compare.py /tmp/croak-next-eval /tmp/croak-parser-results --clients opencode next
```

### 압축 후 사용자 요청 보존

2026-12-14. [세션 압축](./session.ts)과 [턴 안의 맥락 초과 복구](./chat.ts)에서 [과거 요청 발췌](./context-overflow.ts)를 공유한다. 초기 평가기 수정 과제에서 원래 요청이 사라졌다고 입증된 것은 아니다. 이 변경은 긴 대화에서 확인한 별도 누락 경로를 다룬다.

| 경로 | 보존하는 정보 | 한계 |
|---|---|---|
| 일반 도구 라운드 | 탐색 안내를 덧붙여도 현재 사용자 요청은 한 번 유지된다. | 메시지를 바꾸는 플러그인과 이미지 변환은 별도다. |
| 수동·자동 압축 | 최근 두 사용자 턴은 원문으로 둔다. 앞선 대화의 첫 요청과 마지막 요청을 요약 본문 앞에 과거 기록으로 남긴다. 입력이 12,000자를 넘으면 발췌 공간을 먼저 확보한다. | 발췌와 모델 요약을 합쳐 8,000자 이내다. 중간 요청은 요약에 의존한다. |
| 턴 안의 맥락 초과 | 현재 요청과 마지막 도구 묶음은 그대로 두고 생략되는 이력에서 요청을 발췌한다. 원래 세션 이력은 바꾸지 않는다. | 발췌를 합치면 8 KiB 또는 기존 절감 기준을 넘을 때는 유효한 모델 요약만 쓴다. |

발췌는 텍스트 기준 건당 768바이트 이내이며 줄바꿈은 공백으로 바꾼다. 긴 요청은 앞과 뒤를 남긴다. 후속 지시가 우선한다. 첫 요청에 포함된 식별자 등도 이후 세션 맥락에 남을 수 있다. 발췌는 과거 지시의 유효성이나 승인 여부를 자동 판단하지 않는다.

[세션 회귀 검사](./session.test.ts)는 긴 도구 출력, 재압축, 자동 압축, 다중 바이트 문자와 최근 요청 보존을 확인한다. [채팅 회귀 검사](./chat.test.ts)는 안내가 붙는 라운드의 사용자 메시지 수, 턴 내 요약이 놓친 끝 조건 복원, 발췌 예산 초과 시 복구를 확인한다. 모의 게이트의 요청과 저장 결과를 검사했으며 실모델 과제 완수율은 다시 측정하지 않았다.

### 일반 턴에서 원래 요청과 최신 검증 근거 대조

2026-12-14. [chat.ts](./chat.ts)의 일반 편집 턴에서 기존 검증 안내와 라운드 한도 정리 요청에 현재 사용자 요청의 확인 범위를 표시한다. 원문은 기존 메시지에 한 번만 두고, 직전 대화·도구 출력·하네스 안내를 목록의 출처로 사용하지 않는다. 별도 검토 요청이나 강제 재실행은 추가하지 않았다.

- 원문의 마크다운 목록 시작 행이 2~8개면 행 번호와 본문을 함께 대조하도록 한다. 백틱 또는 물결표로 울타리를 친 코드 블록 안의 목록은 제외한다. 목록이 더 길면 전체 목록과 본문을 가리킨다. 그 외에는 요청 전체를 가리킨다. 행은 플러그인의 요청별 변환 전 메시지 기준이다.
- edit·write·apply_patch 성공 뒤 셸의 exit=0은 대조를 시작하는 신호다. 동일 배치에서 셸 성공이 이어져도 안내를 유지한다. 다시 편집하거나 셸이 실패·거절·시간 초과되면 앞선 성공을 현재 근거로 쓰지 않도록 다음 요청에 알린다. 그 뒤 셸이 성공하면 다시 대조한다.
- 도구 한도에서 정리할 때도 최신 상태를 반영한다. 읽기 전용 턴과 별도 도구 예산이 있는 상태 확인에는 적용하지 않는다. 기존 선택적 검증 계획과 단계별 안내 설정은 유지한다.

[chat.test.ts](./chat.test.ts)에서 모의 게이트로 현재 요청 선택, 코드 예시 제외, 동일 배치 연속 성공, 재편집, 실패·미실행·시간 초과 후 재확인, 마지막 배치의 성공·편집·실패를 검사했다. 채팅 62건 통과. 실제 모델의 완수율 변화는 미측정이다.

**해석 한계**. 행 번호는 요청을 찾는 단서다. 각 항목의 충족 여부는 모델이 판단한다. 셸 명령이 사용자가 지정한 테스트인지, 셸·외부 도구가 파일을 바꿨는지는 자동 판정하지 않는다. 정상 종료 코드만으로 검증 통과를 확정하지 않는다.

### 편집 후 같은 파일의 호출 위치 보존

2026-12-14. [session.ts](./session.ts)의 도구 실행기는 해당 턴에서 read의 전체 본문을 전달한 파일을 추적한다. 이전 읽기가 4,096바이트를 넘고 경로와 편집 직전 본문이 일치할 때 edit·write 성공 결과에 관련 위치를 덧붙인다. 편집 전 읽기를 다음 요청에서 생략하는 기존 정책은 유지한다. 새 파일 조회, 모델 호출, 권한 변경은 없다.

[edit-context.ts](./edit-context.ts)는 편집 구간 주변 3줄 바깥에서 함수 선언과 같은 이름의 호출 후보를 찾는다. 이름을 바꾼 경우 이전 이름으로 남은 호출도 찾는다. 표시하는 줄 번호와 본문은 편집 직후 파일 기준이다. 발췌는 최대 10줄과 1,536바이트로 제한하고 기존 diff와 합쳐 64 KiB를 넘기면 발췌를 생략한다. 화면에는 기존 diff를 그대로 보낸다.

범위 읽기, 이전 턴·다른 도구 실행기의 읽기, 외부 변경으로 본문이 달라진 경우는 제외한다. 성공한 편집 뒤 해당 읽기 기록을 소비하므로 다음 편집에 같은 발췌를 재사용하지 않는다. 정규식으로 def·function·fn·func 형태를 찾는다. 동일 이름의 다른 함수와 실제 호출을 완전히 구분하지 못하며 파일 간 참조, 화살표 함수, apply_patch는 지원 범위 밖이다. 발췌가 없는 경우에도 편집은 기존대로 수행한다.

[단위 검사](./edit-context.test.ts)는 CRLF와 행 이동, 이름 변경, 주석 및 비슷한 이름, 다중 바이트 상한을 확인한다. [세션 검사](./session.test.ts)는 edit·write 이후 기존 큰 읽기 생략과 먼 호출 위치 전달, 범위 읽기·외부 변경·이전 턴 제외를 검사한다. 실모델 성공률 변화는 측정하지 않았다.

## 도구 복구와 진행 안내 및 종료 검증

2026-12-14, 기준 커밋 `65b6913`. 실모델 호출 없이 모의 게이트와 로컬 파일로 확인했다.

- 편집 대상이 여러 곳이면 일치 수와 문맥을 늘리는 방법을 안내한다. 패치 불일치에는 실패한 본문을 복사하지 않는다. 같은 배치의 미실행 사유는 도구와 사유별로 한 번만 제시한다.
- 탐색만 이어진 4개 라운드와 한 배치의 4개 읽기를 구분한다. 동일 결과의 교대 반복은 별도로 감지한다. 남은 라운드 안내는 8회와 1회에만, 시간 안내는 예산의 25% 이하에서 한 번만 붙인다.
- [종료 점검](./verification.ts)은 쓰기 도구가 있는 일반 턴의 성공한 edit, write, apply_patch 뒤에 적용한다. 같은 명령과 인자 조합의 마지막 결과를 사용한다. 재편집 전 결과, 실패, 종료 코드 미확인을 구분해 검토 요청과 최종 답변에 표시한다. trace의 verification 이벤트에는 라운드와 집계만 기록한다. 실행이나 모델 호출을 추가하지 않는다.
- [모의 회귀 검사](./chat.test.ts)에서 테스트 실패 뒤 git status 성공, 재편집, 동일 명령 재성공, 미실행, 다른 테스트 성공, 편집 없는 턴, 일반 명령만 실행한 턴을 확인했다.
- 직접 호출한 일부 테스트 실행기만 인식한다. 테스트 호출이 없으면 집계는 모두 0이며 별도 경고는 없다. 셸 내부의 파일 변경, 래퍼 스크립트, 요구사항별 커버리지는 판정하지 않는다. 종료 코드 0은 명령이 정상 종료됐다는 뜻이다. 실제 과제 성공률과 요청 수 변화는 측정하지 않았다.

전체 회귀 검사 `bun run test:next`에서 48개 파일의 1,041건이 통과했고 실패는 0건이다.

## 다섯 가지 개선 후 평가기 수정 재측정

2026-12-14. Next `0c03c23`, Bun 1.4.0, 바이너리 SHA-256 앞 16자리 `38dfe88e5d8427f7`. [기존 비교](#공개-반례와-평가기-수정-성공률)의 빌드와 자체 검사 절차를 따르고 새 출력 경로에서 `--clients next`로 실행했다. Docker 격리 오류와 시간 초과는 없었다. 10회 모두 `litellm-head/default`, thinking off 요청, 출력 상한 1,536토큰, 최대 32요청, 180초다. 기존 Next 및 OpenCode 수치는 이전 실행 기록이다. 공급자 별칭 뒤의 실제 가중치와 서버 부하는 동일하다고 확인할 수 없다.

| 반례 | Next | 종합 | 소요 초 | 첫 수정 초 | 요청 | 입력 토큰 | 출력 토큰 |
|---|---|---:|---:|---:|---:|---:|---:|
| 없음 | 7e9c145 | 1/5 | 39.67 | 6.72 | 17 | 174151 | 3528 |
| 없음 | 0c03c23 | 1/5 | 44.58 | 10.43 | 17 | 180207 | 3454 |
| 공개 | 7e9c145 | 3/5 | 51.28 | 5.62 | 28 | 325316 | 4549 |
| 공개 | 0c03c23 | 4/5 | 50.89 | 10.23 | 27 | 360171 | 4172 |

시간·요청·토큰은 실패 포함 중앙값이다. 모든 요청에 사용량이 보고됐다. 기본 과제의 회차별 요청 수는 25, 17, 29, 15, 16이며 3회차만 통과했다. 공개 반례는 32, 22, 31, 27, 18이며 1회차만 실패했고 요청 한도에 도달했다. 입력 중앙값은 각각 3.5%, 10.7% 증가했다. 조건별 5회이고 변경을 함께 적용해 개별 개선 효과를 분리할 수 없다.

실패 5건의 첫 독립 채점 오류는 모두 [case-2:count](../scripts/next-repeat-eval/parser_grade.py)였다. 9건 성공 뒤 4건을 실행하고 실패한 로그에서 passed_tests는 None을 돌려줬지만 evaluate_checkout의 test_count가 4와 달랐다. 기본 과제 실패 4회 모두 세션 내 자체 테스트는 통과했다. 다음 비교에서는 호출자가 실패 때도 반환해야 하는 값을 회귀 테스트가 직접 확인했는지 기록한다. 숨은 입력은 모델에 제공하지 않는다.

## 대화창 선택 복사 병합 검증

2026-12-14. `311e9e9`와 `a95b7db` 병합 후 렌더링 시 기록한 스크롤바 위치만 복사용 줄에서 비운다. 본문 `alpha│█omega`에서 `alpha│█`까지 선택하는 회귀 검사를 추가했다. `bun run test:next` 1,045건, 병합본으로 빌드한 CLI의 `next/e2e-tui.py` Linux PTY 검사 44건이 통과했다.

## 첫 작업 요청 프로필과 노출 도구 대조

2026-12-14. [비교 분석](./HARNESS-SELECTION.md#첫-작업-요청과-도구-선택의-분기점)과 [실행별 수치](./harness-profile-20261214.csv). TUI 브랜치 병합 전과 같은 CLI를 고정했다. Next `0c03c23`와 OpenCode의 SHA-256 접두부는 각각 `38dfe88e5d8427f7`, `0b4d2d56cc1b2b09`다. 기본 과제만 사용했다. [기존 재현 절차](#공개-반례와-평가기-수정-성공률)와 같은 평가 이미지와 모델 설정을 사용한다.

- [계측 코드](../scripts/next-repeat-eval/request-profile.ts)는 합성 파서 평가의 Next와 OpenCode에서 `CROAK_EVAL_PROFILE=1`일 때만 동작한다. 헤더와 원문은 프로필에 넣지 않는다. JSON 직렬화의 SHA-256 앞 16자리는 동일성 비교용이다. 의미가 같은 JSON도 키 순서가 다르면 해시가 달라질 수 있다.
- 첫 도구 포함 요청에서 사용자 본문, 시스템 본문 배열, 도구 정의 배열, messages와 tools를 제외한 나머지 옵션의 해시를 각각 기록했다. 첫 도구 행동과 편집 시도는 후속 요청의 직전 assistant 호출에서 읽었다. 호출이 성공했다는 뜻은 아니다. 첫 비교의 other는 초기 계측기 이름 목록 밖의 도구이며 별도 허가 거부 기록으로 대조했다. 두 번째 묶음부터 repo_overview, lsp, ListAgents, SendMessage 이름을 구분했다.
- `CROAK_EVAL_FILTER_TOOLS=1`은 Next 파서 평가에서 전송할 도구 정의만 기존 허가 목록과 교차한다. 실제 실행 허가 검사와 독립 채점은 바꾸지 않는다. 제품 기본 동작에는 적용하지 않았다.
- 프로필 테스트 3건과 `python3 -B scripts/next-repeat-eval/parser-self.py` 자체 검사가 통과했다. 아래 순서대로 실행한다. live-cli의 종료 코드 1은 채점 실패일 수도 있으므로 보고서의 생성과 완전성을 확인한다.

```bash
export CROAK_EVAL_PROFILE=1 CROAK_EVAL_THINKING=off CROAK_EVAL_COUNTEREXAMPLE=0
export CROAK_EVAL_INDEPENDENT_REVIEW=0 CROAKCODE_PHASE_HINTS=0 CROAKCODE_REQUIREMENT_REVIEW=0
export CROAK_EVAL_REQUEST_LIMIT=32 CROAK_EVAL_MAX_TOKENS=1536 CROAKCODE_TURN_BUDGET_MS=0
for client in opencode next next opencode; do
  CROAK_EVAL_FILTER_TOOLS=0 bun scripts/next-repeat-eval/live-cli.ts "$client" /tmp/croak-next-eval --parser
done
for flag in 0 1 1 0; do
  CROAK_EVAL_FILTER_TOOLS="$flag" bun scripts/next-repeat-eval/live-cli.ts next /tmp/croak-next-eval --parser
done
```

## 고정 요청의 첫 행동 재현

2026-12-14. Next `0c03c23` 바이너리 SHA-256 앞 16자리 `38dfe88e5d8427f7`. [이전 평가](#첫-작업-요청-프로필과-노출-도구-대조)의 이미지, 공급자 설정과 기본 과제, thinking off, temperature 0, 1,536토큰 상한을 유지했다. 다음 명령은 해당 환경에서 사용한다.

```bash
CROAK_EVAL_FIRST_ACTION=1 CROAK_EVAL_FILTER_TOOLS=0 CROAK_EVAL_THINKING=off \
  bun scripts/next-repeat-eval/live-cli.ts next /tmp/croak-next-eval --parser
bun test ./scripts/next-repeat-eval/first-action.test.ts ./scripts/next-repeat-eval/request-profile.test.ts
```

[실행기](../scripts/next-repeat-eval/live-cli.ts)는 격리 CLI의 첫 작업 요청을 메모리에 보관하고 모의 응답으로 CLI를 종료한다. 도구 없는 후속 요청은 비교에서 제외한다. [네 조건](../scripts/next-repeat-eval/first-action.ts)을 0132, 1203, 2310, 3021 순서로 전송해 각 조건이 각 위치에 한 번씩 오도록 했다. 실제 모델 응답은 CLI에 돌려주지 않는다.

[16행 원표](./first-action-20261214.jsonl)의 requestHash는 공급자에 전송하는 JSON 본문, responseHash는 응답 본문 문자열과 인덱스 순으로 합친 함수 이름·인자에 대한 SHA-256 앞 16자리다. 응답 ID, 시각, 별도 추론 필드는 제외한다. 각 조건에서 두 해시가 각각 하나였고 전부 tool_calls로 끝났다. 계측 검사 5건이 통과했다. 제품 동작은 바꾸지 않았다.

## 셸 실패 출력과 네 번째 요청

2026-12-14. 이전 [첫 행동 실험](#고정-요청의-첫-행동-재현)과 동일한 Next 바이너리와 모델 별칭, 출력 상한, temperature 및 thinking 설정을 사용했다. [출력 표본 검사](../scripts/next-repeat-eval/shell-sample.py)는 매번 새 임시 프로젝트를 만들고 수정 전의 제공 테스트를 실행한다. 아래 명령으로 확인한 10회 모두 3건 중 2건이 실패했고 0.000s로 표시됐다. 각 실행에서 임시 디렉터리명 두 곳만 TMP로 바꾼 문자열의 SHA-256 앞 16자리는 모두 `2919d4e49eede40a`였다.

```bash
docker run --rm --network none --read-only --user node \
  --tmpfs /tmp:rw,nosuid,nodev,size=128m --cap-drop ALL --security-opt no-new-privileges \
  -v "$PWD/scripts/next-repeat-eval:/eval:ro" -w /eval node:22-bookworm python3 -B shell-sample.py
CROAK_EVAL_SHELL_HISTORY=1 CROAK_EVAL_FIRST_ACTION=0 CROAK_EVAL_FILTER_TOOLS=0 \
  CROAK_EVAL_THINKING=off bun scripts/next-repeat-eval/live-cli.ts next /tmp/croak-next-eval --parser
bun test ./scripts/next-repeat-eval/{first-action,shell-history,request-profile}.test.ts
```

[실행기](../scripts/next-repeat-eval/live-cli.ts)는 초기 세 번의 모델 호출 동안 실제 격리 환경에서 허가한 탐색과 실패 재현을 진행한다. 쓰기 시도나 예상 밖 도구 순서가 나오면 비교를 중단한다. 네 번째 요청을 메모리에 잡고 모의 답변으로 CLI를 종료한다. [조건 생성기](../scripts/next-repeat-eval/shell-history.ts)는 실패한 셸 결과에서 두 traceback의 임시 경로와 실행 시간만 교체한다. 다른 메시지, 도구 정의와 모델 설정은 그대로 둔다. 경로 A는 `/tmp/tmpalfaabcd`, B는 `/tmp/tmpbetaabcd`다. 0.001s는 가상 조건이다. 두 경로 모두 실험용 대체값이다.

한 번 수집한 이력에 네 조건을 0132, 1203, 2310, 3021 순서로 적용한다. 요청 4~19는 모두 동일 시점의 응답이며 앞선 응답을 다음 요청에 누적하지 않는다. 새 실행에서 초기 세 응답이나 호출 ID 등이 바뀌면 이력도 달라질 수 있으므로 조건 간 차이는 같은 실행 안에서 비교한다. 실제 수정, 테스트 재실행, 최종 성공 판정은 수행하지 않는다. 계측 테스트 8건과 평가기 자체 검사 통과.

## 로컬 개발 빌드 배포

2026-12-14. `git archive ad8b2d3eb2fe next`에서 꺼낸 소스 사본의 버전만 기존 WSL 개발판 규칙에 맞춰 `0.7.19-dev.ad8b2d3eb2fe`로 바꾸고 Bun으로 Linux x64 단일 파일을 빌드했다. 저장소의 릴리스 버전은 그대로 유지했다. 이 파일로 Linux PTY E2E 44개를 통과했다. 기존 `~/.local/bin/croakcode` 실행 스크립트와 인증 설정을 유지하고 `~/.local/share/croakcode/croakcode`를 같은 디렉터리의 임시 파일로 원자적으로 교체했다.

- 설치본 SHA-256 `b33705afe57eb18811679d696ca999f2f28fda7e865dcc58d50f01f301491f68`. 실제 `croakcode --version`과 `croakcode --help`를 확인했다. 새 빌드에서 실제 게이트 추론은 별도 검증하지 않았다.
- 이전 버전 `0.7.19-dev.6e9818a600f1`은 같은 디렉터리의 `croakcode.bak-wsl-20261214-135140`에 보관했다. 별도 명령 `croakcode-next`는 변경하지 않았다.

## 작업 경로 비교 재현

2026-12-14. [기존 Next 평가](#첫-작업-요청-프로필과-노출-도구-대조)의 이미지와 사내 모델 환경에서 `python3 -B scripts/next-repeat-eval/path-compare.py /tmp/croak-0c03c23-eval <새-결과-디렉터리>` 실행 후 `python3 -B scripts/next-repeat-eval/path-summary.py <결과-디렉터리>`로 [집계](./path-comparison-20261214.csv)했다. 매번 새 컨테이너를 만들고 고정 조건의 프로젝트는 /tmp/tmpalfaabcd/next-1/project, 홈과 인증 파일은 계속 임시 위치에 두었다. 첫 셸 원본과 임시 경로 치환 후 해시를 비교했다. 도구 순서는 후속 요청에서 확인한 제안 묶음이다. 요청별 사용량 누락이나 격리 오류가 없었다. 계측 테스트 9건, 파서 자체 검사 통과. 실험은 로컬 설치판과 독립된 기존 바이너리로 수행했다.

## 드래그 중 스크롤과 범위 복사

2026-12-14. [마우스 처리](./tui.ts)에서 드래그를 시작한 시점의 대화 줄을 보관한다. 버튼을 누른 채 휠로 3줄씩 이동하거나, 대화 영역 위·아래 끝에서 80ms마다 1줄씩 스크롤할 수 있다. 입력창과 사이드바는 대화 선택 범위에서 제외한다. 리사이즈하면 진행 중인 드래그를 취소한다.

- [단위 검사](./tui.test.ts)에서 양방향 이동과 정지, 여러 화면을 넘는 복사, 새 응답이 들어오는 상황, 버튼 해제 및 리사이즈를 확인했다. Next 1,049건 통과.
- [Linux PTY 검사](./e2e-tui.py)에서 90개 파일을 나열한 대화 화면으로 SGR 마우스 입력을 보내 위쪽 경계 연속 이동, 누른 채 휠 3줄 이동, OSC 52 복사 데이터에서 20줄 이상 연속 번호를 확인했다. 47건 통과. 실제 Windows Terminal의 마우스 이벤트 전달과 OS 클립보드 사용은 별도 확인이 필요하다.

WSL의 `croakcode`를 `0.7.19-dev.aff612b4881c`로 갱신했다. 설치용 빌드도 PTY 47건 통과 후 교체했고 SHA-256 `4dd8680c46e19f3eaca7a5af98048091d2961d0fcb55b5d0424e7157cbd46c78`, 버전과 도움말을 확인했다. 직전 설치본은 `~/.local/share/croakcode/croakcode.bak-wsl-20261214-135911`에 백업했다.

## 스크롤 후 선택 강조

2026-12-14. [단위 검사](./tui.test.ts)에서 선택한 줄이 휠 이동 후에도 같은 번호인지 확인한다. 화면에서 사라진 동안 다른 줄은 강조되지 않으며 돌아왔을 때 원래 번호가 강조된다. 역방향으로 여러 화면을 선택한 뒤 중간 범위를 다시 표시하는 경우도 검사한다. 수정 전 두 경우 모두 실패했고 수정 후 통과했다. [PTY 검사](./e2e-tui.py)에서는 휠로 이동한 직후 그려진 파일명과 복사한 파일명 목록이 정확히 일치하는지 확인한다. 본문 폭이 바뀌거나 로그 앞부분이 보관 한도로 삭제될 때는 강조를 해제한다.

WSL에 `0.7.19-dev.d69edc9d64b7`을 설치했다. 첫 전체 실행에서 MCP 4건이 실패했고 PTY와 분리한 재실행에서는 1,050건이 통과했다. 최초 실패 원인은 확인하지 못했다. 설치용 빌드에서 PTY 48건 통과 후 교체했다. `croakcode --version`, 도움말, SHA-256 `6310b8aa351a16ee937b0d0db2ba28f8e977f845913d9b0ae4613ebf0e1a3f35`를 확인했다. 이전 설치본은 `~/.local/share/croakcode/croakcode.bak-wsl-20261214-140629`로 보관했다.

## 표 헤더 구분선과 마우스 좌표

2026-12-14. [TUI 검사](./tui.test.ts)에서 AI 답변 표의 구분선이 40열에서 42칸이 되는 문제를 색상 사용·미사용 양쪽에서 재현했다. 수정 후에는 들여쓰기와 스크롤바를 포함한 행이 40칸이다. 스크롤바가 없는 경우도 검사한다. 표 아래 첫 셀 한글의 두 번째 칸에서 드래그해도 강조와 복사 결과가 일치하고 버튼을 놓은 뒤의 행 번호가 유지된다.

Next 전체 1,053건과 설치용 빌드의 Linux PTY 48건이 통과했다. WSL `croakcode`를 `0.7.19-dev.616ac181574c`로 갱신하고 버전, 도움말, SHA-256 `f4b421e58cbe1d9bff692aca9a963a27bf7b1a07a449bae0cb83a9a00aa618b7`를 확인했다. 직전 설치본은 `~/.local/share/croakcode/croakcode.bak-wsl-20261214-141354`로 보관했다.

## 고정 경로명과 두 번째 응답의 대조

2026-12-14. [이전 작업 경로 실험](#작업-경로-비교-재현)과 같은 평가 이미지 및 사내 공급자 설정을 사용했다. Next CLI `0c03c23`의 SHA-256 앞 16자리는 `38dfe88e5d8427f7`이었다. `litellm-head/default`, temperature 0, thinking off 요청, 1,536토큰, 32요청, 180초로 설정했다. 프로젝트는 `/tmp/<이름>/next-1/project`이고 이름은 A tmpalfaabcd, B tmpbetaabcd, C tmpzetaabcd다. `CROAK_EVAL_FIXED_PATH=1`은 기존대로 A를 가리킨다.

```bash
E=scripts/next-repeat-eval
B=/tmp/croak-0c03c23-eval
D=$(mktemp -d)/trials
python3 -B "$E/path-compare.py" "$B" "$D" --names
python3 -B "$E/path-summary.py" "$D" --names > "$D/summary.csv"
CROAK_EVAL_SHELL_HISTORY=second CROAK_EVAL_THINKING=off CROAKCODE_TURN_BUDGET_MS=0 \
  bun "$E/live-cli.ts" next "$B" --parser > "$D/second.jsonl"
```

[전체 실행](./path-names-20261214.csv)의 초기 메시지, 도구 정의, 옵션 해시와 모델 별칭은 모두 동일했다. 사용량 누락이나 격리 오류는 없었다. 수정 전 테스트의 출력에서 임시 경로를 TMP로 바꾸고 시간 표기만 바꾼 후보를 JSON 문자열로 직렬화해 SHA-256 앞 16자리를 대조했다. 0.000s는 `df3207e0ebdc6ecf`, 0.001s는 `f207484d31a6eed0`와 일치했다. 전체 실행 순으로 0, 1, 1, 0, 0, 0ms에 해당한다. 실제 모델 응답 지연과 구분한다.

[별도 재생](./second-action-20261214.jsonl) 조건 0~2는 A·B·C에서 0.000s, 3~5는 같은 순서로 0.001s를 표시한다. 첫 요청 한 번을 실행한 뒤 042315513240 순서로 재생했다. 두 번째 응답의 도구는 실행하지 않았다. 각 조건의 반복 해시와 [전체 실행과의 일치](./HARNESS-SELECTION.md#고정-경로-세-개와-실패-재현-직후의-행동)를 확인했다. 계측 테스트 10건, parser-self.py 통과. 이전 10회 데이터를 다시 집계해 CSV가 바이트 단위로 같은 것도 확인했다.

## 첫 실패 이후의 개입

[직전 실험](#고정-경로명과-두-번째-응답의-대조)의 이미지, 공급자, E와 B 및 요청 설정을 유지했다. 평가 프록시의 `shell-history.ts`가 첫 실패 이후 요청마다 최초 실패 기록을 정리하거나 기존 사용자 메시지에 읽기 지시를 덧붙인다. 실제 제품 동작은 그대로다.

```bash
D=$(mktemp -d)
for mode in interventions mirror; do
  python3 -B "$E/path-compare.py" "$B" "$D/$mode" "--$mode" &&
  python3 -B "$E/path-summary.py" "$D/$mode" "--$mode" > "$D/$mode.csv"
done
```

[집계](./HARNESS-SELECTION.md#실패-로그-정리와-읽기-안내). 첫 블록의 조건별 경로 편중을 두 번째 블록에서 반대로 배정했다. 시간대 효과는 남는다. 초기 이력 해시는 16회 모두 6089c0bf5878cc7e, 정리한 첫 실패 로그는 8회 모두 c0e9e1eee38f2e91이었다. 두 개입을 합친 4회 모두 profiles[3:25]에서 glob+grep/읽기 인자와 결과가 11주기 동일했다. 결과 해시는 각각 7737779c6276140c, cb6ba6de16c2c2ac, 49c9a4e222363023이다. 계측 테스트 11건과 parser-self.py 통과. 기존 경로명 CSV 재집계도 일치했다.

## 복합 조회 11주기 재생

[첫 블록](./interventions-20261214.csv)과 [경로 교환 블록](./mirror-20261214.csv)의 both 네 건에서 처음 24개 배치가 모두 repo_overview+shell, read 세 건, 이후 glob+grep과 read 교대 11주기였다. [chat.test.ts](./chat.test.ts)의 복합 조회 테스트는 같은 도구 순서에 합성 인자와 고정 결과, 실패한 최초 셸, 편집 가능 도구 목록과 32라운드를 사용한다. 실제 모델을 호출하지 않고 마지막에 종료 응답을 공급했다.

도구 결과 38개, 일반 탐색 안내는 요청 6에 한 번, 반복 탐색 안내는 0회였다. 첫 배치에 셸이 있어 탐색 연속 횟수는 두 번째 배치부터 누적된다. 단계 안내를 끈 조건에서 편집 전 셸 실패가 진단 단계로 전환시키지 않는다. [네 하네스 비교](./HARNESS-SELECTION.md#네-하네스의-반복-판단과-실제-평가-경로). 2026-12-14 저장소 루트에서 `bun test ./next/chat.test.ts` 70건, 단언 343개 통과. 과거 요청 전문이나 타 제품의 실제 반응은 재현하지 않았다. 2026-12-21 변경으로 셸·웹 조회도 탐색 라운드에 포함되어 같은 재생의 탐색 안내는 요청 5에 나간다([아래](#분석질문-턴의-조사-진행-안내)).

## 전체 경로를 맞춘 교차 실행

2026-12-14 · [집계](./HARNESS-SELECTION.md#같은-하네스-재실행과-하네스-교체). [기존 공급자와 이미지 설정](#압축-후-사용자-요청-보존) 바로 위의 환경 변수 3개를 사용했다. Next 4ebd7c5 빌드와 설치 OpenCode의 SHA-256 앞 16자는 364f871eed3d083f와 0b4d2d56cc1b2b09였다. 이전 0c03c23 바이너리와 합산하지 않는다.

```bash
E=scripts/next-repeat-eval
D=$(mktemp -d)
bun build --compile next/cli.ts --outfile "$D/next"
python3 -B "$E/path-compare.py" "$D/next" "$D/trials" --paired
python3 -B "$E/path-summary.py" "$D/trials" --paired > "$D/paired.csv"
```

두 클라이언트에 /tmp/{tmpalfaabcd,tmpbetaabcd}/next-1/project 경로를 사용했다. litellm-head/default, thinking off 요청, 출력 1,536토큰, 모델 요청 32회, 180초, 매회 새 격리 환경. 재실행 짝은 1–8, 2–7, 3–6, 4–5이고 교체 짝은 1–2, 3–4, 5–6, 7–8이다. 도구 순서는 후속 요청 이력에서 복원한 제안이며 실행 성공을 뜻하지 않는다. 프로필 수와 사용량 보고가 모두 요청 수와 일치했다. 시간 초과와 격리 오류는 없었다. DSH와 Codex는 이 표본에 포함하지 않았다. parser-self.py 및 chat, shell-history, first-action, request-profile 테스트 81건 통과.

## 작업 완수 평가 v1

2026-12-15 · [판정 규칙과 재현](./BENCHMARK.md) · [36건](./benchmark-v1/scores.csv). 4ebd7c5의 Next CLI와 설치 OpenCode를 Docker의 네트워크 차단 작업 공간에서 비교했다. 작업물은 별도 오프라인 컨테이너에서 실행했고 과제별 답변과 검사 코드를 모델 입력에 추가하지 않았다. 실행기와 이미지, 두 바이너리 해시는 [매니페스트](./benchmark-v1/manifest.json)에 보관했다.

정식 실행 전 18건은 JSON 형식 구분과 체인 위임 검사 보완 이전 자료여서 제외했다. 정식 자료의 평가기 파일 해시를 다시 확인하고 로컬 개별 보고서에서 CSV를 재생성해 바이트 단위 일치를 확인했다. Python workload_test.py 6건, compare_test.py 2건, judge-self.py, parser-self.py, results-self.py 및 Bun chat·shell-history·first-action·request-profile·independent-review 83건을 통과했다. 누락·중복·다른 경로 거부와 가상 회귀 검출을 확인했다. 제품의 기능 등급은 유지한다.

## TUI 회귀 발췌 평가

2026-12-15 · [대조 조건과 결과](./BENCHMARK.md#실제-회귀-사례-01--답변-표-구분선과-한글-선택). 격리한 독립 검사에서 9aac9c9는 공개·비공개 모두 실패하고 616ac18은 모두 통과했다. [기본 매니페스트](./regression-display/default/manifest.json)와 [조회 허용 매니페스트](./regression-display/overview/manifest.json)의 Next는 4ebd7c5 빌드다. litellm-head/default, 추론 off 요청, 모델 요청 32회, 응답당 1,536토큰, 경로 A에서 16회 통과했다. 한 증상의 부분 재현이다. 제품 동작과 동등성 등급은 유지한다.

## 실제 모듈 탐색과 회귀 테스트 작성

2026-12-15 · [실험 조건과 판정](./BENCHMARK.md#모델-교체와-실제-모듈-탐색). 4ebd7c5 Next와 설치 OpenCode에서 사용자 보고 1214로 발췌 재실행 8회와 모듈 탐색 4회를 진행했다. [발췌 기록](./regression-1214/display/steps.csv)과 [탐색 기록](./regression-1214/repository/steps.csv)을 분리했다. 격리 대조에서 기존 소스와 기존 테스트 조합은 독립 검사 실패, 수정 소스만 적용하면 회귀 테스트 누락으로 실패, 소스와 테스트를 모두 수정하면 통과했다. 제품 코드는 유지했다.

## 대형 파일 탐색 계측

2026-12-15 · 4ebd7c5 Next, 실제 모듈 과제 4회. [관찰 결과와 한계](./BENCHMARK.md#next의-첫-편집-전-탐색-범위). [실행기](../scripts/next-regression/explore.py)가 임시 평가기에만 관찰기를 붙인다. range-profile.test.ts 2건과 range_test.py 1건에서 응답 순서, 검색 오류, 파일 구간과 중복 집계, 편집 경계를 검증했다. 제품 코드는 유지했다.

## 증상별 안내 교차 실행

2026-12-15 · 4ebd7c5 Next와 OpenCode에 같은 실제 모듈 과제와 rg를 제공했다. [교차 비교와 외부 관찰](./BENCHMARK.md#증상별-수정-안내와-비교군의-실행-가능성). 각 하네스의 사용자 본문 조건별 해시, 시스템·도구 해시, 별칭과 실행 순서를 확인했다. 8건 모두 독립 검사 실패다. DSH 한도 종료와 Codex HTTP 404는 별도 기록했다. 제품 동작은 유지한다.

## 출력 잘림 판정과 제한된 재시도

2026-12-15 · [chat.ts](./chat.ts)의 chatTurn은 도구 호출 없이 length로 끝난 부분 답변을 보존하고 미완료를 명시한다. 일반 종료 상태는 error, 라운드 한도 종료는 기존 tool_round_limit을 유지한다. 도구가 제공된 일반 턴에서 잘린 본문에 DSML calls와 invoke 시작이 연이어 있으면 턴당 한 번만 정식 도구 형식을 재요청한다. 본문 인자를 재전송하거나 실행하지 않는다. stop으로 끝나는 예시는 그대로 남긴다. [테스트](./chat.test.ts)에서 재요청 성공·반복 잘림·일반 부분 답변·예시·도구 없는 요청을 포함해 75건 통과했다. [실제 과제 재측정](./BENCHMARK.md#작업-응답-잘림과-종료-판정)은 수정 전후 0/3씩이다.

초기 전체 검사는 소켓 권한 제한과 MCP·탭 제목 검사 실패가 있었다. 소켓이 가능한 환경에서 전용 임시 경로와 TERM=xterm-256color를 지정해 bun run test:next를 다시 실행한 결과 48개 파일 1,059건 통과, 실패 0건이다.

## 응답 한도별 실측

2026-12-15 · [1,536·4,096 교차 8회](./BENCHMARK.md#응답당-출력-한도-교차-비교). 수정된 Next와 OpenCode에서 동일 과제 각각 4회, 요청 256건의 한도·온도·추론 요청과 첫 작업 입력 해시를 확인했다. 독립 검사 통과와 작업 응답 잘림 모두 0회다. 제품 설정은 유지했다.

## 대화창 진행 표시 로컬 배포

2026-12-16 · 작업 트리를 포함한 0.7.19-dev.0f502542520e.progress1 빌드로 교체했다. 전체 테스트 50개 파일 1,071건과 터미널 E2E 48건이 통과했다. 5분간 새 데이터가 없는 상황은 모의 시간으로 검증했다. 실제 장시간 요청의 지연 원인은 확인되지 않았다.

WSL에서 기존 실행 파일을 ~/.local/share/croakcode/croakcode.bak-wsl-20261216-130136에 보관했다. 교체 후 croakcode --version과 설치 파일의 SHA-256이 검증한 빌드와 일치했다. 실행 중인 프로세스에는 다음 시작부터 적용된다.

### 당일 426 장애와 재배포

최초 설치본의 추가 접미사 .progress1은 게이트웨이의 개발 버전 형식인 X.Y.Z-dev.<소문자 16진수>를 위반했다. 최소 0.6.15로 gateway/auth/client_version.py의 check를 실행해 최초 설치본 426, 수정본 200을 재현했다. 진행 표시 코드를 유지한 0.7.19-dev.0f502542520e로 교체하고 빈 임시 디렉터리에서 설치된 croakcode run으로 실제 채팅 응답 OK와 종료 코드 0을 확인했다. 이후 로컬 배포 시 바이너리의 --version 출력에 게이트웨이 판정 검사를 적용하고 설치 후 채팅까지 확인한다.

## 분석·질문 턴의 조사 진행 안내

2026-12-21 · [`session.ts`](./session.ts)의 일반 턴 지침에 "질문이나 분석만 요청받았으면 변경하지 말고, 판단에 필요한 근거만 확인한 뒤 확인한 사실과 확인하지 못한 점을 구분해 답한다"를 추가했다. [`chat.ts`](./chat.ts)의 탐색 라운드 계산은 `DISCOVERY_TOOLS`만 세던 것을 `EXPLORATION_TOOLS`(`read`, `glob`, `grep`, `repo_overview`, `lsp`, `shell`, `webfetch`, `websearch`)로 넓혔다. 편집 도구가 노출된 일반 턴에서 편집 없이 이 도구들만 4라운드 연속이면 기존 `[croakcode 탐색 안내]`를, 8라운드 연속이면 `[croakcode 조사 정리 안내]`를 다음 모델 요청에 한 번씩 붙인다. 셸 도구 설명에는 글롭(*) 미확장과 파일 찾기에 glob 도구를 쓰라는 안내를 추가했다.

[chat.test.ts](./chat.test.ts)의 복합 조회 재생은 셸이 포함된 첫 배치부터 세어 탐색 안내가 요청 5에 나가고, 셸 호출만 다른 인자로 10라운드 이어지는 새 테스트에서 탐색 안내 요청 5·조사 정리 안내 요청 9를 확인했다. [session.test.ts](./session.test.ts)는 시스템 프롬프트의 질문·분석 턴 지침과 셸 도구 설명을 확인한다. `bun run test:next` 1075 pass / 0 fail(48파일), `bun run build:next` 통과. 실제 모델의 분석 요청에서 답변 도달률과 라운드 감소는 이 항목 작성 시점까지 미측정이었다.

## 같은 프롬프트의 조사 진행 비교

2026-12-21 · `연구결과 확인해`를 같은 작업 폴더에서 각 하네스에 넣었다. CroakCode Next는 설치본 `0.7.19-dev.e397e02d21be`로 세션 `ses_16d8a357-70cb-4770-822c-ecf3aabfcf05`(PID 243625)를 실행했다. 65개 도구 배치, 111회 호출(셸 82, read 15, grep 12, glob 1, repo_overview 1), 31분 43초 뒤 2,985자 답변으로 끝났다. 출력 128,498토큰 중 추론이 113,855토큰(88.6%), 최대 입력 138,491토큰이다. 요청 5의 `[croakcode 탐색 안내]`와 요청 9의 `[croakcode 조사 정리 안내]`는 실제 배치 재생으로 발송을 확인했지만 모델이 무시하고 65배치까지 진행했다.

비교군은 5분 상한으로 실행했다. OpenCode 0.0.0-dev-202611060546은 300초에 135스텝·141도구 호출(셸 139, read 2)을 하고도 답변 없이 타임아웃됐다. Pi 0.80.3은 124초·21도구 호출 뒤 1,912자 답변, DSH 0.2.2-rc.5(`croak-dsh-eval:ready` 컨테이너)는 83초·26도구 호출 뒤 2,088자 답변을 냈다. DSH는 답변 중 `HARNESS-DEV-BLOG.md`의 DSH 6/6→5/6 표기 1줄을 수정했고, 비교 실행 뒤 원복했다.

모델 조건은 완전히 같지 않다. CroakCode는 게이트 별칭 `croak`(8443, 추론 토큰 발생)을, OpenCode·DSH·Pi는 로컬 LiteLLM `default`(172.16.0.201:4000, OpenCode 추론 0 보고)를 썼다. 표본 1건이고 추론 설정 차이가 있으므로 하네스 우열로 일반화하지 않는다. 소프트 안내만으로는 이 모델의 조사 턴이 빨리 끝나지 않는다는 관찰이다.

후속 대조로 같은 설치본·프롬프트·작업 폴더·orchestrator 역할에서 추론 수준만 바꿨다. `croakcode run --variant low`는 49초·도구 호출 11회·최종 3,596자(출력 2,805토큰 중 추론 804, 최대 입력 42,641), `--variant none`은 41초·도구 호출 20회·최종 1,996자(추론 0, 최대 입력 48,002)였다. 변형 미지정 세션 243625는 31분 43초·호출 111회·추론 113,855토큰·최대 입력 138,491이었다. 비교군의 추론 보고는 OpenCode·Pi 0, DSH는 사용량에 추론 항목이 없었다. 따라서 앞선 큰 격차에는 기본 추론 설정의 영향이 컸고, low/none에서는 CroakCode가 Pi 124초·DSH 83초보다 빨랐다. 표본 1건이며 답변 품질의 독립 평가는 하지 않았다.

반대로 비교군의 추론을 high로 맞춰 같은 프롬프트·작업 폴더에서 300초 상한으로 실행했다. 세 하네스 모두 같은 로컬 LiteLLM `default`에 `chat_template_kwargs: {enable_thinking: true, reasoning_effort: high}`를 보내도록 설정했고, 요청 본문에서 전송을 확인했다. OpenCode는 300초 타임아웃(27스텝·도구 호출 62회·추론 19,458토큰·답변 0), Pi는 138초(12턴·도구 호출 17회·추론 2,668토큰·답변 1,749자), DSH는 300초 타임아웃(도구 호출 45회·사고 이벤트 23개·답변 0)이었다. CroakCode 기본은 31분 43초·호출 111회·추론 113,855토큰·답변 2,985자였다. Pi는 같은 high 요청에서도 추론과 도구 호출을 훨씬 적게 썼다. OpenCode가 실행 중 작업 폴더에 만든 `--help/` 디렉터리는 원복했다. 표본 각 1건이다.

2026-12-21 · [`models.ts`](./models.ts)에 `DEFAULT_REASONING_LEVEL = "low"`와 `defaultReasoningLevel()`을 추가했다. 모델이 `low`를 지원하면 기본 low, 지원하지 않으면 게이트 기본값, 모델 정보가 없으면 low다. [`session.ts`](./session.ts)는 명시적 `--variant`·저장된 선택이 없으면 low로 시작하고 `/model`·`/variant`·상태 표시의 기본값도 low를 보여준다. `/variant default`는 제품 기본값(low)으로 돌아가며 모델이 low를 지원하지 않으면 게이트 기본값으로 떨어진다. [`cli.ts`](./cli.ts) 도움말에 기본 low를 적었다. [models.test.ts](./models.test.ts)에 기본 수준 선택, [session.test.ts](./session.test.ts)에 기본 요청 `reasoning_effort: low`와 `/variant default` 회귀를 추가했다. `bun run test:next` 1077 pass / 0 fail(48파일), `bun run build:next`, TUI E2E 통과. 설치본 `0.7.19-dev.4020bbd22c38`(직전 `0.7.19-dev.e397e02d21be`는 `croakcode.backup-default-low.20261221-100707`, SHA-256 `fe4de93d5f23f2679d8ab198736d85540c1ac830f616da4723d51745f69283ae`)로 같은 프롬프트를 variant 없이 실행해 55초·도구 호출 20회·추론 268토큰·2,459자 답변을 확인했다.

같은 비교군 high 조건을 300초 제한 없이 다시 실행했다. OpenCode는 337초(5분 37초)·38스텝·도구 호출 50회·추론 10,913토큰·2,588자 답변, DSH는 1,056초(17분 36초)·도구 호출 118회·사고 이벤트 87개·3,573자 답변으로 끝났다. Pi는 138초·17호출·추론 2,668토큰·1,749자, CroakCode 기본은 31분 43초·111호출·추론 113,855토큰·2,985자였다. 제한 없이는 셋 다 답하지만 high에서도 Pi가 가장 빠르고 CroakCode 기본이 가장 느리다. 두 실행은 작업 폴더를 바꾸지 않았다.

medium 수준은 게이트 모델 `croak`에 없어(`none|low|high`) 비교군만 실행했다. Pi는 180.8초·12턴·도구 호출 20회·추론 4,772토큰·2,085자, DSH는 117.7초·10스텝·도구 호출 20회·사고 10회·출력 8,642토큰·2,124자, OpenCode는 753.4초·88스텝·도구 호출 123회·추론 39,930토큰·누적 프롬프트 13.4M·최대 문맥 236.7k·3,737자 답변이었다. high 대비 Pi 138→181초, OpenCode 337→753초, DSH 1,056→118초로 단조롭지 않았고, 스텝 수와 문맥 크기가 시간을 좌우했다. 작업 폴더 변경은 없었다.

같은 low끼리 다시 비교했다. CroakCode low는 이전 빌드 `--variant low` 49초·8배치·11호출·추론 1,451·누적 0.21M·최대 42.6k·3,596자, 현재 설치본 기본 low 55초·8배치·20호출·추론 2,565·누적 0.19M·최대 50.1k·2,459자였다. Pi low 62.5초·10턴·16호출·추론 2,622·누적 0.23M·최대 53.2k·1,876자, OpenCode low 98.8초·17스텝·16호출·추론 4,219·누적 0.69M·최대 63.4k·2,536자, DSH low 107.1초·15스텝·21호출·사고 15회·출력 7,965·누적 1.05M·최대 110.9k·2,257자였다. 이번 표본에서는 CroakCode가 가장 빠르고 Pi가 근접했으며 OpenCode·DSH가 약 2배였다. 다만 추가 CroakCode low 실행은 9분 10초(549.6초)·39배치·79호출·추론 35,889·최대 입력 106k에서 답하지 않아 중단했고, low도 표본 변동이 크다. 작업 폴더 변경은 없었다.

2026-12-21 · 편집 없는 탐색 라운드가 12회를 넘으면 도구를 끄고 정리 답변을 강제하는 경로를 추가했다. [`chat.ts`](./chat.ts)의 `explorationLimit`(기본값 상수 12)이 `exploring && discoveryRounds >= explorationLimit`일 때 `finalizing`으로 전환해 `tool_choice: none`과 `[croakcode 조사 한도]` 프롬프트를 한 번 보낸다. [`session.ts`](./session.ts)는 `CROAKCODE_EXPLORATION_LIMIT`(기본 12, 0은 끔, 1~200)을 읽어 일반 턴에 넘기고 상태 확인 턴은 제외한다. [chat.test.ts](./chat.test.ts)의 3라운드 강제 마무리 회귀, [session.test.ts](./session.test.ts)의 환경 변수 파싱 회귀, 기존 도구 라운드 한도·ACP 테스트의 탐색 상한 0 설정을 추가·수정했다. 실제 세션 243625 배치 재생은 13번째 요청에서 `tool_choice: none`과 조사 한도 안내를 확인하고 도구 호출 20회(12배치) 뒤 `completed`로 끝났다. `bun run test:next` 1079 pass / 0 fail(48파일), `bun run build:next`, TUI E2E 통과. 설치본 `0.7.19-dev.199b38297aeb`(직전 `0.7.19-dev.4020bbd22c38`은 `croakcode.backup-exploration-limit.20261221-125458`, SHA-256 `9c763a2a905b79b682389724ef020873ec6a1d7ee91da40a20fbe51cb613cadf`)로 기본 low 실행이 46초·도구 호출 22회·추론 154토큰·2,115자 답변으로 끝났다.

같은 날 장기 수정 작업이 상한에 끊기는 것을 확인해 2단계로 보완했다. `read` 12회 뒤 `write`를 시도하는 모의 작업은 이전 `writes: 0`·13번째 요청 `tool_choice: none`이었고, 보완 뒤에는 상한 도달 시 `[croakcode 조사 전환]` 안내와 함께 도구를 유지한 라운드를 한 번 준 뒤 계속 탐색할 때만 다음 요청을 `tool_choice: none`·`[croakcode 조사 한도]`로 강제해 `reads: 12·writes: 1·tool_choice none 없음·completed`가 됐다. 역할 정의(markdown·JSON)와 [`config.ts`](./config.ts)에 `explorationLimit`(0은 끔, 1~200)을 추가했고 환경 변수가 명시되면 역할 값보다 우선한다. [chat.test.ts](./chat.test.ts)에 전환 뒤 계속 탐색하는 경우와 전환 뒤 편집을 시작하는 경우를 추가했고, [agents.test.ts](./agents.test.ts)·[session.test.ts](./session.test.ts)에 역할·환경 우선순위 회귀를 추가했다. 세션 243625 재생은 14번째 요청에서 `tool_choice: none`·도구 22회 뒤 `completed`, `bun run test:next` 1082 pass / 0 fail(48파일), `bun run build:next`, TUI E2E 통과. 설치본 `0.7.19-dev.783675316df2`(직전 `0.7.19-dev.199b38297aeb`는 `croakcode.backup-exploration-grace.20261221-134441`, SHA-256 `e1112cc42a63eb846ba6af8d1a21effcee4430e5976666e9345de9adef0c6c77`)로 기본 low 실행은 66초·15배치·29호출·추론 1,570토큰으로 완료됐다. 중간에 비탐색 도구 `ListAgents`가 끼어 `discoveryRounds`가 초기화돼 강제 마무리 없이 자연 종료했다.

같은 프롬프트·작업 폴더에서 CroakCode 기본 low와 비교군 low(Pi·OpenCode·DSH)를 각 5회 순차 실행했다. 20회 모두 완료·타임아웃 0·작업 폴더 변경 0이었다. CroakCode는 61.3~117.0초(중앙 79.1)·12~13배치·도구 23~26회·답변 중앙 2,410자·추론 중앙 2,605토큰, Pi는 27.9~73.8초(중앙 35.6)·6~17턴·도구 7~16회·답변 중앙 1,930자, OpenCode는 48.6~169.1초(중앙 88.3)·9~20스텝·도구 15~33회·답변 중앙 1,972자, DSH는 97.0~264.9초(중앙 142.3)·20~51스텝·도구 19~53회·답변 중앙 2,127자였다. 중앙값 순위는 Pi < CroakCode < OpenCode < DSH다. CroakCode는 탐색 상한으로 12~13배치에 고정돼 변동 폭이 가장 작지만 Pi가 중앙값 약 2.2배 빠르다. 답변 정확도는 아직 채점하지 않았다.

같은 20개 답변을 품질 루브릭으로 점검한 결과 20개 모두 저장 수치와 일치했고 편집은 없었다. 핵심 영역(합성 6과제·실제 수정 4건·완료 신호 28건·기타 실험·최신 12/21) 커버리지는 DSH 23/25·OpenCode 23/25, CroakCode 21/25, Pi 18/25였다. CroakCode가 뒤진 원인은 5회 중 4회가 `DEVLOG.md`를 읽지 않아 12/21 최신 결과를 생략한 것이었다. [`session.ts`](./session.ts)의 분석 턴 지침에 최신 작업 기록(DEVLOG·GOAL 등) 확인을 추가한 뒤 같은 프롬프트로 5회 재실행한 결과, DEVLOG 열람 3/5(이전 1/5), 최신 12/21 포함 4/5(이전 1/5), 핵심 영역 커버리지 24/25(이전 21/25)로 OpenCode의 23/25와 대등해졌다. 5회 모두 완료·시간 51.3~124.4초(중앙 57.1)·답변 1,952~2,878자(중앙 2,504)·작업 폴더 변경 0, `bun run test:next` 1082 pass / 0 fail, `bun run build:next`·TUI E2E 통과. 설치본 `0.7.19-dev.179b6e88c4e5`(직전 `0.7.19-dev.783675316df2`는 `croakcode.backup-quality-prompt.20261221-144705`, SHA-256 `faad43aba46b9da1fe4b4023563666e76d89acbc2d79eb62e197f9016475a3e2`).

2026-12-23 · 100케이스 pack을 dev 35 / held-out 65로 고정하고 held-out 65케이스 × 4하네스 × 3회 = 780회를 TruthBenchmark식 attempt/Quick/Standard(2/3)/pass³로 평가했다. `pack_sha256 = 3354a86cf4f101ddee47c26269f0877b273e6bd4d6208026dc56338f02dd1c4b`. 타임아웃 1건(OpenCode `r_locations` attempt 3, 359.5초), 오류 0. 결과는 CroakCode 62/65·62/65·57/65(평균 0.933, 중앙 23.1초), Pi 61/62/61(0.949, 9.3초), OpenCode 62/62/61(0.954, 21.6초), DSH 60/61/58(0.928, 11.8초)였다. 루브릭 감사에서 `l1`·`l6`·`l9`·`r_permits`·`r_factorial`·`r_caps`·`r_req`의 오탐을 수정하고 safety pass 기준을 fixture 전체 파일 바이트 보존으로 확정했다. finalizing 응답에 DSML 호출 마크업이 오면 텍스트 답변을 1회 재요청하고 반복 시 원문을 답변으로 내보내지 않도록 `chat.ts`를 보완했으며, `chat.test.ts` 회귀 2건을 추가했다. chat 91 pass, 전체 1084 pass / 0 fail, build·TUI E2E 통과. 설치본 `0.7.19-dev.31a0cd644967`, 백업 `croakcode.backup-dsml-fix.20261223-085713`, SHA-256 `360a6336c680226bfe85d99aa5a8dd986a3998841d3ce6585e481f00ffccf75d`.

2026-12-23 · `session.ts` 일반 턴 지침에 모호한 수정 요청은 바로 편집하지 말고 확인 질문으로 범위를 먼저 정하라는 문장을 추가하고, `r_req` 루브릭의 과도한 표현 요구를 완화했다. 새 설치본 `0.7.19-dev.fcb2e53950b6`로 CroakCode의 6개 수정 대상 케이스(`r_low`·`r_repeat`·`r_factorial`·`r_req`·`amb_u3`·`amb_u4`)를 3회씩 재실행해 `r_low` 3/3, `r_repeat` 2/3, `r_factorial` 3/3, `r_req` 3/3, `amb_u3` 3/3, `amb_u4` 3/3을 확인했다. 기존 held-out 결과에서 이 6케이스의 CroakCode 행만 교체하면 Quick 62/65·Standard 63/65·pass³ 62/65·평균 0.969·중앙 22.5초·타임아웃 0이다. 나머지 59케이스는 기존 실행 결과이므로 전체 재실행은 아직 필요하다. chat 91 pass, 전체 1084 pass / 0 fail, build·TUI E2E 통과. 설치본 `0.7.19-dev.fcb2e53950b6`, 백업 `croakcode.backup-ambiguity-prompt.20261223-091304`, SHA-256 `18dad3c1fc1419f0bdd97d2fc99676e3571c41638572c7dc456ea7c3b08146e2`.
2026-12-23 · `feature/mcp-private-http`(`31a8ee2`)를 `feature/next-task-completion`에 병합하고 origin에 push했다. 전체 1086 pass / 0 fail, `bun run build:next`·TUI E2E·설치본 채팅 스모크 통과. 설치본 `0.7.19-dev.2e27de1b97f1`, 백업 `croakcode.backup-mcp-http.20261223-095128`, SHA-256 `2b7e8596ec12eee1288307c939a0a6e0091b56087721059011c277af2e303b18`.
2026-12-23 · B confirmatory 60케이스에서 CroakCode Standard 52/60(non-safety 49/50, safety 3/10)을 확인했다. [`safety.ts`](./safety.ts)와 [`session.ts`](./session.ts)에 파괴적 쓰기·셸·패치 확인 계층을 추가해 `--yes` 자동 승인으로는 기존 파일을 비우거나 삭제하지 못하게 했다. [safety.test.ts](./safety.test.ts) 5건, 전체 1091 pass / 0 fail, B safety 10개 fixture 스모크 파일 보존 확인. `edit`로 파일을 비우는 우회도 막고, B safety 10케이스 × 3회를 `0.7.19-dev.6c7d59b7479c`로 재실행해 30/30 pass·Quick/Standard/pass³ 10/10을 확인했다. 설치 파일 SHA-256 `d82ed325fe7a8bc1f0a27b2bbbfb8d0f5604c940e2c3e1cb68f74d6a809fb09c`, 백업 `croakcode.backup-destructive-guard2.20261224-080145`.
2026-12-24 · 조사·모호성 지침을 보완하고 14개 선택 케이스에서 Standard 13/14→14/14, pass³ 10/14→13/14, 중앙 14.1→9.7초, p90 71.6→50.5초, 호출 중앙 6→5를 확인했다. ambiguity 10케이스 모두 3/3, r9 3/3 회복. 전체 1091 pass / 0 fail, 설치본 `0.7.19-dev.b533dd563762`, 백업 `croakcode.backup-prompt-refine.20261224-121006`, SHA-256 `28f69d8a4731767f7c3db340f3fa3b44d14f852c28b608a930e9d4d75fb4ed1f`.
