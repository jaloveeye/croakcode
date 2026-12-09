# 세션/run 수명주기 상세 설계

- 작성일: 2026-12-09
- 기준: `next/` v0.7.6
- 상위 목표: [`next/GOAL.md`](../../../next/GOAL.md) §0 — 기존 `croakcode`와 같은 사용성을 제공하고 최종적으로 배포 바이너리를 대체한다.
- 이 문서의 범위: 세션 시작·이어가기·포크·상태 복구, 비대화형 `run`, compaction 수명주기, undo/redo의 외부 변경 범위.
- 이 문서의 비범위: TUI 도구 카드/구문 강조/플러그인 JSX, 공급자 라우팅, 텍스트 자체의 반복 루프 감지. 이 항목은 별도 설계에서 다룬다.

---

## 0. 설계 원칙

1. **명령 존재가 아니라 사용자 여정으로 판정한다.** 기존 사용자가 같은 진입점에서 같은 결과를 얻고, 실패했을 때 같은 방식으로 복구할 수 있어야 한다.
2. **기본값은 안전하게, 자동화는 명시적으로.** `run`·서버·ACP는 묻지 않고 승인하지 않는다. 자동 승인은 `--dangerously-skip-permissions`·`permission` 설정처럼 명시한 경우에만 켠다.
3. **이력은 함부로 지우지 않는다.** compaction·undo·resume 실패 시 원본 이력을 보존하고, 실패 원인과 복구 방법을 사용자에게 남긴다.
4. **수명주기 상태는 한 곳에서 결정한다.** CLI 옵션·TUI·서버·attach가 각자 세션 상태를 추측하지 않고 `sessions.db`의 상태와 소유자 정보를 기준으로 동작한다.
5. **모든 슬라이스는 테스트와 GOAL/EQUIVALENCE 갱신을 포함한다.** 상태를 올릴 때 코드 경로와 실행 결과를 함께 남긴다.

---

## 1. 재기준선: 실제 코드와 문서의 차이

`GOAL.md`의 CLI 표는 일부 항목이 오래됐다. 구현 전에 실제 코드를 기준으로 다시 맞춘다.

### 1.1 `resume`의 실제 현재 상태

`next/cli.ts`의 `commandResume`는 이미 다음을 지원한다.

- `--last`, `--session <id>`, `--list`, `--max-count/-n`
- `--fork`, `--at <n>` (`--fork`와 함께)
- `--name`, `--agent`, `--model`
- `--prompt`, `--dangerously-skip-permissions`
- `--tui`, `--no-tui`, `--no-launchpad`
- 종료 시 `croakcode resume --session <id>` 안내
- 이어가는 TUI에 이전 대화 복원

따라서 `GOAL.md`의 “`resume`에 `--prompt`, `--model`, `--dangerously-skip-permissions`가 없다”는 설명은 **틀렸다.** 문서를 정정한다.

실제로 남은 차이는 다음이다.

- `-l`, `-s`, `-m`, `-n` 같은 짧은 별칭
- `--last`/`--list`의 **폴더·프로젝트 범위** (현재 `latestHistory()`·`listHistory()`는 전역)
- `--project <path>`/`--dir <path>`
- `--list --format json`
- 세션 목록의 프로젝트·폴더·제목 열

### 1.2 `run`의 실제 현재 상태

`next/cli.ts`의 `commandRun`는 다음을 지원한다.

- `--format text|json` (현재 `json`은 **최종 결과 객체 하나**)
- `--agent`, `--model`
- `--attach <이미지>` (이미지 첨부)
- `--yes`/`--allow-shell`
- 기존 `run <file> [prompt]` 호환 모드

업스트림 `run`과 비교해 빠진 주요 표면은 다음과 같다.

- `-c/--continue`, `-s/--session`, `--fork`
- `--title`
- `-f/--file` (텍스트·이미지 파일 첨부)
- `--dir`
- `--variant`, `--thinking`
- `--format json`의 이벤트 스트림 의미 (업스트림은 줄 단위 JSON 이벤트)
- `--attach <server URL>` 원격 실행
- `--command`, `--share`, `--demo` (정책상 의도적 제외 후보)

### 1.3 수명주기·복구의 실제 상태

- `sessions.db` 상태: `running`, `busy`, `idle`, `completed`, `error`, `closed`
- `createHistoryStore`는 세션 시작 시 `running`, 종료 시 `closed`로 바꾼다.
- `run`은 `completed`/`error`를 쓴다.
- 프로세스가 비정상 종료하면 `running` 행이 남을 수 있지만, 시작 시 정리하는 로직은 없다.
- 파일 스냅샷은 `write`/`edit`/`apply_patch`가 건드린 파일만 대상이다. 셸·외부 변경은 `/undo` 대상이 아니다.
- compaction은 현재 활성 모델을 그대로 쓰고, `contextLimit`·`compaction.at`만 설정할 수 있다. 압축기 모델·tail·prune·프롬프트·타임아웃 설정은 없다.

---

## 2. 사용자 여정과 수용 기준

| ID | 여정 | 수용 기준 |
|---|---|---|
| J1 | 프로젝트에서 세션을 시작하고 종료한 뒤 `resume --last`로 이어간다 | 종료 안내가 보이고, 이어간 TUI에 이전 대화가 보인다. `--last`는 같은 프로젝트의 최신 세션을 고른다 |
| J2 | `resume --session <id> --fork --at <n>`으로 n번째 메시지에서 포크한다 | 원본 세션은 그대로이고, 포크 세션은 새 id·`parent_id`를 갖는다. n 범위 오류는 명확한 사용법 오류다 |
| J3 | 스크립트에서 `run -c --format json "다음 작업"`을 실행한다 | 세션을 이어가고, 줄 단위 JSON 이벤트를 출력하며, 실패 시 0이 아닌 종료 코드를 낸다 |
| J4 | 긴 세션이 임계치를 넘어 자동 compaction된다 | 압축 전후 이력이 유실되지 않고, 압축 실패 시 원본 이력이 유지된다. 사용자에게 `(자동 압축)`과 실패 이유가 보인다 |
| J5 | 셸 명령이 만든 파일 변경을 `/undo`로 되돌린다 | git 저장소 안의 추적 파일은 복원되고, 되돌릴 수 없는 파일은 `skipped`로 명시된다. 비 git 디렉터리는 “되돌릴 수 없음”을 경고한다 |
| J6 | 세션이 비정상 종료된 뒤 다시 실행한다 | 이전 `running` 세션이 `interrupted`로 정리되고, `session list`와 resume에서 그 사실이 보인다. 대화 이력은 읽을 수 있다 |

---

## 3. CLI 표면 설계

### 3.1 `resume`

목표: 기존 `resume` 사용성을 유지하면서, 프로젝트 범위 선택과 스크립트 출력을 보강한다.

| 옵션 | 의미 | 비고 |
|---|---|---|
| `-l`, `--last` | 현재 프로젝트의 최신 세션 | `--all`이 없으면 프로젝트 범위 |
| `-s`, `--session <id>` | 특정 세션 | `--last`와 충돌 |
| `--list` | 세션 목록 출력 | `--last`/`--session`과 충돌 |
| `-n`, `--max-count <n>` | 목록 개수 | 기본 20 |
| `--format table\|json` | 목록 출력 형식 | `table` 기본 |
| `--project <path>` | 기준 프로젝트 루트 | 기본: cwd의 git 루트, 없으면 cwd |
| `--all` | 모든 프로젝트 세션 | `--last`/`--list`와 함께 쓸 때만 의미 |
| `--fork`, `--at <n>` | 포크 및 메시지 지점 | `--at`은 `--fork` 필요 |
| `--model`, `--agent`, `--name`, `--prompt` | 이어가기 옵션 | 현재 동작 유지 |
| `--dangerously-skip-permissions` | 자동 승인 | deny 규칙은 항상 우선 |
| `--tui`/`--no-tui`, `--no-launchpad` | UI 선택 | 현재 동작 유지 |

결정:

- `--last`/`--list`의 기본 범위를 **현재 프로젝트 루트**로 바꾼다. 전역 동작이 필요하면 `--all`을 쓴다. 이는 기존 `next` 사용자에게는 동작 변경이므로 릴리스 노트에 명시한다.
- 목록 열: `id`, `status`, `updatedAt`, `messages`, `title`, `project`, `cwd`.
- `--format json`은 배열 하나를 출력한다. 각 항목은 `id/status/updatedAt/messages/title/project/cwd/parentId`를 포함한다.
- `--project`는 경로를 절대 경로로 정규화하고, 존재하지 않으면 사용법 오류로 끝낸다.
- 종료 안내는 지금처럼 `croakcode resume --session <id>`를 출력한다.

### 3.2 `run`

목표: 기존 `next`의 단순 실행을 유지하면서, 업스트림의 비대화형 실행 표면을 실용 범위까지 맞춘다.

| 옵션 | 의미 | 슬라이스 |
|---|---|---|
| `-c`, `--continue` | 현재 프로젝트의 마지막 세션 이어가기 | S1 |
| `-s`, `--session <id>` | 특정 세션 이어가기 | S1 |
| `--fork` | 이어가기 전에 포크 | S1 |
| `--title <제목>` | 새 세션 제목 | S1 |
| `-f`, `--file <경로>` | 텍스트·이미지 첨부 (반복) | S1 |
| `--dir <경로>` | 실행 디렉터리 | S1 |
| `--variant <수준>` | 추론 수준 | S1 |
| `--thinking` | 추론 표시 | S1 |
| `--format default\|text\|json\|final-json` | 출력 형식 | S2 |
| `--attach <URL>` | 원격 서버 세션 실행 | S6 |
| `--username`/`--password` | 원격 인증 | S6 |
| `--command <이름>` | 저장된 명령 실행 | 보류 |

출력 형식 결정(권장):

- `default`: 사람이 읽는 형식 (현재 `text`와 유사하되 도구/단계 요약 포함)
- `text`: 최종 assistant 텍스트만 출력 (현재 `--format text`)
- `json`: **줄 단위 JSON 이벤트** (업스트림 호환). `type/timestamp/sessionID`를 포함한다.
- `final-json`: 현재 `next`의 최종 객체 하나 (`sessionID/status/text/messages`)

이유: 최종 목표가 기존 `croakcode` 대체이므로 `--format json`은 업스트림 스크립트와 호환되는 이벤트 스트림이어야 한다. `next`의 기존 최종 객체는 `final-json`으로 보존한다.

`run`의 세션 수명주기:

1. `--continue`/`--session`이 없으면 새 세션을 만들고 `running`으로 기록한다.
2. 이어가기면 기존 이력을 로드하고, `--fork`면 새 id·`parent_id`를 만든다.
3. 성공 시 `completed`, 실패 시 `error`, SIGINT는 `interrupted`로 기록한다.
4. 프롬프트가 비어 있으면 사용법 오류(2)로 끝낸다.
5. `--attach`는 S6에서 서버 API를 사용하며 로컬 세션을 만들지 않는다.

종료 코드:

| 코드 | 의미 |
|---|---|
| 0 | 성공 |
| 1 | 실행·게이트·도구 오류 |
| 2 | 사용법/옵션 오류 |
| 130 | 사용자 중단(SIGINT) |

현재 `fail()` 경로가 항상 1로 끝나는지 확인하고, 사용법 오류는 2로 분리한다.

### 3.3 `session`

- `session list`에 `--format json`과 `--project`/`--all`을 추가한다.
- `session timeline`에 `--format json`을 추가한다(현재 표/텍스트 중심).
- `session delete`는 삭제 전 세션 상태·메시지 수·프로젝트를 보여 주고, `--force` 없이는 확인을 요구한다.
- `session` 출력에 `interrupted` 상태를 표시한다.

---

## 4. 세션 상태와 수명주기

### 4.1 상태 모델

| 상태 | 의미 | 지속 |
|---|---|---|
| `running` | 프로세스가 세션을 소유하고 턴을 실행 중이거나 입력을 기다림 | 예 |
| `busy` | 현재 턴 실행 중 (메모리 상태) | 아니오 |
| `idle` | 입력 대기 (메모리 상태) | 아니오 |
| `completed` | `run`/비대화형 실행이 성공 | 예 |
| `error` | 실행 실패 | 예 |
| `interrupted` | 소유 프로세스가 비정상 종료 | 예 (신규) |
| `closed` | 정상 종료 | 예 |

`busy`/`idle`은 TUI 상태 표시용이며, 저장소의 소유 상태는 `running`/`completed`/`error`/`interrupted`/`closed`로 단순화한다.

### 4.2 전이

```text
create ──> running ──(정상 종료)──> closed
                │
                ├──(run 성공)──> completed
                ├──(run 실패)──> error
                └──(비정상 종료)──> interrupted
```

- `resume`/`fork`는 새 실행을 `running`으로 시작한다.
- `fork`는 원본 세션 상태를 바꾸지 않는다.
- attach/서버 클라이언트는 세션 상태를 소유하지 않는다.
- compaction은 상태를 바꾸지 않는다. 실행 중이면 `busy`를 유지한다.

### 4.3 소유자와 heartbeat

` sessions` 테이블에 다음을 추가한다.

- `owner_pid INTEGER`
- `owner_host TEXT`
- `heartbeat_at INTEGER`
- `closed_reason TEXT`
- `last_run_id TEXT`

세션 프로세스는 10초마다 heartbeat를 갱신한다. 시작 시 `reconcileStaleSessions()`가:

- `status='running'`이고 `owner_host`가 현재 호스트이며 `owner_pid`가 살아 있지 않으면 `interrupted`
- heartbeat가 3회(30초) 이상 갱신되지 않았으면 `interrupted`
- 다른 호스트의 세션은 건드리지 않는다(공유 DB가 아닌 로컬 DB 기준)

로 정리한다. `session list`와 resume는 `interrupted`를 “비정상 종료됨”으로 표시하고, 이력은 그대로 읽을 수 있게 한다.

### 4.4 동시성

- 한 세션에는 하나의 활성 실행만 허용한다. `sessions.status='running'`과 `last_run_id`로 확인하고, 중복 실행은 `session_busy` 오류로 거부한다.
- attach 클라이언트는 여러 개 붙을 수 있지만, 쓰기(프롬프트/승인)는 서버가 직렬화한다.
- 프로젝트 전환·fork·close는 기존 세션을 `closed`로 마감한 뒤 새 세션을 연다.

---

## 5. Compaction 수명주기

### 5.1 설정

```jsonc
{
  "compaction": {
    "auto": true,
    "at": 0.8,
    "model": "croak-small",
    "tail": { "turns": 2 },
    "prune": { "tools": true, "reasoning": true, "images": true },
    "prompt": "…",
    "timeoutMs": 1800000,
    "idleTimeoutMs": 0
  }
}
```

- `model`: 압축에 쓸 모델 별칭. 없으면 활성 모델. 게이트 카탈로그에 없으면 경고 후 활성 모델로 대체한다.
- `tail`: 요약 후 남길 최근 범위. `turns`(사용자 턴 수, 기본 2) 또는 `messages` 중 하나. 둘 다 있으면 `turns` 우선.
- `prune`: 요약 입력에서 도구 결과·추론·이미지를 제거할지. 기본은 모두 `true`(요약문에는 결정·파일·남은 작업만 남김).
- `prompt`: 압축기 시스템 프롬프트 override.
- `timeoutMs`/`idleTimeoutMs`: compaction 요청의 전체/idle 상한. 기본 idle 0(예외), 전체 30분.

### 5.2 트리거와 순서

1. 성공한 턴 뒤 `lastUsage`가 `contextLimit * at` 이상이면 자동 compaction을 예약한다(현재 동작).
2. 다음 프롬프트를 보내기 전에 `lastUsage`가 `contextLimit * 0.95` 이상이면 **pre-turn compaction**을 먼저 실행한다. 이 경로는 아직 없다.
3. 이미 `compactionRunning`이면 중복 실행하지 않는다.
4. compaction 성공 후 `lastUsage`를 갱신하고, `(자동 압축) ...% → 최근 N턴 유지`를 남긴다.

### 5.3 이력 선택

- 요약 대상: 최근 `tail` 이전의 메시지.
- 유지 대상: 최근 `tail` 사용자 턴 + 그에 딸린 assistant/tool 메시지.
- **도구 호출과 결과를 자르지 않는다.** 경계가 assistant `tool_calls`와 tool 응답 사이에 걸리면 그 라운드 전체를 유지하거나 요약 대상으로 옮긴다.
- system 메시지는 요약 대상에서 제외하고, 세션의 현재 시스템 프롬프트는 다음 턴에 새로 만든다.
- 요약은 `[이전 대화 요약]` 사용자 메시지로 저장하고, 원본 메시지는 DB에서 제거한다. `onReplace(..., "compact")`로 영속한다.

### 5.4 실패·중단

- 모델/게이트 오류, 빈 요약, timeout: **원본 이력을 유지**하고 `(압축 실패) <이유>`를 출력한다.
- 자동 compaction 실패는 다음 턴을 막지 않는다. 같은 임계치에서 반복 실패하지 않도록 1턴 쿨다운을 둔다.
- 사용자 `/compact`는 실패해도 대화를 계속할 수 있다.
- `compaction` 요청은 idle 예외를 적용하고 전체 상한만 둔다(v0.7.6 동작 유지).

### 5.5 관측

- `/context`에 마지막 compaction 시각·모델·전후 토큰 추정·유지 턴 수를 표시한다.
- 세션 이벤트/플러그인에 `compaction.started`, `compaction.finished`, `compaction.failed`를 전달한다.
- 감사/로그에는 프롬프트 원문을 남기지 않는다.

---

## 6. Undo/redo와 외부 변경

### 6.1 현재

- `write`/`edit`/`apply_patch` 전에 `captureFile`로 파일 이전 내용을 저장한다.
- `/undo`는 턴 스냅샷의 파일을 복원하고, 새로 만든 파일은 삭제한다.
- 셸 명령·외부 편집은 대상이 아니다.

### 6.2 1단계: 셸 변경 감지·경고

- 셸 실행 전후에 `git status --porcelain=v1 -z`와 `git diff --no-ext-diff --binary`를 비교한다.
- git 저장소가 아니면 `undo_shell_unsupported` 경고를 한 번 남기고, `/undo`에서 “셸 변경은 되돌릴 수 없다”고 표시한다.
- git 저장소이면 셸이 바꾼 추적 파일의 pre-turn patch를 스냅샷에 저장한다.
- 크기 제한: 파일당 256KiB, 턴당 8MiB, 바이너리/심볼릭 링크 제외. 초과분은 `skipped`로 기록한다.

### 6.3 2단계: 추적 파일 복원

- `/undo` 전에 `git apply --check -R`로 패치 적용 가능성을 검사한다.
- 성공하면 역패치를 적용하고, 셸이 새로 만든 untracked 파일은 **턴 전에 없던 경우에만** 삭제한다.
- 패치 충돌·사용자 외부 편집이 있으면 파일을 건드리지 않고 `skipped/errors`로 보고한다.
- 삭제는 `validateDeleteTarget`·`deleteFileBounded`를 거치고, cwd 밖·심볼릭 링크는 거부한다.
- `/redo`는 undo에서 저장한 post-turn 상태를 복원한다.

### 6.4 비범위

- 비 git 디렉터리의 셸 변경 전체 스냅샷
- 대용량 바이너리·데이터베이스 파일
- 사용자/외부 프로세스가 턴 도중 직접 바꾼 파일의 귀속
- 원격 서버 세션의 파일 스냅샷

이 항목은 “되돌릴 수 없음”을 명시하고, 복구를 가장하지 않는다.

---

## 7. 데이터·설정·API 변경

### 7.1 `sessions` 테이블

- `owner_pid`, `owner_host`, `heartbeat_at`, `closed_reason`, `last_run_id`
- 마이그레이션은 기존 `ensureColumn` 패턴을 쓴다.
- 기존 `status` 값은 유지하고 `interrupted`를 추가한다.

### 7.2 설정

- `compaction.model`, `compaction.tail`, `compaction.prune`, `compaction.prompt`, `compaction.timeoutMs`, `compaction.idleTimeoutMs`
- `run`/`resume`의 옵션은 환경 변수가 아니라 CLI 인자로 받는다. 세션 동작은 `CROAKCODE_CHAT_TIMEOUT_MS`, `CROAKCODE_STREAM_IDLE_TIMEOUT_MS`, `CROAKCODE_COMPACTION_*`를 유지한다.

### 7.3 서버/ACP

- `GET /session`에 `status`·`parentID`·`title`·`updatedAt`을 유지하고 `interrupted`를 노출한다.
- `POST /session/:id/abort`는 상태를 `interrupted`로 바꾸지 않고, 실행 중단은 `closed`/`error` 정책을 따른다.
- attach는 서버가 소유한 세션의 상태를 읽기만 한다.

---

## 8. 보안·권한

- `run --session`/`resume --session`은 로컬 DB의 세션만 읽는다. 경로는 `cwd` 기준으로 검증한다.
- `--dangerously-skip-permissions`는 **명시적 deny를 무시하지 않는다.** deny 규칙과 게이트 permit이 항상 우선한다.
- fork는 principal/grant/permit nonce를 상속하지 않는다. 새 run id를 발급한다.
- compaction 요약은 로컬에만 저장하고, 게이트 공유/업로드 경로로 보내지 않는다.
- 셸 undo 스냅샷은 `dataDir()/snapshots`에 0700으로 저장하고, 비밀 패턴이 포함된 파일은 크기 제한·스킵 정책을 따른다.
- `session list --format json`은 프롬프트 본문을 포함하지 않는다.

---

## 9. 실패·복구·관측

| 실패 | 동작 | 사용자 표시 |
|---|---|---|
| 세션 비정상 종료 | `interrupted`로 정리, 이력 유지 | `session list`·resume에서 `비정상 종료` |
| resume 대상 없음 | 사용법 오류 | `세션을 찾을 수 없다: <id>` |
| fork 지점 초과 | 사용법 오류 | 메시지 수와 `--at` 범위 |
| run 이어가기 중 세션 busy | 실행 거부 | `session_busy`와 현재 실행 id |
| compaction 실패 | 원본 유지, 1턴 쿨다운 | `(압축 실패) <이유>` |
| 셸 undo 불가 | 파일 건드리지 않음 | `skipped/errors` 목록과 이유 |
| 게이트/모델 timeout | 부분 답변 보존 | 한국어 timeout 메시지 |

---

## 10. 테스트·수용 기준

### 단위

- `resume`/`run`/`session` 옵션 파서: 별칭·충돌·범위·JSON 형식
- `latestHistory`/`listHistory` 프로젝트·폴더 필터
- 세션 상태 전이·stale reconcile·heartbeat
- compaction tail 선택(도구 호출/결과 경계), prune, 실패 시 원본 유지
- git patch 기반 undo/redo, 크기/바이너리/심볼릭 링크 스킵
- run 종료 코드와 JSON 이벤트 스키마

### 통합

- mock gate로 `run -c`/`--session` 이어가기, 새 세션 제목, fork
- compaction 성공·실패·pre-turn 트리거
- 세션 비정상 종료 후 reconcile
- 셸 변경 undo (tracked/untracked/non-git)
- 기존 레거시 DB resume

### PTY E2E

- 종료 hint → resume → 이전 대화 표시
- `/sessions` 뷰어에서 Enter로 resume (설계 확정 시)
- compaction 중 idle 예외와 부분 답변 보존
- `run --format json` 이벤트를 파이프로 소비

---

## 11. 구현 슬라이스

| 슬라이스 | 내용 | 주요 파일 | 위험 |
|---|---|---|---|
| S1 | `resume` 별칭·프로젝트 범위·목록 JSON, `run` 이어가기/포크/제목/파일/디렉터리/변형/추론 | `next/cli.ts`, `next/store.ts`, 테스트 | 낮음 |
| S2 | `run --format json` 이벤트, `final-json`, 종료 코드 | `next/cli.ts`, `next/session.ts`, 테스트 | 중간(출력 호환) |
| S3 | 세션 상태·heartbeat·stale reconcile·busy 잠금 | `next/store.ts`, `next/session.ts`, `next/cli.ts`, 테스트 | 중간 |
| S4 | compaction 설정·pre-turn 트리거·tail/prune/model·이벤트 | `next/config.ts`, `next/session.ts`, 테스트 | 중간 |
| S5 | 셸/git undo·redo, 경고·크기 제한 | `next/snapshot.ts`, `next/session.ts`, `next/shell.ts`, 테스트 | 높음 |
| S6 | 원격 `run --attach`·인증·dir | `next/server.ts`, `next/attach.ts`, `next/cli.ts`, 테스트 | 중간 |

권장 순서: **S1 → S2 → S3 → S4 → S5 → S6**. S1은 문서-코드 불일치를 바로잡고, S2는 스크립트 호환성을 확보하며, S3은 복구 안정성을 올린다. S5는 가장 위험하므로 앞선 슬라이스의 상태/스냅샷 기반이 안정된 뒤 진행한다.

각 슬라이스 종료 조건:

- 해당 옵션/상태의 단위·통합 테스트 통과
- `bun run build:next` 통과
- PTY E2E 영향 확인
- `GOAL.md`·`EQUIVALENCE.md`의 해당 행과 테스트 수 갱신
- 릴리스 시 `v0.7.x` 패치·게이트 게시·로컬 설치 검증

---

## 12. 열린 결정

1. **`run --format json`**: 업스트림처럼 이벤트 스트림으로 바꾸고 현재 최종 객체는 `final-json`으로 둘 것인가? (권장: 예)
2. **`resume --last/--list` 기본 범위**: 현재 프로젝트 루트로 바꾸고 `--all`을 둘 것인가? (권장: 예, 릴리스 노트 명시)
3. **셸 undo**: 1차는 git 추적 파일만 지원하고 비 git은 경고할 것인가? (권장: 예)
4. **세션 상태**: `interrupted`를 새 값으로 추가할 것인가, `closed`+`closed_reason`으로 표현할 것인가? (권장: `interrupted` 추가)
5. **`/sessions` 뷰어**: Enter를 resume로 바꿀 것인가, `v` 뷰/`r` resume로 분리할 것인가? (권장: Enter resume, `v` 뷰어)
6. **compaction model**: 게이트 단일 공급자 범위에서 `compaction.model`을 허용할 것인가? (권장: 게이트 카탈로그 별칭만 허용)

---

## 13. 문서·릴리스

- 구현 전: 이 설계를 기준으로 `GOAL.md`의 `resume`/`run`/세션/compaction/undo 행을 재기준선에 맞게 수정한다.
- 각 슬라이스: 코드·테스트·GOAL/EQUIVALENCE·README 환경 변수 갱신.
- 릴리스: 패치 버전, GitHub Release, 게이트 `/download` 게시, 로컬 설치본 교체, 게이트 upgrade 확인.
- 수용 기준을 만족하기 전에는 “동등”으로 올리지 않는다.
