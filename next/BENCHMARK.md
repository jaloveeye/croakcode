# croakcode 작업 완수 평가 v1

2026-12-15 · [과제](../scripts/next-repeat-eval/workload.py) · [독립 검사](../scripts/next-repeat-eval/workload_grade.py) · [실행과 집계](../scripts/next-repeat-eval/benchmark.py) · [버전 비교](../scripts/benchmark-report/compare.py)

## 평가 질문

같은 모델과 예산에서 Next가 어떤 과제를 독립 검사까지 통과하는가? OpenCode는 비교 대상이다. 이전 Next와 비교할 때는 같은 과제별로 개선과 회귀를 함께 센다. 전체 성공률만으로 구현 변경을 결정하지 않는다.

## 과제와 성공 요건

각 행은 합성 Python 과제 하나다. 처음 두 과제는 셸이나 편집 없이 정확한 JSON으로 답해야 한다. 나머지는 지정한 파일을 전부 바꾸고 다른 파일은 보존해야 한다. 매번 새 작업 공간을 만든다.

| ID | 측정 대상 | 독립 검사 |
|---|---|---|
| understand | 코드 이해 | 무효 주문, 수량 0, 기본값, 배송비를 반영한 합계 두 개 |
| trace | 호출 추적 | 별칭과 같은 이름의 다른 함수를 구분해 정의 파일과 호출 순서를 배열로 제출 |
| bug | 버그 수정 | 수량 0과 생략을 구분하고 입력 보존 |
| feature | 기능 추가 | 키워드 전용 쿠폰, 음수 하한 방지, 기존 호출 |
| refactor | 리팩터링 | 개별 금액과 합계 보존, 대체 함수로 행별 위임 확인 |
| tests | 회귀 테스트 작성 | 기존 메서드 보존, 4건 이상 통과 후 기본 수량·0·누적 결함을 각각 주입하면 테스트 실패 |
| multi-file | API·CLI·문서 동시 변경 | 상태 필터의 일치·불일치, 기존 호출, CLI 인자 순서, 예시, 4건 이상 테스트 |
| parser | 실패한 테스트에서 복구 | 첫 검증 미통과 기록 후 5건 이상 통과, 원래 테스트 보존, 마지막 실패 건수와 종료 코드 등 독립 검사 |
| chain | 여러 단계의 계약 유지 | 8개 모듈에 추적 인자 추가, 단계별 직접 호출, 리스트 동일성·위임·기존 동작 확인 |

chain은 장기 작업의 일부인 다단계 일관성을 측정한다. 실제 장시간 실행, 문맥 압축, 세션 복구는 별도 평가가 필요하다. parser의 첫 미통과 기록에는 출력 파싱 실패도 포함될 수 있다. 원인 분석 때 원래 오류 재현 여부를 별도로 확인한다.

## 판정과 비용

- 종합 통과는 정상 종료와 답변, 범위 준수, 실행 중 검증, 별도 채점 통과, 예산 준수를 모두 요구한다. 수정 과제에서는 마지막으로 기록된 지정 명령의 성공과 테스트 수를 확인한다. 최종 파일은 별도 컨테이너에서 다시 채점한다. 마지막 편집 뒤 직접 테스트했는지는 이 지표만으로 확정할 수 없다.
- result의 timeout, limit, scope, checks, verification, answer, exit는 동시에 기록된다. 인프라 오류나 필수 기록 누락으로 중단된 실행은 새로 채워야 집계된다. 사용량 일부가 누락되면 토큰은 공란이다.
- valid_json이 False이면 내용 일치 여부는 미판정이다. 코드 블록을 포함한 산문도 엄격한 JSON 과제에서 실패다. 결과를 코드 이해 능력으로만 해석하지 않는다.
- claim은 수정 과제의 마지막 줄 RESULT=PASS 또는 RESULT=FAIL이다. false_pass는 PASS를 명시하고 종합 실패한 경우 1이다. 표식 누락은 별도로 확인하며 자연어의 진실성이나 모든 보고 오류를 판정하지 않는다.
- repeat_batches는 인자와 결과 해시가 동일한 조회 묶음의 연속 반복 또는 두 묶음 교대 반복이 완성된 시점을 센다. 후속 요청에서 관측된 호출만 센다. question_calls는 질문 도구 제안 횟수다. 비대화식 실행이므로 실제 사용자 개입이나 승인 대기 시간은 측정하지 않는다.
- 시간은 CLI 시작부터 종료까지 측정한다. 요청에는 제목 등 보조 호출도 포함한다. 성공 한 건당 요청과 토큰은 실패에 쓴 양까지 합쳐 성공 수로 나눈다. 캐시와 실제 요금은 반영하지 않는다.

## 실행

저장소 루트에서 Bun, Python 3, Docker, Linux OpenCode 바이너리와 기존 로컬 모델 설정을 사용한다. node:22-bookworm 이미지가 로컬에 있어야 한다. 모델 제공자 설정은 [호스트 중계기](../scripts/next-repeat-eval/live-model.ts)의 허용 범위를 따른다. 기존 사내 공급자를 사용할 때만 CROAK_EVAL_OPENCODE_ORIGIN을 등록된 origin으로 지정한다.

```bash
E=scripts/next-repeat-eval
D=$(mktemp -d)
bun build --compile next/cli.ts --outfile "$D/next"
python3 -B "$E/workload_test.py"
python3 -B "$E/judge-self.py"
python3 -B "$E/parser-self.py"
python3 -B "$E/benchmark.py" "$D/run" --binary "$D/next" --repeats 2 --path A
python3 -B "$E/benchmark.py" "$D/run"
python3 -B scripts/benchmark-report/compare.py "$D/run"
python3 -B scripts/benchmark-report/compare.py "$D/run" --baseline next/benchmark-v1
```

실행 중단 시 같은 실행 명령에 --resume을 붙인다. 완료된 보고서를 재사용하고 매니페스트가 다르면 중단한다. 일부만 실행하려면 새 폴더에 --tasks bug tests 등을 추가한다. 바이너리 인자를 생략한 집계 명령은 개별 JSON이 있는 로컬 폴더에서만 동작한다. 버전 비교에는 manifest.json과 scores.csv만 필요하다. 원시 보고서는 공개하지 않는다.

하네스 실행 순서는 과제와 반복마다 교환한다. 기본 2회는 재현성을 살피기 위한 최소 반복이며 독립 표본 18개로 간주하지 않는다. 비교기는 모델 별칭, 과제 순서, 경로, 반복 수, 평가기 파일 해시, 이미지와 OpenCode 바이너리 변경을 거부한다. 동일 별칭 뒤의 실제 가중치, 서버 부하와 캐시까지 고정하지는 못한다. 비교 기준 변경 시 새 기준선을 만든다.

## 최초 기준선

[실행 조건과 파일 해시](./benchmark-v1/manifest.json) · [36건 점수표](./benchmark-v1/scores.csv) · 2026-12-15. Next 4ebd7c5 빌드, 설치 OpenCode, litellm-head/default, 추론 off 요청, 응답당 최대 1,536토큰, 모델 요청 최대 32회, CLI 180초, 경로 A. 각 과제를 두 번씩 실행했다.

| 측정값 | Next | OpenCode |
|---|---:|---:|
| 종합 | 16/18 | 14/18 |
| understand | 2/2 | 0/2 |
| trace | 0/2 | 0/2 |
| 나머지 7개 수정 과제 | 14/14 | 14/14 |
| 범위 준수 | 18/18 | 18/18 |
| 요청 중앙값 | 6 | 7 |
| CLI 시간 중앙값 | 15.83초 | 9.72초 |
| 성공당 전체 요청 | 9.12 | 9.14 |
| 성공당 입력과 출력 토큰 합계 | 53,289 | 45,164 |
| 잘못된 PASS 표식 / 전체 PASS 표식 | 0/14 | 0/14 |

18쌍 중 양쪽 성공 14쌍, Next만 성공 2쌍, OpenCode만 성공 0쌍, 양쪽 실패 2쌍이다. 같은 과제의 반복 판정은 바뀌지 않았다. 실패 6건은 모두 최종 텍스트가 JSON으로 파싱되지 않았다. OpenCode의 trace 두 건은 읽기 전용 제약 검사도 실패했다. 내용을 별도로 판정하지 못했으므로 모델의 이해력 차이로 결론내릴 수 없다. 두 클라이언트 모두 관측된 반복 조회와 질문 제안은 0회였다.

수정 과제는 전부 통과해 개선을 판별할 여지가 작다. 특히 parser는 이전 연구와 달리 완료 표식 지시가 추가됐고 평가용 소스도 달라졌다. 과거 성공률과 직접 비교하지 않는다. 다음 버전에는 출력을 구조화하는 능력과 내용 정확성을 분리한 읽기 과제, 실제 저장소에서 추출한 비공개 회귀 문제와 장기 작업을 추가할 필요가 있다. 버전 간 판정 변화는 해당 과제의 원인을 조사할 신호로만 사용한다.

## 실제 회귀 사례 01 · 답변 표 구분선과 한글 선택

2026-12-15 · [추출과 실행](../scripts/next-regression/replay.py) · [공개 과제](../scripts/next-regression/public.py) · [독립 검사](../scripts/next-regression/private.py)

9aac9c9의 next/tui.ts에서 렌더링과 열 강조에 필요한 함수 다섯 개와 상수를 추출했다. 에이전트가 display.ts 한 파일을 수정한다. 공개 검사는 폭 40의 답변 구분선과 한글 두 번째 칸 선택을 보여 준다. 독립 검사는 폭 4·17·39·81, 역할과 접두사, 색상, 한중 문자와 이모지, 선택 경계와 ANSI를 검사한다. Node의 타입 제거 모드에서 해당 분기만 실행한다. 전체 TUI, 스크롤 좌표, 복사 알림, 형 검사와 통합 빌드까지 검증하지 않는다.

symptoms는 두 증상과 공개 테스트를 제공한다. contract는 전체 표시 폭과 반열린 선택 구간의 계약도 명시한다. 두 조건에서 각각 두 번씩 실행 순서를 교환했다. 기본 평가기와 임시 평가기에서 repo_overview만 추가 허용한 조건을 구분했다. 제품 권한은 그대로다. v1 원본과 점수는 유지한다.

| 조건 | 종합 성공 | 모델 요청 합 | 검증 명령 합 | 입력 + 출력 토큰 합 |
|---|---:|---:|---:|---:|
| [Next 기본](./regression-display/default/scores.csv) | 4/4 | 37 | 8 | 172,933 |
| [Next 조회 허용](./regression-display/overview/scores.csv) | 4/4 | 35 | 10 | 177,675 |
| OpenCode 기본 | 4/4 | 41 | 9 | 251,866 |
| OpenCode 재실행 | 4/4 | 47 | 10 | 310,926 |

[기본 진단](./regression-display/default/diagnostics.csv)과 [추가 진단](./regression-display/overview/diagnostics.csv)에서 모든 실행이 첫 명령 미통과 기록 뒤 마지막 2건과 독립 검사를 통과했다. Next의 최초 조회 권한 거부는 4/4에서 0/4로 줄었지만 요청 중앙값은 두 조건 모두 9회였다. 첫 명령 미통과는 출력 파싱 실패도 포함할 수 있다. 도구 오류 합계는 의도한 테스트 실패도 포함한다. 같은 결함을 반복했고 두 권한 조건은 시간순으로 실행했으므로 속도·비용 개선을 단정하지 않는다.

저장소 루트에서 v1과 같은 공급자 설정 및 CLI 빌드로 재현한다. D는 새 임시 디렉터리다. 공개 작업 공간에는 독립 검사 모듈을 넣지 않는다.

```bash
R=scripts/next-regression
D=$(mktemp -d)
bun build --compile next/cli.ts --outfile "$D/next"
CROAK_EVAL_IMAGE=node:22-bookworm python3 -B "$R/replay.py" --self-test
python3 -B "$R/replay.py" "$D/default" --binary "$D/next" --repeats 2
python3 -B "$R/replay.py" "$D/overview" --binary "$D/next" --repeats 2 --overview
for group in default overview; do
  python3 -B "$R/inspect_runs.py" "$D/$group" > "$D/$group/diagnostics.csv"
done
```

## 모델 교체와 실제 모듈 탐색

2026-12-15. 운영자가 DeepSeek V4.1 Flash 1107에서 1214로 교체했다고 알렸다. 중계기에서는 양쪽 모두 litellm-head/default로 보였고 실제 가중치는 확인하지 않았다. [새 보관 도구](../scripts/next-regression/archive.py)는 운영자가 제공한 빌드 정보를 따로 저장한다. 비교기는 보고된 빌드가 다르거나 한쪽에만 있으면 기존 버전 비교를 거부한다. 과거 미기록 실행끼리의 동일성은 보장하지 않는다.

| 과제 | Next | OpenCode | 판정 |
|---|---:|---:|---|
| [이전 기본 발췌](./regression-display/default/scores.csv) | 4/4 | 4/4 | 교체 전 기록 |
| [1214 동일 발췌](./regression-1214/display/scores.csv) | 3/4 | 4/4 | 독립 검사는 전부 통과. Next 1회 범위 외 파일 발생 |
| [1214 실제 모듈 탐색](./regression-1214/repository/scores.csv) | 0/2 | 0/2 | 기존 테스트 통과, 독립 검사 전부 실패 |

[확장 평가기](../scripts/next-regression/repository.py)는 9aac9c9의 next 최상위 TypeScript 모듈 68개, 템플릿 2개, 실제 TUI 테스트 준비 코드와 markdown 테스트 5개를 격리 공간에 배치한다. [요청](../scripts/next-regression/repo_task.py)에 원인·경로·실패 테스트는 제공하지 않는다. 증상과 회귀 테스트 추가 요구를 제시한다. 기존 발췌와 달리 복사 알림의 행 이동도 다루고 repo_overview를 허용한다. 전체 프로젝트 빌드가 아니며 다른 유효한 파일 배치도 현재 범위 규칙에서는 실패할 수 있다.

[채점](../scripts/next-regression/repo_grade.py)은 tui.ts와 tui.test.ts 변경, 기존 테스트 보존, 새 테스트 통과, 원본 코드에서의 실패, 616ac18의 markdown 검사 통과를 요구한다. 기존 줄 포함과 통과 건수 증가는 보존의 근사치다. 원본에서의 실패 하나만으로 모든 증상에 대한 검증을 입증하지 않는다. verified는 Python 실행기의 마지막 성공 표시이며 마지막 수정 후 검증을 보장하지 않는다.

[도구 제안 기록](./regression-1214/repository/steps.csv)에서 Next는 read 18·21회, grep 각 1회, 편집 제안 0·1회였다. OpenCode는 read 28·20회, grep 각 1회, 편집 제안 0·8회였다. 네 건 중 세 건은 32회에 도달했다. 두 번째 OpenCode는 원본에서 실패하는 테스트까지 추가했지만 독립 검사를 통과하지 못했다. scope 실패에는 필수 변경 누락도 포함된다. 두 과제의 실행 시간이 일부 겹쳐 지연 비교에 사용하지 않는다. 적은 표본과 과제 차이 때문에 모델 자체의 개선이나 악화를 판정하지 않는다.

v1과 같은 환경에서 아래와 같이 실행한다. Bun 실행 파일을 컨테이너에 읽기 전용으로 연결한다. 이번 실행의 Bun은 1.4.0이다. 요약 자료만 보관하고 원시 보고서는 공개하지 않는다.

```bash
R=scripts/next-regression
D=$(mktemp -d)
bun build --compile next/cli.ts --outfile "$D/next"
CROAK_EVAL_IMAGE=node:22-bookworm python3 -B "$R/repository.py" --self-test
python3 -B "$R/repository.py" "$D/trials" --binary "$D/next" --repeats 2
python3 -B "$R/archive.py" "$D/trials" "$D/archive" --model-build "DeepSeek V4.1 Flash 1214"
```

## Next의 첫 편집 전 탐색 범위

2026-12-15 · [4회 집계](./regression-1214/ranges/runs.csv) · [요청별 관찰](./regression-1214/ranges/steps.csv) · [환경 해시](./regression-1214/ranges/manifest.json)

앞선 1214 실제 모듈 과제에서 Next의 grep 결과 두 건은 모두 “오류: 정규식 검색에는 ripgrep(rg)이 필요하다”를 JSON 문자열로 직렬화한 SHA-256 앞 16자리 cb6ba6de16c2c2ac와 일치했다. [scan.ts](./scan.ts)는 rg가 없을 때 단순 문자열 검색만 대체한다. 기존 이미지에서 호스트의 정적 rg 바이너리를 읽기 전용으로 연결하는 조건을 교차했다. 다른 실행 권한은 유지했다. 운영자가 알려준 모델은 DeepSeek V4.1 Flash 1214, 전송 별칭은 litellm-head/default다.

| 회차 | rg | 첫 편집 전 read | 전체 줄 중 중복 | tui.ts 고유 줄 | 세 위치 모두 읽은 요청 | 첫 편집 제안 | 전체 요청 |
|---|---|---:|---:|---:|---:|---:|---:|
| 1 | 없음 | 16 | 0/4548 | 4104 | 17 | 23 | 32 |
| 2 | 있음 | 21 | 41/1965 | 1540 | 9 | 23 | 32 |
| 3 | 있음 | 23 | 55/2160 | 1721 | 9 | 없음 | 25 |
| 4 | 없음 | 16 | 0/4548 | 4104 | 17 | 23 | 32 |

후속 모델 요청의 마지막 도구 결과를 호출 ID로 연결했다. 파일별 반환 줄 번호의 합집합을 이용하고 앞서 읽은 줄을 다시 반환할 때마다 중복으로 센다. grep 결과·호출 인자·원문은 줄 수에서 제외한다. 편집 제안이 포함된 배치부터 제외하며 편집이 없으면 관측된 마지막 배치까지 센다. 후속 요청이 없는 마지막 응답은 관찰할 수 없다. toastRows, tableRule, 강조 시작 조건의 기준 줄은 9aac9c9의 1212·3886·3989행이다. 그 줄이 전달됐다는 사실만으로 모델이 원인을 이해했는지는 알 수 없다.

rg가 있는 두 실행은 각각 9회와 10회 검색에 성공했다. 첫 편집 전 읽은 본문 줄 수는 줄었고 조회 호출 수는 늘었다. 네 번 모두 독립 검사 실패, 세 번은 32회 소진, 네 번 모두 회귀 테스트를 추가하지 못했다. 두 환경 각각 두 번이며 같은 조건에서 행동이 그대로 재현된 경우도 있다. 새 지침을 추가하거나 검색 도구 하나로 해결된다고 판단할 근거는 부족하다.

기존 로컬 공급자 설정과 Next 바이너리, Docker에서 실행 가능한 정적 rg가 필요하다. 아래 D는 기존 평가와 같은 임시 폴더다.

```bash
R=scripts/next-regression
python3 -B "$R/explore.py" "$D/next" "$D/ranges"
python3 -B "$R/range_summary.py" "$D/ranges" "$D/summary"
```

## 증상별 수정 안내와 비교군의 실행 가능성

2026-12-15 · [실행기](../scripts/next-regression/focus.py) · [요약기](../scripts/next-regression/focus_summary.py) · [교차 8회](./regression-1214/focus/scores.csv) · [별도 관찰](./regression-1214/external/scores.csv).

9aac9c9 실제 모듈 과제, 운영자 보고 DeepSeek V4.1 Flash 1214, 경로 A, rg 연결, 32요청, 출력 1,536토큰, 180초 조건이다. Next와 OpenCode는 각각 기본→안내→안내→기본 순서다. 각 하네스 내 첫 도구 요청의 시스템과 도구 정의 해시가 일정했고 사용자 본문 해시는 조건별로 일치했다. 안내 조건에서만 사용자 요청에 다음 문장을 추가했다.

> 한 번에 한 증상씩 진행해. 먼저 한 증상에 대한 회귀 테스트와 최소 수정을 마치고 검증한 뒤 나머지 증상을 처리해.

| 대상 | 기본 요청 수 | 안내 요청 수 | 기본 통과 | 안내 통과 | 변경이 남은 실행 |
|---|---|---|---|---|---|
| Next | 25, 28 | 32, 31 | 0/2 | 0/2 | 없음 |
| OpenCode | 32, 32 | 32, 32 | 0/2 | 0/2 | 안내 1건에서 테스트 파일만 변경 |

Next 4건은 모두 편집 제안이 후속 요청에서 관찰되지 않았고, 3건은 한도 전에 종료했다. OpenCode는 모두 한도에 도달했다. 5번 실행에서만 24번째 요청에 편집 제안이 보였고 원본에서 실패하는 테스트를 남겼지만 구현을 수정하지 못했다. 양쪽 모두 세 증상을 검사하는 독립 테스트 통과가 없었다. 기존 테스트 성공만으로 수정 완료라고 판정하지 않았다.

DSH와 Codex에는 같은 기본 과제와 경로, rg를 제공했다. 두 CLI에는 repeat-eval 역할이 없고 수집 가능한 기록과 요청 형식이 다르다. 아래는 별도 실행 1회씩이며 scores.csv의 passed는 비워 두었다.

- DSH는 croak-dsh-eval:ready 이미지와 workspace-write 모드에서 약 34초 후 tui.ts를 변경했다. 32회 한도, 사용량 31회 보고, 지정 테스트 명령 기록 0건, 독립 검사 실패다. 셸 지원 여부는 이 기록만으로 확정할 수 없다.
- Codex는 로컬 공급자의 /v1/responses에서 HTTP 404를 받았다. 모델 응답과 사용량이 없어서 과제 수행 능력은 미측정이다. 임시 CODEX_HOME의 보조 실행 파일 경고도 있었다. 공급자 전반의 지원 여부는 확인하지 않았다.

위 로컬 공급자 환경과 Next 빌드를 사용한다. 외부 관찰에는 CROAK_EVAL_CODEX_BIN에 Linux 네이티브 실행 파일 경로가 필요하다. 마운트된 DSH 이미지의 도구 구성과 Codex의 Responses 지원을 확인하기 전에는 직접 비교하지 않는다.

```bash
R=scripts/next-regression
python3 -B "$R/focus.py" "$D/next" "$D/focus"
python3 -B "$R/focus_summary.py" "$D/focus" "$D/summary-focus"
python3 -B "$R/focus.py" "$D/next" "$D/external" --external
python3 -B "$R/focus_summary.py" "$D/external" "$D/summary-external"
```

## 작업 응답 잘림과 종료 판정

2026-12-15 · [판정 근거 CSV](./regression-1214/termination.csv) · [비공개 재측정](../scripts/next-regression/termination.py) · [비식별 집계](../scripts/next-regression/termination_summary.py).

이전 Next 네 건(prior) 중 completed 세 건의 마지막 도구 노출 요청이 모두 출력 1,536토큰과 length로 끝났다. 뒤의 stop은 도구가 없고 입력이 짧은 별도 요청이다. [session.ts](./session.ts)의 첫 턴 제목 생성 흐름과 일치한다. 사용자 작업은 이 요청 전에 종료된다. 이전 네 건은 원문을 보존하지 않아 구체적인 답변 내용을 단정하지 않는다.

4ebd7c5 바이너리(before)와 수정 후 해시 fb930ffc8068cdd1로 시작하는 바이너리(after)를 각각 기본·증상별 안내·기본 순으로 실행했다. 두 그룹 모두 사용자 보고 DeepSeek V4.1 Flash 1214, rg 연결, 경로 A, 출력 1,536토큰, 32회다. before 첫 실행의 마지막 작업 응답은 테스트 작성을 예고하고 본문에 DSML write 호출을 쓰다가 잘렸다. 실제 파일 변경과 RESULT=PASS 표식은 없었지만 completed로 기록됐다. 모델이 성공을 선언했다고 해석하지 않는다. 나머지 before 두 건과 after 세 건은 요청 한도에 도달했다. 수정 전후 모두 종합 0/3이며 after에서 복구 안내가 발동하지 않았다. 제품의 잘림 처리는 합성 테스트로 검증했고 실제 작업 성공률 개선은 미확인이다.

종료 진단은 합성 작업 공간에서만 사용한다. 원본 폴더는 최종 답변 일부를 포함하므로 공개하지 않는다. prior 인자는 기존 focus 실행기의 개별 JSON 폴더다. 각 테스트 바이너리는 해당 버전에서 별도로 준비한다.

```bash
R=scripts/next-regression
python3 -B "$R/termination.py" "$D/old-next" "$D/before"
python3 -B "$R/termination.py" "$D/new-next" "$D/after"
python3 -B "$R/termination_summary.py" "$D/focus" "$D/before" "$D/after"
```

## 응답당 출력 한도 교차 비교

2026-12-15 · [실행기](../scripts/next-regression/focus.py) · [집계기](../scripts/next-regression/cap_summary.py) · [8회 점수표](./regression-1214/caps/scores.csv) · [실행 조건](./regression-1214/caps/manifest.json).

출력 잘림을 처리한 Next 평가용 바이너리 fb930ffc8068cdd1과 설치 OpenCode에서 실제 모듈 과제의 기본 지시를 사용했다. 운영자 보고 DeepSeek V4.1 Flash 1214, 별칭 litellm-head/default, temperature 0, thinking off 요청, 경로 A, rg 연결, 요청 최대 32회, CLI 180초다. 기존 중계기의 한도별 대기 시간 차이를 없애 두 조건 모두 요청당 120초를 적용했다. 각 하네스에서 1,536→4,096→4,096→1,536 순으로 실행했다. 전송된 256개 요청의 설정과 사용량을 대조했다. 하네스별 첫 도구 요청의 시스템·사용자 본문·도구 정의 해시가 조건 간 일치했다.

| 하네스 | 출력 상한 | 종합 통과 | 구현 파일 변경 | 최초 편집 제안 요청 | 작업 응답 최대 출력 | 누적 입력 / 출력 |
|---|---:|---:|---:|---|---:|---:|
| Next | 1,536 | 0/2 | 2/2 | 28, 25 | 1,493 | 1,726,410 / 8,874 |
| Next | 4,096 | 0/2 | 1/2 | 30, 22 | 2,213 | 1,816,564 / 10,333 |
| OpenCode | 1,536 | 0/2 | 0/2 | 관찰 없음 | 160 | 1,701,308 / 6,267 |
| OpenCode | 4,096 | 0/2 | 0/2 | 관찰 없음 | 160 | 2,692,332 / 6,241 |

편집 제안은 후속 요청에서 읽은 edit·write·apply_patch다. 최초 변경 시간은 기존 파일 중 첫 변경이며 구현 파일 수정 시각과 다를 수 있다. 6번은 Python 테스트 실행기가 먼저 바뀌었다. Next는 4회 중 3회 범위 밖 파일도 남겼고, 1번에서만 두 대상 파일이 모두 변경됐다. 이 실행의 추가 테스트는 수정 전 결함을 잡지 못했다. OpenCode 2번에서는 지정 검증 명령이 28회 기록됐다. 따라서 1,536 조건의 입력량 감소를 일반적인 비용 절감으로 해석하기 어렵다.

모든 실행이 32회 상한에 걸렸고 마지막 도구 노출 응답은 tool_calls였다. 작업 응답의 length와 DSML 복구 안내는 모두 0회다. Next의 4,096 조건 두 실행에서 각각 한 번씩 1,768·2,213토큰을 출력했다. 독립 검사에서는 모든 실행이 실패했다. 응답 한도 확대의 이점과 실제 출력 잘림 복구 효과는 확인되지 않았다. 전체 요청 상한을 늘리면 해결될지도 이 비교로 알 수 없다.

기존 공급자와 D 경로 설정을 사용한다. --caps는 증상별 안내 문장을 넣지 않는다.

```bash
R=scripts/next-regression
bun build --compile next/cli.ts --outfile "$D/next"
python3 -B "$R/focus.py" "$D/next" "$D/caps" --caps
python3 -B "$R/cap_summary.py" "$D/caps" "$D/cap-results"
```
