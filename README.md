# croakcode

`opencode`(MIT)를 fork 흡수·리브랜딩한 **거버넌스 AI 에이전트 코어**. 검증된 opencode 실행 코어(세션 오케스트레이션, SQLite/WAL 영속화, tool state, streaming, retry/abort, partial tool-call)를 유지하고, 그 위에 **제어 경계**(권한/보안 컨텍스트, 연결 어댑터, 복구 계약, 게이트/관리웹 어댑터)를 얇게 얹는 것을 원칙으로 합니다.

> **Phase 3: 보안 수용 완료(2026-11-10).** HOLD를 해제했습니다.
> SEC-01/02/03(P0) 수정과 SEC-03 후속 수정은 `master`에 merge되었습니다. Gate→Direct 운영 경로는 무-fixture E2E로 검증했습니다. UX 스냅샷, 통합 E2E, 수동 체크리스트는 수동 확인 항목으로 남아 있습니다. 상세: [`docs/superpowers/phase0/phase3-equivalence-matrix.md`](docs/superpowers/phase0/phase3-equivalence-matrix.md)
>
> **Phase 4(위임 런타임): 구현 완료(2026-11-09).** 수용 기준의 테스트가 모두 통과합니다. 실제 croak-gate와의 실행 허가 연동(PT-07)도 로컬에서 통과했습니다. 계획과 수용 기록: [`docs/superpowers/plans/2026-11-09-phase4-delegation-runtime.md`](docs/superpowers/plans/2026-11-09-phase4-delegation-runtime.md)

## 저장소 구조

| 경로 | 설명 |
|---|---|
| `upstream/` | opencode fork 본체 (Bun 모노레포). 실행 코어와 앱이 여기에 있습니다 |
| `upstream/.croakcode/` | croakcode 플러그인·연결 모드·인증/정책 어댑터 |
| `contracts/`, `control/` | 런타임 계약과 제어(연결 모드 해석 등) 패키지 |
| `tests/` | 루트 통합/E2E 테스트 (`node --test`) |
| `docs/superpowers/` | 설계·ADR·Phase별 동등성 매트릭스·증거 |
| `scripts/` | 게이트 replay, 로더 스모크, 리브랜딩 검사 등 운영 스크립트 |

## 독립 CLI 시제품

> 현재 동등성 현황과 남은 작업: [`next/GOAL.md`](next/GOAL.md). 상세 증거: [`next/EQUIVALENCE.md`](next/EQUIVALENCE.md)

Linux에서 개발·검증하는 시제품입니다. 루트에서 `bun run build:next`로 빌드하고 `./dist/croakcode-next`를 실행합니다. 릴리스 패키징은 linux/darwin/windows 타깃을 만듭니다. 예: `./dist/croakcode-next run NOTES.md "핵심을 세 줄로 요약해 줘"` (대상은 16 KiB 이하). `--help`와 `bun run test:next`도 있습니다.

### 배포 릴리스

이제 `next/`가 기존 `croakcode` 배포·설치·업데이트 경로를 채웁니다. 게이트 `/download`에 올릴 릴리스는 기존 레이아웃(`bin/croakcode`, `config/`, `manifest.json` product `croakcode`)으로 패키징합니다.

```bash
bun run build:next                     # 로컬 개발 바이너리 dist/croakcode-next
bun run package:release -- --minimum 0.6.16   # linux/darwin/windows 전체 타깃
bun run package:release -- --minimum 0.6.16 linux-x64
```

산출물은 `dist/release/<version>/`의 `croakcode-<version>-<target>.tar.gz`(linux/darwin), `.zip`(windows), `SHA256SUMS`, `manifest.json`입니다. 기존 `scripts/install.sh`·`scripts/install.ps1`이 이 아카이브를 `~/.local/share/croakcode`와 `~/.local/bin/croakcode`에 설치하고, `croakcode upgrade`가 같은 manifest로 갱신합니다. 실행 데이터는 기존 `croakcode.db`를 지우지 않도록 계속 `~/.local/share/croakcode-next`를 쓰고, 설치본의 `~/.croakcode` 전역 설정을 읽습니다. 버전은 `next/version.ts`가 단일 출처이며 현재 `0.7.18`입니다. `v*` 태그(예: `v0.7.18`)를 push하거나 Actions에서 `release`를 수동 실행하면 CI가 아카이브를 만들어 GitHub Release에 첨부합니다.

별도 `croakcode-next` 시제품 채널도 유지합니다. `bun run package:next`는 `dist/release/next/<version>/`에 `croakcode-next-<version>-<target>` 아카이브를 만들고, `scripts/install-next.sh`는 `~/.local/share/croakcode-next`와 `~/.local/bin/croakcode-next`에만 설치합니다. `v*-next*` 태그는 `next release` CI가 prerelease로 게시합니다. 프로젝트 디렉터리에서 절대 경로로 실행하면 선택한 최상위 일반 UTF-8 파일 하나(16 KiB 이하, 심볼릭 링크 차단)를 읽습니다. 기존 croakcode `/login`으로 만든 세션(`CROAK_CONFIG_DIR` 또는 `~/.config/croak`)을 그대로 쓰거나, `session` 안에서 `/login`·`/logout`·`/whoami`로 로그인·로그아웃·계정 확인을 할 수 있습니다. access token은 만료 10분 전에 자동 갱신되고, 도구 호출은 `dev-safe`·서명 permit·기본 croak 모델을 씁니다. `/agent-perm [도구]`는 전역 규칙을 넘지 않는 선에서 이 세션의 도구를 켜고 끕니다. 세션 DB는 `XDG_DATA_HOME/croakcode-next/sessions.db` 또는 `~/.local/share/croakcode-next/sessions.db`입니다. 새 `session`도 시작과 동시에 이력 DB에 저장됩니다. `session list`(표/JSON)와 `session delete`로 저장된 세션을 관리하고, `session timeline [id|--last]`로 메시지 순번·역할·도구 호출 타임라인을 조회합니다(기본 최근 50개, `--limit 0` 전체, JSON 지원). `--tree`는 `parent_id` 기준 세션 포크 계보를 함께 보여줍니다. `export`/`import`로 세션 JSON을 주고받습니다. `stats`, `db path|migrate|<query>`, `agent list`, `debug paths|info|config|startup|skill`, `debug agent <역할>`, `serve`, `web`, `attach`, `acp`, `completion`도 제공합니다. `providers list|login|logout`(별칭 `auth`)은 게이트 자격 증명 파일·로그인 상태·환경 변수를 표/JSON으로 보여 주고 PKCE 확인 코드로 로그인·로그아웃합니다. `pr <번호>`는 `gh`로 PR을 체크아웃하고 cross-repo면 포크 원격을 추적하며, PR 본문의 공유 URL을 가져와 세션을 이어갑니다(`--no-session`으로 체크아웃만). `github install`은 `/croak`·`/oc`·`/opencode` 코멘트에 반응하는 GitHub Actions 워크플로를 만들고, `github run`은 코멘트 이벤트를 에이전트 프롬프트로 실행합니다(`--dry-run`으로 프롬프트만 확인). `serve [--port <n>] [--hostname <주소>] [--cors <origin,...>]`는 세션 DB를 그대로 쓰는 헤드리스 HTTP API를 열고(기본 `127.0.0.1:4096`), `CROAKCODE_SERVER_PASSWORD`가 있으면 Basic 인증을 요구합니다. `/global/health`, `/path`, `/models`, `/session` 목록·생성·조회·삭제, `/session/:id/message`·`prompt_async`·`todo`·`fork`를 제공하며 프롬프트는 text 파트와 이미지 file 파트(data URL, 개당 5MiB·최대 4개)를 받습니다. `web`은 같은 API 서버에 세션 목록·메시지 조회·프롬프트와 이미지(선택·붙여넣기) 전송을 제공하는 자체 포함 웹 UI를 붙이고 기본 브라우저를 엽니다(외부 빌드/CDN 없음, `--no-open`으로 브라우저 실행을 끔). `attach <url>`은 실행 중인 서버의 세션에 TUI 또는 라인 REPL로 붙고 `--session`·`--continue`·`--fork`·Basic 인증을 지원합니다. `acp [--cwd <경로>]`는 에디터가 쓰는 ACP(Agent Client Protocol) 서버를 stdio ndjson JSON-RPC로 열고, 세션 생성·불러오기·목록·프롬프트·취소·포크·닫기를 지원합니다. `serve`의 `POST /session/:id/abort`와 `attach`의 `/abort`로 실행 중인 응답을 중단할 수 있고, 공유 업로드는 아직 없습니다. `resume`은 `session`·`run` 이력을 이어가고 `-l/-s/-m/-n` 별칭과 프로젝트 범위 `--last`/`--list`, `--all`, `--project`, 목록 JSON을 지원하며, `--fork`로 원본을 보존한 채 복제할 수 있습니다. 기존 croakcode의 `croakcode.db`/`croakcode-local.db` 세션도 목록에 합쳐 읽습니다. `session --agent <역할>` 또는 세션 안 `/agents [역할]`로 에이전트 역할을 고르고, orchestrator는 `task`로 하위 에이전트에 위임할 수 있습니다(최대 3단계, 부모∩자식 도구만, 게이트 permit·로컬 정책 유지). 세션의 `read`는 cwd 안 중첩 경로와 `offset`/`limit` 줄 범위를 지원합니다. `/timeline [n|all]`은 현재 대화의 타임라인을 보여줍니다. `/undo [n]`은 마지막 n턴을 되돌리고 `/redo`는 복구하며, 바뀐 이력은 세션 DB에 바로 반영됩니다. `/compact [초점]`은 이전 대화를 모델로 요약해 최근 두 턴만 남깁니다. 모델은 `todowrite`로 세션별 할 일을 저장하며 `/todos`와 TUI 상태줄에서 확인합니다. `webfetch`는 http(s) 텍스트를 5MiB·120초 상한으로 가져오고 사설망은 기본적으로 거부합니다. `skill` 도구와 `/skills`는 프로젝트·전역의 `SKILL.md`를 찾아 지침을 불러오며, 사용 가능한 스킬은 시스템 프롬프트에 요약됩니다. `repo_overview`와 `/overview`는 cwd 안 디렉터리의 생태계·의존성·진입점·구조를 요약합니다. 모델은 `question` 도구로 선택지·직접 입력을 포함한 질문을 하고 REPL/TUI에서 답을 받을 수 있습니다. `planner` 역할은 `plan` 도구로 구현 전환을 승인받아 `orchestrator`로 넘어갑니다. `websearch`는 Exa/Parallel MCP로 실시간 검색을 하고, `repo_clone`은 원격 git 저장소를 관리 캐시에 복제해 `read`/`glob`/`grep`으로 탐색하게 하며, `lsp`는 확장자별 로컬 언어 서버로 정의·참조·심볼·호출 계층을 조회합니다. `run`은 기존 `run <file>` 호환 모드 외에 `--format default|text|json|final-json`(`json`=줄 단위 이벤트, `final-json`=최종 객체), `--attach`, `--file`, `--agent`, `--model`, `--variant`, `--thinking`, `--yes`를 지원하고, `--continue`/`--session`으로 세션을 이어가거나 `--fork`로 복제하며 `--title`·`--dir`로 제목과 실행 디렉터리를 지정합니다. 세션 도구·이력을 그대로 씁니다. 프로젝트의 `AGENTS.md`/`CLAUDE.md`와 `croakcode.json`/`opencode.json`의 `instructions`·`model`·`default_agent`·`agent` 정의를 읽으며, `.croakcode`/`.opencode`의 `agent(s)/**/*.md`로 커스텀 에이전트를 추가할 수 있습니다. 서버는 `GET /permission`·`POST /permission/:requestID/reply`로, ACP는 `session/request_permission`으로 셸 승인을 처리합니다.

TUI의 `/` 명령 메뉴는 항상 표시됩니다. `tui.json`의 `autocomplete` 기본값 `false`는 `@` 파일 인라인 후보와 응답 뒤 Tab 다음 행동 제안만 끄며, `"autocomplete": true`로 다시 켤 수 있습니다. `/` 메뉴의 ↑/↓·Tab 채우기·Enter 실행, `/help`, `Ctrl+G` 명령 팔레트, 직접 입력은 그대로 동작합니다.

자주 쓰는 문장은 `~/.local/share/croakcode-next/tui.json`의 `promptShortcuts`에 등록할 수 있습니다. `Alt+1`을 누르면 커서 위치에 `진행해`가 들어갑니다. 문장을 편집한 뒤 Enter로 보냅니다. 같은 키에 기존 편집 동작이 있으면 그 동작이 우선합니다.

```json
{
  "promptShortcuts": {
    "alt+1": "진행해",
    "alt+2": "변경 내용을 검증해"
  }
}
```

## 요구 사항

- Node.js 22+
- [Bun](https://bun.sh) 1.3+
- (선택) `rhwp` — HWP 도구(`hwp_read`, `hwp_cli`, `hwp_memo`)를 쓰는 경우입니다. 실행 파일은 `CROAK_RHWP`로 지정하고, 없으면 `~/.local/bin/rhwp`를 씁니다. 바이너리가 있으면 `tests/hwp-read.rhwp.test.mjs`가 실제 실행을 검증하고, 없으면 이 테스트를 건너뜁니다. 메모 수정은 rhwp MCP 도구에만 있어서 `hwp_memo`가 `rhwp mcp-serve`를 호출 한 번 동안만 띄웁니다

## 클론 및 설치

```bash
git clone https://github.com/jaloveeye/croakcode.git
cd croakcode

# 루트 워크스페이스 설치 (필수): contracts, control 패키지를 연결합니다
bun install

# upstream 의존성 설치 (필수)
cd upstream
bun install
```

> **주의:** 루트에서 `bun install`을 하지 않으면 루트 테스트가
> `Cannot find package '@croakcode/control'` 오류로 실패합니다.
> `upstream`에서 `bun install`을 하지 않으면 `bun test`가
> `preload not found "@opentui/solid/preload"` 오류로 실패합니다.
> 일부 네이티브 모듈(`tree-sitter-powershell` 등)의 postinstall 빌드가 실패해도
> 테스트는 실행됩니다.

### 다른 프로젝트에서 쓰기

설치 스크립트를 한 번 실행합니다. 게이트 주소는 운영 정보라서 저장소에 두지 않고 인자로 넘깁니다.

```bash
scripts/install-croakcode.sh --gate https://<게이트 주소>:8443
```

스크립트는 네 가지를 설치합니다.

| 설치되는 것 | 역할 |
|---|---|
| `~/.local/share/croakcode/app` | `origin/master`에 고정한 git worktree입니다. croakcode는 이 복사본을 실행합니다 |
| `~/.croakcode` | 위 복사본의 `upstream/.croakcode`를 가리키는 링크입니다. 모든 프로젝트에서 `litellm-head` 공급자, croak 플러그인, 명령, 에이전트를 읽습니다 |
| `~/.config/croak/croakcode.env` | 게이트 주소와 CA 인증서 경로입니다. 권한은 600입니다 |
| `~/.local/bin/croakcode` | 현재 폴더를 프로젝트로 열어 TUI를 시작합니다 |

`/agents`에서 역할을 선택할 수 있습니다. `orchestrator`는 주 에이전트로 사용하며, 나머지 추가 역할에는 권한이 허용되면 `task`로 위임할 수 있습니다. 역할별 책임과 제한은 [`docs/AGENT_ROLES.md`](docs/AGENT_ROLES.md)에 정리되어 있습니다.

릴리스 설치본은 이 역할을 포함한 새 버전이 게이트에 배포된 뒤 `croakcode upgrade`를 실행하면 역할 설정도 함께 갱신됩니다. croakcode를 다시 실행해 `/agents`에서 확인하세요.

설치한 뒤에는 프로젝트 폴더에서 `croakcode`를 실행하고 `/login`으로 로그인합니다. 이전 세션은 이렇게 이어서 씁니다. `croakcode resume --last`는 이 폴더의 가장 최근 세션을 엽니다. `croakcode resume --list`는 이 폴더의 세션 목록을 보여 줍니다. `croakcode resume`만 쓰면 고르는 창이 뜨고, `croakcode -s <세션 ID>`는 그 세션을 엽니다. 폴더를 앞에 주면(`croakcode resume ~/문서 --list`) 그 폴더를 기준으로 합니다. CA 인증서는 기본으로 `~/.config/croak/ca/ca.crt`를 쓰고, 다른 경로는 `--ca`로 지정합니다.

실행 허가는 따로 설정하지 않습니다. 로그인하면 게이트가 그 계정 등급이 허가를 요구하는지와 허가를 확인할 공개키를 알려 줍니다. croakcode는 그에 따라 도구를 실행하기 전에 게이트의 허가를 받습니다. 설치 스크립트의 `--permit-key <공개키>`와 `--no-permits`는 시험이나 수동 설정용입니다. 이 값은 로그인 값보다 먼저 적용됩니다.

- 작업 폴더에서 브랜치를 바꿔도 실행 중인 croakcode는 바뀌지 않습니다.
- 갱신하려면 PR이 `master`에 병합된 뒤 스크립트를 다시 실행합니다. 원격 `master`를 받아 복사본을 맞추고 의존성을 설치합니다. 저장한 게이트 주소는 그대로 씁니다.
- 개발 중에는 `--dev`로 설치하면 작업 폴더를 그대로 실행합니다.
- `--uninstall`은 링크, 실행 파일, 복사본을 지웁니다. 게이트 설정 파일은 남깁니다.

### 환경 변수

| 변수 | 필수 | 설명 |
|---|---|---|
| `CROAKCODE_EXECUTION_PERMIT` | 실행 허가를 쓸 때 | `required`이면 gate 모드의 도구 호출마다 Gate가 서명한 허가 토큰을 요구합니다. 기본은 꺼짐입니다. 형식은 `docs/superpowers/architecture/2026-11-09-execution-permit-protocol.md`에 있습니다 |
| `CROAKCODE_GATE_PERMIT_PUBLIC_KEY` | 실행 허가를 쓸 때 | Gate의 Ed25519 공개키입니다. 허가를 켰는데 없으면 모든 도구를 거부합니다 |
| `CROAKCODE_GATE_PERMIT_URL` | 실행 허가를 쓸 때 | 허가를 발급하는 Gate 주소입니다. 기본값이 없습니다. 허가를 켰는데 없으면 모든 도구를 거부합니다 |
| `CROAK_AUTH_URL` | 로그인을 쓸 때 | croak-gate 로그인 서버 주소입니다. 기본값이 없으므로 설정하지 않으면 `/login`이 오류를 표시하고, 모델 요청에 토큰을 싣지 않습니다 |
| `CROAKCODE_WEB_UI_URL` | 원격 웹 UI를 쓸 때 | 내장 UI가 없을 때 프록시할 웹 UI 호스트입니다. 기본값이 없습니다. 설정하지 않으면 UI 경로가 404를 돌려줍니다. 프록시 요청에는 로컬 서버의 `authorization`과 `cookie`를 싣지 않습니다 |
| `CROAKCODE_CHAT_TIMEOUT_MS` | 선택 | 모델 요청 전체 상한(ms)입니다. 기본 `0`(상한 없음)이고, `0`이면 전체 시간으로 끊지 않고 스트림 idle로만 판단합니다 |
| `CROAKCODE_MAX_STREAM_BYTES` | 선택 | 모델 응답 스트림의 원시 바이트 상한입니다. 기본 `8388608`(8MiB), `0`이면 끕니다. 긴 응답이나 반복 루프에서 메모리 폭주를 막는 안전장치입니다 |
| `CROAKCODE_PERMIT_RECOVERY_NOTICE` | 선택 | 게이트가 허가 없는 도구 결과를 거부해 조용히 제거·재요청할 때 대화창 알림을 표시합니다. 기본 `0`(숨김), `1`/`true`면 표시합니다 |
| `CROAKCODE_STREAM_IDLE_TIMEOUT_MS` | 선택 | 정상 턴에서 스트림에 새 데이터가 없을 때 기다리는 시간(ms)입니다. 기본 `120000`(120초), `0`이면 끕니다 |
| `CROAKCODE_MAX_TOOL_ROUNDS` | 선택 | 한 턴의 도구 라운드 상한입니다. 기본은 상한 없음이고 `0`도 상한 없음입니다. 1~200이면 그 라운드 뒤 도구 없이 정리 답변을 요청하고 `tool_round_limit`으로 끝납니다. 역할 `maxToolRounds`(0=상한 없음, 1~200)보다 작거나 같을 때 적용됩니다 |
| `CROAKCODE_COMPACTION_TIMEOUT_MS` | 선택 | compaction 요청 전체 상한(ms)입니다. 기본 `1800000`(30분) |
| `CROAKCODE_COMPACTION_IDLE_TIMEOUT_MS` | 선택 | compaction 요청의 스트림 idle 상한(ms)입니다. 기본 `0`(compaction 예외로 끔) |
| `LITELLM_BASE_URL` | `litellm-head` 공급자를 쓸 때 | `croakcode.jsonc`의 공급자 주소입니다 |

`croakcode.json`/`opencode.json`의 `permission.doom_loop`는 같은 도구 호출이 3번 반복될 때의 동작을 정합니다. `ask`(기본)는 TUI/REPL에서 계속 여부를 묻고, `allow`는 계속, `deny`는 중단합니다. 비대화형 `run`·서버·ACP는 묻지 않고 중단합니다.

## 테스트

### 루트 통합/E2E 테스트

```bash
# 저장소 루트에서
node --test 'tests/*.test.mjs'
```

현재 기준: **181 pass / 0 fail**. 여기에는 Gate→Direct 컨텍스트 E2E, SEC 출처/provenance 검사, 권한/우회 차단, next 릴리스 패키징/설치 검사가 포함됩니다.

### opencode 패키지 테스트 (Bun)

```bash
cd upstream/packages/opencode

# 예: 보안/permission 관련 스위트
bun test test/permission test/tool/task.test.ts test/agent \
         test/session/processor-effect.test.ts

# 예: 프롬프트/컴팩션
bun test test/session/prompt.test.ts test/session/compaction.test.ts
```

### 타입 체크

```bash
cd upstream/packages/opencode
bun run typecheck
```

> `tsgo`가 없는 환경에서는 먼저 `upstream`에서 `bun install`을 수행하세요.
> 이어서 저장소 루트에서 `bash scripts/link-plugin-deps.sh`를 한 번 실행합니다.
> 이 스크립트는 `upstream/.croakcode/plugins/node_modules`를 opencode 패키지의 `node_modules`로 링크합니다.
> 링크가 없으면 `.croakcode/plugins`의 TUI 플러그인이 `@opentui/solid`를 찾지 못합니다.
> 그러면 타입 검사와 플러그인 테스트가 실패합니다.
> 런타임이 `.croakcode/node_modules`에 패키지를 설치하므로 링크는 `plugins` 아래에 둡니다.

## 알려진 실패 (회귀 아님)

2026-11-09에 전체 테스트 실패를 원인별로 나눴습니다. 리브랜딩 뒤 갱신되지 않은 테스트 15건은 기대값을 고쳤습니다. help-text 스냅샷은 영어 로캘로 고정했습니다. TUI 플러그인 테스트는 `scripts/link-plugin-deps.sh`로 의존성을 찾습니다.

웹 UI 프록시의 기본 주소를 지웠습니다. 원격 UI는 `CROAKCODE_WEB_UI_URL`을 설정할 때만 씁니다. CORS 허용 목록에서 `*.opencode.ai`를 뺐습니다. 원격 origin이 필요하면 `--cors`로 지정합니다. 이 조치로 `BASELINE_FAIL`은 비었습니다.

루트 `phase1-*.e2e` 테스트는 `scripts/phase1-headless-check.sh`가 만든 DB를 읽습니다. 게이트 스크립트는 이 스크립트를 먼저 실행합니다. DB는 내장 `node:sqlite`로 읽으므로 `sqlite3` CLI는 필요 없습니다.

`FLAKE_FAIL`은 비어 있습니다. shell 출력 경쟁으로 실패하던 2건은 P2-2에서 고쳤습니다. `running task tool preserves metadata ...`는 실패 기록 없이 등록돼 있었습니다. 2026-11-09에 64회 실행해 실패가 없어 목록에서 뺐습니다. 게이트에서 실패하면 로그가 `LOG_DIR`에 남습니다.

C 컴파일러가 없으면 `upstream`의 `bun install`이 `tree-sitter-powershell` 빌드에서 멈춥니다. 이때 `node_modules/.bin`이 생기지 않아 `bun run typecheck`가 `tsgo: command not found`로 실패합니다. 컴파일러를 설치할 수 없으면 `bun install --frozen-lockfile --ignore-scripts`로 링크를 완성합니다.

전체 목록과 게이트 판정은 [`scripts/phase2-gate-replay.sh`](scripts/phase2-gate-replay.sh)에 있습니다.

## `.croakcode` 상대 경로 주의

`src/session/llm/mode.ts`·`prompt.ts`가 `.croakcode/plugins/lib/connection.js`를 **상대 경로**로 import합니다.

- Bun 런타임은 `upstream/.croakcode`(레벨 5)로 해석
- `tsgo`는 `upstream/packages/.croakcode`(레벨 3)로 해석

`src/delegation/permit-client.ts`도 같은 방식으로 `.croakcode/plugins/lib/croak-auth-session.js`를 import합니다. 타입은 `src/connection.d.ts`와 `src/croak-auth-session.d.ts`의 모듈 선언으로 맞춥니다.

번들링 결과는 2026-11-09에 확인했습니다. 빌드(`script/build.ts`의 `Bun.build`)는 두 라이브러리를 실행 파일 안에 그대로 묶습니다. 그래서 실행할 때 상대 경로가 남아 있지 않아도 됩니다. 다만 실행 파일 안의 사본과 `.croakcode/plugins/lib`의 원본은 따로 존재합니다. 빌드한 뒤 원본을 고치면 다시 빌드해야 런타임에 반영됩니다.

## 보안 상태 요약

| 항목 | 상태 |
|---|---|
| SEC-01 — 과거 `always` 승인이 현재 ruleset `deny`를 덮는 문제 | **수정 완료** (`790de4f`) |
| SEC-02 — 부모 agent 도출 시 세션 기록 agent만 사용해 실행 agent 제한 누락 | **수정 완료** (`481d91d`) |
| SEC-03 — 런타임이 gate 출처를 부여하지 않아 direct 필터가 실텍스트 통과 | **수정 완료** (`2836e2c`, 후속 `b4ed592`) |
| SEC-03 후속 — 압축 요청 필터 누락, 하위 에이전트 결과 출처 재분류, 구조 part로 direct 기록 손실 | **수정** (브랜치 `sec03-compaction-background`) |
| 운영 경로(Gate→Direct 무-fixture 재전송) E2E | 일반 응답, 압축, 하위 에이전트 결과 **검증** (`test/session/sec03-gate-direct-e2e.test.ts`, 8건). Phase 3 보안 수용 완료(2026-11-10) |
| CX-05 — 모델이 쓴 위임 프롬프트의 `@파일` 참조가 권한 확인 없이 읽힘 | **수정 완료** (PR #18) |
| 웹 UI 프록시가 로컬 서버 비밀번호를 외부 도메인으로 전달 | **수정 완료** (PR #12) |
| Phase 4 위임 런타임 — 실행 직전 재인가, 효과 권한 교집합, 철회, 감사, 컨텍스트 격리 | **구현 완료**. DG, RV, AU, CX, SC-05 항목 PASS (`docs/superpowers/architecture/2026-11-08-security-invariants-and-test-traceability.md`) |
| Phase 4 실행 허가 토큰 — 클라이언트 쪽 검증 | **구현 완료**. 기본은 꺼짐. 실제 croak-gate 연동(PT-07)은 로컬 검증 PASS. 운영 배포 전 |

## 문서

- [CroakCode Next 독립 하네스 목표](next/GOAL.md)와 [설계·작업 기록](next/HARNESS.md)
- 설계: [`docs/superpowers/specs/2026-11-07-croakcode-agent-core-design.md`](docs/superpowers/specs/2026-11-07-croakcode-agent-core-design.md)
- Phase별 동등성 매트릭스: `docs/superpowers/phase0/`
- ADR: `docs/superpowers/adr/`
- 아키텍처: `docs/superpowers/architecture/`

## 브랜치 / PR 흐름

- 기본 브랜치: `master`
- 기능/수정은 별도 브랜치 → PR → merge
- merge 후 feature 브랜치는 삭제

## 라이선스

upstream `opencode`는 MIT 라이선스를 따릅니다. 본 저장소의 흡수·리브랜딩도 해당 라이선스 조건을 따릅니다.
