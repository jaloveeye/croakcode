# `next/` 독립 croakcode 목표·동등성 현황

> 상세 증거 매트릭스: [`EQUIVALENCE.md`](./EQUIVALENCE.md)
>
> 이 문서는 `next/` 독립 croakcode의 **목표·현재 상태·남은 작업·우선순위의 단일 출처**다.
> `next/`의 기능·동작·검증 결과를 바꾸는 작업을 하면 같은 작업에서 이 문서를 갱신한다.

## 0. 목표

`next/`가 기존 croakcode(`upstream/`, opencode fork 본체)와 **동일한 사용성**을 제공하고,
최종적으로 기존 `croakcode` 배포 바이너리를 대체하는 것이 목표다.

동등성은 “명령이 존재하는가”가 아니라 **기존 사용자가 같은 방식으로 같은 일을 끝낼 수 있는가**로 판정한다.
따라서 아래 세 축을 함께 본다.

| 축 | 의미 | 현재 판단 |
|---|---|---:|
| 기능 표면 | 명령·도구·슬래시·UI가 존재하는가 | 70~75% |
| 실행 깊이 | 권한·복구·세션·TUI·설정이 기존과 같은 깊이로 동작하는가 | 45~55% |
| 배포 대체 | 기존 `croakcode` 바이너리를 실제로 대체할 수 있는가 | 25~30% |

**현재 한 줄 결론:** 표면 기능은 상당히 갖췄고 `run`·서버/ACP 셸 승인·지시문·커스텀 에이전트까지 연결했지만,
장기 세션 자동 압축·모델 요약 자동 제목·프로젝트/워크스페이스 레지스트리·TUI 프로젝트 전환·워크스페이스/전역 승인 규칙까지 들어갔지만 성숙한 TUI와 다중 공급자는 게이트 단일 공급자로 범위를 고정해 아직 **“부분 대체 시제품”** 단계다.

## 1. 갱신 규칙 (필수)

1. `next/`의 기능을 추가·변경·삭제하거나 검증 결과가 바뀌면, 해당 기능 행의 상태와 근거를 갱신한다.
2. 상태를 올릴 때는 **코드 경로 + 테스트/실행 결과**를 함께 남긴다. 근거 없는 “동등” 표시는 금지한다.
3. 테스트를 실행하지 않았다면 “문서 기록 기준” 또는 “미검증”이라고 명시한다.
4. 기존과 다르지만 정책상 유지하는 항목은 “의도적”으로 표시하고 이유를 적는다.
5. 작업이 끝나면 “현재 스냅샷”과 “변경 이력”을 갱신한다.
6. 상세 증거는 [`EQUIVALENCE.md`](./EQUIVALENCE.md)에 두고, 이 문서에는 판정과 우선순위만 요약한다.
7. 닫힌 격차는 로드맵에서 제거하거나 `[x]`로 바꾸고 변경 이력에 남긴다. 새 격차는 해당 표에 행을 추가한다.

### 상태 범례

| 상태 | 의미 | 증거 요건 |
|---|---|---|
| 동등 | 기존과 같은 사용 경로로 같은 결과를 낸다 | 코드 경로 + 테스트/수동 확인 |
| 동등 이상 | 기존보다 안전하거나 범위가 넓다 | 코드 경로 + 정책 근거 |
| 부분~동등 | 대부분 동작하나 일부 기능·옵션 차이가 있다 | 코드 경로 + 차이 목록 |
| 부분 | 기능은 있으나 범위·깊이·옵션이 축소됐다 | 코드 경로 + 제한 사항 |
| 없음 | 사용 경로가 없다 | 관련 코드 부재 또는 미연결 |
| 신규 | 기존 croakcode에 없던 기능이다 | 코드 경로 + 테스트 |
| 의도적 | 기존과 다르지만 정책상 유지한다 | 정책 근거 |

## 2. 현재 스냅샷

| 항목 | 값 |
|---|---|
| 기준일 | 2026-12-09 |
| 기준 커밋 | `fbabe6a` (v0.7.5) |
| 비교 대상 | `next/` (배포 소스, `package:release` → `dist/release/<version>`) vs `upstream/` (이전 `croakcode`) |
| `next` 테스트 기록 | 877 pass / 0 fail (`bun test ./next`, 48개 파일, 2026-12-09). `bun run build:next` 통과. Linux PTY E2E 42개 검사 통과(무인자 홈·탭 제목·홈 스크롤·`/status`·종료 resume 안내·로컬/원격 TUI). 모델 내부 스트림·모델별 추론 수준 저장·밀리초 진행 갱신·멀티라인 입력·resume 이전 대화 복원·질문 대화상자·403 permit 복구·전체 명령 메뉴·다음 행동 Tab 제안 테스트 포함 |
| 루트 테스트 기록 | 181 pass / 0 fail (`scripts/phase1-headless-check.sh` 선행, `bun run test`, 2026-12-09) |
| 배포 상태 | `next/`가 기존 `croakcode` 릴리스(`package:release` → `bin/croakcode`+`config/`+`manifest.json` product `croakcode`)와 `v*` 태그 릴리스 CI의 소스다. `scripts/install.sh`·`install.ps1` 설치, `croakcode upgrade`, `uninstall`(기존 설치 경로 포함), 설치본 `~/.croakcode` 전역 설정 로드를 로컬에서 검증했다. `v0.7.0`(CI run 47749994418)·`v0.7.1`(CI run 48196237844)·`v0.7.2`(CI run 48200514499)·`v0.7.3`(CI run 48203283846)을 GitHub Release로 게시했다. v0.7.3 게시본 linux-x64 체크섬·`--version`=`0.7.3`·`resume --session` 이전 대화 표시를 확인한 뒤 로컬 설치본을 교체했다(백업 `croakcode.bak-20261209-101732`). `v0.7.4`(CI run 48209495633)는 403 permit 자동 복구·질문 대화상자·전체 명령 메뉴를 포함하며, 게시본 linux-x64 체크섬·`--version`=`0.7.4`·TUI 전체 명령 메뉴·resume 이전 대화를 확인한 뒤 로컬 설치본을 교체했다(백업 `croakcode.bak-20261209-110225`). `v0.7.5`(CI run 48212180835)는 응답 뒤 다음 행동 Tab 제안을 포함하며, 게시본 linux-x64 체크섬·`--version`=`0.7.5`를 확인한 뒤 로컬 설치본을 교체했다(백업 `croakcode.bak-20261209-112213`). 게이트 `/download`에도 v0.7.5를 게시해 manifest `latest 0.7.5`·`minimum 0.7.0`, 설치 페이지·`install.sh` 게이트 주소 채움, 임시 HOME `install.sh` 설치(`0.7.5`)와 0.6.16→0.7.5 `upgrade`를 확인했다. 별도 `croakcode-next` 채널도 유지한다 |
| 소스 결합 | 없음. 내장 명령 템플릿은 `next/templates/`에 포함 |

## 3. 실행 모델 / 에이전트

| 기능 | 기존 croakcode | `next/` | 상태 | 부족한 점 |
|---|---|---|---|---|
| 기본 진입 | 인자 없이 TUI 실행 (`tui-thread`, `$0`) | TTY에서 인자 없이 `session` TUI, `[project]`/`tui-thread` 별칭은 프로젝트·이어가기·첫 프롬프트 옵션 지원, 비TTY에서는 사용법 출력 | 동등 | TUI 자체 품질은 §8 참조 |
| 비대화형 `run` | 메시지·도구·세션·포맷·첨부·모델·에이전트·권한 옵션을 갖춘 완전한 에이전트 실행 | 프롬프트를 세션 에이전트로 실행하고 `--format text\|json`, `--attach`, `--agent`, `--model`, `--yes` 지원. 기존 `run <file> [prompt]`는 파일 요약 모드로 유지 | 부분~동등 | 권한 규칙 세밀도·MCP/플러그인 옵션 차이 |
| 대화형 세션 | 풀 TUI + 서버/세션 코어 | 자체 TUI + 자체 세션 루프 | 부분 | TUI·세션 코어가 별도 구현이라 세부 동작 차이 |
| 에이전트 역할 | `opencode.json`/`.croakcode/agent/*.md` 커스텀 정의 | 내장 12개 + `.croakcode`/`.opencode`의 `agent(s)/*.md` frontmatter와 `croakcode.json`/`opencode.json` `agent` 정의 | 부분~동등 | 도구 표현·권한 세밀도 차이 |
| 위임(`task`) | 감사·영속 태스크·백그라운드·취소 포함 Phase 4 | `tasks`·`task_audit` 영속, `task_id` 재개, 백그라운드 실행, `/tasks` 상태·결과·감사·취소·principal 폐기, 결과 전달 가드(CX-03), 깊이 3, 최대 4 병렬, 원격 목록·상세·취소 API, principal 발급·폐기·capability/만료, permit nonce·정책 리비전 감사, run-id 기반 결과 전달 가드, run/grant 레지스트리 영속·감사 연결, 세션 루트 run(1세션 1활성), 실행 직전 정책∩principal∩부모 run∩모든 grant 경로∩scope 교집합 검사, 규칙 기반 capability·scope/constraint 상승 차단, 위임 권한 전용 승인 대화상자 | 부분~동등 | 업스트림 delegation 레지스트리·조직 정책 레이어와 구조 차이 |
| `plan` / `question` | 계획 전환·질문 흐름 | 유사하게 구현. TUI `question`은 선택지·직접 입력 줄이 있는 대화상자로 받고 답을 대화 기록에 남긴다 | 부분~동등 | 세부 정책 차이 |
| 프로젝트 지시문 | `AGENTS.md`, `CLAUDE.md`, `config.instructions` 로드 | cwd→루트 `AGENTS.md`/`CLAUDE.md` + 전역 + `instructions` 추가 파일을 시스템 프롬프트에 연결 | 부분~동등 | 조건부/중첩 규칙 우선순위 없음 |
| 통합 설정 | `opencode.json`의 model, agent, permission, instructions, command, provider 등 | `croakcode.json`/`opencode.json`에서 model, `default_agent`, instructions, `agent` 정의, `permission`, `command`, provider, `contextLimit`(`252K`/`1M`), `compaction` 병합. permission은 `shell`/`edit`/`apply_patch`/MCP·플러그인 도구에 적용되고 command는 파일 명령보다 우선 | 부분~동등 | 공급자 모델 라우팅·다중 provider 설정은 아직 분리 |
| 공급자/모델 | 다중 공급자 인증·모델·변형(variant) | **게이트 단일 공급자로 범위를 고정**하고, 모델은 게이트 목록·플러그인 config/`provider` 훅, 변형은 `/model <별칭> <수준>`, `/variant [수준]`(TUI 추론 수준 대화상자), `reasoning_effort`, `/provider`의 `variants`로 지원. 플러그인 `auth` 훅은 CLI/서버 로그인과 `auth.loader` 옵션에 연결 | 의도적 | Anthropic/OpenAI 등 임의 공급자 모델 호출 없음(정책상 gate 범위) |

## 4. 도구(tool)

`next/` 세션에는 기본 17개 모델 도구 + `ListAgents`/`SendMessage`가 있고(MCP·플러그인 도구는 동적 추가),
`run`은 같은 세션 도구를 쓰며 기존 `run <file>` 호환 모드만 `read`를 사용한다.

| 도구 | 기존 croakcode | `next/` | 상태 | 부족한 점 |
|---|---|---|---|---|
| `read` | 범용 | cwd 내 상대 경로, offset/limit | 동등 | 없음(범위 제한은 안전 정책) |
| `write` / `edit` | 범용, 크기 제한 완화 | session 전용, 64 KiB/16 KiB, permit | 부분 | `run` 불가, 대용량 파일 불가 |
| `apply_patch` | upstream 형식 | 동일 형식·다중 파일·permit | 부분 | cwd 밖·대용량 제한 |
| `glob` / `grep` | ripgrep 기반 범용 | cwd 한정, grep은 대소문자 무시 부분 문자열 | 부분 | 정규식·복잡한 include/탐색 범위 제한 |
| `shell` | 임의 argv + 사용자 승인 | 임의 argv. 안전 허용목록 7개는 자동, 그 외는 TUI/REPL·서버 API·ACP 클라이언트·`run --yes` 승인 후 실행. 승인 전에는 permit 미생성. 프로젝트/워크스페이스/전역 단위 승인 규칙을 저장하고 `/permissions`로 조회·삭제·deny 추가 | 부분~동등 | 세부 규칙 차이 |
| `task` | 영속·감사·백그라운드 위임 | 영속 태스크·`task_id` 재개·백그라운드·`/tasks` 취소/principal 폐기·도구 결정 감사·결과 전달 가드(CX-03)·원격 목록/상세/취소 API, principal 발급·폐기·capability/만료, permit nonce·정책 리비전 감사, run-id 기반 결과 전달 가드, run/grant 레지스트리 영속·감사 연결, 세션 루트 run(1세션 1활성)과 실행 직전 정책∩principal∩부모 run∩모든 grant 경로∩scope 교집합 검사, 규칙 기반 capability(pattern/action)와 grant scope/constraint 상승 차단, 위임 권한 전용 승인 대화상자 | 부분~동등 | 업스트림 delegation 레지스트리·조직 정책 레이어와 세부 구조 차이 |
| `todowrite` | todo 도구 | 세션별 JSON, `/todos` | 부분 | 영속·표시는 충분, 모델/서버 연동 차이 |
| `skill` | 스킬 도구 + 슬래시 명령 | 스킬 도구 + `/skills` + `/<스킬명>` 실행 | 동등 | — |
| `lsp` | 다중 서버 | 확장자·설정·루트 자동 감지, 세션 재사용 | 부분~동등 | 일부 서버/기능 차이 |
| `webfetch` | 범용 | http(s), 5MiB, 사설망 차단 | 부분 | 인증서/프록시는 Bun 기본값 |
| `websearch` | Exa/Parallel | Exa/Parallel MCP. 게이트 실행 허가가 켜지면 모델 인자 전체 canonical hash로 permit을 받은 뒤 실행하고, 허가 실패 시 `UNRUN_RESULT`로 세션을 유지한다 | 부분 | 제공자·옵션 차이 |
| MCP 도구/리소스/프롬프트 | 일반화 | local/remote, OAuth, SSE 폴백, roots·roots 변경 알림, sampling, `/mcp`, `mcp` CLI | 동등 | — |
| `repo_overview` | 로컬 요약 | cwd 로컬만 | 부분 | 원격은 `repo_clone` 후 탐색 |
| `repo_clone` | 관리 캐시 | 잠금·heartbeat·breaker·reset 정렬 | 부분~동등 | SSH/프록시 DNS 고정 잔여 위험 |
| `ListAgents` / `SendMessage` | 없음 | 세션 간 메시징 | 신규 | 기존에 없던 기능 |
| `external-directory` | cwd 밖 접근(승인) | 없음 | 없음 | 모노레포 형제 디렉터리·홈 파일 접근 불가 |
| `truncate` / `truncation-dir` | 큰 출력을 파일로 보관 | 인라인 바이트 절단 | 없음 | 큰 도구 출력을 나중에 다시 읽을 수 없음 |
| `read-state` | 읽은 파일 상태 추적 | 명시적 상태 추적 없음 | 부분 | stale edit 방지 정밀도 차이 |

가장 큰 실사용 차이는 **권한 규칙의 세밀도와 TUI 성숙도**다. `shell`은 이제 TUI/REPL뿐 아니라
서버 API·ACP 클라이언트·`run --yes`에서도 승인/거부를 받아 실행한다.

## 5. CLI 명령

기존 24개, `next` 23개 명령(`plugin`/`plug`, `auth` 별칭 포함 시 24개) 기준이다.

| 기존 명령 | `next/` | 상태 | 부족한 점 |
|---|---|---|---|
| 기본 TUI | 무인자 실행(TTY) → `session` TUI | 동등 | 비TTY는 사용법 출력 |
| `run` | `run [--format text\|json] [--agent] [--model] [--attach] [--yes] <프롬프트>` + 기존 `run <file>` 호환 | 부분~동등 | 권한 규칙·MCP/플러그인 옵션 차이 |
| `resume` | `resume` | 부분 | `--prompt`, `--model`, `--dangerously-skip-permissions` 등 없음 |
| `session` | `session list/timeline/delete` | 부분~동등 | 세션 목록(제목 포함)·삭제·타임라인은 있음 |
| `models` | `models` | 부분~동등 | 게이트·플러그인 config/provider 모델, 공급자 라우팅은 gate 고정 |
| `providers` | `providers/auth list/login/logout` | 부분~동등 | gate 단일 공급자, 플러그인 auth/provider 훅 로그인·목록 지원 |
| `agent` | `agent list` (내장 + 프로젝트/전역 `.md` + 설정 정의), `agent create` (markdown 생성, 이름·모드·권한 지정) | 동등에 가까움 | 모델이 설정을 생성하는 대화형 흐름 대신 결정적 스캐폴드 |
| `mcp` | `mcp list/add/auth/logout/debug` | 부분~동등 | `--project` 신뢰 옵트인 필요, OAuth는 원격 서버만 |
| `plugin` | `plugin <module> [--global] [--force]` (별칭 `plug`) + 설정 로더 | 부분~동등 | npm 설치는 bun/npm CLI 필요, TUI 플러그인은 슬래시 명령·텍스트 슬롯만 지원 |
| `db` | `db path/migrate/query` | 부분~동등 | 읽기 전용 쿼리 |
| `export` / `import` | `export` / `import` | 부분~동등 | v1/v2/공유 URL 지원, 세부 옵션 차이 |
| `stats` | `stats [--days] [--project] [--json]` | 부분~동등 | 프로젝트별 집계·필터 지원, 기간별 비율·중앙값 없음 |
| `debug` | `debug paths/info/config/startup/skill/agent` | 부분 | 일부 진단만 |
| `completion` | `completion` | 부분 | 정적 목록 |
| `pr` | `pr` | 부분 | 체크아웃·세션 시작은 가능 |
| `github` | `github install/run` | 부분~동등 | App 토큰 교환·코멘트/PR 게시 지원, 토큰 캐시·레이트리밋 세부 처리 없음 |
| `serve` | `serve` | 부분 | 서버 API 항목 참고 |
| `web` | `web` | 부분 | 자체 포함 기본 UI |
| `acp` | `acp` | 부분~동등 | `session/request_permission`으로 셸 승인 응답, 승인 대화상자 없음 |
| `attach` | `attach` | 부분~동등 | `/compact`·이미지·SSE 실시간 반영·TUI 승인 대화상자·`/undo`/`/redo`/`/approve` 지원. 메시지 단위 revert·원격 세션 대화상자 세부는 없음 |
| `tui-thread` | 있음 | `tui-thread [project] [--model] [--agent] [--prompt] [--continue\|--session] [--fork] [--dangerously-skip-permissions]` | 부분~동등 | 별도 Worker 스레드 없이 같은 TUI를 열지만 프로젝트 경로·이어가기·첫 프롬프트·자동 승인 옵션을 받는다 |
| `upgrade` | 있음 | `upgrade [--check] [--json]` | 부분~동등 | 게이트 매니페스트 확인·캐시(1시간)·SHA-256 검증·tar 안전성 검사·원자적 교체·실패 롤백. 릴리스 설치본에서만 설치하고 Windows zip은 미지원 |
| `uninstall` | 있음 | `uninstall [--keep-config] [--keep-data] [--binary <경로>] [--dry-run] [--force]` | 부분~동등 | 데이터·설정·캐시·상태와 설치본 실행 파일을 제거한다. `--dry-run`/`--force`/유지 옵션 지원 |
| `generate` | 있음 | `generate` | 부분~동등 | OpenAPI 3.1 문서와 `x-codeSamples`를 출력한다. 업스트림의 prettier 포맷팅과 SDK 생성 파이프라인은 없다 |
| `console` | 있음 | `console login/logout/switch/orgs/open` | 부분~동등 | device-code 로그인·계정 저장(0600)·조직 조회/전환·브라우저 열기/로그아웃. 업스트림 DB 대신 `console.json`을 쓰고 다중 계정 동시 갱신 캐시는 없다 |
| — | `sessions`, `auth` (별칭) | 신규 | 세션 목록 전용 명령과 인증 별칭 |
| — | `send` | 없음 | 안내만 출력하는 비활성 명령 |

업스트림 CLI 표면은 모두 연결됐다. `tui-thread`/`generate`/`console`은 세부 동작 차이를 각 행에 적었다.

## 6. 슬래시 명령 / 사용자 명령

| 기능 | 기존 | `next/` | 상태 | 부족한 점 |
|---|---|---|---|---|
| `/init`, `/review` | 내장 | 내장 + `next/templates/` 템플릿 | 동등 | — |
| 사용자 `.md` 명령 | `.croakcode/command/**` | `.croakcode`·`.opencode` + 전역 + `opencode.json` `command` 설정(설정이 파일 명령보다 우선) | 부분~동등 | 설정 명령의 `agent`/`model`/`subtask` 실행 반영은 파일 명령과 동일 |
| 명령 frontmatter | `agent/model/subtask` | 반영 | 부분~동등 | `model`/`agent`/`subtask` 동작 |
| MCP 프롬프트 | `/<이름>` | `/<이름>` | 부분~동등 | 인자 매핑 정도 |
| 스킬 명령 | 스킬을 명령으로 등록 | `/skills` 조회·`skill` 도구·`/<스킬명>` 실행(같은 이름 명령 우선) | 동등 | — |
| 인증 | `/login`, `/logout`, `/whoami` | 동일 | 동등 | gate 한정. TUI는 `/login` 뒤 확인 코드를 받는 전용 입력 모드(`╭─ 로그인 코드`)로 전환하고, `/login <코드>` 직접 입력도 받는다 |
| 모델/에이전트 | `/model`, `/agents` | `/model`, `/agents`, `/variant`. TUI는 게이트 카탈로그의 구체적인 기본 variant를 표시하고 사용자가 고른 수준을 모델별로 보존한다. `/variant default`로 초기화할 수 있다 | 부분~동등 | 실제 기본 수준은 모델 메타데이터에 선언된 경우 표시. 공급자 라우팅은 gate 범위 |
| 세션 조작 | `/compact`, `/undo`, `/redo`, `/share`, `/timeline`, `/diff` 등 | 대부분 있음 + `/context` 런타임 맥락 한도/압축 비율, `/title [제목]` | 부분 | 세션 항목의 깊이 차이 |
| 위임 태스크 | 없음 | `/tasks [list\|show <id>\|cancel <id>\|revoke <id>]` — 영속 상태·결과·감사 조회, 실행 중 백그라운드 취소, principal·하위 grant 폐기. 원격 `GET /session/:id/tasks[/:taskId]`·`POST .../cancel`, attach `/tasks` | 신규 | 산출물(deliverable) 위임 정책 없음 |
| 세션 간 메시징 | 없음 | `/send`, `/peers`, `/held`, `/notify`, `/inbound`, `/croak [질문\|@세션 질문\|view\|retry\|on\|off\|cancel\|clear]` | 신규 | `/croak` 요청은 세션 이름별로 `~/.local/share/croakcode-next/croak/<해시>.json`에 남아 재시작·`/rename` 뒤에도 이어진다. `serve` 세션은 브로드캐스트 대상이 아니지만 `POST /session/:id/croak`로 저장 이력 기반 답변을 제공하고, attach 세션은 로컬 peer 받은편지함으로 질문을 받아 그 API로 답한다 |

슬래시 표면은 기존보다 오히려 넓다. 자동 압축은 설정 비율로 동작하고 첫 사용자 턴 뒤 모델이 제목을 요약하고 실패하면 첫 메시지로 대체한다. 승인 규칙은 전역/프로젝트/워크스페이스 범위로 나눠 `/permissions`로 관리하고 프로젝트·워크스페이스는 `/projects`·`/workspaces`와 서버 API로 등록·조회한다. TUI `/projects` 대화상자와 `/projects switch <id>`는 다른 worktree의 새 이력 저장소로 세션을 이어서 열고, 전환 시 이전 세션 저장소를 `closed`로 마감한다.

## 7. 세션 / 영속 / 복구

| 기능 | 기존 | `next/` | 상태 | 부족한 점 |
|---|---|---|---|---|
| SQLite/WAL, 마이그레이션 | 있음 | `sessions.db` WAL | 부분~동등 | legacy DB가 없을 때 새 legacy DB를 만들지 않음 |
| legacy DB 읽기/쓰기 | 기준 | 읽기·가져오기·자동 mirror·undo/redo/compact 반영 | 부분~동등 | 호환 DB 생성 제한 |
| resume/fork | `--last/--session/--list/--fork` | `--at` 메시지 단위 fork, run 이력 포함 | 부분~동등 | 옵션 일부 부족 |
| timeline/tree | 있음 | `session timeline --tree`, `/timeline` | 부분 | 세션 단위 계보 중심 |
| 자동 압축 | 컨텍스트 초과 시 자동 | `/compact` 수동 + 성공 턴의 맥락 사용량이 `compaction.at`(기본 80%)을 넘으면 자동 실행. `contextLimit`이 `252K`/`1M` 표기와 모델 메타데이터보다 우선하며 `/context [한도] [비율]`, `/context auto on|off`, `/context reset`으로 세션 중 조절 | 부분~동등 | 압축기 모델·prune/tail 설정 없음 |
| undo/redo | 메시지 + 파일 스냅샷 revert | 메시지 이력 + 도구가 바꾼 파일 스냅샷 revert | 부분 | 셸·외부 변경, 비텍스트/대용량 파일은 제외 |
| 세션 공유 | croakcode는 외부 업로드 거부 | 동일하게 거부 | 의도적 | 기존 정책과 동일 |
| export/import | v1/v2/공유 URL | 지원 | 부분~동등 | 세부 포맷 차이 |
| 세션 제목/요약 | 모델이 대화를 요약해 자동 생성 | 첫 사용자 턴 뒤 모델에 제목 요약을 요청해 `sessions.db`·TUI 사이드바·CLI 목록·v2/export·fork·legacy mirror에 반영하고, 요약 실패 시 첫 메시지로 대체한다. `/title [제목]` 수동 변경 | 동등에 가까움 | 제목 요약은 세션 모델을 재사용하며 별도 소형 모델 라우팅은 없음 |
| 프로젝트/워크스페이스 | 프로젝트·worktree·workspace | `project`/`workspace` 테이블에 git worktree·remote·추가 디렉터리를 등록하고 `/projects`·`/workspaces [list\|add <경로>\|remove <id>]`·`GET /project[/current]`·`POST /project/init`·`GET/POST /project/:id/workspace`·`GET/POST /project/:id/session`로 노출한다. 세션 시작 시 현재 디렉터리를 자동 등록하고, TUI `/projects` 선택 목록·`/projects switch <id>`로 다른 프로젝트의 작업 디렉터리에 새 세션을 연다(`next/project.ts`, `next/session.ts`, `next/tui.ts`, `next/cli.ts`, `next/server.ts`, 테스트) | 부분~동등 | 워크스페이스별 일반 설정·프로젝트 간 이력 연속성 없음 |
| 세션 간 메시징 | 없음 | `/send`·`/held`·`/notify`·`/inbound` 외에 `/croak`가 살아 있는 다른 로컬 세션에 질문을 브로드캐스트하고, 각 세션이 도구 없이 현재 맥락으로 자동 답변한다. 요청·응답은 `kind`/`requestID`로 연결하고 대상별 `attempts`·상태를 `~/.local/share/croakcode-next/croak/`에 원자적으로 저장하며, `/croak view`·`retry`·`cancel`·`off`·`clear`로 관리한다. 서버 `POST /session/:id/croak`는 활성 세션이면 busy를, 아니면 저장 이력으로 만든 도구 없는 답변을 돌려주고, attach는 로컬 peer 받은편지함으로 받은 질문을 이 API로 답한다. 요청자 쪽은 75초 응답 제한 뒤 `/croak retry`로 실패 대상만 다시 보낸다(`next/croak.ts`, `next/peers.ts`, `next/session.ts`, `next/server.ts`, `next/attach.ts`, `next/tui.ts`, 테스트) | 신규 | 자동 응답은 한 세션에서 한 번에 하나만 실행하며, 대상이 busy면 즉시 busy를 답한다. 브로드캐스트는 로컬 peer에 한정되고 원격 서버 세션은 스스로 질문을 보내지 못한다 |

세션은 기본기는 상당히 갖췄고, `/undo`는 이제 메시지 이력과 함께 도구가 바꾼 파일도 되돌린다.
맥락 한도는 `contextLimit`, 자동 압축 비율은 `compaction.at`으로 조절하며, 프로젝트/워크스페이스는 레지스트리·API·TUI 전환까지 연결됐고 남은 체감 차이는 셸 명령이 만든 변경까지 포함하는 복구와 TUI 성숙도다.

## 8. TUI

| 기능 | 기존 | `next/` | 상태 | 부족한 점 |
|---|---|---|---|---|
| 풀스크린 UI | 성숙한 TUI | 상단 중복 정보 줄을 제거했다. 작성 영역 아래에 경로·모델·추론 수준·에이전트·진행 시간·승인 모드를 배치하고 세션 이름·프로젝트·단계를 터미널 탭 제목으로 보낸다. `/status`에서 버전·세션·작업 범위·계정/연결·승인 정책·토큰/남은 맥락·설정 출처를 볼 수 있다. 홈의 휠·Page Up/Down은 대화 스크롤을 만들지 않는다 | 부분~동등 | 터미널의 OSC 제목 처리 지원 여부에 따라 탭 표시가 달라진다 |
| 시작 안내(런치패드) | 시작 화면/홈 | 새 로컬 세션에서 옛 croakcode 홈처럼 개구리 로고(`▄▀▀▄▄▀▀▄`)+워드마크 옆 라벨 카드(모델·에이전트·디렉터리·세션)·한 줄 소개(`터미널에서 대화로 코드를 고친다`)·`based on opencode`·최근 세션(좁은 화면 2개, 여유 레이아웃 3개)·지시문 힌트(`AGENTS.md`/`CLAUDE.md` 감지 시) 또는 `/help · @ · ! · ?` 힌트를 보여 주고, 본문 세로 가운데 정렬한다. 80칸 미만 큰 글꼴 터미널도 44×14 이상이면 개구리 4줄+워드마크를 텍스트 위에 보여 준다. 첫 글자를 입력해도 홈을 유지하고, 제출·사용자/모델/도구 대화·busy 전환 시 사라진다(세션 시작 로그와 플러그인 안내 같은 시스템성 안내만 있으면 유지하고 대화 로그는 채우지 않는다). 여유 레이아웃에서는 ↑/↓로 최근 세션을 골라(`❯`) Enter로 이어서 열고, Esc·입력으로 선택을 푼다. 현재 세션은 저장 id(`snapshotID`) 기준으로 목록에서 제외한다. 이어가는 세션과 `choices`가 없는 원격 attach에는 표시하지 않는다. `--no-launchpad` 또는 `tui.json` `launchpad: false`로 끈다(`next/tui.ts`, `next/tui-legacy.ts`, `next/cli.ts`, `next/session.ts`, `next/tui-config.ts`, 테스트) | 부분~동등 | 좁은 화면에서는 최근 세션을 고를 수 없고, 폭이 좁으면 라벨 값이 잘림 |
| 진행/중단 표시 | 사용량 패널이 프리필·추론·답변·도구·대기 상태와 밀리초, 답변 아래 소요 시간을 표시 | 대화 진행 줄과 입력창 아래 메타가 같은 타이머를 사용한다. 프리필·추론·답변·도구 호출과 실행·승인/질문 대기를 표시하고 답변 아래 단계별 시간과 합계를 그린다. Esc는 실행 요청을 취소한다. 원격 attach는 SSE로 단계와 시작 시각을 받는다 | 부분~동등 | 이전판의 정체 감지·재시도 카운트다운·도구별 실행 카드와 원격 답변별 시간 분해는 남아 있다 |
| 마크다운 렌더링 | 마크다운 + 구문 강조 | 여러 줄 응답 분리, 제목/굵게/인라인 코드/링크/인용/목록/구분선과 마크다운 표(셀 구분선 유지·헤더 강조) 렌더링, 코드 펜스 안 키워드·문자열·숫자·주석 단순 강조(`next/tui.ts`, 테스트) | 부분 | 중첩 목록·언어별 정밀 구문 강조 없음. 역할 줄은 `▌`(사용자)·`│`(나)·`·`(도구/시스템)·`!`(오류) 표식만 붙이고 `(사용자)`/`(나)` 같은 라벨은 화면에 쓰지 않는다. 접두사 없는 이어지는 줄은 직전 역할을 물려받는다 |
| 대화상자 | 모델/에이전트/공급자/세션/스킬/MCP/테마/상태/명령 팔레트 등 | `/agents`·`/model`·`/skills`·`/mcp`·`/theme`·`/providers`·`/sessions`·`/tasks` 목록 대화상자. `/providers`는 공급자별 게이트 로그인/자격 증명 상태를 보여 주고 게이트를 고르면 `/login`을 실행해 확인 코드 입력 모드로 전환한다. `/sessions`는 저장된 세션을 골라 읽기 전용 타임라인 뷰어로 열고, `/tasks`는 이 세션의 위임 태스크 상태·결과·감사를 열며, `/status`는 세션·모델·토큰·비용·MCP·LSP·수정 파일을 읽기 전용으로 보여 준다. `/croak view`는 최근 질문·대상별 답변 상태를 뷰어로 연다. `question` 도구는 질문·선택지·직접 입력 줄을 대화상자로 열어 답하고, 답은 대화 기록에 `(나) [질문]`/`(사용자)`로 남긴다. `/palette` 또는 Ctrl+G는 전체 명령 목록을 대화상자로 열어 입력줄에 채운다. 도구·셸·MCP·플러그인 승인은 전용 대화상자로 열어 한 번 허용/세션 전체 허용/프로젝트 전체 허용/모든 프로젝트에서 항상 허용/거부를 고르고, 위임 권한은 일시 판단이라 한 번 허용/거부만 고른다. 기본 선택은 거부이며 y/a/p/w/g/n 단축키와 요청 큐를 지원한다. `/projects`는 등록된 프로젝트 목록을 열어 선택하면 그 작업 디렉터리에서 새 세션을 시작한다. TUI/REPL `/fork [메시지 번호]`는 현재 이력을 그 지점까지 새 세션 id로 복제하고 TUI/REPL 호스트를 새 세션으로 다시 띄운다. `/revert`는 사용자 턴 목록 대화상자를 열어 고른 턴 이후를 되돌린다. 현재 항목 `*`, ↑/↓·j/k·PageUp/PageDown·휠 이동, Enter 선택, Esc 닫기(`next/tui.ts`, `next/session.ts`, `next/cli.ts`, 테스트) | 부분~동등 | 공급자 전환(로그인만) 없음 |
| 파일 멘션 `@` | 파일 컨텍스트 첨부 | 입력 중 `@질의`로 파일 경로 후보를 최대 6개 보여 주고 방향키·Tab/Enter로 삽입, Esc로 취소. 제출 시 `@경로` 토큰을 `<file path="...">` 블록으로 확장해 파일 내용을 프롬프트에 첨부(파일당 256KB·전체 1MB, 바이너리·NUL 제외, cwd 밖을 가리키는 심볼릭 링크 차단)(`next/tui.ts`, 테스트) | 부분~동등 | 디렉터리 확장·라인 범위는 없음 |
| 입력 자동완성 수락 | Tab으로 제안 수락(셸/명령) | `/`만 입력해도 전체 명령 목록을 화면 높이에 맞춰 스크롤해 보여 주고, Tab(`completion_accept`, 설정 가능)으로 후보를 수락한다. 슬래시는 실행하지 않고 입력만 채우며, 제안이 없으면 탭 문자를 입력에 넣지 않는다. `keybinds.completion_accept: "none"`으로 끌 수 있다(`next/tui.ts`, `next/tui-config.ts`, 테스트) | 부분~동등 | 파일 경로 토큰·셸 히스토리 자동완성은 없음 |
| 여러 줄 입력 | 여러 줄 textarea와 긴 입력 표시 | 소프트 래핑, 커서를 따라가는 입력 표시 영역, 여러 줄 붙여넣기, Alt+Enter 및 터미널이 구분해 보내는 Shift+Enter 줄바꿈을 지원한다 | 부분~동등 | 터미널이 Shift+Enter를 일반 Enter와 같은 코드로 보내면 Alt+Enter를 사용한다 |
| 에디터 컨텍스트 | 열린 파일/선택 영역 전달 | 없음 | 없음 | IDE 연동 대화 컨텍스트 없음 |
| `$EDITOR` 편집 | 지원 | 지원 — `$VISUAL`/`$EDITOR`로 현재 입력을 임시 `.md`에서 편집(Ctrl+X), TUI 화면·raw 입력을 잠시 해제 | 동등 | 편집기 argv는 공백 분리 |
| 셸 모드 `!` | 지원 | 지원 — `!명령 [인자...]`을 argv로 파싱해 기존 셸 승인·permit 경로로 실행. 파이프·리다이렉션 없음 | 부분~동등 | 셸 연산자·변수 확장 없음 |
| 승인 UI | 도구 실행 전 승인 | TUI 전용 승인 대화상자(도구·셸·MCP·플러그인, 한 번/세션 전체/프로젝트 전체/워크스페이스 전체/모든 프로젝트에서 항상 허용, 위임 권한은 한 번/거부, 기본 거부, 요청 큐, y/a/p/w/g/n), **Shift+Tab 자동 승인 토글**(대화상자 위에서도 동작, 켜면 대기 승인 즉시 once, 입력창 아래 자동 승인 표시, `/auto [on\|off]`), REPL 텍스트 승인, 게이트 permit(셸 임의 명령), 서버 `/permission`·웹 권한 배너·ACP `session/request_permission`(한 번/세션/프로젝트/워크스페이스/전역/거부 선택지)·`run --yes`. 프로젝트 전체 허용은 cwd별, 워크스페이스 허용은 워크스페이스 디렉터리별, 전역 허용은 `*` 범위로 `sessions.db`의 `approval_rules`에 저장되고 `/permissions [list\|remove <id>\|clear [project\|workspace\|global]]`로 관리하며 새 세션에도 적용된다(`next/tui.ts`, `next/session.ts`, `next/store.ts`, `next/permissions.ts`, `next/cli.ts`, 테스트) | 부분~동등 | deny 규칙 편집 UI 없음 |
| 사이드바 | 있음 | 옛 croakcode 구성을 따른 대문자 구역(SESSION·CONTEXT·MCP·LSP·TODO·MODIFIED FILES)과 굵은 섹션 헤더+들여쓴 값(모델·에이전트·peers·thinking/hide·토큰·비용·MCP 상태·LSP·todo·수정 파일)을 그리고 하단에 `CroakCode <버전>`을 둔다. 최근 메시지 3개와 TUI 플러그인 `sidebar_content` 텍스트 슬롯을 위에 덧붙이고, 폭은 여유 레이아웃 34칸/그 외 42칸. `tui.json` `sidebar: true`로 기본 열기(`next/tui.ts`, `next/tui-legacy.ts`, `next/tui-config.ts`, 테스트) | 부분~동등 | 플러그인 JSX 슬롯은 렌더하지 않음, 라벨 현지화 없음 |
| 에이전트 순환 | Tab으로 다음/이전 역할 | `agent_cycle` 키바인드(기본 미바인딩)로 subagent를 건너뛰고 primary/all 역할 순환. Tab은 입력 자동완성 수락에 쓰인다. `tui.json` `agentCycle: false`로 끈다 | 부분~동등 | 이전 역할 단축키 없음, 기본 키 없음 |
| which-key | 있음 | `?`(빈 입력) 또는 Ctrl+Alt+K로 전체 키바인드 패널. `?`로 닫고, ↑/↓·j/k·PgUp/PgDn 스크롤 | 동등 | — |
| 테마/키바인드 | `tui.json`, 테마 | 9개 내장 + 사용자 테마, 키바인드 교체, `launchpad`/`agentCycle`/`mouse`/`sidebar` on/off | 부분~동등 | — |
| 플러그인 | `tui.json` `plugin` + `tui(api)` 훅 | `tui.json`/`tui.jsonc` 전역(데이터 디렉터리 `~/.local/share/croakcode-next`와 기존 `~/.croakcode`)·프로젝트 `plugin` 배열을 `tui-plugins` 로더가 import해 `keymap.registerLayer({commands})` 슬래시 명령을 실행하고 `slots.register`를 수집하며 `sidebar_content` 텍스트를 사이드바에 그린다. 세션이 직접 처리하는 이름(`/login`, `/whoami` 등)은 플러그인 명령보다 세션을 우선하고, 사이드바 슬롯은 세션마다 한 번만 평가한다. 런타임 API로 `api.kv`(플러그인 id별 JSON 영속), `api.event.on`(세션 이벤트 타입/`*` 구독), `api.state`(업스트림 TUI Message 모양의 메시지·Part·상태·todo·diff·permission·question·lsp·mcp), `api.client.session`(`children`/`abort`/`prompt(Async)`), `api.route`(current 세션 바인딩·register/navigate), `api.lifecycle.signal`·`onDispose` 해제, `api.ui.dialog` no-op을 제공한다. 세션의 idle/busy 전환·턴 오류·idle/deleted·메시지 이벤트를 전달한다. 프로젝트 플러그인은 `CROAKCODE_TRUST_PROJECT_PLUGINS=1` 옵트인, 중복 id는 한 번만 로드한다(`next/tui-plugins.ts`, `next/tui.ts`, `next/session.ts`, `next/cli.ts`, 테스트) | 부분~동등 | JSX 슬롯·프롬프트/footer 슬롯 렌더·커스텀 라우트 UI 없음. 플러그인 명령이 여는 JSX 다이얼로그는 그릴 수 없다. attach 원격 세션은 상태는 연결하지만 이벤트 전달은 로컬 세션 범위다 |
| diff 뷰어 | 있음 | `/diff`, 색상 | 부분 | 구문 강조·대화상자 연동 차이 |
| 프롬프트 stash | 있음 | Ctrl+S/P/O, JSONL 50개 | 부분~동등 | — |
| 이미지 첨부 | 붙여넣기/파일 | `/image`, Ctrl+V, 이미지 경로 붙여넣기/드래그 — `C:\...`·`\\wsl$\...`·`file:///C:/...` 같은 경로를 `/mnt/c/...`·리눅스 경로로 바꿔 자동 첨부한다. cwd 밖 절대 경로도 사용자가 고른 이미지면 허용한다. 첨부하면 세션 알림(`이미지 첨부: … · 대기 N/4`)과 TUI 로그(`[이미지 첨부] … · 대기 N`)에 대기 수를 보여 주고, 입력 힌트 꼬리에 `대기 N`을 함께 표시한다 | 부분 | 클립보드/포맷 세부 차이 |
| 마우스/선택/복사 | 있음 | SGR 드래그 선택, 네이티브 클립보드(pbcopy/clip.exe/wl-copy/xclip/xsel) 우선·OSC 52는 지원 터미널에서만 폴백, WSL clip.exe는 UTF-16LE, 복사 뒤 선택 유지로 해제 시 깜빡임 없음 | 동등 이상 | — |
| thinking 표시 | 추론·답변 스트리밍 | 로컬 TUI에서 응답 본문을 도착 즉시 그린다. 추론은 추론 중 표시로 구분하며 펼침 모드에서 스트리밍 본문을 표시하고 완료 후 작업 요약을 접고 펼칠 수 있다 | 부분~동등 | 원격 attach는 단계와 저장된 메시지를 받고 답변 텍스트 델타는 받지 않는다 |
| 메시지 뷰어/타임라인/복사 | 대화상자·메시지 액션 | `/view`, `/timeline`, `/copy [last\|all]` — 마지막 assistant 메시지나 전체 마크다운 트랜스크립트를 클립보드로 복사하고 `messages_copy`/`session_copy` 키바인드(기본 `none`)를 지원한다. `/fork [메시지 번호]`는 그 지점까지의 이력을 새 세션으로 복제하고, `/revert`는 사용자 턴 목록에서 고른 턴까지만 남긴다(`next/tui.ts`, `next/session.ts`, 테스트) | 부분~동등 | revert는 TUI/REPL 명령만 지원 |
| 원격 attach TUI | 전체 TUI | 원격 어댑터 TUI. `/compact`, 이미지, `/undo`/ `/redo`, 승인 대화상자를 지원한다. SSE로 단계·시작 시각을 받아 입력 정보와 대화 진행 줄을 갱신한다 | 부분~동등 | 원격 답변 델타, 답변별 소요 시간 분해, 일부 세션 대화상자 및 카탈로그 메타데이터는 미지원 |

TUI는 보이는 기능은 많이 따라왔고 셸 승인 질문·`!` 셸 모드·`$EDITOR` 편집·`@` 파일 경로 멘션·경량 마크다운도
들어갔고 역할·모델·스킬·MCP·테마·공급자·세션을 목록으로, 세션 상태를 읽기 전용 뷰어로, 도구 승인과 워크스페이스/전역/프로젝트 단위 승인 규칙을 전용 대화상자·`/permissions`로 다룰 수 있다. `/revert`로 메시지 단위 되돌리기, `@경로` 파일 내용 자동 첨부, 런치패드 최근 세션 이어가기도 지원한다. 남은 차이는 **정밀 구문 강조, 도구/재시도 카드, 좁은 화면의 최근 세션 선택, 플러그인 JSX 슬롯, 원격 답변 델타**다.

## 9. 서버 / 웹 / 원격 / IDE

| 기능 | 기존 | `next/` | 상태 | 부족한 점 |
|---|---|---|---|---|
| `serve` API | 세션·메시지·권한·이벤트·파일·공급자·TUI 제어·v2 API | 세션·메시지·권한 조회/응답, health/config/path/agent/skill/models, SSE `/event`, `/file`·`/file/content`·`/file/status`, `/find`·`/find/file`·`/find/symbol`, `/provider`·`/provider/auth`·`/provider/:id/oauth/authorize·callback`·`/auth/:id` PUT/DELETE, `/tui/*`(인프로세스 제어 큐 + 이벤트 발행), v2 `/api/session`·`prompt`·`message`·`context`·`wait`·`compact`·`/api/model`·`/api/provider` | 부분~동등 | v2 세션/메시지/모델은 upstream `SessionV2`·`SessionMessage`·`ModelV2` 형태로 투영하고 `path`/`search`/`roots`/`start` 필터와 cursor 페이지네이션을 지원한다. `search`는 세션 id·title(저장값 또는 첫 사용자 텍스트 파생)·cwd를 대상으로 한다. `/auth` 자격 증명은 `~/.config/croak/auth.json`에 저장되고 `/provider`의 `connected`/`enabled`에 반영되며, 플러그인 `auth` 훅 OAuth/API 키·`auth.loader` 공급자 옵션과 `provider` 훅 모델도 연결했다. 모델 호출 라우팅은 여전히 게이트 단일 공급자다. TUI 제어 큐·이벤트 발행은 서버에 구현됐고 attach가 SSE `/event`를 소비해 메시지·상태·승인을 실시간 반영한다 |
| `web` | 본격 웹 UI | 자체 포함 기본 UI. 세션·메시지·이미지 전송, 도구 승인 배너, 세션 중단·삭제 | 부분~동등 | 편집기·파일 브라우저 등 세부 UI 차이 |
| `attach` | 원격 전체 TUI | TUI/REPL + 원격 명령. `/compact [초점]`·이미지 첨부·SSE 실시간 이벤트·승인·`/undo`/`/redo`를 지원한다 | 부분~동등 | 원격 세션 대화상자 세부 없음 |
| `acp` | ACP 서버 | ACP 메서드 + `session/request_permission` 구조화 승인(한 번/세션/프로젝트/워크스페이스/전역/거부), 저장된 승인 규칙 자동 적용 | 부분~동등 | ACP 클라이언트의 승인 UI는 클라이언트 몫 |
| `tui-thread` | 기본 TUI 스레드 | `tui-thread` 별칭(프로젝트·이어가기·첫 프롬프트·자동 승인) | 부분~동등 | 별도 Worker 스레드 없이 같은 TUI를 연다 |

`attach`/`web`/`acp`의 기능은 결국 `serve` API에 의존한다. 따라서 **서버 API 동등화가
원격·IDE 기능 동등화의 선행 조건**이다.

## 10. 인증 / 정책 / 보안

| 기능 | 기존 | `next/` | 상태 | 부족한 점 |
|---|---|---|---|---|
| gate 로그인/로그아웃/whoami | 있음 | PKCE, 토큰 자동 갱신, 인증/콘솔 호출에 배포 버전(`x-croak-client-version`) 전송 | 부분~동등 | gate 한정 |
| 다중 공급자 인증 | 있음 | `/auth` API로 API/OAuth/well-known 자격 증명을 저장·삭제하지만 모델 라우팅은 게이트 단일 공급자 범위 고정 | 의도적 | 임의 공급자 모델 호출·공급자별 설정 없음 |
| 정책(전역/세션 deny, 패턴) | 있음 | `deny`, `sessions[*]`, `prefix*`, `/agent-perm` | 부분~동등 | 세부 규칙 차이 |
| 서명 permit | 있음 | read/lsp/edit/glob/shell 등 기본 도구와 websearch·webfetch·MCP·플러그인 등 모든 도구 실행 전에 permit. 게이트와 같은 canonical JSON(키 정렬) args hash, 임의 도구용 `authorizeAnyTool`, 실패 시 `UNRUN_RESULT`. 셸 임의 argv는 전용 승인 대화상자 뒤 permit, 세션·프로젝트·워크스페이스·전역 한정 항상 허용·항상 거부와 `/permissions deny` 편집 지원 | 부분~동등 | 세부 규칙 차이 |
| 프로젝트 신뢰 옵트인 | 있음 | MCP/LSP/plugin trust env | 부분~동등 | — |
| 경로/비밀/네트워크 차단 | 있음 | cwd·비밀 경로·사설망·symlink 차단 | 동등 이상 | 안전 측면은 강화 |
| 감사/관측 | 위임 감사 포함 | `tasks`·`task_audit` 영속. 실행 시작/종료/취소, 하위 도구 allow/deny/ask 결정, 검증된 permit nonce(`permit.verified`), 실행 principal, 정책 리비전, 실행 run·부모 run·허용 grant를 기록하며 프롬프트·도구 인자·출력은 저장하지 않는다(AU-INV-3) | 부분~동등 | 업스트림 grant id·run registry 대비 구조 차이 |
| console/org | 있음 | device-code 로그인·계정 파일·조직 조회/전환/열기/로그아웃 | 부분~동등 | 업스트림 DB 대신 `console.json`, 다중 계정 동시 갱신 캐시 없음 |

보안은 오히려 `next/`가 더 보수적인 부분이 있다. **승인 UX**는 전용 대화상자와 프로젝트/워크스페이스/전역 영속 규칙까지 보강했고, 다중 공급자는 게이트 단일 공급자로 의도적으로 범위를 좁혔다.

## 11. 확장성

| 기능 | 기존 | `next/` | 상태 | 부족한 점 |
|---|---|---|---|---|
| MCP | CLI + 설정 + OAuth + 도구/리소스/프롬프트 | CLI + 설정 + OAuth + 도구/리소스/프롬프트 + roots + sampling + roots 변경 알림 | 동등 | — |
| LSP | 다중 서버·설정 | 자동 감지·설정·세션 재사용 | 부분~동등 | 일부 서버/기능 |
| 플러그인 | 로더 + 전체 훅 + CLI 설치 | 로더 + 훅 + 도구 + `auth`/`provider` 훅 + `plugin` 설치 CLI + `tui.json` TUI 플러그인 로더(슬래시 명령·텍스트 슬롯·kv/event/state/client/route(register/navigate)/lifecycle API). JSX/opentui `.tsx`/`.jsx` TUI 플러그인은 import하지 않고 조용히 건너뛴다(`CROAKCODE_TUI_PLUGIN_DEBUG=1`이면 안내) | 부분~동등 | npm 설치는 bun/npm CLI 필요, 공급자 모델 라우팅 없음, TUI JSX 슬롯 미지원 |
| 스킬 | 발견 + 도구 + 명령 | 발견 + 도구 + `/skills` + `/<스킬명>` | 동등 | — |
| 사용자 명령 | config + `.md` | `.md` + `croakcode.json`/`opencode.json` `command` | 부분~동등 | config 명령은 파일 명령보다 우선 |
| 커스텀 에이전트 | config/`.md` | `.croakcode`/`.opencode` `agent(s)/**/*.md` + `croakcode.json`/`opencode.json` `agent` 정의 | 부분~동등 | 도구 표현·권한 세밀도 차이 |
| 통합 설정 | `opencode.json` | `croakcode.json`/`opencode.json`에서 model·default_agent·instructions·agent·provider·permission·command 병합. cwd→repo root 상위 디렉터리 설정을 상속하고 가까운 설정이 이긴다 | 부분~동등 | `/auth` API로 자격 증명 저장, 모델 라우팅은 게이트 단일 공급자 |

## 12. 배포 / 운영

| 항목 | 기존 | `next/` | 상태 | 부족한 점 |
|---|---|---|---|---|
| 바이너리 | `croakcode` (upstream release) | `croakcode` (Bun compile, 5개 타깃, 게이트 `/download`) + 별도 `croakcode-next` 채널 | 동등 | — |
| 릴리스 패키징 | `build-release.sh` + `package-release.py` | `package:release`가 `next/cli.ts`를 `bin/croakcode`+`config/`+`SHA256SUMS`+`manifest.json`으로 묶고 `release` CI가 `v*` 태그에 게시. `package:next`/`install-next.sh`는 별도 채널 | 동등 | — |
| upgrade/uninstall | 있음 | `upgrade`·`uninstall` 지원, `uninstall`은 `~/.local/share/croakcode` 기존 배포 경로도 제거 | 부분~동등 | Windows 자동 업데이트/설치 경로는 미검증 |
| generate/console | 있음 | OpenAPI 3.1 JSON(+`x-codeSamples`) / 계정·조직 콘솔 CLI | 부분~동등 | prettier 포맷·SDK 생성 파이프라인 없음, 콘솔 저장소는 JSON |
| stats | 도구/모델/프로젝트별 | 세션/메시지/역할별 + 토큰·비용·도구·모델별, cwd 프로젝트별 집계·`--project` 필터 | 부분~동등 | 기간별 비용/토큰 비율·중앙값 없음 |
| debug | 넓음 | 일부 | 부분 | 진단 범위 |
| completion | 동적 | 정적 | 부분 | 명령/옵션 자동 완성 |
| 테스트 | 루트 테스트 | `next` 877개, 루트 181개, Linux PTY E2E 42개 검사 통과 (2026-12-09) | 동등 | 실제 게이트와 Windows/macOS 터미널은 이번 검증에서 다루지 않았다 |
| 소스 결합 | — | 없음. `next/templates/`의 내장 명령 템플릿 사용 | 동등 | — |

`next/`는 런타임과 소스 모두 독립적이다. `next/commands.ts`의 내장 `init`/`review` 템플릿은
`next/templates/initialize.txt`·`review.txt`에 포함되어 `build:next`만으로 바이너리에 들어간다.

## 13. 의도적 차이와 미구현

| 구분 | 항목 |
|---|---|
| 의도적 안전/정책 차이 | 외부 세션 공유 거부, 비밀 경로 차단, 프로젝트 MCP/LSP/plugin 신뢰 옵트인, cwd 샌드박스, 게이트 단일 공급자 |
| 단순 미구현 | 언어별 정밀 구문 강조, 기존 배포 바이너리 교체 |
| 의도적 범위 밖 | 게이트 단일 공급자(Anthropic/OpenAI 등 임의 공급자 인증·설정 없음) |

## 14. 우선순위 로드맵

### P0 — 이것 없이는 “동등” 불가

- [x] `shell` 일반화 + TUI/REPL 승인: 임의 argv, 허용목록 밖 사용자 승인, 승인 전 permit 미생성
- [x] `shell` 승인 응답을 서버/ACP/`run` 비대화형에 연결: `/permission` API, ACP `session/request_permission`, `run --yes`
- [x] `run`을 완전한 비대화형 에이전트로: 세션 도구·이력·`--format json`·첨부·모델/에이전트·`--yes`
- [x] 통합 설정 + 지시문 + 커스텀 에이전트: `AGENTS.md`/`CLAUDE.md`·`instructions`·`.md`/설정 에이전트, `opencode.json` `permission`/`command` 연결
- [x] 공급자/모델 동등: gate 단일 공급자 범위를 명시하고 모델·추론 수준(variant)을 `/model`·`/models`·`/provider` variants로 지원
- [x] 서버 API 동등: SSE·권한·파일/검색·공급자 조회·TUI 제어·v2 세션/모델 경로 구현. v2 세션/메시지/모델을 upstream `SessionV2`·`SessionMessage`·`ModelV2` 형태로 투영(cursor 페이지네이션), `/auth/:id` PUT/DELETE로 자격 증명 저장, `/tui/*` 제어 큐·이벤트 발행 구현. attach가 SSE `/event`를 소비해 메시지·상태·승인을 실시간 반영
- [x] 기본 진입 TUI: 인자 없이 `croakcode` 실행 시 TUI (TTY), 비TTY는 사용법

### P1 — 실사용 동등성

- [x] 세션: 파일 스냅샷 기반 undo/revert — 도구가 바꾼 파일의 턴 이전 상태를 남기고 `/undo`/`/redo`가 복원·삭제
- [x] 세션: 자동 압축 — `contextLimit`(`252K`/`1M`)과 `compaction.at`(기본 80%) 기준, 성공 턴 뒤 자동 실행(`next/config.ts`, `next/session.ts`, 테스트)
- [x] 세션: 자동 제목 — 첫 사용자 메시지에서 한 줄 제목을 만들어 저장하고 사이드바·세션 목록·v2/export·fork·legacy mirror에 반영, `/title [제목]` 수동 변경 (`next/session.ts`, `next/store.ts`, 테스트)
- [x] 세션: 모델 요약 제목 — 첫 턴 뒤 모델에 한 줄 제목을 요약시키고 실패 시 첫 메시지로 대체 (`next/session.ts`, 테스트)
- [x] 세션: 프로젝트/워크스페이스 — git worktree·remote를 `project`에, 추가 디렉터리를 `workspace`에 영속하고 세션 시작 시 자동 등록한다. `/projects`·`/workspaces [list\|add <경로>\|remove <id>]`와 `GET /project[/current]`·`POST /project/init`·`GET/POST /project/:id/workspace`·`GET/POST /project/:id/session`을 제공한다(`next/project.ts`, `next/session.ts`, `next/server.ts`, 테스트)
- [x] TUI `!` 셸 모드: `!명령 [인자...]`을 argv로 파싱해 TUI/REPL 승인·permit 경로로 실행(파이프·리다이렉션 없음)
- [x] TUI `$EDITOR`: `$VISUAL`/`$EDITOR`로 현재 입력을 편집(Ctrl+X)하고 결과를 입력줄에 반영
- [x] TUI `@` 파일 멘션: 입력 중 `@질의`로 파일 후보를 최대 6개 보여 주고 방향키·Tab/Enter로 경로를 삽입, Esc로 닫는다. 제출 시 `@경로` 토큰을 파일 내용 블록으로 확장하며 파일당 256KB·전체 1MB·바이너리/NUL 파일은 건너뛰고, 실제 경로가 cwd 밖인 심볼릭 링크는 첨부하지 않는다 (`next/tui.ts`, 테스트)
- [x] TUI 마크다운/구문 강조: 여러 줄 응답을 줄 단위로 나누고 제목·굵게·인라인 코드·링크·인용·목록·구분선과 마크다운 표(셀 구분선 유지·헤더 강조), 코드 펜스의 키워드·문자열·숫자·주석을 색상으로 표시한다 (`next/tui.ts`, 테스트)
- [x] TUI 목록 대화상자: `/agents`·`/model`·`/skills`·`/mcp`·`/theme` 입력 시 현재 항목을 표시하고 키보드·휠로 선택한다. 세션 `choices()`가 역할/모델/스킬/MCP 목록을 공급하고 테마는 세션 안에서 즉시 적용한다 (`next/tui.ts`, `next/session.ts`, 테스트)
- [x] TUI 명령 팔레트: `/palette`·Ctrl+G로 명령 목록을 열고 선택한 명령을 입력줄에 채운다 (`next/tui.ts`, `next/tui-config.ts`, 테스트)
- [x] TUI 공급자·세션·상태 대화상자: `/providers`(게이트 로그인·자격 증명 상태), `/sessions`(저장 세션 타임라인 뷰어), `/status`(세션·토큰·비용·MCP·LSP·수정 파일)를 읽기 전용 대화상자로 연다 (`next/tui.ts`, `next/session.ts`, 테스트)
- [x] TUI 메시지 액션: `/copy [last|all]`로 마지막 assistant 메시지나 전체 마크다운 트랜스크립트를 클립보드에 복사하고, `messages_copy`/`session_copy` 키바인드와 팔레트 항목을 추가한다. 세션은 `lastAssistantText()`·`transcriptText()`를 제공하고 비TUI `/copy`는 본문을 출력한다 (`next/tui.ts`, `next/tui-config.ts`, `next/session.ts`, 테스트)
- [x] TUI 메시지 포크: `/fork [메시지 번호]`가 현재 세션을 그 지점(1부터)까지의 메시지로 새 세션 id에 복제하고 `parent_id`를 남긴 뒤, TUI/REPL 호스트는 새 세션으로 다시 띄운다. 팔레트 항목과 인자 검증을 포함한다 (`next/session.ts`, `next/cli.ts`, `next/tui.ts`, 테스트)
- [x] TUI 메시지 revert: `/revert`가 사용자 턴 목록 대화상자를 열어 고른 턴까지만 이력을 남기고, 파일 스냅샷은 기존 `/undo` 경로로 복원한다. `Session.turns()`·`revertTo()`와 팔레트 항목을 추가한다 (`next/session.ts`, `next/tui.ts`, 테스트)
- [x] TUI 전용 승인 UX: 도구·셸·MCP·플러그인·위임 권한 요청을 대화상자로 열어 한 번 허용/세션 전체 허용/프로젝트 전체 허용/워크스페이스 전체 허용/모든 프로젝트에서 항상 허용/거부를 고른다. 기본 선택은 거부, y/a/p/w/g/n 단축키, 동시 요청 큐, Esc/종료 시 거부 정리를 지원하고 세션의 `approve` 옵션과 TUI를 연결한다. `--dangerously-skip-permissions`는 계속 자동 승인한다 (`next/tui.ts`, `next/session.ts`, `next/cli.ts`, 테스트)
- [x] ACP 구조화 승인: `session/request_permission`에 한 번/세션 전체/프로젝트 전체/워크스페이스 전체/모든 프로젝트에서 항상 허용/거부 선택지를 보내고, 저장 가능한 승인 규칙은 프로젝트·워크스페이스·전역 범위로 영속한다 (`next/acp.ts`, 테스트)
- [x] 웹 승인·세션 제어: 웹 UI가 세션의 대기 승인을 배너로 보여 주고 승인/거부를 보내며, 현재 세션을 중단하거나 삭제할 수 있다 (`next/web.ts`, `next/server.ts`, 테스트)
- [x] 전역 승인 규칙: 대화상자에서 모든 프로젝트에 항상 허용(g)을 고르면 `approval_rules`의 `*` 범위에 저장해 다른 프로젝트의 새 세션에도 적용하고, `/permissions`가 `[전역]`/`[프로젝트]` 범위를 표시하며 `clear global`로 전역만 지운다. 프로젝트 규칙은 전역보다 나중에 적용해 같은 permission/pattern을 덮는다 (`next/store.ts`, `next/session.ts`, `next/tui.ts`, 테스트)
- [x] 프로젝트 승인 규칙 영속화: 프로젝트 전체 허용 선택을 `sessions.db`의 `approval_rules`에 cwd별로 저장하고 새 세션에서 자동 적용한다. `/permissions [list\|remove <id>\|clear]`로 조회·삭제하며, 설정의 명시적 allow/deny가 저장 규칙보다 우선한다 (`next/store.ts`, `next/permissions.ts`, `next/session.ts`, `next/tui.ts`, 테스트)
- [x] 워크스페이스 승인 규칙: 승인 대화상자에 이 워크스페이스에서만 항상 허용(w)을 추가하고 `approval_rules`의 `ws:<디렉터리>` 범위에 저장한다. 현재 세션이 등록된 워크스페이스 안에 있을 때만 선택지를 보여 주고, 전역 → 프로젝트 → 워크스페이스 순으로 적용해 좁은 범위가 같은 permission/pattern을 덮는다. `/permissions`는 `[워크스페이스]`를 표시하고 `clear workspace`·`remove <id>`를 지원한다 (`next/store.ts`, `next/project.ts`, `next/session.ts`, `next/tui.ts`, 테스트)
- [x] TUI 프로젝트 전환: `/projects`가 등록된 프로젝트 목록 대화상자를 열고, 선택하면 현재 세션을 닫은 뒤 그 프로젝트의 작업 디렉터리에서 새 이력 저장소와 세션을 만들어 이어서 띄운다. REPL은 `/projects switch <id>`를 쓰고, 이미 현재 프로젝트면 전환하지 않는다 (`next/session.ts`, `next/tui.ts`, `next/cli.ts`, 테스트)
- [x] 위임 Phase 4: `tasks`/`task_audit` 영속, `task_id` 재개, 백그라운드 실행과 완료 알림, `/tasks cancel`, 하위 도구 allow/deny/ask 감사(프롬프트·인자·출력 미저장) — `next/tasks.ts`, `next/store.ts`, `next/session.ts`, `next/session.test.ts`
- [x] 위임 결과 전달 가드(CX-03): `taskDeliverable(taskId, sessionId)`가 위임한 세션에만 결과 전달을 허용하고, 위반 시 `run.ended` 감사에 `not_deliverable`을 남긴다 — `next/tasks.ts`, `next/session.ts`, `next/session.test.ts`
- [x] 원격 태스크 조회·취소 API: `GET /session/:id/tasks[/:taskId]`와 `POST /session/:id/tasks/:taskId/cancel`, attach `/tasks [list\|show\|cancel]` — `next/server.ts`, `next/attach.ts`, 테스트
- [x] permit nonce 재사용 방지: 게이트 permit nonce를 `nonces` 테이블에 원자적으로 기록해 같은 permit 재사용을 거부한다 — `next/store.ts`, `next/session.ts`, `next/store.test.ts`, `next/session.test.ts`
- [x] 위임 주체(principal)·permit nonce 감사: 하위 도구 결정과 permit 검증에 실행 에이전트(principal)와 게이트 nonce를 `task_audit`에 남기고 `/tasks`·원격 상세에 표시한다 — `next/tasks.ts`, `next/store.ts`, `next/session.ts`, `next/gate.ts`, 테스트
- [x] run-id 기반 결과 전달 가드: 중첩 태스크도 즉시 부모 run(태스크)의 세션을 확인해 결과를 전달하고, 부모 run이 없으면 거부한다 — `next/tasks.ts`, `next/session.test.ts`
- [x] 정책 출처 감사: 감사 시점의 정책 파일 리비전(정규화된 내용의 짧은 해시)을 `task_audit`에 남기고 `/tasks`·원격 상세에 표시한다 — `next/policy.ts`, `next/tasks.ts`, `next/store.ts`, `next/session.ts`, 테스트
- [x] run/grant 레지스트리: 위임마다 run과 grant를 발급하고 부모 run에 연결하며, 종료·재개 상태와 감사 run/grant 링크를 태스크 상세·원격 API에 노출한다 — `next/tasks.ts`, `next/store.ts`, `next/session.ts`, `next/server.ts`, 테스트
- [x] 위임 principal·grant 수명주기: `agent_principals`를 발급하고 owner 사슬을 검증하며, grant에 capability·만료·부모 grant를 기록한다. `/tasks revoke`와 `revokeTaskPrincipal`이 principal·하위 grant·실행 run을 연쇄 폐기하고, 실행 직전 `taskAuthorityDenial`이 principal 상태·grant 만료·capability를 검사한다 — `next/tasks.ts`, `next/store.ts`, `next/session.ts`, 테스트
- [x] 위임 후속: 1세션 1활성 run 규칙 — `startSession`이 루트 run을 시작·종료하고, `beginSessionRun`이 중복 활성 run을 닫는다. 실행 직전 `taskAuthorityDecision`이 정책·principal·부모 run·모든 grant 경로·scope를 교집합하고, grant 발급 시 규칙 기반 capability와 scope/constraint 상승을 거부한다 — `next/tasks.ts`, `next/session.ts`, `next/session.test.ts`
- [x] MCP roots: `initialize`에서 `roots.listChanged=true` 능력을 알리고, 서버의 `roots/list` 요청에 기본 cwd(또는 `ConnectMcpOptions.roots`)를 돌려준다. `/workspaces add|remove`로 root가 바뀌면 연결된 모든 서버에 `notifications/roots/list_changed`를 보내고, 서버가 다시 요청하면 갱신된 목록을 준다. stdio·Streamable HTTP·레거시 SSE 모두 응답하고 `ping`도 처리한다 (`next/mcp.ts`, `next/session.ts`, 테스트)
- [x] MCP sampling: `initialize`에 `sampling` 능력을 알리고 서버의 `sampling/createMessage`를 세션 모델 호출로 처리해 텍스트 응답·모델명을 돌려준다. `systemPrompt`·메시지 content·`maxTokens`를 전달하고, 콜백이 없으면 `-32601`로 거부한다. stdio·Streamable HTTP·레거시 SSE 공통 (`next/mcp.ts`, `next/session.ts`, `next/chat.ts`, 테스트)
- [x] deny 규칙 편집 UI: 승인 대화상자에서 프로젝트·워크스페이스·전역 `always-deny-*`를 고르면 같은 범위의 `deny` 규칙을 저장하고, `/permissions deny <권한> <패턴> [--project|--workspace|--global]`와 TUI `/permissions` 목록의 `+ deny 규칙 추가`로 편집한다 (`next/session.ts`, `next/tui.ts`, 테스트)
- [x] 워크스페이스 설정 상속: 일반 설정을 cwd→repo root(`.git`) 상위 디렉터리에서도 읽어 워크스페이스 공통값을 상속하고, 가까운 디렉터리 설정이 상위 설정을 덮는다. repo root나 홈 디렉터리에서 멈춰 상위 시스템 경로를 읽지 않는다 (`next/config.ts`, 테스트)
- [x] CLI `plugin <module>`: npm/로컬 경로 설치, `plugin` 설정(JSONC) 등록, `--global`/`--force`, 설정 항목을 로더가 해석. 로컬 경로 설치→로더 e2e 확인
- [x] CLI `agent create`: 설명·이름·모드·권한으로 프로젝트 에이전트 markdown을 만들고 upstream `permission` frontmatter를 읽는다 (`next/agents.ts`, `next/cli.ts`, 테스트)
- [x] CLI `uninstall`: 데이터·설정·캐시·상태와 설치본 실행 파일을 제거하고 `--keep-config`/`--keep-data`/`--dry-run`/`--force`를 지원한다 (`next/uninstall.ts`, `next/cli.ts`, 테스트)
- [x] CLI `upgrade`: 게이트 매니페스트 확인·캐시, SHA-256·아카이브 안전성 검증, 원자적 교체와 실패 롤백 (`next/update.ts`, `next/cli.ts`, 테스트)
- [x] CLI: `generate`(OpenAPI 3.1 + `x-codeSamples`), `console login/logout/switch/orgs/open`(device-code·계정/조직), `tui-thread`(프로젝트·이어가기·첫 프롬프트 별칭) — `next/openapi.ts`, `next/console.ts`, `next/cli.ts`, `next/cli-parity.test.ts`
- [x] `stats` 토큰·비용·도구·모델별 집계: assistant 메시지에 모델·토큰·비용을 남기고 `stats`/`stats --json`이 합산. cwd별 프로젝트 집계와 `--project <경로>` 필터를 지원
- [x] 원격 attach 실시간 동등: SSE `/event` 소비로 메시지·상태·승인 요청을 반영하고, 서버 승인 요청을 TUI 승인 대화상자에 연결한다. `/permissions`·`/approve`·`/deny` REPL 명령과 `/undo`/`/redo`(서버가 redo 스택을 보관해 요청 사이에 유지)를 추가한다 (`next/attach.ts`, `next/server.ts`, `next/session.ts`, `next/cli.ts`, 테스트)
- [x] GitHub: App 토큰 교환(`exchange_github_app_token[_with_pat]`)·결과 코멘트/PR 게시, 워크플로 `id-token: write`·`--comment` 기본값. `--create-pr`로 열린 PR을 찾거나 새로 만들고 head/base/title을 지정한다 (`next/github.ts`, `next/cli.ts`, `next/github.test.ts`, `next/cli.test.ts`)
- [x] 스킬 슬래시 명령: 발견한 스킬을 `/<스킬명>`으로 등록하고 인자를 템플릿에 확장(같은 이름 명령 우선)
- [x] 확장: 플러그인 `auth`/`provider` 훅(CLI/서버 로그인·공급자 목록·모델 병합), `plugin` 설치 CLI, `tui.json` TUI 플러그인 로더(슬래시 명령·텍스트 슬롯·kv/event/state/client/route(register/navigate)/lifecycle API). 공급자 모델 호출 라우팅은 게이트 단일 공급자로 의도적 범위 고정

### P2 — 정리/배포

- [x] upstream 템플릿 import 제거: `init`/`review` 템플릿을 `next/templates/`로 복사해 `build:next`가 `upstream/` 없이 동작한다 (`next/commands.ts`, `next/templates/`)
- [ ] `next`를 실제 `croakcode` 배포로 전환
  - [x] `next` 전용 비파괴 릴리스 경로: `package:next`, `install-next.sh`, `next release` CI(태그 시 GitHub Release prerelease)
  - [x] 기존 `croakcode` 배포/설치 경로를 `next`로 교체: `build-release.sh`/`package-release.py`가 `next/cli.ts`를 `bin/croakcode`+`config/`로 패키징하고 `release` CI가 `v*` 태그에 게시한다. `install.sh`·`install.ps1`·`upgrade`·`uninstall`·`~/.croakcode` 전역 설정 경로를 로컬 검증했고, `v0.7.0` 태그로 실제 GitHub Release 게시·게시 자산 체크섬·설치를 확인했다
- [x] ACP 승인 범위 확장, 웹 승인 배너·세션 중단/삭제, MCP roots
- [x] 워크스페이스별 일반 설정, MCP 샘플링

## 15. 다음 갱신 체크리스트

- [ ] 이번 작업이 바꾼 기능 행을 찾아 상태/부족한 점을 갱신했다
- [ ] 상태를 올린 경우 코드 경로와 테스트/실행 결과를 기록했다
- [ ] 실행하지 않은 테스트를 “통과”로 쓰지 않았다
- [ ] 의도적 차이와 미구현을 구분했다
- [ ] “현재 스냅샷”의 커밋·기준일을 갱신했다
- [ ] “변경 이력”에 날짜·커밋·변경·검증을 추가했다
- [ ] `EQUIVALENCE.md`의 상세 매트릭스와 모순되지 않는지 확인했다

## 16. 변경 이력

| 날짜 | 커밋 | 변경 | 검증 |
|---|---|---|---|
| 2026-12-09 | gate-download-0.7.5 | 게이트 `/download`에 v0.7.5 릴리스 5개 아카이브·`SHA256SUMS`·`manifest.json`·설치 스크립트를 게시한다(`dist/release/0.7.5`, gateway `upload-release.sh`) | manifest `latest 0.7.5`/`minimum 0.7.0`, `/download/` 버전 0.7.5, `install.sh` `default_gate=https://172.16.0.201:8443`, 임시 HOME `install.sh` 설치 후 `--version`=`0.7.5`, 0.6.16 설치본에서 `upgrade` 후 `0.7.5`, 0.6.15·0.6.16·0.7.5 버전 보관 확인 |
| 2026-12-09 | v0.7.5 | assistant 응답 뒤 다음 행동 Tab 제안을 넣고 패치 버전을 올린다(`next/follow-up.ts`, `next/tui.ts`, `next/session.ts`, `next/version.ts`, `README.md`) | `bun test ./next` 877 pass / 0 fail, `bun run test:next` 874 pass / 0 fail, 루트 181 pass / 0 fail, PTY E2E 42개 검사, `bun run build:next` 통과. `release` run 48212180835 성공, 게시 자산 5개+`SHA256SUMS`+`manifest.json`, linux-x64 체크섬 OK·`--version`=`0.7.5`, GitHub latest·비prerelease, 로컬 설치본 교체 확인 |
| 2026-12-09 | follow-up-suggestion | assistant 응답의 MR·PR·테스트·커밋·빌드·배포·리뷰·문서·질문·다음 단계 단서를 보고 입력창에 다음 행동 제안을 흐리게 표시한다. 입력이 비어 있을 때 `Tab`으로 제안을 수락하고, 전송·중단·새 턴에서 지운다(`next/follow-up.ts`, `next/tui.ts`, `next/session.ts`, 테스트) | `bun test next/follow-up.test.ts` 4 pass / 0 fail, `bun test ./next` 877개, `bun run build:next` 통과 |
| 2026-12-09 | v0.7.4 | 게이트 403 `unpermitted_tool` 자동 복구, `question` 대화상자, `/` 전체 명령 메뉴를 넣고 패치 버전을 올린다(`next/chat.ts`, `next/session.ts`, `next/gate.ts`, `next/tui.ts`, `next/question.ts`, `next/version.ts`, `README.md`) | `bun test ./next` 871 pass / 0 fail, `bun run test:next` 868 pass / 0 fail, 루트 181 pass / 0 fail, PTY E2E 42개 검사, `bun run build:next` 통과. `release` run 48209495633 성공, 게시 자산 5개+`SHA256SUMS`+`manifest.json`, linux-x64 체크섬 OK·`--version`=`0.7.4`, GitHub latest·비prerelease, 로컬 설치본 교체 후 `/` 전체 명령·resume 이전 대화 확인 |
| 2026-12-09 | permit-recovery | 게이트가 `403 unpermitted_tool`로 거부하면 이력에 남은 해당 도구 결과를 `[croak] 이 도구 호출은 실행되지 않았다.`로 바꿔 같은 요청을 다시 보내고, 이후 도구는 실행 전에 permit을 요청한다. 수정된 이력은 저장본에도 반영한다(`next/chat.ts`, `next/session.ts`, `next/gate.ts`, 테스트) | `bun test next/chat.test.ts` 6 pass / 0 fail, `bun test ./next` 871개, `bun run build:next` 통과 |
| 2026-12-09 | question-dialog | `question` 도구를 대화 로그의 텍스트 입력 대신 선택지·직접 입력 줄이 있는 대화상자로 받는다. 답은 대화 기록에 `(나) [질문]`/`(사용자)`로 남기고, 복수 선택·직접 입력을 지원한다(`next/tui.ts`, `next/session.ts`, `next/question.ts`, 테스트) | `bun test next/tui.test.ts` 150 pass / 0 fail, `bun test next/session.test.ts` 168 pass / 0 fail, `bun test ./next` 871개, `bun run build:next` 통과 |
| 2026-12-09 | slash-full-list | `/`만 입력해도 전체 명령 목록을 보여 주고 화면 높이에 맞춰 스크롤하며 ↑/↓·Tab·Enter로 선택한다. 하단 힌트에 전체 명령 수를 표시한다(`next/tui.ts`, 테스트) | `bun test next/tui.test.ts` 150 pass / 0 fail, `bun test ./next` 871개, `bun run build:next` 통과 |
| 2026-12-09 | v0.7.3 | `resume`으로 이어가는 TUI에 저장된 이전 대화를 복원하고 패치 버전을 올린다(`next/session.ts`, `next/tui.ts`, `next/version.ts`, `README.md`) | `bun test ./next` 866 pass / 0 fail, `bun run test:next` 863 pass / 0 fail, 루트 181 pass / 0 fail, PTY E2E 42개 검사, `bun run build:next` 통과. `release` run 48203283846 성공, 게시 자산 5개+`SHA256SUMS`+`manifest.json`, linux-x64 체크섬 OK·`--version`=`0.7.3`, GitHub latest·비prerelease, 로컬 설치본 교체 후 `resume --session`에서 이전 `hi`/응답 표시 확인 |
| 2026-12-09 | resume-history-replay | `resume --session`과 런치패드/세션 전환으로 이어가는 TUI가 시작할 때 저장된 사용자·assistant 대화와 도구 호출 이름을 로그에 다시 그린다(`next/session.ts`, `next/tui.ts`, 테스트) | `bun test ./next` 866개, `bun run test:next` 863개, 루트 181개, PTY E2E 42개 검사, `bun run build:next` 통과 |
| 2026-12-09 | v0.7.2 | 세션 정상 종료 시 `croakcode resume --session <id>` 안내를 추가하고 패치 버전을 올린다(`next/cli.ts`, `next/cli.test.ts`, `next/e2e-tui.py`, `next/version.ts`, `README.md`) | `bun test ./next` 864 pass / 0 fail, `bun run test:next` 861 pass / 0 fail, 루트 181 pass / 0 fail, PTY E2E 42개 검사, `bun run build:next` 통과. `release` run 48200514499 성공, 게시 자산 5개+`SHA256SUMS`+`manifest.json`, linux-x64 체크섬 OK·`--version`=`0.7.2`, GitHub latest·비prerelease, 로컬 설치본 교체 후 TUI에서 resume 안내 확인 |
| 2026-12-09 | resume-hint-on-exit | 세션을 정상 종료하면 현재 저장 세션을 다시 열 수 있는 `croakcode resume --session <id>` 안내를 출력한다. TUI/REPL `session`·`resume`의 `/quit`·Ctrl+Q·Ctrl+D 종료를 포함하고, 프로젝트 전환·포크·세션 열기로 이어지는 종료에는 출력하지 않는다(`next/cli.ts`, `next/cli.test.ts`, `next/e2e-tui.py`) | `bun test ./next` 864개, `bun run test:next` 861개, 루트 181개, PTY E2E 42개 검사. `bun run build:next` 통과 |
| 2026-12-09 | tui-input-status-polish | 입력창 바깥 메타·터미널 탭 제목·`/status` 정보를 정리한다. 홈 스크롤, 밀리초 진행 동기화, 실시간 답변·추론, 기본 variant와 모델별 선택 유지, 긴 입력과 여러 줄 붙여넣기를 보강하고, 순차 도구 실행도 도구 이름과 함께 `tool` 단계로 표시한다. 스크롤 중에는 자라나는 미리보기를 숨기고, 지원하지 않는 저장 variant는 모델 기본값으로 되돌린다 (`next/tui.ts`, `next/chat.ts`, `next/session.ts`, `next/models.ts`, `next/attach.ts`, `next/server.ts`) | `bun test ./next` 862개, 루트 181개, PTY E2E 41개 검사. `bun run build:next` 통과 |
| 2026-12-08 | tui-variant-shortcut-padding | 모델 선택 전에도 기본 모델(`croak`)의 추론 수준을 `/variant`로 고를 수 있게 공급자 접두사(`litellm-head/`)를 정규화하고 목록 실패 시 기본 수준을 제공한다. 메타에 추론강도(미선택 시 `기본`)와 현재 시각 대신 **응답 총 소요 시간**을 표시한다. Ctrl+C는 복사용으로 남겨 아무 동작도 할당하지 않고, 종료는 Ctrl+Q로 옮긴다. 사용자 입력 블록 아래에도 배경 여백을 넣고, busy 스피너 갱신은 상태줄+메타만 다시 그린다(`next/session.ts`, `next/tui.ts`, `next/tui-config.ts`, 테스트) | `bun test next/tui.test.ts` 143 pass / 0 fail, `bun test next/session.test.ts` 167 pass / 0 fail, `bun run test:next` 845 pass / 0 fail, `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과, 접두사 모델 `/variant`·Ctrl+C 중단/Ctrl+Q 종료·사용자 여백·응답 시간 메타 테스트 통과 |
| 2026-12-08 | tui-stability-rounds-imageonly | 상태 갱신 시 실제로 바뀐 줄만 synchronized output으로 다시 그려 입력창·상태줄 떨림을 막고, 복사 완료를 대화창 아래 토스트로 표시하며, Worked for를 접으면 펼치기 전 스크롤 위치로 복원한다. 텍스트 없이 이미지만 있어도 Enter로 전송하고, 메인 턴 도구 라운드 한도를 32(자식 16, `CROAKCODE_MAX_TOOL_ROUNDS`)로 늘린다(`next/tui.ts`, `next/session.ts`, `next/chat.ts`, 테스트) | `bun test next/tui.test.ts` 143 pass / 0 fail, `bun test next/session.test.ts` 166 pass / 0 fail, `bun run test:next` 844 pass / 0 fail, `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과, 이미지 전용 전송·스크롤 복원·토스트·부분 재그리기 테스트 통과 |
| 2026-12-08 | tui-scroll-copy-image-drop | 스크롤 시 대화 본문 행만 다시 그려 입력창·힌트 떨림을 없애고, 드래그 복사 완료를 `복사 완료: N자`로 알린다. 입력창 메타 색을 경로·모델·에이전트·시각·상태별로 확실히 분리하고, 드래그한 이미지의 Windows 절대 경로·`file://` URI·cwd 밖 절대 경로를 허용한다(`next/tui.ts`, `next/paths.ts`, `next/session.ts`, 테스트) | `bun test next/tui.test.ts` 141 pass / 0 fail, `bun run test:next` 840 pass / 0 fail, `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과, 스크롤 시 입력창 미재그리기·복사 완료·절대/file URI 이미지 첨부 테스트 통과 |
| 2026-12-08 | tui-click-role-colors | 대화창 마우스 누르기/드래그/놓기를 분리해 단순 클릭이 재그리기·복사·스크롤을 건드리지 않게 한다. 상태 공급자 갱신은 항상 상태줄+입력 메타만, 시각 갱신은 분이 바뀔 때만 다시 그린다. 역할 표식 색을 사용자(초록)·AI(강조)·도구(청록)·오류(빨강)·작업 요약(주황)·시스템(회색)으로 분리한다(`next/tui.ts`, 테스트) | `bun test next/tui.test.ts` 139 pass / 0 fail, `bun run test:next` 838 pass / 0 fail, `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과, 단순 클릭 전후 프레임 동일·작업 요약 클릭 토글·드래그 복사 테스트 통과 |
| 2026-12-08 | tui-input-polish-scrollbar | 입력창 위아래 배경 여백(높이 20 이상), 사용자 입력 블록 위아래 배경 padding, 메타 정보별 색(경로·모델·에이전트·시각·상태), 대화 로그 오른쪽 스크롤바, 클릭 시 불필요한 재그리기 제거, 상단·하단 단계 이름 통일(`요청 중`/`생각 중`/`응답 중`/`도구 실행 중`)을 넣는다(`next/tui.ts`, `next/tui-legacy.ts`, 테스트) | `bun test next/tui.test.ts` 138 pass / 0 fail, `bun run test:next` 837 pass / 0 fail, `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과, 40×10에서 스크롤바·경로·좁은 상태, 80×24에서 입력 여백·커서 행 확인 |
| 2026-12-08 | tui-3line-input-variant | 입력창을 모든 폭에서 3줄(본문·모델/추론강도·에이전트·시각·상태 메타·`╹` 힌트)로 통일하고, 좁은 폭에서도 메타 줄과 croakcode 왼쪽 세로선을 유지한다. AI 턴마다 `Worked for` 요약을 남기고, `/variant [수준]` 명령과 TUI 추론 수준 대화상자를 추가해 `/model`과 별도로 현재 모델의 추론 수준을 고른다(`next/tui.ts`, `next/session.ts`, 테스트) | `bun test next/tui.test.ts` 137 pass / 0 fail, `bun test next/session.test.ts` 164 pass / 0 fail, `bun run test:next` 836 pass / 0 fail, `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과, 40×10에서 3줄 입력창·메타 확인, `/variant` 수준 변경 테스트 통과 |
| 2026-12-08 | tui-narrow-input-status | 80칸 미만 좁은 화면에서도 croakcode 입력창(`┃ > `+배경)을 그리고, 작업 요약(`Worked for`)이 화면 높이에 따라 사라지지 않도록 로그 본문 계산과 여백을 조정한다. busy 상태는 로그를 스크롤해도 입력창 바로 위에 `● 응답 중 · Ns` 고정 줄로 표시한다(`next/tui.ts`, 테스트) | `bun test next/tui.test.ts` 137 pass / 0 fail, `bun run test:next` 835 pass / 0 fail, `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과, 40×8에서 `▸ Worked for`·`┃ >` 확인, 60×16에서 PgUp 후에도 `● 응답 중` 고정 확인 |
| 2026-12-08 | tui-work-click-dense-meta | 작업 요약(`Worked for`) 줄을 마우스로 클릭해 그 블록만 접고 펼친다. 화면 행→작업 블록 id 매핑을 두고, 클릭은 선택 시작 대신 토글하며 `Ctrl+R`/`/thinking`은 전체 블록을 토글한다. 80칸 미만 밀도 레이아웃에는 별도 메타 줄이 없어 힌트 줄 앞에 모델/추론강도·현재 시각·상태를 붙이고, 로그인 코드 모드에서는 확인 코드 힌트를 우선한다(`next/tui.ts`, 테스트) | `bun test next/tui.test.ts` 135 pass / 0 fail, `bun run test:next` 833 pass / 0 fail, `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과, 40×10에서 `croak/high · HH:MM · ● 도구 실행 중` 힌트와 로그인 힌트, 작업 요약 클릭 접힘/펼침 테스트 통과 |
| 2026-12-08 | tui-spacing-i18n | 대화 메시지 사이와 본문 위아래에 빈 줄을 넣고, 입력창 아래 메타 줄에 에이전트·모델/추론강도·현재 시각·상태를 표시한다. TUI UI 언어를 한국어/영어로 지원한다: `tui.json` `language`, `CROAKCODE_TUI_LANG`/로캘 자동 감지, `/language [ko\|en]` 실행 중 전환. 런치패드·입력 힌트·팔레트/대화상자 제목·승인 선택지·which-key 설명·상태/뷰어/대화상자 힌트를 번역한다. `/` 메뉴와 명령 팔레트는 언어를 바꾼 뒤 매번 새 언어로 다시 만들고, 입력 메타 줄은 폭이 좁아져도 오른쪽 시각·상태를 남기고 왼쪽 에이전트/모델을 먼저 줄인다(`next/tui.ts`, `next/tui-legacy.ts`, `next/tui-config.ts`, `next/tui-i18n.ts`, 테스트) | `bun test next/tui.test.ts` 133 pass / 0 fail, `bun run test:next` 831 pass / 0 fail, `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과, `CROAKCODE_TUI_LANG=en` PTY(100×30)에서 Model/Agent/Enter send 영어 UI 확인, 한국어 기본 PTY에서 기존 문구 확인 |
| 2026-12-08 | tui-codex-look | 대화 로그를 Codex/Claude Code 스타일로 바꾼다. 사용자 입력은 `>` 표식과 별도 배경, AI 답변은 `●` 표식, 이어지는 줄은 표식 없이 들여쓴다. AI 턴에 사고/도구 작업이 있으면 `▸ Worked for <시간> | <HH:MM> · <제목>` 요약을 넣고 본문은 기본 접힘, `Ctrl+R`/`/thinking`으로 펼친다. 입력창은 croakcode 스타일 왼쪽 세로선+배경+에이전트/모델 메타+`╹` 힌트 3줄로 되돌린다. 붙여넣은 Windows/WSL 이미지 경로를 `/image`로 자동 첨부하고 `/image` 명령이 경로 탐지에 가로채이지 않게 한다(`next/tui.ts`, `next/session.ts`, `next/tui-config.ts`, `next/paths.ts`, 테스트) | `bun test next/tui.test.ts` 128 pass / 0 fail, `bun test next/session.test.ts` 163 pass / 0 fail, `bun run test:next` 826 pass / 0 fail, `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과, PTY(100×30) 실제 게이트에서 `> 서울 날씨 알려줘`·`●` 답변·`Worked for` 요약과 새 입력창을 확인(`/tmp/opencode/pty_ui.py`), `/image`·Ctrl+V 대기 수 e2e 통과 |
| 2026-12-08 | tui-auto-approve | 원본 croakcode처럼 TUI에서 **Shift+Tab 자동 승인 토글**을 넣는다. TUI 상태 `autoApprove`를 `--dangerously-skip-permissions`로 초기화하고, 토글은 세션의 실행 중 `setAutoApprove`와 연결해 이후 승인 질문을 `once`로 처리한다. 승인 대화상자가 떠 있어도 Shift+Tab으로 켜서 대기 중인 요청을 모두 허용하며, 상태줄에 `· auto`, 명령 팔레트/`/auto [on\|off]`로도 바꾼다. 원격 attach처럼 세션 스위치가 없으면 TUI `approve`가 직접 once로 응답한다(`next/tui.ts`, `next/session.ts`, `next/tui-config.ts`, `next/cli.ts`, 테스트) | `bun test next/tui.test.ts` 125 pass / 0 fail, `bun test next/session.test.ts` 163 pass / 0 fail, `bun run test:next` 823 pass / 0 fail, `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과, Shift+Tab 대기 승인 즉시 허용·자동 승인 상태줄·`setAutoApprove` 실행 중 승인 테스트 통과 |
| 2026-12-08 | tui-jsx-skip | next TUI에 JSX/Solid 렌더러가 없는데 기존 `~/.croakcode/plugins/*.tsx`를 import하려다 `@opentui/solid` 오류가 시작 때 뜨던 문제를 고친다. `.tsx`/`.jsx`이거나 `@opentui/solid`·`solid-js`를 import하는 TUI 플러그인은 import 전에 `jsx_unsupported`로 분류해 조용히 건너뛰고, `CROAKCODE_TUI_PLUGIN_DEBUG=1`일 때만 건너뜀을 표시한다(`next/tui-plugins.ts`, `next/cli.ts`, 테스트) | `bun test next/tui-plugins.test.ts` 13 pass / 0 fail, `bun run test:next` 820 pass / 0 fail, `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과, PTY(100×30)에 기존 `croak-auth-tui.tsx`·`usage-panel/index.tsx`를 넣고 시작해 대화 로그와 입력줄에 플러그인 오류가 없고 `/logs`에는 세션 시작만 남는 것을 확인(`/tmp/opencode/pty_notices.py`) |
| 2026-12-08 | gate-tool-permits | 게이트 실행 허가가 켜진 세션에서 websearch 등 읽기/쓰기 외 도구가 permit 없이 실행돼 결과가 `unpermitted_tool` 403으로 세션을 막던 문제를 고친다. 읽기/쓰기 외 도구는 모델이 보낸 인자 전체로 `authorizeAnyTool` permit을 받고, 허가 실패 시 고정 `UNRUN_RESULT`를 보내 세션을 유지한다. permit args는 게이트와 같은 canonical JSON(키 정렬)으로 해시하며, 기존 read/write/edit/glob/grep/shell/apply_patch/lsp도 정규화된 인자 대신 모델 원본 인자로 해시해 실제 도구 호출과 일치시킨다(`next/gate.ts`, `next/session.ts`, 테스트) | `bun test next/gate.test.ts` 11 pass / 0 fail, `bun test next/session.test.ts` 162 pass / 0 fail, `bun run test:next` 819 pass / 0 fail, `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과, 실제 게이트에서 `croakcode session --no-tui --prompt "서울 날씨 알려줘"`가 websearch 결과로 답하고 403이 발생하지 않음을 확인 |
| 2026-12-08 | tui-drag-copy | 대화 화면을 드래그해 복사할 때 마우스를 떼면 화면이 깜빡이며 OSC 52 코드가 잠깐 보이던 문제를 고친다. 네이티브 클립보드 도구를 먼저 쓰고 OSC 52는 지원 터미널에서만 폴백하며, Windows Terminal/WSL은 `clip.exe`에 UTF-16LE로 써 한글을 보존한다. 복사 성공 뒤에는 선택 영역을 그대로 남겨 전체 화면을 다시 그리지 않고(다음 입력·클릭 때 해제), 복사 실패만 안내한다(`next/tui.ts`, 테스트) | `bun test next/tui.test.ts` 123 pass / 0 fail, `bun run test:next` 817 pass / 0 fail, `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과, WSL PTY(100×30)에서 화면 드래그 후 Windows 클립보드에 한글 포함 선택 텍스트가 들어가고 출력에 OSC 52/마우스 코드가 없음을 확인(`/tmp/opencode/pty_clipboard.py`) |
| 2026-12-08 | tui-system-notices | 세션 시작·플러그인 오류·로그인 안내를 대화 로그에 섞지 않고 입력줄 안내(토스트)와 `/logs` 뷰어로 분리한다. `Tui.notice`가 최신 안내를 힌트 자리에 6초(오류 12초) 보여 주고, 최대 100개를 보관해 `/logs`에서 연다. 입력을 시작하면 떠 있던 안내는 사라진다. 로그인 시 브라우저를 열었으면 긴 주소를 대화에 남기지 않고, 열지 못했을 때만 주소를 남긴다. 뷰어에서 Esc 한 번이 flush를 예약하지 않아 닫히지 않던 문제도 고친다(`next/tui.ts`, `next/session.ts`, 테스트) | `bun test next/tui.test.ts` 120 pass / 0 fail, `bun run test:next` 814 pass / 0 fail, `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과, PTY(100×30)에서 플러그인 오류가 대화 로그가 아닌 입력줄 안내로 보이고 `/logs`에 세션 시작·오류 전체가 남는 것을 확인(`/tmp/opencode/pty_notices.py`) |
| 2026-12-08 | gate-client-version | 게이트 로그인 코드 교환·콘솔 호출이 `x-croak-client-version`을 보내지 않아 게이트가 구버전으로 판단하고 `croakcode upgrade를 실행해 업데이트하세요.`로 거부하던 문제를 고친다. `auth.ts`·`console.ts`가 로컬 테스트용 환경 변수가 없으면 배포 `VERSION`을 보내고, 서버 오류 메시지의 앞뒤 공백을 정리한다(`next/auth.ts`, `next/console.ts`, 테스트) | `bun test next/auth.test.ts` 14 pass / 0 fail, `bun run test:next` 812 pass / 0 fail, `bun run build:next` 통과, PTY(100×30) 모의 게이트에서 버전 헤더가 없으면 426·있으면 로그인 성공 확인(`/tmp/opencode/pty_login_version.py`), 설치본을 갱신한 뒤 실제 게이트에 `providers login --no-browser --code DEFINITELY-INVALID-CODE`로 확인해 업데이트 안내 대신 `확인 코드가 맞지 않거나 만료됐습니다` 응답을 받음 |
| 2026-12-08 | launchpad-resume | 런치패드에서 최근 세션을 골라 바로 이어서 연다. 80×24 이상 홈에서 ↑/↓로 최근 세션을 선택(`❯`)하고 Enter를 누르면 `Session.openSession(id)`이 호스트에 저장 이력을 넘겨 현재 세션을 닫고 그 세션으로 다시 띄운다. Esc·입력으로 선택을 풀고, 현재 세션은 저장 id(`snapshotID`) 기준으로 목록에서 제외한다. 이 과정에서 `session` 명령이 존재하지 않는 `createHistoryStore().sessionId`를 읽어 `snapshotID`가 peer id로 떨어지고 `/fork`도 peer id로 이력을 찾던 버그를 `store.id`·`snapshotID` 사용으로 바로잡는다. TUI 상태줄·런치패드의 세션 id도 저장 id를 쓴다(`next/tui.ts`, `next/session.ts`, `next/cli.ts`, 테스트) | `bun test next/tui.test.ts` 118 pass / 0 fail, `bun test next/session.test.ts` 161 pass / 0 fail, `bun run test:next` 810 pass / 0 fail, `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과, PTY(100×30)에서 최근 세션 `❯` 선택·Enter 후 대상 id로 재시작하고 `이전 대화 2개 메시지를 이어간다.`가 표시되는 것을 확인(`/tmp/opencode/pty_resume.py`, `/tmp/opencode/pty_resume2.py`) |
| 2026-12-08 | tui-login-code | TUI `/login` 뒤 확인 코드를 받는 전용 입력 모드를 추가한다. 로그인 주소를 받으면 입력 박스가 `╭─ 로그인 코드`/`브라우저에 표시된 확인 코드`/`확인 코드 입력 · Enter 로그인 · Esc 취소`로 바뀌고, Enter는 코드를 `/login <코드>`로 교환에 보내며 코드는 로그·히스토리에 남기지 않는다. `Esc`로 취소하고 다음 입력은 일반 대화로 보낸다. 코드 모드에서 `/login <코드>`를 그대로 입력해도 접두사를 벗겨 처리하고, `/providers`의 게이트 선택도 같은 모드로 들어간다. TUI가 아닌 REPL은 기존 `/login <코드>` 안내를 유지한다(`next/tui.ts`, `next/session.ts`, 테스트) | `bun test next/tui.test.ts` 116 pass / 0 fail, `bun run test:next` 805 pass / 0 fail, `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과, PTY(100×30)에서 `/login` 후 `╭─ 로그인 코드` 입력 박스·안내 문구·코드 제출/오류 복귀를 확인(`/tmp/opencode/pty_login2.py`) |
| 2026-12-08 | working | 대화 로그가 본문 폭을 넘으면 잘리지 않고 여러 표시 줄로 감싸지게 한다. `renderLine`이 폭에서 자르던 것을 `wrapText`(표시 폭 기준, 단어 경계 우선·긴 토큰 강제 분할, 한글·전각 2칸)로 나눈 뒤 역할 표식(`│` 등)을 이어 줄에도 반복해 그린다. 표(`table`/`tableHeader`/`tableRule`)는 셀 구분이 깨지므로 그대로 두고, 로그를 매 프레임 현재 본문 폭으로 다시 감싸므로 터미널 가로 폭이 바뀌면 즉시 재배치된다. `logScroll`도 로그 줄 수가 아니라 표시 줄 수로 세고, 위로 스크롤 중 새 줄이 들어오면 실제 늘어난 표시 줄만큼 앵커를 내린다(`next/tui.ts`, 테스트) | `bun test next/tui.test.ts` 110 pass / 0 fail, `bun run test:next` 799 pass / 0 fail, `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과, PTY(40×12)에서 긴 한글 로그가 역할 표식 3줄로 감싸지고 100×12로 넓히면 2줄·40×12로 되돌리면 다시 3줄이 되는 것을 확인(`/tmp/opencode/pty_wrap.py`), 51×30↔100×30 리사이즈에서 카드/컴팩트 레이아웃 전환과 full clear 1회 확인(`/tmp/opencode/pty_resize.py`) |
| 2026-12-08 | working | 큰 글꼴로 80칸 미만인 터미널에서도 런치패드에 개구리를 보여 주고, 첫 글자를 칠 때 홈이 사라지지 않게 한다. 원인: `isSpacious`(80×24) 미만은 텍스트만 그려 51칸 PTY에서 개구리가 없었고, `setInput`이 입력이 비어 있지 않으면 즉시 `state.home = false`로 홈을 지웠다. 44칸·14줄 이상 밀도 레이아웃은 개구리 4줄+워드마크를 텍스트 위에 넣고(그 미만 40×10은 기존 텍스트만 유지), 홈은 제출·대화 로그·busy 전환 때만 숨긴다. 홈이 떠 있을 때도 입력 줄만 다시 그리는 `inputOnly` 경로를 유지해 한글 IME 조합 글자가 상태줄에 비치지 않게 하고, 레이아웃 지문에 모델·에이전트·cwd·세션 id·최근 라벨을 더한다(`next/tui.ts`, 테스트) | `bun test next/tui.test.ts` 107 pass / 0 fail, `bun run test:next` 796 pass / 0 fail, `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과, 51×30·44×14·79×24 PTY에서 개구리 표시·40×10은 텍스트만, 51×30에서 `h` 입력 중 개구리 유지·Enter 제출 후 사라짐, 첫 글자 입력에 full clear 0회(입력 줄만 재그리기) 확인(`/tmp/opencode/pty_home_size.py`, `/tmp/opencode/pty_home_type.py`, `/tmp/opencode/pty_home_partial.py`) |
| 2026-12-08 | working | 대화창 역할 라벨 `(사용자)`/`(나)`/`(도구)`/`(시스템)`/`(오류)`을 화면에서 숨기고 `▌`/`│`/`·`/`!` 표식만 남긴다. 세션·트랜스크립트 프로토콜(`(나)`·`(오류)` emit)은 그대로 두고 TUI `addLog`가 접두사를 해석해 색·표식만 그린다. assistant 표식의 불필요한 DIM도 제거한다(`next/tui.ts`, 테스트) | `bun test next/tui.test.ts next/tui-config.test.ts` 122 pass / 0 fail, `bun run test:next` 795 pass / 0 fail, `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과 |
| 2026-12-08 | working | 입력줄 **Tab을 에이전트 역할 순환에서 자동완성 수락으로** 바꾼다. 기본 키바인드에 `completion_accept: "tab"`을 추가하고 `agent_cycle` 기본값을 `"none"`으로 내린다. Tab은 열린 `/` 명령·`@` 파일 후보를 수락하며 슬래시는 실행하지 않고 입력만 채우고, 후보가 없으면 탭 문자를 입력에 넣지 않는다. 슬래시·멘션 핸들러의 Tab 처리를 `acceptCompletion`으로 모으고, 에이전트 순환은 `agent_cycle` 키바인드(예: `ctrl+alt+a`)와 `agentCycle: false` 게이트로 남긴다(`next/tui.ts`, `next/tui-config.ts`, 테스트) | `bun test next/tui-config.test.ts next/tui.test.ts` 122 pass / 0 fail, `bun run test:next` 795 pass / 0 fail, `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과, 120×40 PTY에서 빈 입력 Tab 후 에이전트 라벨(`orchestrator`) 유지·`@src/i` 후보 표시·Tab 수락 시 `@src/index.ts ` 삽입 확인 |
| 2026-12-08 | working | 입력창 캐럿을 역상 블록 소프트웨어 캐럿에서 codex/claude CLI 처럼 **깜빡이는 세로 막대(`|`) 하드웨어 커서**로 바꾼다. 하드웨어 커서를 보이고 DECSCUSR(`\x1b[5 q`, 깜빡이는 bar)로 모양을 고정하며, 입력 텍스트에서 역상 블록(`\x1b[7m`)을 제거한다(`renderInputText`). 대화상자·뷰어·which-key·외부 편집기/종료 시에는 커서를 숨기고 기본 모양(`\x1b[0 q`)으로 되돌린다. `statusOnly`/`inputOnly`도 입력 화면에서만 커서를 보이고, 마지막 시퀀스가 커서 위치가 되도록 show→move 순서를 지킨다(`next/tui.ts`) | `bun test next/tui.test.ts` 104 pass(역상 블록 부재·`\x1b[?25h`·`\x1b[5 q`·커서 열 검증으로 교체), `bun run test:next` 793 pass / 0 fail, `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과, PTY(120×40)에서 초기 `\x1b[?25h`·`\x1b[5 q` 확인, `ab` 입력 후 입력 줄(39행)·커서 열 5, 역상 블록 없음 확인 |
| 2026-12-08 | working | 입력창을 opencode 대화창에 가깝게 만든다(1·2단계). (1) 보이는 캐럿: 하드웨어 커서를 숨긴 채라 캐럿이 안 보이던 것을, 입력 커서 칸을 역상 블록(`\x1b[7m`)으로 그리는 소프트웨어 캐럿으로 표시한다(`renderCaret`). 빈 입력이면 placeholder 첫 글자 위에, 끝이면 뒤 공백 칸에 그린다. (2) IME 제출 플러시: Enter 제출을 두 번의 `setTimeout`으로 미뤄 마지막 한글 조합 글자가 반영된 뒤 제출한다(`deferSubmit`, opencode 방식). 추가로 여유 레이아웃 커서 열이 `│ `(2칸)인데 base를 3으로 잡아 1칸 오른쪽이던 가로 오프바이원을 고쳐, 소프트웨어 캐럿 칸과 하드웨어 커서(IME 조합 위치) 열을 일치시킨다(`next/tui.ts`) | `bun test next/tui.test.ts` 104 pass(캐럿 정렬·IME 플러시·캐럿 블록 열 검증 추가, 5회 반복 안정), `bun run test:next` 793 pass / 0 fail, `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과, PTY(100×30·40×10·120×40)에서 빈 입력·타이핑·한글 상태 모두 캐럿 블록 열 = 하드웨어 커서 열 일치 확인 |
| 2026-12-08 | working | 입력창 커서 행이 실제 입력 내용 줄보다 한 줄 위(상단 테두리 `╭─ 입력 ─` 줄)를 가리키던 오프바이원을 바로잡는다. 여유 레이아웃에서 입력 내용 줄은 화면 `height-1`행인데 `height-2`에 커서·입력 전용 재그리기를 해, 한글 IME 조합 글자(영문도 동일)가 테두리 줄에 표시됐다. full-frame 커서·`statusOnly`·`inputOnly`(`next/tui.ts`)를 모두 `height-1`로 통일 | `bun run test:next` 791 pass / 0 fail(행 번호 검증을 22→23으로 교정하고 커서 열도 함께 확인), `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과, 100×30·40×10·103×43 PTY에서 내용 행=커서 행=재그리기 행이 모두 일치함(각각 29/9/42)을 확인. 100×30 화면 재구성에서 `가나ab`가 내용 줄(29행)에, 커서도 29행 열10에 있음을 확인 |
| 2026-12-08 | working | 입력창에 한글(IME)을 입력할 때 조합 글자가 윗줄(상태줄)에 잠깐 비치던 문제를 고친다. 원인: 키 입력마다 전체 프레임을 `1;1`(HOME)에서 다시 그려, IME 조합 글자가 커서의 임시 위치(좌상단)에 잠깐 그려졌다(2초 주기 새로고침도 값 변화 없이 전체 재그리기를 했다). 입력 텍스트·커서만 바뀌고 레이아웃 지문(로그·홈·메뉴·뷰어·대화상자·상태·크기·사이드바)이 그대로면 입력 줄만 다시 그리는 `inputOnly` 재그리기를 추가하고(`next/tui.ts`), 전체 재그리기가 부분 재그리기보다 우선하도록 스케줄러를 고치며, 주기 새로고침은 실제 값이 바뀔 때만 `statusOnly`로 다시 그린다. 테스트 하네스에 ANSI 스트림을 격자로 재구성하는 `frame()`과 날것 출력 `raw()`를 둔다(`next/tui.test.ts`) | `bun run test:next` 791 pass / 0 fail(한글 IME 입력 전용 재그리기 테스트 추가), `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과, 80×24·103×43 PTY에서 첫 글자 이후 입력이 HOME·전체 지우기 없이 입력 줄(행 41/22)만 다시 그리고 커서 열이 full-frame과 일치함을 확인 |
| 2026-12-08 | working | 시작하자마자 개구리 홈이 사라지던 문제를 고친다. 원인: 사용자가 쓰던 전역 설정 `~/.croakcode/tui.json`을 데이터 디렉터리 전역(`~/.local/share/croakcode-next/tui.json`)과 다른 위치라 프로젝트 설정으로 잘못 분류해, 시작 직후 `(플러그인 건너뜀) … CROAKCODE_TRUST_PROJECT_PLUGINS=1` 경고 한 줄을 찍어 홈이 10ms 만에 꺼졌다. `~/.croakcode`를 전역 설정 위치로 함께 읽고 프로젝트 탐색 체인에서 제외하며(`next/tui-plugins.ts`), 런치패드 유지 조건을 "모든 로그가 `세션 시작:`"에서 "사용자/모델/도구/오류 대화가 없으면 유지"로 바꿔 플러그인 안내가 있어도 홈을 지우지 않게 한다(`next/tui.ts`) | `bun run test:next` 790 pass / 0 fail, `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과, 43×103 PTY로 시작 2.5초 추적에서 개구리·`based on opencode`·`╭─ 입력`이 t=0.1s부터 유지되고 `플러그인 건너뜀` 경고가 사라진 것 확인 |
| 2026-12-07 | working | TUI 룩을 옛 croakcode 쪽으로 기울인다(동작·레이아웃만 차용, `@opentui`/SolidJS 이식 아님). 새 `next/tui-legacy.ts`에 옛 홈(개구리+라벨 카드+소개+`based on opencode`), 대문자 구역 사이드바(`CroakCode <버전>` 하단), 상태줄(`상태 · peers · inbound · todos · 디렉터리:브랜치 · 버전`, 좁으면 모델→디렉터리→버전 순으로 축약), git 브랜치/`AGENTS.md`·`CLAUDE.md` 감지를 모은다. 런치패드를 세로 가운데 개구리 카드로, 입력 박스를 `╭─ 입력 ─`/`│ 예시 문구`/`╰─ Enter 전송 · …`로 바꾼다. 상태줄 필드만 바뀌면 한 줄만 다시 그려 깜빡임을 줄이고 커서를 입력 줄로 되돌린다. `tui.json` `sidebar: true` 기본 열기 옵션을 추가한다(`next/tui.ts`, `next/tui-legacy.ts`, `next/tui-config.ts`, `next/tui.test.ts`, `next/e2e-tui.py`) | `bun run test:next` 790 pass / 0 fail, `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과(개구리 로고·라벨 카드·입력 박스·`SESSION`/`Model`/`CONTEXT`/`CroakCode 0.7.1` 검사 추가), 80×24·100×30·120×40 PTY 렌더 확인 |
| 2026-12-07 | working | TUI 여유 레이아웃을 다듬는다. 80×24 이상에서 런치패드를 왼쪽 정렬(`◆ croakcode`·소개 문구·100칸 이상은 구분선과 2열 라벨 카드·최근 세션 3개 28자 제한), 입력을 `╭─ ❯`/`│ …`/`╰─ 힌트` 3줄 박스로 그린다. 본문 높이 계산에 입력 박스 1줄을 더하고 커서를 입력 줄(`height-2`, 열 4)로 옮겨 힌트가 화면 밖으로 밀리지 않게 한다. 역할 로그는 이어지는 줄에 직전 역할을 물려줘 `▌`/`│`/`·`/`!` 표식을 유지하고 diff 줄에도 표식을 붙인다. 상태줄의 중복 `◆` 표식을 없애고, 첨부 대기 수를 힌트 꼬리(`대기 N`)와 TUI 로그(`[이미지 첨부] … · 대기 N`)에 남긴다. e2e는 화면 폭에 덜 좌우되는 `대기 1/`·`· 대기 2` 텍스트로 검사한다(`next/tui.ts`, `next/tui.test.ts`, `next/e2e-tui.py`) | `bun run test:next` 790 pass / 0 fail, `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과, 80×24·100×30·120×40 PTY 렌더에서 입력 박스 하단 테두리·힌트가 마지막 줄에 보이는 것 확인 |
| 2026-12-07 | working | TUI P0 orientation을 추가한다. 새 로컬 세션 런치패드(모델·에이전트·세션·작업 경로·최근 세션 2개·단축키 힌트, `--no-launchpad`/`launchpad:false`), busy 상태줄의 요청/응답/도구 단계·경과 초·스피너, 입력줄 인라인 `/` 명령 메뉴(접두사 필터·Tab 채우기·Enter 실행), `?`/Ctrl+Alt+K which-key, `session_abort`(기본 Esc) 요청 중단, `(사용자)`/`(나)`/`(도구)`/`(오류)` 역할별 접두사 색상과 사용자 프롬프트 로그를 넣는다. `chatTurn`이 단계 콜백을 내보내 세션이 TUI 상태에 반영한다. 인라인 메뉴가 `/ls`를 `/skills`로 가로채지 않도록 접두사만 맞추고, `choices`가 없는 attach 원격 세션에서는 런치패드 최근 세션 조회를 건너뛴다. 실제 CLI가 남기는 `세션 시작:` 로그만 있을 때도 런치패드가 보이도록 예외 처리하고, 무인자 e2e 검사를 런치패드 기준으로 바꾼다(`next/tui.ts`, `next/tui-config.ts`, `next/chat.ts`, `next/session.ts`, `next/cli.ts`, `next/tui.test.ts`, `next/e2e-tui.py`) | `bun run test:next` 785 pass / 0 fail, `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과(attach 세션 헤더·exit 0 포함), 런치패드·세션 시작 로그 유지/다른 로그 숨김·슬래시 메뉴/Tab/Enter·`/ls` 비가로채기·원격 세션 무예외·단계별 상태줄·Esc 중단·슬래시 Esc 닫기 단위 테스트 통과 |
| 2026-12-09 | v0.7.1 | 실제 게이트 실행을 막던 클라이언트 버전과 모델 이름을 고치고 패치 버전을 올린다. 게이트 헤더가 배포 `VERSION` 대신 하드코딩된 `0.1.0`을 보내 HTTP 426으로 거부되던 문제를 `GATE_CLIENT_VERSION=VERSION`으로 수정하고, 설정의 `litellm-head/croak`에서 공급자 접두사를 떼어 게이트에는 `croak`만 보낸다. HTTP 오류 응답 본문도 300자까지 표시하며 버전을 `0.7.1`로 올린다(`next/gate.ts`, `next/chat.ts`, `next/version.ts`, `next/gate.test.ts`, `next/chat.test.ts`, `next/cli.test.ts`, `tests/next-release.test.mjs`, `README.md`) | `bun run test:next` 858 pass / 0 fail, `bun test ./next` 862 pass / 0 fail, 루트 181 pass / 0 fail, `node --test tests/next-release.test.mjs` 2 pass, `bun run build:next` 통과, PTY E2E 41개 검사 통과, 실제 게이트 `/v1/croak/models` 200·모델 `croak` 확인, `run --agent dev-main` 프롬프트 정상 응답(exit 0), TUI 세션 assistant 응답 저장 확인, v0.7.1 linux-x64 패키징·설치(`--version`=`0.7.1`) 확인. `v0.7.1` 태그 `release` CI run 48196237844 성공, 게시 자산 5개 아카이브+`SHA256SUMS`+`manifest.json`, 게시본 linux-x64 체크섬 OK·`--version`=`0.7.1`, GitHub latest·비prerelease 분류 확인 |
| 2026-12-07 | v0.7.0 | `v0.7.0` 태그를 게시해 `release` CI가 실제 `croakcode` 릴리스를 만들도록 한다(`.github/workflows/release.yml`, `next/version.ts`) | `release` run 47749994418 성공, 게시 자산 5개 아카이브+`SHA256SUMS`+`manifest.json`, `sha256sum -c` 전체 OK, 게시본 linux-x64 `--version`=`0.7.0`, 로컬 HTTPS 게이트에서 게시 자산 `install.sh` 설치·`debug agent dev-main` 확인, latest·비prerelease 분류 확인 |
| 2026-12-07 | distribution-switch | 기존 `croakcode` 배포를 `next/`로 전환한다. `next/version.ts`를 `0.7.0`으로 올리고 `build-release.sh`가 5개 타깃 `bin/croakcode[.exe]`를 만들며 `package-release.py`가 `config/`·`SHA256SUMS`·`manifest.json`(product `croakcode`)을 묶는다. `package:release`와 `v*` 태그 `release` CI를 추가하고, 설치본 `~/.croakcode` 전역 설정과 에이전트 정의를 읽으며 `uninstall`이 기존 `~/.local/share/croakcode` 실행 파일도 지운다(`next/version.ts`, `next/config.ts`, `next/agents.ts`, `next/uninstall.ts`, `scripts/build-release.sh`, `scripts/package-release.py`, `.github/workflows/release.yml`, `bunfig.toml`, `next/test-setup.ts`, `README.md`, 테스트) | `bun run test:next` 773 pass / 0 fail, `bun run test` 181 pass / 0 fail, `node --test tests/next-release.test.mjs` 2 pass / 0 fail, `package:release` 5개 아카이브 생성, 임시 HOME `install.sh`로 linux-x64 설치 후 `--version`=`0.7.0`·설정 파일 생성, 설치본 `~/.croakcode` 설정·에이전트 정의 로드 확인, 릴리스 바이너리 e2e TUI 전체 통과 |
| 2026-12-07 | dcb8a5c | deny 승인 규칙 편집 UI를 추가한다. 승인 대화상자의 프로젝트/워크스페이스/전역 항상 거부를 `approval_rules` deny로 저장하고, `/permissions deny <권한> <패턴> [--project\|--workspace\|--global]`와 TUI `/permissions` 대화상자에서 규칙을 지우거나 deny 추가 입력을 채운다(`next/session.ts`, `next/tui.ts`, 테스트) | `bun run test:next` 770 pass / 0 fail, `bun run build:next` 통과, deny 명령·승인 대화상자·TUI 대화상자 테스트 통과 |
| 2026-12-07 | 77270a0 | MCP roots 변경 알림을 추가한다. `roots.listChanged=true`를 알리고 `/workspaces add/remove` 뒤 연결된 모든 서버에 `notifications/roots/list_changed`를 보내며, 서버의 재요청에 갱신된 cwd·워크스페이스 목록을 돌려준다(`next/mcp.ts`, `next/session.ts`, 테스트) | `bun run test:next` 766 pass / 0 fail, `bun run build:next` 통과, stdio/HTTP/SSE 알림·roots 재요청 테스트 통과 |
| 2026-12-07 | dc71f56 | MCP sampling과 워크스페이스 설정 상속을 추가한다. MCP는 `sampling` 능력을 알리고 서버의 `sampling/createMessage`를 `ConnectMcpOptions.sample`→세션 `chat/completions` 호출로 처리해 텍스트·모델명·`endTurn`을 돌려주며, `systemPrompt`·메시지 content·`maxTokens`를 전달하고 콜백이 없으면 `-32601`로 거부한다. 일반 설정은 cwd→repo root(`.git`)까지 상위 디렉터리에서 읽어 상속하고 가까운 설정이 이긴다(`next/mcp.ts`, `next/session.ts`, `next/chat.ts`, `next/config.ts`, 테스트) | `bun run test:next` 764 pass / 0 fail, `bun run build:next` 통과, stdio/Streamable HTTP sampling 응답·sampling 능력·`maxTokens` 전달·워크스페이스 설정 상속/우선순위 테스트 통과 |
| 2026-12-07 | working | ACP 구조화 승인, 웹 승인 배너·세션 중단/삭제, TUI `/revert`, `@경로` 파일 내용 첨부, MCP roots를 추가한다. ACP는 한 번/세션/프로젝트/워크스페이스/전역/거부 선택지를 보내고 저장 가능한 규칙은 기존 승인 저장소에 영속한다. 웹은 대기 승인을 배너로 보여 주고 `/permission/:id/reply`·`/session/:id/abort`·`DELETE /session/:id`를 호출한다. TUI `/revert`는 `Session.turns()`/`revertTo()`로 선택한 사용자 턴까지만 남기고, `@파일`은 제출 시 내용 블록으로 확장하되 작업 디렉터리 밖을 가리키는 심볼릭 링크는 첨부하지 않는다. MCP는 `initialize`에 roots 능력을 알리고 stdio·Streamable HTTP·SSE에서 `roots/list`·`ping`에 응답하며 기본 루트는 cwd다(`next/acp.ts`, `next/web.ts`, `next/session.ts`, `next/tui.ts`, `next/mcp.ts`, 테스트) | `bun run test:next` 761 pass / 0 fail, `bun run build:next` 통과, ACP 승인 선택지/영속·웹 승인 API·`/revert` 턴 목록/선택·`@` 파일 첨부/심볼릭 링크 차단·stdio/HTTP/SSE roots 응답 테스트 통과 |
| 2026-12-07 | v0.1.0-next | `v0.1.0-next` 태그로 실제 릴리스를 공개하고, next 채널이 기존 릴리스의 latest를 가리지 않도록 GitHub Release를 prerelease로 만든다(`.github/workflows/next-release.yml`, 문서) | `next release` run 47728535947 성공(39s), 5개 아카이브+`SHA256SUMS`+`manifest.json` 첨부, 게시본 linux-x64 체크섬 OK·설치 후 `--version` = `0.1.0-next`, 기존 `croakcode` 보존. `v0.1.0-next`를 `gh release edit --prerelease`로 재분류 |
| 2026-12-07 | next-release | `next` 전용 비파괴 릴리스 경로를 추가한다. `next/version.ts` 단일 버전, `scripts/package-next-release.py`(Bun compile 5개 타깃, tar.gz/zip, `SHA256SUMS`, `croakcode-next` manifest), `scripts/install-next.sh`(`~/.local/share/croakcode-next`와 `~/.local/bin/croakcode-next`만 설치), `package:next`/`install:next` 스크립트, `next release` CI(태그 시 GitHub Release)를 추가하고 기존 upstream `croakcode` 릴리스/설치 경로는 유지한다(`next/version.ts`, `next/cli.ts`, `next/update.ts`, `scripts/package-next-release.py`, `scripts/install-next.sh`, `.github/workflows/next-release.yml`, `tests/next-release.test.mjs`, 문서) | `bun run test:next` 754 pass / 0 fail, `bun run test` 180 pass / 0 fail, `bun run build:next` 통과, `node --test tests/next-release.test.mjs` 통과, `bun run package:next` 5개 타깃 아카이브 생성, 임시 HOME 대상 `install-next.sh` 설치·`--version` 실행, 기존 `croakcode` 보존·체크섬 거부·windows zip 거부 확인 |
| 2026-12-07 | tui-plugin-runtime | TUI 플러그인 런타임 API를 확장한다. `api.kv`(플러그인 id별 JSON 영속), `api.event.on`(세션 이벤트 타입/`*` 구독), `api.state`(세션 메시지·상태·todo·diff·permission·question·lsp·mcp), `api.client.session`(`children`/`abort`/`prompt(Async)`), `api.route`(current 세션 바인딩·register/navigate), `api.lifecycle.signal`·`onDispose` 해제, 업스트림 TUI Message 모양의 메시지·Part 스냅샷, 승인 큐 기반 `permission` 상태를 구현한다. JSX 다이얼로그는 받기만 하는 no-op이다. 세션은 idle/busy 전환, 턴 오류, `session.idle`/`session.deleted`, chat `message.updated`/`message.part.updated`를 `onPluginEvent`로 TUI 로더에 전달하고, `tui.start`가 현재 세션 접근자를 `bindState`로 연결한다(`next/tui-plugins.ts`, `next/session.ts`, `next/tui.ts`, `next/cli.ts`, 테스트) | `bun run test:next` 754 pass / 0 fail, `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과, kv 영속·이벤트 구독/해제·state 바인딩/프롬프트·lifecycle abort·세션 이벤트/스냅샷 테스트 통과 |
| 2026-12-07 | tui-plugin-loader | `tui.json` TUI 플러그인 로더를 추가한다. 전역(데이터 디렉터리 또는 `CROAKCODE_TUI_CONFIG`)·프로젝트 `.croakcode/tui.json(c)`의 `plugin` 배열을 읽어 `configPlugin`으로 상대 경로를 절대화하고 TUI 엔트리를 import한 뒤 `tui(api, options)`를 호출한다. `keymap.registerLayer({commands})`의 `slashName` 명령을 TUI 입력에서 실행하되 세션이 직접 처리하는 이름은 세션을 우선하고, `slots.register`를 수집하고 `sidebar_content` 텍스트를 사이드바에 렌더한다(프롬프트/footer 슬롯은 등록만, 슬롯은 세션마다 한 번 평가). 프로젝트 플러그인은 `CROAKCODE_TRUST_PROJECT_PLUGINS=1`일 때만 로드하고 id 중복은 한 번만, 모듈/엔트리 오류는 로그로 남긴다. CLI의 새 세션·attach TUI 양쪽에 연결하고 종료 시 `lifecycle.onDispose` 정리를 실행한다(`next/tui-plugins.ts`, `next/tui.ts`, `next/session.ts`, `next/cli.ts`, `next/config.ts`, 테스트) | `bun run test:next` 748 pass / 0 fail, `bun run build:next` 통과, 플러그인 명령·슬롯 수집/렌더, 세션 명령 우선, 신뢰 옵트인·중복 id·오류 격리, 사이드바 슬롯 테스트 통과 |
| 2026-12-04 | tui-fork-table | TUI 메시지 포크와 마크다운 표 렌더링을 추가한다. `/fork [메시지 번호]`는 현재 이력을 그 지점까지 새 세션 id로 복제해 `parent_id`를 남기고, TUI/REPL 호스트는 새 이력 저장소와 세션을 다시 띄운다. 마크다운 표는 셀을 `│`로 이어 렌더링하고 구분선 다음 행을 헤더로 강조하며 표 구분선은 `─`로 표시한다(`next/session.ts`, `next/cli.ts`, `next/tui.ts`, 테스트) | `bun run test:next` 736 pass / 0 fail, `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과, `/fork` 복제·호스트 알림과 표 셀/헤더 렌더링 테스트 통과 |
| 2026-12-04 | croak-hardening | `/croak` 영속·재시도·원격 답변: 요청·대상 상태를 세션 이름별 파일에 원자적으로 저장하고 시작 시 미완료 대상을 오류로 복구하며 `/rename`을 따라 옮긴다. 응답 75초 제한과 `/croak retry`(실패 대상만 재전송)를 추가하고, `POST /session/:id/croak`가 활성 세션이면 busy, 아니면 저장 이력으로 도구 없는 답변을 만들며 attach가 로컬 받은편지함 질문을 이 API로 답한다(`next/croak.ts`, `next/session.ts`, `next/server.ts`, `next/attach.ts`, `next/tui.ts`, 테스트) | `bun run test:next` 734 pass / 0 fail, `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과, croak 재시작/rename 영속·retry·원격 답변 API·attach 받은편지함·TUI view 테스트 통과 |
| 2026-12-04 | croak-broadcast | `/croak` 세션 브로드캐스트: 살아 있는 다른 로컬 세션에 질문을 보내고 각 세션이 도구 없이 현재 맥락으로 자동 답변한다. peer 메시지에 `kind`/`requestID`를 실어 요청·응답을 연결하고, `/croak view`·`cancel`·`on|off`·`clear`와 TUI 명령 팔레트 항목을 추가한다. 자동 응답은 동시에 하나만 실행하며 busy/시간 초과/오류/수신 거부를 요청자에게 답하고, 질문은 32,000자로 제한한다(`next/peers.ts`, `next/session.ts`, `next/tui.ts`, 테스트) | `bun run test:next` 729 pass / 0 fail, `bun run build:next` 통과, `/croak` 브로드캐스트·자동 답변 수집·`/croak view`·`/croak off`·수신 거부·대상/상태 표시 테스트 통과 |
| 2026-12-04 | standalone-templates | `init`/`review` 내장 명령 템플릿을 `upstream/`에서 `next/templates/`로 복사해 소스 수준 upstream 의존을 없앴다. 두 템플릿은 원본과 바이트 동일하며 `build:next`가 `next/`만으로 컴파일된다(`next/commands.ts`, `next/templates/`) | `bun run test:next` 725 pass / 0 fail, `bun test ./next/commands.test.ts` 16 pass / 0 fail, `bun run build:next` 통과, vendored 템플릿 `cmp` 일치 |
| 2026-12-04 | attach-remote-events | attach가 서버 SSE `/event`를 소비해 새 메시지·세션 상태·승인 요청을 실시간 반영한다. 서버 승인 요청은 `approve` 콜백으로 TUI 대화상자에 연결하고, 콜백이 없으면 `/permissions`·`/approve`·`/deny` REPL 명령으로 응답한다. `/undo`·`/redo`는 서버 세션 명령으로 실행하며, 서버가 `redoStacks`로 되돌리기 스택을 요청 사이에 보관해 파일 스냅샷까지 이어 간다. 성공한 실행 뒤 `session.status idle` 이벤트도 발행한다(`next/attach.ts`, `next/server.ts`, `next/session.ts`, `next/cli.ts`, 테스트) | `bun run test:next` 725 pass / 0 fail, `bun run build:next` 통과, attach SSE 실시간·승인 콜백/수동 승인·undo/redo 테스트 통과 |
| 2026-12-04 | attach-remote-compact-image | attach 원격 세션에서 `/compact [초점]`을 서버 세션 명령으로 실행하고, TUI Ctrl+V·`attach()` 이미지를 다음 프롬프트의 file 파트(data URL)로 전송한다. 메시지당 4개 제한·전송 실패 시 대기 복원·세션 전환 시 대기 이미지 초기화. v2 `POST /api/session/:id/compact`의 204 no-op을 실제 이력 압축으로 바꿨다(`next/attach.ts`, `next/server.ts`, 테스트) | `bun run test:next` 721 pass / 0 fail, attach compact·이미지 전송/제한·v2 compact 요약 테스트 통과 |
| 2026-12-04 | github-app-posting | GitHub App 토큰 교환과 결과 게시를 구현한다. OIDC 토큰으로 `exchange_github_app_token[_with_pat]`을 호출하고 `github run`이 마지막 assistant 본문을 이슈 코멘트로 올리며, `--create-pr`/`--head`/`--base`/`--title`로 열린 PR을 찾거나 새 PR을 만든다. 워크플로 기본 명령은 `github run --comment`, 권한에 `id-token: write`를 넣는다(`next/github.ts`, `next/cli.ts`, `next/github.test.ts`, `next/cli.test.ts`) | `bun run test:next` 721 pass / 0 fail, github 단위 11 pass·CLI 게시 e2e 테스트 통과 |
| 2026-12-04 | project-switch-store-close | 프로젝트 전환 시 첫 전환 뒤 이전 세션 저장소를 `closed`로 마감하도록 `launchSession`에 `onSwitchAway` 훅을 연결하고, GOAL의 프로젝트 전환·승인 단축키(`y/a/p/w/g/n`) stale 문구를 정리한다(`next/cli.ts`, `next/GOAL.md`, 테스트) | `bun run test:next` 721 pass / 0 fail, 이전 store `closed` 테스트가 수정 전 타임아웃·수정 후 통과 |
| 2026-12-04 | project-switch-workspace-approval | TUI 프로젝트 전환과 워크스페이스 승인 규칙을 추가한다. `/projects`가 등록된 프로젝트 선택 대화상자를 열고 선택 시 `launchSession`이 현재 TUI/세션을 닫은 뒤 대상 worktree의 새 이력 저장소로 세션을 다시 띄우며, REPL은 `/projects switch <id>`를 지원한다. 승인 대화상자는 현재 세션이 등록된 워크스페이스 안에 있을 때 '이 워크스페이스에서만 항상 허용(w)'을 보여 주고 `ws:<디렉터리>` 범위로 저장하며, `/permissions`가 `[워크스페이스]` 표시와 `clear workspace`를 지원한다(`next/session.ts`, `next/tui.ts`, `next/cli.ts`, `next/store.ts`, `next/project.ts`, 테스트) | `bun run test:next` 705 pass / 0 fail, `bun run build:next` 통과, 프로젝트 전환 대화상자/`/projects switch`·워크스페이스 규칙 저장/재사용/다른 프로젝트 미적용·`/permissions` 워크스페이스 표시·대화상자 w 단축키 테스트 통과 |
| 2026-12-04 | project-workspace-global-approval | 프로젝트/워크스페이스 레지스트리와 전역 승인 규칙을 추가한다. `project`/`workspace` 테이블에 git worktree·remote·추가 디렉터리를 저장하고 세션 시작 시 현재 디렉터리를 자동 등록하며, `/projects`·`/workspaces [list\|add <경로>\|remove <id>]`와 `GET /project[/current]`·`POST /project/init`·`GET/POST /project/:id/workspace`·`DELETE /project/:id/workspace/:wid`·`GET/POST /project/:id/session`을 제공한다. 승인 대화상자에 모든 프로젝트에서 항상 허용(g)을 추가해 `approval_rules`의 `*` 범위에 저장하고 `/permissions`가 `[전역]`/`[프로젝트]`를 구분해 `clear global`을 지원하며, 같은 permission/pattern은 프로젝트 규칙이 전역을 덮는다(`next/project.ts`, `next/store.ts`, `next/session.ts`, `next/tui.ts`, `next/server.ts`, 테스트) | `bun run test:next` 700 pass / 0 fail, `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과, 프로젝트 worktree/remote 식별·워크스페이스 추가/삭제·프로젝트 세션 API·전역 승인 다른 프로젝트 재사용·프로젝트 규칙 우선·`/permissions` 범위/`clear global`·대화상자 g 단축키 테스트 통과 |
| 2026-12-04 | approval-rules | 프로젝트 단위 승인 규칙을 영속화한다. 승인 대화상자에 프로젝트 전체 허용(p)을 추가하고, 도구·셸·MCP·플러그인 요청의 permission/pattern을 `sessions.db` `approval_rules`에 cwd별로 저장해 새 세션에서 자동 적용한다. `/permissions [list\|remove <id>\|clear]`로 조회·삭제하며 설정의 명시적 allow/deny가 저장 규칙보다 우선한다(`next/store.ts`, `next/permissions.ts`, `next/session.ts`, `next/tui.ts`, 테스트) | `bun run test:next` 690 pass / 0 fail, `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과, 프로젝트 전체 허용 새 세션 재사용·셸 규칙·설정 deny 우선·`/permissions` 관리·대화상자 p 단축키 테스트 통과 |
| 2026-12-04 | approval-ux | 전용 승인 대화상자를 추가한다. 세션의 `approve` 옵션이 도구·셸·MCP·플러그인·위임 권한 요청을 구조화된 `ApprovalRequest`로 넘기고, TUI는 한 번 허용/세션 전체 허용/거부를 기본 거부 선택·y/a/n 단축키·요청 큐로 처리한다. 세션 전체 허용은 메모리에만 두며, Esc/종료 시 대기 승인을 거부로 정리한다. 전용 UI가 없으면 기존 텍스트 승인으로 되돌아가고 `--dangerously-skip-permissions`는 계속 자동 승인한다(`next/session.ts`, `next/tui.ts`, `next/cli.ts`, 테스트) | `bun run test:next` 683 pass / 0 fail, `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과, 승인 콜백·세션 전체 허용 재사용·대화상자 기본 거부/단축키/큐/Esc 거부 테스트 통과 |
| 2026-12-04 | delegation-effective-authority | 세션 루트 run을 시작·종료해 1세션 1활성 run을 보장하고, 위임 실행 권한을 정책∩principal∩부모 run∩모든 grant 경로∩scope의 교집합으로 계산한다. capability를 `{permission,pattern,action}` 규칙으로 확장하고 grant에 scope/constraint를 저장해 deny/ask/allow 상승과 범위·제약 약화를 발급 시 차단하며, 실행 직전 `taskAuthorityDecision`으로 fail-closed 검사한다. 세션은 도구 인자에서 패턴·경로를 뽑아 deny/ask를 처리한다(`next/tasks.ts`, `next/store.ts`, `next/session.ts`, 테스트) | `bun run test:next` 678 pass / 0 fail, `bun run build:next` 통과, 세션 run 수명주기·run/grant/scope 교집합·ask·scope/constraint 상승 거부·규칙 상승 거부 테스트 통과 |
| 2026-12-04 | principal-grant-lifecycle | 위임 principal과 grant 수명주기를 구현한다. `agent_principals` 발급·owner 사슬 검증, grant `capabilities`/`expires_at`/`parent_grant_id` 기록, capability 부분집합 강제(상승 거부), 부모 만료를 넘지 않는 자식 grant, 실행 직전 principal·grant·capability 검사, `revokePrincipal`/`revokeTaskPrincipal`의 연쇄 폐기(하위 grant·run aborted·task cancelled)와 `/tasks revoke` 명령, 감사 `principal.created`/`principal.revoked`/`grant.issued`/`grant.expired` 및 `principal_id` 컬럼을 추가한다(`next/tasks.ts`, `next/store.ts`, `next/session.ts`, `next/server.ts`, 테스트) | `bun run test:next` 675 pass / 0 fail, `bun run build:next` 통과, principal 발급·폐기 연쇄·grant 만료/재개 차단·capability 제한/상승 거부·`/tasks revoke` 테스트 통과 |
| 2026-12-04 | run-grant-registry | 위임마다 실행 run과 grant를 발급해 `agent_runs`·`delegation_grants`에 영속하고, 부모 태스크 run에 연결한다. 종료·재개 시 run/grant 상태를 갱신하고 감사 행에 run/부모 run/grant를 남기며 `/tasks show`·원격 상세에 노출한다(`next/tasks.ts`, `next/store.ts`, `next/session.ts`, `next/server.ts`, 테스트) | `bun run test:next` 671 pass / 0 fail, `bun run build:next` 통과, run/grant 발급·부모 연결·상태 전이·감사 링크 테스트 통과 |
| 2026-12-04 | run-policy-audit | 결과 전달 가드를 즉시 부모 run(태스크)의 세션 기준으로 바꾸고, 감사 시점의 정책 리비전을 `task_audit`에 남긴다. 중첩 태스크 전달/부모 없음 거부와 정책 해시 표시·변경 감지를 테스트한다(`next/tasks.ts`, `next/policy.ts`, `next/store.ts`, `next/session.ts`, 테스트) | `bun run test:next` 671 pass / 0 fail, `bun run build:next` 통과, 중첩 deliverable·정책 리비전 테스트 통과 |
| 2026-12-04 | principal-audit | 하위 도구 감사에 실행 에이전트(principal)를 남기고, 게이트가 검증한 permit의 nonce를 `permit.verified` 이벤트로 기록한다. `authorizeTool`이 검증된 payload를 돌려주도록 바꾸고 `/tasks`·원격 상세에 principal/nonce를 표시하며, 하위 LSP도 nonce 재사용을 막는다(`next/tasks.ts`, `next/store.ts`, `next/session.ts`, `next/gate.ts`, 테스트) | `bun run test:next` 671 pass / 0 fail, `bun run build:next` 통과, `permit.verified`·`principal=explorer`·`nonce=` 노출 테스트 통과 |
| 2026-12-04 | permit-nonce | 세션 도구 실행의 게이트 permit nonce를 `nonces` 테이블에 원자적으로 기록해 같은 permit의 재사용을 거부한다. 기존 `() => true` 클레임을 `claimNonce`로 바꾸고 만료 행을 정리한다(`next/store.ts`, `next/session.ts`, 테스트) | `bun run test:next` 671 pass / 0 fail, `bun run build:next` 통과, nonce 최초 허용/재사용 거부 테스트 통과 |
| 2026-12-04 | remote-task-api | 원격 태스크 조회·취소를 추가한다. `GET /session/:id/tasks`·`GET /session/:id/tasks/:taskId`는 태스크 요약/결과와 감사를 돌려주되 프롬프트·하위 대화는 노출하지 않고, `POST /session/:id/tasks/:taskId/cancel`은 실행 중인 세션의 하위 태스크를 취소한다. attach는 `/tasks [list\|show <id>\|cancel <id>]`로 같은 API를 쓴다. 서버 세션은 `taskParentID`로 URL 세션 id를 태스크 부모 id에 써서 API 조회와 맞춘다(`next/server.ts`, `next/session.ts`, `next/attach.ts`, 테스트) | `bun run test:next` 667 pass / 0 fail, `bun run build:next` 통과, 원격 목록/상세/404/409·attach 조회/취소 오류 테스트 통과 |
| 2026-12-04 | task-deliverable | 위임 결과 전달 가드(CX-03)를 추가한다. `taskDeliverable(taskId, sessionId)`가 태스크를 위임한 세션에만 결과 전달을 허용하고, 위반 시 태스크를 `failed`로 끝내며 감사에 `not_deliverable`을 남긴다(`next/tasks.ts`, `next/session.ts`, 테스트) | `bun run test:next` 664 pass / 0 fail, `bun run build:next` 통과, 위임 세션/다른 세션/없는 태스크 전달 가드 테스트 통과 |
| 2026-12-04 | task-phase4 | 위임 Phase 4: `tasks`·`task_audit` 테이블과 `next/tasks.ts`로 태스크·대화·결과를 영속화하고, `task_id`로 같은 세션·같은 역할의 하위 대화를 재개한다. `background: true`는 부모 턴을 막지 않고 실행하며 완료·실패·취소 결과를 다음 턴 시스템 프롬프트에 한 번 알린다. `/tasks [list\|show <id>\|cancel <id>]`와 TUI `/tasks` 대화상자·팔레트를 추가하고, 세션 종료·`/abort`가 실행 중 태스크를 취소한다. 하위 도구 allow/deny/ask 결정을 감사하되 프롬프트·도구 인자·출력은 저장하지 않는다(AU-INV-3). `next/tasks.ts`, `next/store.ts`, `next/session.ts`, `next/tui.ts`, 테스트 | `bun run test:next` 663 pass / 0 fail, `bun run build:next` 통과, 태스크 영속·감사·`task_id` 재개·백그라운드 완료 알림/1회 주입·`/tasks cancel`·TUI `/tasks` 대화상자 테스트 통과 |
| 2026-12-03 | e2e-tui-width | E2E PTY 크기를 120x40으로 고정한다. 기본 80열에서는 attach 세션 헤더의 세션 id가 잘려 `attach 세션 헤더` 검사가 상시 실패했다(`next/e2e-tui.py`) | `bun run test:e2e-tui` 전체 통과 |
| 2026-12-04 | `e88297f` | 업스트림에만 있던 CLI 3개를 연결한다. `generate`는 serve API의 OpenAPI 3.1 문서와 `x-codeSamples`를 출력하고(`next/openapi.ts`), `console`은 device-code 로그인·계정 저장(0600)·조직 조회/전환/열기/로그아웃(`next/console.ts`), `tui-thread`는 프로젝트 경로·`--continue/--session/--fork`·첫 프롬프트·`--dangerously-skip-permissions`를 받는 TUI 별칭이고, 명령이 아닌 첫 인자도 업스트림 `$0 [project]`처럼 기본 TUI 경로로 전달된다. `session`/`resume`에도 `--prompt`와 자동 승인 옵션을 추가했다(`next/cli.ts`, `next/session.ts`, 테스트) | `bun run test:next` 658 pass / 0 fail, `bun run test` 179 pass / 0 fail, `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과, `generate` 문서/코드샘플·`console` 로그인→조직 전환/열기/로그아웃·`tui-thread` 도움말/검증 테스트 통과 |
| 2026-12-04 | tui-copy | TUI 메시지 복사 액션: `/copy`(기본 전체), `/copy last`(마지막 assistant), `/copy all`을 클립보드로 복사하고 `messages_copy`/`session_copy` 키바인드(기본 `none`)와 팔레트 항목을 추가한다. 세션은 마크다운 헤더·메시지 순번·도구 호출을 포함한 `transcriptText()`와 `lastAssistantText()`를 공급하며, 비TUI `/copy`는 같은 본문을 출력한다(`next/tui.ts`, `next/tui-config.ts`, `next/session.ts`, 테스트) | `bun run test:next` 652 pass / 0 fail, `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과, `/copy` 기본/last/all·잘못된 인자·키바인드·세션 트랜스크립트 테스트 통과 |
| 2026-12-04 | tui-dialogs | TUI 공급자·세션·상태 대화상자: `/providers`는 게이트 로그인과 플러그인 공급자 자격 증명 상태를 보여 주고 게이트 선택 시 `/login`을 실행한다. `/sessions`는 최근 세션을 골라 읽기 전용 타임라인 뷰어로 열고, `/status`는 세션·모델·토큰·비용·MCP·LSP·수정 파일을 읽기 전용으로 보여 준다. 세션 선택 목록은 `Session.choices()`가, 타임라인 텍스트는 `Session.historyView()`가 공급한다(`next/tui.ts`, `next/session.ts`, 테스트) | `bun run test:next` 646 pass / 0 fail, `bun run build:next` 통과, 공급자 로그인·세션 뷰어·상태 대화상자·세션 공급자 목록 테스트 통과 |
| 2026-12-04 | upgrade | `upgrade` CLI: 게이트 `/download/manifest.json`을 확인하고 1시간 캐시·실패 시 캐시 대체를 적용한다. 설치본은 아카이브 크기·SHA-256·tar 경로 안전성·실행 파일/설정 구성을 검증한 뒤 잠금·임시 파일·백업으로 원자적으로 교체하고 실패 시 롤백한다. `--check`/`--json` 지원, 릴리스 설치본에서만 동작한다(`next/update.ts`, `next/cli.ts`, 테스트) | `bun run test:next` 642 pass / 0 fail, `bun run build:next` 통과, 버전 비교·매니페스트/플랫폼 검증·캐시/오프라인 대체·설치/체크섬 실패/설치 위치 거부 테스트 통과 |
| 2026-12-04 | tui-palette | TUI 명령 팔레트: `/palette`와 Ctrl+G로 주요 슬래시 명령 목록을 열고 선택한 명령을 입력줄에 채운다. 기존 대화상자 이동·선택 키를 재사용하고 `palette_open` 키바인드를 추가한다(`next/tui.ts`, `next/tui-config.ts`, 테스트) | `bun run test:next` 642 pass / 0 fail, `bun run build:next` 통과, `bun run test:e2e-tui` 전체 통과, 팔레트 열기/선택/입력 삽입·Ctrl+G 테스트 통과 |
| 2026-12-04 | uninstall | `uninstall` CLI: 데이터·설정·캐시·상태 디렉터리와 설치본 실행 파일을 제거 대상으로 계산하고 `--keep-config`·`--keep-data`·`--binary`·`--dry-run`·`--force`를 지원한다. 홈·루트 같은 위험 경로는 건너뛰고 비TTY에서는 `--force` 없이 거부하며 크기를 표시한다(`next/uninstall.ts`, `next/cli.ts`, 테스트) | `bun run test:next` 642 pass / 0 fail, `bun run build:next` 통과, 데이터/설정/캐시/상태·설치본 판별·유지/안전 경로·dry-run CLI 테스트 통과 |
| 2026-12-03 | tui-dialog | TUI에 목록 대화상자를 추가한다. `/agents`·`/model`·`/skills`·`/mcp`는 세션 `choices()`에서 현재 항목(`*`)과 설명을 받아 선택하면 각각 역할/모델 적용, 스킬 입력 삽입, MCP 재연결로 이어지고, `/theme`은 내장·사용자 테마를 즉시 적용한다. ↑/↓·j/k·PageUp/PageDown·휠·Enter·Esc를 지원하고 which-key에 대화상자 키를 싣는다(`next/tui.ts`, `next/tui-config.ts`, `next/session.ts`, 테스트) | `bun run test:next` 625 pass / 0 fail, `bun run build:next` 통과, 역할 선택 적용·모델 현재 표시/선택·스킬 입력 삽입·테마 전환/닫기·MCP 재연결 대화상자 테스트 통과 |
| 2026-12-03 | tui-markdown | TUI 로그를 마크다운으로 렌더링한다. 여러 줄 `writeLine`을 줄 단위로 나누고 `(나)` 접두사를 유지한 채 제목·굵게·인라인 코드·링크·인용·목록·구분선을 스타일링하며, 코드 펜스 안은 마크다운 기호를 보존하고 키워드·문자열·숫자·주석을 단순 정규식으로 강조한다. `TuiOptions.color`로 테스트에서 색상 모드를 고정한다(`next/tui.ts`, 테스트) | `bun run test:next` 619 pass / 0 fail, `bun run build:next` 통과, 여러 줄 분리·마크다운 기호 렌더링·코드 펜스 보존·색상 강조 테스트 통과 |
| 2026-12-03 | tui-file-mention | TUI 입력에서 `@` 뒤 질의로 프로젝트 파일 후보를 최대 6개 보여 주고(파일명 시작/포함/경로 순), 방향키 선택·Tab/Enter 삽입·Esc 닫기를 지원한다. 삽입은 `@경로 ` 텍스트이며 파일 목록은 1.5초 캐시하고 cwd가 바뀌면 다시 읽는다(`next/tui.ts`, 테스트) | `bun run test:next` 615 pass / 0 fail, `bun run build:next` 통과, 후보 표시·필터·Tab/화살표 삽입·Esc 닫기 테스트 통과 |
| 2026-12-03 | agent-create | `agent create` CLI: `--description` 필수, `--name`·`--path`·`--mode`·`--permissions/--tools`를 지원하고 기본 `.croakcode/agents`에 upstream 형식 markdown을 만든다. 기존 파일은 덮어쓰지 않으며 설명에서 안정적인 이름을 만들고, 로더가 `permission:` 중첩 맵의 deny/ask를 next 도구로 펼친다(`next/agents.ts`, `next/cli.ts`, 테스트) | `bun run test:next` 612 pass / 0 fail, `bun run build:next` 통과, 생성·목록 반영·중복 거부·권한 파싱·모드/권한 검증 테스트 통과 |
| 2026-12-03 | session-model-title | 첫 사용자 턴 뒤 모델에 사용자·도우미 발췌를 보내 한 줄 제목을 요약시키고, 15초 타임아웃·오류 시 첫 사용자 문장으로 대체한다. 제목 요청은 도구·플러그인 이벤트 없이 별도 요청으로 보내 대화 이력을 건드리지 않으며 CLI run·session/resume·서버·ACP 세션에 연결한다(`next/session.ts`, `next/cli.ts`, `next/server.ts`, `next/acp.ts`, 테스트) | `bun run test:next` 607 pass / 0 fail, `bun run build:next` 통과, 모델 요약 제목·요약 실패 대체·기존 첫 메시지 제목/저장 제목 유지 테스트 통과 |
| 2026-12-03 | stats-projects | `stats`에 cwd별 프로젝트 집계와 `--project <경로>` 필터를 추가한다. 프로젝트별 세션·메시지·실행·토큰·비용·도구·모델을 `stats --json`의 `projects`에 담고, 표 출력에도 프로젝트 요약 줄을 낸다(`next/store.ts`, `next/cli.ts`, 테스트) | `bun run test:next` 605 pass / 0 fail, `bun run build:next` 통과, cwd별 집계·프로젝트 필터·CLI JSON/표 테스트 통과 |
| 2026-12-03 | session-auto-title | 세션 자동 제목: 첫 사용자 턴이 끝나면 메시지 텍스트에서 한 줄 제목을 만들어 `sessions.db`의 `title` 컬럼에 저장하고 TUI 사이드바·`session list`·v2 세션/export·fork·legacy `session.title` mirror에 반영한다. 저장된 제목이 있으면 자동 생성을 건너뛰고, `/title [제목]`으로 수동 변경한다. 새 세션 생성 API의 제목도 같은 컬럼에 저장하며 서버 검색은 id·title·cwd를 본다(`next/session.ts`, `next/store.ts`, `next/legacy_write.ts`, `next/server.ts`, `next/cli.ts`, `next/tui.ts`, 테스트) | `bun run test:next` 604 pass / 0 fail, `bun run build:next` 통과, 첫 턴 자동 제목·`/title` 수동 변경·저장 제목 유지·store/export/fork/list 제목·search title·TUI 사이드바 제목 테스트 통과 |
| 2026-12-03 | context-compaction | 맥락 한도와 자동 압축 설정: `croakcode.json`/`opencode.json`의 `contextLimit`이 `252K`/`1M`/숫자를 받아 모델 메타데이터 한도보다 우선하고, `compaction.auto`(기본 true)·`compaction.at`(0~1 또는 `80%`, 기본 0.8) 비율을 넘으면 성공 턴 뒤 자동 압축한다. 세션 중에는 `/context [한도] [비율]`로 한도/비율을 바꾸고, `/context auto on|off`, `/context reset`으로 자동 압축과 설정값 복귀를 제어한다. 실패 턴·이미 진행 중인 압축은 건너뛰고 사이드바와 같은 토큰 합계를 쓴다(`next/config.ts`, `next/session.ts`, `next/session.test.ts`, `next/config.test.ts`) | `bun run test:next` 601 pass / 0 fail, `bun run build:next` 통과, 252K/1M 파싱·잘못된 비율 무시·자동 압축 실행/임계 미달/auto=false·contextLimit 우선·`/context` 런타임 적용/reset 테스트 통과 |
| 2026-12-03 | tab-agent-cycle | Tab 역할 전환과 on/off: TUI `agent_cycle` 키바인드(기본 `tab`)가 `Session.cycleAgent`로 subagent를 건너뛰고 primary/all 역할을 순환한다. `tui.json` `agentCycle: false` 또는 `keybinds.agent_cycle: "none"`이면 Tab이 입력 문자로 남는다. which-key에서도 비활성 항목을 숨긴다(`next/tui.ts`, `next/tui-config.ts`, `next/session.ts`, 테스트) | `bun run test:next` 601 pass / 0 fail, `bun run build:next` 통과, Tab 순환·비활성 시 입력 유지·순환 순서/역방향·subagent 제외 테스트 통과 |
| 2026-12-03 | file-snapshot-undo | `/undo`/`/redo`가 대화 이력과 함께 도구가 바꾼 파일도 되돌린다. 사용자 턴마다 첫 변경 전 파일 상태를 `snapshots/<영속 세션 id>.json`(cwd 일치 시에만 적용, 50턴/8MB 제한)에 원자적으로 저장하고, `write`·`edit`·`apply_patch`(이동 포함)의 대상 경로를 수집한다. 재개 세션은 DB 세션 id를 스냅샷 키로 넘겨 프로세스를 다시 열어도 undo가 이어진다. undo는 이후 턴 스냅샷을 최신 턴부터 복원하고 그 턴에서 새로 만든 파일은 지우며, redo용으로 현재 파일 상태를 따로 보관한다. cwd 밖·비밀 경로·심볼릭 링크는 기존 fsafe 검증으로 거부하고 바이너리/쓰기 상한(64KiB) 초과 파일은 건너뛴다. `/compact`는 턴 번호가 바뀌므로 스냅샷을 비운다(`next/snapshot.ts`, `next/session.ts`, 테스트) | `bun run test:next` 590 pass / 0 fail, `bun run build:next` 통과, 기존 파일 복원·새 파일 삭제·redo 재적용·재시작 후 undo·턴 스냅샷 영속/cwd 불일치·경로/바이너리 제한 단위 테스트 통과 |
| 2026-12-03 | mcp-hardening | MCP 보안·견고성 후속: 프로젝트 설정 탐색을 repo root에서 멈추고 repo 밖·world-writable 경로는 `unsafe`로 건너뛴다. 인증 저장소는 파일 잠금(오래된 lock 회수)으로 read-modify-write를 보호하고 원자적으로 쓴다. 레거시 SSE는 이벤트 단위로 크기를 제한해 keepalive 누적이 요청 상한으로 오인되지 않게 한다. OAuth 콜백의 잘못된 state는 해당 요청만 거부하고 인증은 계속 대기하며, IPv6 콜백 호스트와 callbackPort를 검증한다. `mcp` CLI 출력은 서버 유래 제어문자를 지우고, `mcp add`는 전송 방식과 맞지 않는 옵션 조합을 거부한다(`next/mcp.ts`, `next/cli.ts`, 테스트) | `bun run test:next` 580 pass / 0 fail, `bun run build:next` 통과, repo 경계/unsafe 경로·stale lock·SSE keepalive·state 재시도·제어문자/옵션 단위 테스트 통과 |
| 2026-12-02 | mcp-cli | MCP CLI: `mcp add/list/auth/logout/debug`. `mcp add`는 local/remote 서버를 프로젝트 `.croakcode/mcp.json`(기본) 또는 `--global`/`--file` 설정에 원자적으로 쓰고 기존 래퍼/항목을 보존하며 `--force`로 교체한다. `list`는 설정·연결·OAuth·도구/리소스/프롬프트 수를 표/JSON으로, `auth [list]`는 토큰 원문 없이 자격 증명 상태와 PKCE 인증을, `logout`은 저장 자격 증명 삭제를, `debug`는 URL·토큰 유무·만료·연결 상태를 진단한다. 함께 레거시 SSE endpoint 핸드셰이크에 설정 타임아웃을 적용하고, `CROAKCODE_DISABLE_GLOBAL_MCP=1`일 때 전역 경로가 상향 탐색으로 다시 읽히지 않게 했다(`next/mcp.ts`, `next/cli.ts`, 테스트) | `bun run test:next` 575 pass / 0 fail, `bun run build:next` 통과, MCP 설정 쓰기·SSE 타임아웃·전역 비활성 단위, CLI add/list/auth/debug/logout e2e 통과 |
| 2026-12-02 | plugin-install | `plugin <module>` 설치 CLI: npm 패키지는 데이터 디렉터리 `packages/<spec>` 캐시에 `bun add`(없으면 `npm install`)로 설치하고, 로컬 경로는 파일 URL 로 등록한다. `exports["./server"\|"./tui"]`/`main`/`oc-themes` 매니페스트를 읽어 `croakcode.jsonc`·`tui.jsonc`에 옵션 튜플로 기록하며 `--global`/`--force`와 JSONC 주석 보존, 중복 버전 교체를 지원한다. 설정 `plugin` 항목을 로더가 해석해 실제 엔트리를 import 한다(`next/plugin-install.ts`, `next/plugin-spec.ts`, `next/jsonc-edit.ts`, `next/config.ts`, `next/plugins.ts`, `next/cli.ts`, 테스트) | `bun run test:next` 568 pass / 0 fail, `bun run build:next` 통과, 로컬 경로 플러그인 설치→로드 e2e 통과 |
| 2026-12-02 | plugin-auth-review | `plugin-auth` 후속 수정: v2 `/api/provider`의 `enabled`를 공급자별 저장 자격 증명으로 계산하고 `/api/provider/:id`가 플러그인 공급자·게이트 별칭도 찾게 한다. 게이트 별칭(`croak`, `croak-gate`) 자격 증명은 정식 id(`litellm-head`)에 저장한다. `provider` 훅에 `models`·`options`·`env`가 채워진 공급자 객체와 `client.auth.get/set`을 넘기고 `auth.loader`의 `getAuth`는 호출 시점 저장소를 다시 읽는다. provider 모델 id는 업스트림처럼 모델 맵 키를 쓰고, 깨진 `auth.methods`는 목록에서 제외하며, 64 KiB를 넘는 `auth.json`은 빈 저장소로 덮어쓰지 않고 쓰기를 거부한다(`next/server.ts`, `next/plugins.ts`, `next/models.ts`, `next/provider-auth.ts`, `next/cli.ts`, `next/session.ts`, 테스트) | `bun run test:next` 551 pass / 0 fail, `bun run build:next` 통과 |
| 2026-12-02 | plugin-auth | 플러그인 `auth`/`provider` 훅 연결: `auth`의 OAuth/API 키 방법을 CLI `providers login/logout`과 서버 `/provider/auth`·`POST /provider/:id/oauth/authorize·callback`에 붙이고 자격 증명을 `auth.json`에 저장한다. `provider` 훅의 `ModelV2` 모델을 세션 `/model`·`models`·서버 `/provider`에 병합하고 저장된 인증을 `models()`에 넘긴다. `auth.loader`가 돌려준 옵션은 `/provider`에 반영한다(`next/plugins.ts`, `next/models.ts`, `next/cli.ts`, `next/session.ts`, `next/server.ts`) | `bun run test:next` 548 pass / 0 fail, `bun run build:next` 통과 |
| 2026-12-02 | plugin | 플러그인 요청 변환 훅: `experimental.chat.system.transform`·`experimental.chat.messages.transform`(모델 요청 사본만 변환)·`tool.definition`(설명/파라미터, 원본 보존)·`experimental.text.complete`·`shell.env`(세션 셸 환경변수)·`dispose`(세션 종료) 연결(`next/plugins.ts`, `next/chat.ts`, `next/session.ts`, `next/shell.ts`) | `bun run test:next` 542 pass / 0 fail, `bun run build:next` 통과 |
| 2026-12-02 | skill | 스킬 슬래시 명령: `discoverCommands`가 `discoverSkills` 결과를 같은 이름 명령이 없을 때 `/<스킬명>` 명령으로 등록하고 `$ARGUMENTS`/`$1` 확장과 대화 실행 경로를 재사용(`next/commands.ts`, `next/session.ts`) | `bun run test:next` 539 pass / 0 fail, `bun run build:next` 통과 |
| 2026-12-02 | editor | TUI `$EDITOR`: Ctrl+X로 `$VISUAL`/`$EDITOR`를 실행해 현재 입력을 임시 `.md`에서 편집하고 결과를 입력줄에 반영. 편집 중 화면·raw 입력을 해제하고 종료 후 복구(`next/tui.ts`, `next/tui-config.ts`) | `bun run test:next` 537 pass / 0 fail, `bun run build:next` 통과 |
| 2026-12-02 | shell | TUI/REPL `!` 셸 모드: `!명령 [인자...]`을 따옴표·백슬래시 지원 argv 파서로 나눠 기존 셸 승인·permit 경로로 실행하고 모델 호출을 건너뛴다. 파이프·리다이렉션은 거부(`next/shell.ts`, `next/session.ts`) | `bun run test:next` 536 pass / 0 fail, `bun run build:next` 통과 |
| 2026-12-02 | stats | `stats` 토큰·비용·도구·모델별 집계: assistant 메시지에 `model`/`usage`/`cost`를 저장하고 `stats`·`stats --json`이 합산. 서버 요청 직렬화에서 통계 메타데이터를 제외(`next/chat.ts`) | `bun run test:next` 533 pass / 0 fail, `bun run build:next` 통과 |
| 2026-12-02 | `0f5a8eb` | P0 서버 API 마감: `/auth/:id` PUT/DELETE와 `~/.config/croak/auth.json` 저장(`next/provider-auth.ts`), `/tui/*` 인프로세스 제어 큐·SSE 이벤트 발행(`next/tui-control.ts`), v2 세션/메시지/모델을 upstream `SessionV2`·`SessionMessage`·`ModelV2` 형태로 투영하고 `path`/`search`/`roots`/`start` 필터와 cursor 페이지네이션 적용(`next/v2.ts`), 이를 `next/server.ts`에 연결 | `bun run test:next` 530 pass / 0 fail, `bun run build:next` 통과 |
| 2026-12-02 | `fe58725` | 최초 작성: 실행 모델·도구·CLI·슬래시·세션·TUI·서버·인증·확장·배포 현황과 P0/P1/P2 로드맵 정리 | 문서 기록 기준 next 481 pass, 루트 179 pass, e2e TUI 통과(이 문서 작성 시 재실행하지 않음) |
| 2026-12-02 | `92f83ea` | P0: `opencode.json` `permission`/`command` 연결(규칙 별칭·와일드카드·apply_patch 경로 추출, deny/ask/allow), 설정 명령 우선순위, 서버 SSE `/event`·파일/검색·공급자 조회/인증 삭제·TUI 제어·v2 세션/모델/공급자 경로와 세션 이벤트 발행. 공급자/모델은 gate 단일 공급자 범위와 추론 수준(variant) 지원을 문서화. 코드: `next/permissions.ts`, `next/config.ts`, `next/commands.ts`, `next/session.ts`, `next/server.ts` | `bun run test:next` 530 pass / 0 fail, `bun run build:next` 통과 |
| 2026-12-02 | `7bc4f1a` | P0: `shell` 임의 argv 일반화와 TUI/REPL·서버 `/permission`·ACP `session/request_permission`·`run --yes` 승인(승인 전 permit 미생성), 무인자 TTY 기본 TUI 진입, `run` 세션 에이전트화(`--format json`·`--attach`·`--agent`·`--model`·`--yes`), `AGENTS.md`/`CLAUDE.md`·`instructions` 지시문, `.croakcode`/`.opencode`·설정 기반 커스텀 에이전트, `croakcode.json`/`opencode.json` 통합 설정 병합, 텍스트 XML 도구 호출 거부. 코드: `next/shell.ts`, `next/session.ts`, `next/cli.ts`, `next/server.ts`, `next/acp.ts`, `next/agents.ts`, `next/instructions.ts`, `next/config.ts`, `next/chat.ts` | `bun run test:next` 515 pass / 0 fail, `bun run test:e2e-tui` 전체 통과, `bun run build:next` 통과 |

## 17. 근거 지도

| 영역 | 코드 | 테스트/문서 |
|---|---|---|
| 실행·세션·도구 | `next/session.ts`, `next/chat.ts`, `next/agents.ts`, `next/instructions.ts`, `next/config.ts` | `next/session.test.ts`, `next/agents.test.ts`, `next/config.test.ts`, `next/instructions.test.ts`, `next/question.test.ts` |
| CLI | `next/cli.ts` | `next/cli.test.ts` |
| TUI | `next/tui.ts`, `next/tui-config.ts` | `next/tui.test.ts`, `next/tui-config.test.ts`, `next/e2e-tui.py` |
| 서버/웹/원격/ACP | `next/server.ts`, `next/v2.ts`, `next/tui-control.ts`, `next/web.ts`, `next/attach.ts`, `next/acp.ts` | `next/server.test.ts`, `next/attach.test.ts`, `next/acp.test.ts` |
| 인증/정책/보안 | `next/gate.ts`, `next/auth.ts`, `next/provider-auth.ts`, `next/policy.ts`, `next/fsafe.ts`, `next/shell.ts` | `next/gate.test.ts`, `next/auth.test.ts`, `next/policy.test.ts`, `next/fsafe.test.ts`, `next/shell.test.ts` |
| 확장 | `next/mcp.ts`, `next/lsp.ts`, `next/plugins.ts`, `next/skills.ts`, `next/commands.ts` | `next/mcp.test.ts`, `next/lsp.test.ts`, `next/plugins.test.ts`, `next/skills.test.ts`, `next/commands.test.ts` |
| 세션 영속 | `next/store.ts`, `next/legacy_write.ts`, `next/timeline.ts` | `next/store.test.ts`, `next/timeline.test.ts` |
| 기존 기준 | `upstream/packages/opencode/src/**` | [`EQUIVALENCE.md`](./EQUIVALENCE.md) |
