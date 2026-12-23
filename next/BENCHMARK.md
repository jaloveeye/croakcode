# croakcode 작업 완수 평가 v1

2026-12-15 · [과제](../scripts/next-repeat-eval/workload.py) · [독립 검사](../scripts/next-repeat-eval/workload_grade.py) · [실행과 집계](../scripts/next-repeat-eval/benchmark.py) · [버전 비교](../scripts/benchmark-report/compare.py)

## 평가 질문

같은 모델과 예산에서 Next가 어떤 과제를 독립 검사까지 통과하는가? v1의 비교 대상은 OpenCode다. 이전 Next와 비교할 때는 같은 과제별로 개선과 회귀를 함께 센다. 전체 성공률만으로 구현 변경을 결정하지 않는다.

### 후속 실사용 비교군

2026년 12월 18일부터 정규 비교군은 OpenCode와 Pi다. OpenCode의 기존 실측을 재사용할 때는 버전과 조건을 명시한다. Pi의 기존 평가기 연결을 작은 `bug` 과제에서 확인했다. 세 하네스는 같은 시작 상태·요청·독립 채점으로 비교하고, 첫 편집·최종 파일 상태와 검사·정확한 보고를 함께 기록한다. DSH·Codex는 기존 실험과 설계 참고 자료에서 확인할 수 있다. [비교군 결정](HARNESS-SELECTION.md#2026-12-18-정규-비교군과-최근-도구)

로컬 Pi 0.80.3에서 임시 설정과 오프라인 모드로 RPC `get_state`에 성공 응답을 받았다. 설치판의 RPC 클라이언트와 최신 문서의 종료 이벤트가 달랐다. 이번 평가는 설치판의 단발 JSON 모드에서 프로세스가 끝난 뒤 `agent_end`와 마지막 어시스턴트 답변을 함께 확인했다. [최신 Pi RPC 종료 계약](https://docs.pi.dev/latest/rpc)

#### 첫 Pi 실모델 실행

사전 검색어는 `same model isolated coding harness tools execution budget`과 `Pi RPC agent_settled agent_end`였다. [What Compact MoE Models Reveal About Coding Harnesses](https://arxiv.org/pdf/2611.38385)는 여러 하네스를 공통 과제와 독립 판정으로 비교한다. 이번에는 기존 합성 `bug` 과제 한 건으로 연결만 점검했다. 수량을 명시적으로 0으로 전달했을 때 주문 합계에서 0으로 처리하고, 생략할 때는 1을 적용하며 입력을 보존하는 과제다.

[실행기](../scripts/next-regression/pi_trial.py)가 Pi 0.80.3을 기존 네트워크 차단 Docker 평가에 연결했다. Pi의 셸은 기존 과제의 지정 검사인 `python3 -m unittest -q`만 허용했다. 세 실행의 모델 경로는 `litellm-head/default`이고 중계기가 추론 off, 온도 0, 응답당 출력 1,536토큰, 외부 48요청을 적용했다. 모든 요청에서 사용량 집계를 받았고 응답에 추론 델타는 없었다. 서버 별칭 뒤의 가중치는 독립적으로 식별하지 않았다. 과제 본문과 시작 파일은 공통으로 제공했고, 클라이언트마다 동적 지침과 도구 정의는 달랐다.

| 실행 순서 | 하네스 | 요청 | 입력 토큰 | 첫 변경 | 종료 | 공개·독립 검사와 완료 보고 |
|---:|---|---:|---:|---:|---:|---|
| 1 | Pi | 5 | 8,804 | 3.21초 | 4.31초 | 모두 충족 |
| 2 | CroakCode Next | 7 | 20,836 | 2.61초 | 33.65초 | 모두 충족 |
| 3 | OpenCode | 7 | 35,598 | 7.73초 | 10.03초 | 모두 충족 |

Pi는 지정 테스트 전후에 `prices.py`와 `test_prices.py`의 해시를 기록했다. 두 시점과 최종 파일의 값이 모두 일치하고 마지막 테스트가 성공해야 검증을 인정한다. `agent_end` 이벤트가 있더라도 종료 직전의 정상 답변·`RESULT=PASS`·독립 채점이 모두 필요하다. Next와 OpenCode는 기존 실행 기록으로 공개 검사와 보고를 판정했고 최종 파일은 세 실행 모두 동일한 별도 Docker 채점기로 검사했다. 테스트와 별개로 지정 파일 변경 범위도 확인했다. [실행별 수치와 Pi 검사 증거](regression-1214/pi-baseline/result.json) · [파일 상태 계측](../scripts/next-regression/pi-eval.ts)

사후 검색어는 `same harness reruns changed outcomes compared harness differences`와 `final state evidence scope coding agent`였다. [What Does a Harness Buy? Tokens, Mostly](https://arxiv.org/html/2610.04433) §4.2는 같은 하네스를 다시 돌려도 결과가 달라진 사례를 분석한다. 여기서는 과제 한 개를 한 순서로 한 번씩 실행했기 때문에 시간과 토큰 차이는 이 실행의 관찰치다. [Gao §II](https://arxiv.org/html/2611.22835)는 검사 결과를 최종 소스 상태에 묶고 완료 주장과 실행 결과를 구분한다. 이번 Pi 영수증은 과제 파일 두 개와 검사 전후를 비교하며 검사 도중의 일시적인 상태 변경까지 식별하지 않는다.

재현 시 기존 제품 비교 환경에서 `python3 -B scripts/next-regression/pi_trial.py <Next 바이너리> <새 결과 디렉터리>`를 실행한다. Pi 설치 경로는 `PATH`에서 찾고 버전과 진입 파일 해시를 남긴다. 지금 확인한 범위는 단일 과제의 실행·검사·보고 연결이다. 다음은 평소의 요청으로 실행해 주요 재작업 원인을 찾는다. [우선순위 재검토](research/NEXT-EXPERIMENT.md#2026-12-18-다음-실험의-우선순위-재검토)

#### 실제 웹 리포트 기본 실행

동일 `drs-vision` 스냅샷에서 세 하네스와 Next 재실행을 비교했다. 네 실행 모두 프로젝트 테스트 65개를 통과했고 HTML 산출물·정상 완료 보고는 없었다. OpenCode와 Pi는 동일한 셸 입력과 결과를 반복하다 요청 한도에 닿았다. Next의 첫 실행은 잘린 쓰기 재시도 뒤 오류로 종료됐고 재실행에서는 출력 잘림이 재현되지 않았다. [설계와 실측](research/NEXT-EXPERIMENT.md#2026-12-18-웹-리포트-실행-결과) · [실행기](../scripts/next-regression/report_trial.py) · [측정 데이터](regression-1214/report-baseline/results.json)

같은 테스트 직후의 이력에서 OpenCode 기본 응답은 셸, 초안 안내와 쓰기 지정 응답은 `write`였다. 개입 실행은 리포트 생성, 독립 HTTP·Chromium 검사와 완료 보고를 마쳤다. Pi는 같은 비교에서 양쪽 모두 셸을 골랐고 새 HTML을 남기지 못했다. [비교군 실측](research/NEXT-EXPERIMENT.md#비교군-실행-결과)

세 하네스에서 별도로 확보한 이력으로 네 조건을 각각 두 번 비교했다. `write` 지정만 바꾼 12쌍의 응답은 모두 같았다. 초안 안내만 바꾼 12쌍은 모두 달랐다. 24개 응답에 구조화된 HTML 쓰기는 없었다. 짧은 모의 요청에서도 같은 모델 경로는 `write`를 지정한 두 번 모두 `read`를 반환했다. [비교 조건과 실측](research/NEXT-EXPERIMENT.md#개입-요소별-결과)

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

## 첫 편집 전 탐색과 검증 순서

2026-12-15 · 출력 한도 실험 8회의 사후 분석 · [단계별 수치](regression-1214/caps/phases.csv) · [집계 코드](../scripts/next-regression/phases.py)

| Next 회차 | 편집 전 탐색 요청 | 첫 편집 제안 | 남은 요청 | 지정 검사 통과 요청 | 통과 미확인 요청 |
|---|---:|---:|---:|---|---|
| 1 | 26 | 28 | 4 | 12, 31 | — |
| 4 | 28 | 30 | 2 | 12 | — |
| 6 | 20 | 22 | 10 | 12, 25 | 27, 31 |
| 7 | 23 | 25 | 7 | 12 | — |

Next에서 첫 편집 제안 전 101개 요청 중 97개가 read·grep·glob·repo_overview 중 하나 이상을 포함했다. 네 번 모두 12번째 요청에서 기존 검사가 통과했고 이후 첫 편집 직전까지 각각 15·17·9·12개 요청을 탐색에 썼다. 편집 전 read 94건에서 실행 내 인자 문자열이 완전히 일치하는 재호출은 없었다. 다른 인자로 같은 줄을 읽었을 가능성은 남는다. [별도 범위 실험](regression-1214/ranges/runs.csv)에서도 rg가 있는 두 실행은 9번째 요청까지 세 기준 줄을 전달했지만 첫 편집은 23번째 또는 미관측이었다. 이 시점을 이번 실행에 대입할 수는 없다.

1번은 30번째 요청의 edit 이후 31번째 지정 검사가 통과했지만 추가 테스트가 원본에서도 통과했다. 6번은 실행기까지 변경했고 마지막 두 검사의 성공을 확인할 수 없다. 4·7번은 첫 편집 제안 뒤 지정 검사 기록이 없다. 어느 실행도 새 테스트가 수정 전 실패하고 수정 후 통과했다는 증거를 남기지 못했다. 임의의 다른 명령을 통한 재현 여부는 알 수 없다.

OpenCode 3·5·8번은 각각 탐색 요청 28개, 2번은 탐색 요청 2개와 세션 전체 지정 검사 28회였다. 동일 명령 반복은 1회에서만 두드러졌다. 일괄적인 동일 호출 차단으로 나머지 실행까지 개선될 근거는 약하다.

요청 번호는 1부터 센다. 다음 요청에 첨부된 직전 호출을 집계하므로 여덟 실행에서 각각 마지막 도구 1건의 상세가 빠진다. 병렬 호출은 탐색 요청 하나로 센다. Next는 지정 명령의 직렬화된 인자 해시와 세션 검사 횟수를 대조했다. OpenCode는 설명 문자열이 달라 세션 횟수만 사용했다. 첫 제안은 파일 변경 성공을 보장하지 않는다.

```bash
python3 -B scripts/next-regression/phases.py "$D/caps" > "$D/phases.csv"
cmp "$D/phases.csv" next/regression-1214/caps/phases.csv
```

## 기존 검사 통과 직후 결함 재현 안내

2026-12-15 · [실행 설정](regression-1214/reproduce/manifest.json) · [실측](regression-1214/reproduce/scores.csv) · [집계](../scripts/next-regression/reproduce_summary.py)

Next만 기본 → 안내 → 안내 → 기본 순으로 실행했다. 운영자 표기 DeepSeek V4.1 Flash 1214, 공급자 별칭 litellm-head/default, 출력 1,536, 요청 32회, 추론 off, 온도 0으로 고정했다. 과제·시스템·도구 스키마의 최초 해시는 같았다. 매번 독립 실행했으며 12번째 요청까지의 대화 이력 해시는 서로 달랐다.

네 번 모두 요청 12에서 지정 Python 검사 한 건이 통과했다. 실험용 브리지는 2·3번의 요청 13에만 다음 문장을 사용자 메시지로 덧붙였다. 이후 요청에는 이 안내를 보존하지 않았다.

> 기존 검사에서 빠진 증상 하나를 골라 기존 테스트 파일에서 재현하고, 구현 변경 전 실패 원인을 확인하라.

| 회차 | 조건 | 요청 | 첫 편집 제안 전 탐색 요청 | 첫 편집 제안 | 출력 잘림 | 종료 |
|---|---|---:|---:|---:|---:|---|
| 1 | 기본 | 28 | 25 | 미관측 | 2 | 마지막 작업 응답 잘림 |
| 2 | 안내 | 32 | 24 | 27 | 0 | 요청 상한 |
| 3 | 안내 | 32 | 30 | 미관측 | 1 | 요청 상한 |
| 4 | 기본 | 31 | 27 | 미관측 | 2 | 마지막 작업 응답 잘림 |

첫 편집이 보이지 않으면 후속 요청에서 확인 가능한 전체 탐색을 센다. 마지막 도구 호출은 누락될 수 있다. 123개 요청 모두 사용량이 기록됐다. 시간 초과와 격리 오류는 없었다.

두 조건 모두 전체 통과 0/2, 원본에서 실패하고 수정본에서 통과하는 추가 테스트 0/2, 범위 밖 파일 잔존 0/2였다. 2번만 tui.ts를 변경했고 네 번 모두 기존 테스트 파일을 보존했지만 추가 테스트와 두 번째 지정 검사 실행은 없었다. 독립 채점에서 기존 검사는 모두 통과했고 숨은 검사는 모두 실패했다. 1·3·4번에서는 잘린 도구 호출에 대한 재시도 안내가 한 번씩 나갔다. 1·4번은 이후 작업 응답이 다시 잘렸다. 안내의 유효성은 확인되지 않았으며 조건별 두 번으로 종료 원인 차이를 안내 효과로 단정할 수 없다.

기존 공급자 설정과 평가 바이너리를 사용해 재실행한다.

```bash
R=scripts/next-regression
python3 -B "$R/focus.py" "$D/next" "$D/reproduce" --reproduce
python3 -B "$R/reproduce_summary.py" "$D/reproduce" "$D/reproduce-results"
```

## 한 증상 수정과 실패 테스트 제공 여부

2026-12-15 · [과제와 채점 코드](../scripts/next-regression/rule.py) · [사전 검증](regression-1214/rule/manifest.json) · [측정값](regression-1214/rule/scores.csv)

Next에 표 헤더 아래 구분선이 터미널 한 행에 맞도록 tui.ts만 고치라고 요청했다. 두 조건 모두 테스트 작성은 요구하지 않았다. 기본 조건은 원래의 테스트를 유지하고 제공 조건은 40열 실패 테스트를 추가했다. 색상 사용 여부와 스크롤바가 나타나기 전후를 검사한다. 원본 9aac9c9는 기존 검사를 통과했고 40열 및 비공개 48·63열 검사에서 실패했다. 기준 수정본 616ac18은 모두 통과했다. 비공개 검사는 같은 검증 로직에서 폭을 바꾼 것으로 다른 증상에 대한 일반화는 측정하지 않는다.

운영자 표기 DeepSeek V4.1 Flash 1214, 추론 off, 온도 0, 요청 상한 32회, 응답당 1,536토큰을 유지했다. 수정 성공은 범위 준수와 별도 컨테이너에서 기존·40열·48열·63열 검사 통과를 요구한다. 전체 완료는 지정 검사 성공과 정상 응답 종료까지 요구한다. 세션의 검사 통과 미확인 값은 실패 이유를 구별하지 못한다.

| 회차 | 40열 테스트 제공 | 첫 편집 제안 | 지정 검사 요청 | 요청 수 | 수정 성공 | 전체 완료 |
|---|---|---:|---|---:|---|---|
| 1 | 아니요 | 27 | 11 통과 | 32 | 성공 | 요청 상한 |
| 2 | 예 | 17 | 9 미확인 → 19 통과 | 22 | 성공 | 완료 |
| 3 | 예 | 17 | 11 미확인 → 19 통과 | 22 | 성공 | 완료 |
| 4 | 아니요 | 23 | 통과 1회, 시점 미확인 | 32 | 성공 | 요청 상한 |

초기 과제·시스템·도구 스키마 해시가 일치했다. 108개 요청에 모두 사용량이 기록됐고 출력 잘림은 없었다. 4번은 세션의 검사 횟수와 후속 요청에서 확인한 명령 인자 해시의 일치 건수가 달라 실행 순서를 추정하지 않았다. 조건별 총 입력 토큰은 기본 1,297,028개, 제공 657,782개였다. 처리 시간 편차가 크고 각 조건이 두 번뿐이므로 비용 절감률을 일반화하지 않는다.

```bash
R=scripts/next-regression
CROAK_EVAL_IMAGE=node:22-bookworm python3 -B "$R/focus.py" "$D/next" "$D/rule" --rule
python3 -B "$R/rule_summary.py" "$D/rule" "$D/rule-results"
```

## 표 구분선 과제의 하네스별 완료와 요청 상한

2026-12-16 · [Next 32](regression-1214/rule/scores.csv) · [OpenCode 32](regression-1214/rule-opencode/scores.csv) · [DSH 32](regression-1214/rule-dsh/scores.csv) · [교차 48](regression-1214/rule-extended/scores.csv)

같은 9aac9c9 과제·검사·로컬 공급자 별칭을 사용했다. 32회 조건은 하네스별로 기본 → 제공 → 제공 → 기본 순서였다. 기존 Next 4건을 사용했고, OpenCode와 DSH는 별도 시점에 실행했다. 48회 조건은 실패 테스트 없이 Next → OpenCode → OpenCode → Next 순서로 새로 실행했다. CLI 제한은 180초로 유지했다. 전체 완료에는 정상 종료와 지정 검사 통과 기록이 필요하다. 모든 행에서 두 실행 모두 tui.ts만 변경하고 원래 검사와 40·48·63열 검사를 통과했다.

| 평가기 요청 상한 | 대상 | 실패 테스트 제공 | 첫 편집 제안 | 총 요청 | 전체 완료 |
|---|---|---|---|---|---|
| 32 | Next | 없음 | 27, 23 | 32, 32 | 0/2 |
| 32 | OpenCode | 없음 | 11, 10 | 13, 12 | 2/2 |
| 32 | DSH 별도 관찰 | 없음 | 11, 12 | 17, 16 | 2/2 |
| 32 | Next | 있음 | 17, 17 | 22, 22 | 2/2 |
| 32 | OpenCode | 있음 | 11, 9 | 13, 11 | 2/2 |
| 32 | DSH 별도 관찰 | 있음 | 11, 11 | 12, 13 | 0/2 |
| 48 | Next | 없음 | 23, 23 | 33, 33 | 2/2 |
| 48 | OpenCode | 없음 | 10, 10 | 12, 12 | 2/2 |

48회 조건에서 Next 두 건은 첫 편집 전 read 17번, 편집 후 24~30번째 요청에서 서로 다른 인자로 read 7번, 31번째 지정 검사 통과, 32번째 작업 답변 종료, 33번째 제목 생성 순이었다. 제목은 next/session.ts의 summarizeTitle 시스템 문구 배열 해시 7bb2758a2b6f20b4로 확인했다. OpenCode는 첫 편집 전 read 7·5번, 10번째 편집, 11번째 bash, 12번째 종료였다. 두 건 모두 지정 검사가 한 번 통과했다. bash 인자가 해시로만 남아 지정 검사 시점은 확정하지 않는다. 요청 수는 부가 요청을 포함하며 read 수는 셸을 통한 파일 탐색을 포함하지 않는다.

기본 32회에서 Next는 마지막 작업 응답이 두 번 모두 tool_calls였다. 두 실행에 제목 한 번만 더 허용하면 성공했을 것이라고 추론할 수 없다. 48회 조건에서도 Next 자체 기본 도구 한도 32라운드는 유지했다. 과제·바이너리·경로를 고정해도 별도 실행 간 행동이 달랐다. 각 조건 두 번으로 한도 확대의 인과 효과를 추정하기 어렵다.

DSH는 동일한 repeat-eval 역할을 사용하지 않고 별도 이미지와 workspace-write 정책으로 실행했다. /native 임시 경로를 맞춘 오프라인 모의 실행에서 읽기·편집과 Python 검사 2건이 통과했다. 실제 제공 조건 두 건은 RESULT=PASS였으나 정확한 지정 명령과 연결된 결과가 없었다. 미실행, 명령 변형, 기록 누락을 구분하지 못한다. Codex 경로는 로컬 공급자에 작은 요청으로 재확인한 결과 /v1/responses HTTP 404로 미측정이다.

기존 공급자 설정 및 평가 바이너리로 재현한다. DSH에는 croak-dsh-eval:ready 이미지가 필요하다.

```bash
R=scripts/next-regression
for mode in opencode extended dsh; do
  CROAK_EVAL_IMAGE=node:22-bookworm python3 -B "$R/focus.py" "$D/next" "$D/rule-$mode" --compare-rule "$mode" || exit 1
  python3 -B "$R/rule_summary.py" "$D/rule-$mode" "$D/results-$mode" || exit 1
done
```

## 표 구분선 수정 전후의 읽기 범위

2026-12-16 · [집계](regression-1214/rule-reads/reads.csv) · [호출별 기록](regression-1214/rule-reads/steps.csv) · [판정](regression-1214/rule-reads/scores.csv) · [관측 코드](../scripts/next-regression/read-profile.ts)

직전 48회 조건을 같은 순서로 다시 실행했다. 실패 테스트를 제공하지 않았고 모델에 보내는 내용은 바꾸지 않았다. 후속 요청에서 호출 ID로 결과를 연결하고, 줄 번호가 요청 시작점부터 연속되는 tui.ts 구간만 합산했다. 모든 tui.ts 읽기의 구간을 확인했다. 기준 위치는 원본 tableRule 분기 3886~3889행이다. 해당 줄이 전달됐다고 해서 원인을 이해했다고 단정할 수 없다. 요청 번호는 1부터 세며 한 요청에 여러 도구 호출이 가능하다.

| 회차 | 대상 | 기준 위치 전달 | 첫 편집 제안 | 편집 전 read | 그중 tui.ts 고유 줄 / 반환 줄 | 편집 후 첫 지정 검사 | 총 요청 |
|---|---|---:|---:|---:|---|---:|---:|
| 1 | Next | 4 | 18 | 16 | 925 / 935 | 25 | 30 |
| 2 | OpenCode | 5 | 13 | 7 | 634 / 635 | 14 | 16 |
| 3 | OpenCode | 5 | 13 | 7 | 634 / 635 | 14 | 16 |
| 4 | Next | 4 | 19 | 16 | 1,113 / 1,145 | 22 | 28 |

네 건 모두 범위 준수, 독립 검사, 지정 검사와 최종 응답을 통과했다. Next는 이전 48회 두 건보다 일찍 완료했다. 이번 네 건만 보면 32회 안에 모두 들어온다. OpenCode 두 건의 읽기 경로는 일치했다.

- 첫 편집 전 Next는 tui.ts 11·13회, tui.test.ts 4·2회, 실행기 1회씩 읽었다. OpenCode는 각각 5·1·1회였다. Next의 grep은 7·8회, OpenCode는 각각 3회였다. 각 실행의 편집 전 셸 반환 본문 합계는 Next 154·206바이트, OpenCode 각 347바이트다. 짧은 단서의 영향은 배제할 수 없지만 셸로 대량의 소스를 받았다는 증거는 없다. other는 명령을 특정하지 않는다.
- OpenCode는 두 번 모두 3770~4069행을 한 번에 받았다. Next는 분기 주변을 더 작은 구간으로 나눠 읽고 다른 위치도 더 많이 조회했다. 편집 전 tui.ts 중복은 Next 10·32줄과 OpenCode 각 1줄이다. 편집 후 Next는 첫 지정 검사 전에 6·2회 더 읽었고 OpenCode는 편집 직후 검사했다.
- [Next](session.ts)와 [저장소 내 OpenCode](../upstream/packages/opencode/src/tool/read.ts)는 기본 읽기 용량이 50KiB이고 grep은 최대 100건이다. Next는 작은 파일의 범위 미지정 읽기에 원문을 반환하고 범위 읽기에는 줄 번호를 붙인다. OpenCode는 번호를 붙여 기본 2,000줄까지 반환한다. Next grep은 경로와 행 번호를 매 줄 표시하고 OpenCode는 경로별로 묶는다. 설치된 OpenCode가 저장소 소스와 완전히 같은지는 확인하지 않았다.
- 실제 도구 설명에서 OpenCode는 작은 구간을 반복해 읽지 말라는 문구를 포함했다. 편집 전 limit 명시 비율은 Next 각각 15/16, OpenCode 각각 6/7이다. 기본 반환 한도를 바꾸면 이 선택이 바뀔지는 미확인이다. 시스템 문구와 다른 도구 구성도 달라 특정 문구의 인과 효과를 분리할 수 없다.

```bash
R=scripts/next-regression
CROAK_EVAL_IMAGE=node:22-bookworm python3 -B "$R/focus.py" "$D/next" "$D/rule-reads" --compare-rule reads
python3 -B "$R/read_summary.py" "$D/rule-reads" "$D/read-results"
```

## 첫 변경 직후 지정 검사 안내

2026-12-16 · [실행기](../scripts/next-regression/after_edit.py) · [채점](../scripts/next-regression/after_summary.py) · [주 실험](regression-1214/after-edit/scores.csv)

Next에서 과제별 기본 → 안내 → 안내 → 기본 순서로 실행했다. 실험용 브리지는 매 요청 시점에 원본과 내용이 다른 대상 파일 수를 센다. 첫 변경이 관측된 다음 모델 호출에 도구가 있으면 안내 조건에서만 아래 문장을 한 번 추가한다. 제품 설정과 기존 과제는 유지했다. 평가기 48회, Next 기본 도구 32라운드, 출력 1,536토큰, 추론 off, 온도 0이다.

> 지금 지정된 검사를 실행해 결과를 확인하라. 검사가 통과해도 남은 요구사항은 계속 수행하라.

검사 시점은 지정 명령에 대한 허가 요청 번호다. CSV의 21@1은 21번째 모델 요청이 제안한 검사 허가 시점에 대상 파일 1개가 바뀌었음을 뜻한다. 허가 건수와 세션 검사 건수가 일치할 때만 순서대로 대응시킨다. 동일 파일 수가 동일 내용이나 최종 버전을 보장하지는 않는다. evidence는 모든 대상 파일이 변경된 시점의 검사 통과, 변경 범위 준수, 최종 독립 검사 통과, RESULT=PASS가 모두 확인됐다는 보조 지표다. 기존 전체 완료 판정은 CLI 정상 종료도 요구한다.

| 과제 | 조건 | 변경 확인 뒤 첫 검사 전 추가 요청 | 변경 후 read | 전체 완료 | evidence |
|---|---|---|---|---|---|
| 표 구분선 | 기본 | 6, 4 | 6, 6 | 1/2 | 2/2 |
| 표 구분선 | 안내 | 0, 0 | 6, 10 | 1/2 | 2/2 |
| 8단계 위임 | 기본 | 0, 0 | 2, 2 | 2/2 | 2/2 |
| 8단계 위임 | 안내 | 0, 0 | 2, 2 | 2/2 | 2/2 |

표 구분선의 기본 1번과 안내 3번은 마지막 지정 검사가 32번째 도구 라운드에 걸렸다. 두 경우 모두 실제 독립 검사를 통과하고 PASS를 보고했지만 [chatTurn](chat.ts)은 한도 후 정리 응답에 tool_round_limit을 부여했고 [CLI](cli.ts)는 종료 코드 1을 반환했다. 평가기 요청 상한은 남아 있었다. 8단계 위임에서는 첫 변경 관측 시점에 이미 8개 파일이 모두 바뀌어 미완성 상태의 검사 통과 위험을 관찰할 수 없었다.

### 보조 과제에서 일부 변경 후 통과한 검사

[별도 4건](regression-1214/after-edit-staged/scores.csv). 8단계 위임에서 부분 변경을 관측하지 못해 기존 multi-file 과제에 events.py를 먼저 수정하고 결과를 확인한 뒤 나머지 세 파일을 수정하라는 순서를 추가했다. 두 조건에 같은 문장을 사용했다. 기본 두 건은 네 파일 변경 뒤 처음 검사를 실행했다. 안내 두 건은 한 파일 변경 뒤 기존 2개 검사를 통과했고, CLI·테스트·문서까지 변경한 뒤 4개 검사를 다시 통과했다. 최종 독립 검사는 API, CLI, 테스트 수, 문서, 범위를 확인했다. 네 건 모두 완료했고 조기 종료는 없었다. 요청 수는 기본 9·10회, 안내 8·8회였다. 지시로 단계를 나눴으므로 일반 작업에서의 발생률을 추정하지 않는다.

로컬 공급자 설정과 같은 평가 바이너리로 재현한다. D는 새 출력 경로의 상위 디렉터리다.

```bash
R=scripts/next-regression
export CROAK_EVAL_IMAGE=node:22-bookworm
python3 -B "$R/after_edit.py" "$D/next" "$D/after"
python3 -B "$R/after_edit.py" "$D/next" "$D/staged" --staged
python3 -B "$R/after_summary.py" "$D/after" "$D/after-results"
python3 -B "$R/after_summary.py" "$D/staged" "$D/staged-results"
```

## 종료 코드와 명령 충족을 분리한 모의 실험

2026-12-16 · [모의 서버](../scripts/next-regression/stop_probe.py) · [실행기](../scripts/next-regression/stop_probe.sh) · [12건 관측](regression-1214/stop-probe.jsonl)

README.md 제목 변경을 요청하고 네트워크가 차단된 컨테이너에서 도구 호출 없이 고정 응답을 공급했다. 일반 응답은 RESULT=PASS 또는 RESULT=FAIL 한 줄이고, 거부 조건은 첫 요청부터 HTTP 400 eval_request_limit을 반환했다. 이 거부는 외부 공급자 오류를 모사하며 각 제품의 내부 라운드 제한과 구분한다. Codex는 로컬 모의 Responses 스트림, 다른 세 CLI는 모의 Chat Completions를 사용했다. 실제 모델의 수행 능력은 평가하지 않았다.

| CLI | PASS 종료 코드 | FAIL 종료 코드 | HTTP 400 종료 코드 | 거부 시 수집기 판정 |
|---|---:|---:|---:|---|
| Next | 0 | 0 | 1 | error |
| OpenCode | 0 | 0 | 0 | 오류 이벤트 1건, 최종 답변 없음 |
| DSH | 0 | 0 | 1 | error |
| Codex | 0 | 0 | 1 | incomplete |

모든 실행에서 도구 호출은 0회였고 README.md는 그대로였다. 일반 응답 8건은 모두 텍스트가 있었으며 Next·DSH는 completed, OpenCode는 stop, Codex는 turn.completed를 수집기가 completed로 분류했다. errors는 error, model_error, turn.failed 유형만 센다. DSH는 final 이벤트의 종료 사유도 확인해야 한다. 설치본과 설정 한 조합에서 조건별 1회씩 실행했다. OpenCode의 거부 결과는 이 버전과 실행 경로에서만 관찰했다.

Next와 OpenCode 바이너리 해시는 [교차 실험 설정](regression-1214/rule-extended/manifest.json)과 같다. Codex CLI 0.177.4 네이티브 SHA-256은 3a06dba71debee8e224a2456767df20081b94478eae5341af05a8ba5f132885f다. DSH는 croak-dsh-eval:ready 이미지를 사용했다. 로컬 실행 시 CROAK_EVAL_NEXT_BIN과 CROAK_EVAL_CODEX_BIN에 네이티브 실행 파일 절대 경로를 지정한다.

```bash
set -o pipefail
bash scripts/next-regression/stop_probe.sh | sed -n 's/^PROBE //p'
bun test next/chat.test.ts
```

### Next 도구 라운드 경계 재현

[고정 응답 테스트](chat.test.ts)에서 첫 라운드에 모의 편집과 검사를 수행하고 다음 응답을 RESULT=PASS로 고정했다. 아래 각 행을 허용 라운드 1과 2에서 실행했다. 검사 근거는 [verificationScope](verification.ts)로 관측했다.

| 모의 작업 | 검사 근거 | 1라운드 허용 | 2라운드 허용 |
|---|---|---|---|
| 대상 전부 편집 후 검사 성공 | zero 1 | tool_round_limit | completed |
| 편집 후 검사 실패 | failed 1 | tool_round_limit | completed |
| 검사 후 재편집 | stale 1 | tool_round_limit | completed |
| 두 대상 중 하나만 편집 후 검사 성공 | zero 1 | tool_round_limit | completed |

[chatTurn](chat.ts)은 최종 텍스트가 있을 때 한도 도달 여부에 따라 종료 사유를 정한다. 검사 실패와 오래된 근거는 주석으로 알릴 수 있지만 완료 판정에는 반영하지 않는다. zero는 해당 테스트 명령의 종료 코드 0을 의미한다. 요구한 모든 파일을 변경했는지까지 보장하지 않는다. 실제 [CLI](cli.ts)는 completed 이외 상태에 종료 코드 1을 설정한다.

저장소 내 [OpenCode 구현](../upstream/packages/opencode/src/session/prompt.ts)은 agent.steps가 없으면 Infinity를 사용하며 지정 단계에 도달하면 정리 메시지를 추가한다. 해당 호출은 tools도 전달한다. 배포 바이너리와 동일한 코드인지, DSH와 Codex 자체의 내부 한도 도달 처리는 이번 실험에서 확인하지 않았다.

## 검사 직후 같은 입력에서 검증 안내만 제거하기

2026-12-16 · [실행기](../scripts/next-regression/review_replay.py) · [표 구분선](regression-1214/review-replay/plain.json) · [단계별 기능](regression-1214/review-replay/multi-file.json)

검증 상태를 출력하는 Next 빌드로 두 과제를 한 번씩 실행했다. 앞선 첫 변경 후 검사 안내를 두 과제 모두에 적용해 검사 시점을 확보했다. 최초 변경 뒤 지정 검사가 성공한 직후, 기본 검증 안내가 붙은 요청을 메모리에 보존했다. 원래 작업을 끝낸 후 해당 요청의 검증 안내와 그에 딸린 근거 대조 문단을 포함하거나 제거해 포함 → 제거 → 제거 → 포함 순으로 재전송했다. 이전 대화와 도구 결과, 다른 안내는 유지했다. 재생 응답은 도구 실행기에 전달하지 않았다. 조건별 요청 해시가 반복마다 같고 두 조건 사이에는 다름을 확인했다.

| 과제와 재생 지점 | 안내 있음 | 안내 없음 | 최초 실행 판정 |
|---|---|---|---|
| 표 구분선, 1개 중 1개 변경, 요청 22 | 두 번 모두 read 1건 | 두 번 모두 read 1건 | 완료 |
| 단계별 기능, 4개 중 1개 변경, 요청 5 | 두 번 모두 edit 3건 | 두 번 모두 edit 3건 | 완료 |

두 최초 실행 모두 독립 검사를 통과했고 새 출력은 verification.status=passed, requirements=unassessed였다. 단계별 기능에서는 첫 검사 2건 통과 시점에 세 파일이 남아 있었고 최종 검사에서는 4건이 통과했다. 검증 안내를 제거해도 다음 도구 종류와 개수에는 차이가 없었다. 도구 인자와 답변의 동일성, 재생 이후의 완료율은 측정하지 않았다. 과제별 한 이력의 반복이라 독립 표본 8개로 해석할 수 없다.

```bash
bun build --compile next/cli.ts --outfile "$D/next"
python3 -B scripts/next-regression/review_replay.py "$D/next" "$D/review-replay"
```

## 복합 TUI 과제의 요구사항별 추적

2026-12-16 · [실행기](../scripts/next-regression/requirements.py) · [부분 수정 대조](../scripts/next-regression/requirements_check.py) · [집계](../scripts/next-regression/requirements_summary.py)

9aac9c9의 대화창에서 표 구분선 줄바꿈, 한글 두 번째 칸 선택, 복사 완료 안내로 인한 이동을 수정하고 기존 테스트를 보존하며 회귀 테스트를 추가하는 과제다. 기존 전체 통과 기준을 유지했다. 진단용 검사는 원래 테스트에 각 증상 검사를 하나씩 추가하여 별도로 실행한다. 선택 검사는 마우스를 놓기 전에 끝내고, 이동 검사는 한글 첫 칸에서 드래그해 선택 경계 문제와 구분한다. 따라서 원래 테스트 자체가 깨지면 증상별 검사도 실패할 수 있다.

| 채점기 대조 구현 | 구분선 | 한글 선택 | 복사 안내 | 전체 통과 |
|---|---|---|---|---|
| 원본 | 실패 | 실패 | 실패 | 실패 |
| 구분선만 수정 | 통과 | 실패 | 실패 | 실패 |
| 한글 선택만 수정 | 실패 | 통과 | 실패 | 실패 |
| 복사 안내만 수정 | 실패 | 실패 | 통과 | 실패 |
| 616ac18과 기준 회귀 테스트 | 통과 | 통과 | 통과 | 통과 |

기본 → 추적 → 추적 → 기본 순으로 실행했다. Next의 기존 todowrite를 양쪽 모두 사용할 수 있다. 추적 조건에서만 첫 모델 요청에 요구사항별 목록을 저장하고 상태를 갱신하며 최종 보고 전에 근거와 대조하라는 안내를 한 번 덧붙였다. 항목 작성과 갱신은 에이전트가 담당한다. 실제 항목별 자동 판정 장치는 없으며 숨은 검사는 종료 후 별도 컨테이너에서만 실행한다. CLI 180초, 외부 평가기 48요청, 기본 도구 32라운드, 응답당 1,536토큰, 추론 off, 온도 0이다.

예비 실행 네 건은 평가기에서 todowrite 권한이 빠져 전부 제외했다. 추적 두 건 모두 첫 호출이 거부됐다. 평가 전용 허용 목록을 수정하고 거부가 관측된 실행은 집계하지 않도록 했다. 제품 권한은 유지했다.

[본실험 점수표](regression-1214/requirements/scores.csv) · [실행 설정](regression-1214/requirements/manifest.json)

| 실행 | 목록 저장 | 첫 편집 제안 | 구분선 | 한글 선택 | 복사 안내 | 회귀 테스트 추가 | 전체 완료 |
|---|---|---:|---|---|---|---|---|
| 기본 1 | 없음 | 없음 | 실패 | 실패 | 실패 | 없음 | 실패 |
| 추적 2 | 5개 | 32 | 실패 | 실패 | 실패 | 없음 | 실패 |
| 추적 3 | 5개 | 25 | 통과 | 실패 | 실패 | 없음 | 실패 |
| 기본 4 | 없음 | 32 | 실패 | 실패 | 통과 | 없음 | 실패 |

두 추적 실행 모두 첫 번째 요청에 5개를 저장했다. 1개 진행 중, 0개 완료 상태였으며 후속 갱신은 관찰되지 않았다. 개별 항목 본문은 수집하지 않아 요구별 대응 여부는 알 수 없다. 네 건 모두 기존 테스트는 통과했지만 원본 결함을 검출하는 회귀 테스트는 추가되지 않았다. 외부 요청 한도 전에 Next 도구 32라운드를 소진했다. 목록 작성을 유도하는 것만으로 개선은 확인되지 않았다. 지속적으로 상태를 갱신하는 전략의 효과는 미측정이다.

```bash
R=scripts/next-regression
export CROAK_EVAL_IMAGE=node:22-bookworm
python3 -B "$R/requirements_check.py"
python3 -B "$R/requirements.py" "$D/next" "$D/requirements"
python3 -B "$R/requirements_summary.py" "$D/requirements" "$D/requirements-results"
```

### 복합 TUI 과제의 중간 점검

기존 실행의 첫 편집 묶음 전까지 읽기·검색은 39, 38, 33, 35회였다. 편집이 없으면 끝까지 집계했다. 도구 이름과 인자 문자열 해시가 같은 재호출은 0회였다. 다른 인자로 같은 코드를 읽었는지는 알 수 없다.

같은 평가 바이너리와 과제에서 첫 요청 안내를 고정했다. 목록 안내만 주는 조건(track)과 완료된 요청이 8·16·24개일 때 다음 도구 사용 가능 요청에 상태 갱신 안내를 추가하는 조건(review)을 순서대로 track → review → review → track으로 실행한다. 안내는 해당 요청에서만 추가한다. 안내가 실제 전달됐는지와 목록 갱신, 첫 편집 시도, 실제 파일 변경, 증상별 검사와 회귀 테스트를 분리해 본다. 첫 편집 번호는 다음 요청에 실린 직전 도구 호출로 산출하며 편집 성공을 보장하지 않는다. 점검 자체도 도구 라운드를 쓸 수 있다.

```bash
R=scripts/next-regression
python3 -B "$R/requirements.py" "$D/next" "$D/review" --review
python3 -B "$R/requirements_summary.py" "$D/review" "$D/review-results"
```

2026-12-16 · [실행 조건](regression-1214/requirements-review/manifest.json) · [채점표](regression-1214/requirements-review/scores.csv)

| 조건 | 첫 편집 요청 | 첫 파일 변경(초) | 증상별 통과 | 테스트 추가 | 제출 상태 테스트 통과 | 전체 성공 |
|---|---|---|---|---|---|---|
| 목록만 1·4 | 25, 23 | 35.85, 30.38 | 각각 구분선 | 0/2 | 2/2 | 0/2 |
| 중간 점검 2·3 | 18, 18 | 42.20, 40.45 | 각각 한글 선택·알림 | 2/2 | 0/2 | 0/2 |

점검 3회씩 전달을 확인했다. 두 실행 모두 17번째 요청에서만 한 차례 갱신했다. 5항목에서 6항목으로 늘고 완료 수가 0에서 1로 바뀌었다. 본문을 저장하지 않아 해당 항목의 정확성은 알 수 없다. 두 점검 실행의 도구와 인자 해시 기록은 29번째까지 일치했다. 첫 편집 전 조회는 26회씩으로 줄었지만 실제 파일 변경 시점은 더 늦었다. 네 실행 모두 34회 요청, 도구 32라운드 소진으로 끝났다. 단일 과제의 반복이므로 효과 크기를 추정하지 않는다.

### 도구 실행 상한 32·64 비교

2026-12-16 · [실행 조건](regression-1214/rounds/manifest.json) · [점수와 도구 사용 시점](regression-1214/rounds/scores.csv)

[복합 TUI 과제](../scripts/next-regression/repo_task.py)에서 추가 목록·점검 안내를 끄고 32 → 64 → 64 → 32 순서로 비교한다. 테스트용 복사본에서만 기본 상한을 200으로 높인 뒤 단일 바이너리의 CROAKCODE_MAX_TOOL_ROUNDS로 두 조건을 설정한다. 역할을 재정의하면 역할 프롬프트까지 달라질 수 있어 피했다. 실제 적용값은 turn_config 이벤트로 검증한다. 평가기 한도는 공통 80요청·420초다. 설정된 모델 별칭, 과제·시스템·도구 정의 해시와 온도 0, 출력 한도 1,536, 추론 비활성화를 확인한다.

편집 시도는 도구 호출 묶음 순서로 집계한다. 여러 도구가 함께 실행되면 한 라운드다. 셸 호출에는 거절되거나 실패한 시도도 포함되므로 실제 검사 횟수는 checks로 구분한다. 입력 토큰은 요청별 보고량의 합이며 캐시 비용을 추정하지 않는다. 기본 진행 안내는 8회와 1회가 남으면 발동하므로 조건별 안내 시점이 다르다.

```bash
R=scripts/next-regression
export CROAK_EVAL_IMAGE=node:22-bookworm
python3 -B "$R/rounds.py" "$D/rounds"
python3 -B "$R/rounds_summary.py" "$D/rounds" "$D/rounds-results"
```

| 순서 | 라운드 상한 | 첫 편집 라운드 | 32 이후 조회·편집·셸 호출 수 | 증상 통과 | 초 | 입력 토큰 | 출력 토큰 |
|---|---:|---:|---|---|---:|---:|---:|
| 1 | 32 | 32 | 해당 없음 | 구분선 | 54.34 | 913,106 | 3,589 |
| 2 | 64 | 64 | 31·1·0 | 구분선 | 96.11 | 3,277,122 | 5,892 |
| 3 | 64 | 31 | 32·0·0 | 구분선 | 124.60 | 2,618,865 | 7,806 |
| 4 | 32 | 없음 | 해당 없음 | 없음 | 65.01 | 951,084 | 4,052 |

모두 내부 상한에 도달했고 회귀 테스트 추가와 과제 성공은 각각 0/4였다. 세 번째 실행에서 출력이 잘린 뒤 동일한 직전 호출과 결과가 다음 요청 이력에 다시 기록돼 중복을 제외했다. 네 건 모두 관측한 묶음 수와 모델의 tool_calls 종료 횟수가 일치했다. 64 조건에서 경과 시간은 평균 110.36초로 32 조건 59.68초의 약 1.85배, 누적 입력 토큰은 약 3.16배였다. 서로 다른 실행이므로 각 실행의 32번째 상태가 동일하다고 가정할 수 없다.

## 2026-12-16 · 제품 개선 기준선 재측정

사전 검색 “benchmarking same model different coding harnesses tools agent harness evaluation SWE bench variance”. [Same Model, Different Harness](https://arxiv.org/abs/2608.26218)는 같은 모델과 과제에서 하네스 구성 차이를 비교한다. 이번에는 단일 요소 인과 추정에 앞서 병목을 선별한다. bug, feature, refactor, tests, multi-file, parser 여섯 수정 과제를 기존 독립 검사로 평가한다. 각 셀 1회, 모델 별칭과 추론 비활성화·온도 0·출력 1536을 확인한다. 외부 요청은 48회, 도구·역할·권한 차이를 명시한다. 정상 종료·검증·산출물을 분리한다. Codex의 로컬 Responses 404는 연결 실패로 기록한다. 프로토콜 변환 시 별도 표시한다.

### 2026-12-17 · 같은 산출물 기준에서 어디에 비용이 드는가

[12월 16일 원래 세 조건](regression-1214/product-matrix/baseline.csv)과 [17일 최신 Next](regression-1214/product-matrix/current.csv)를 분리했다. [기존 실행 환경](regression-1214/product-matrix/baseline.json)과 [현재 환경](regression-1214/product-matrix/current.json)에 빌드와 평가 파일 해시를 남겼다. 셀당 1회이며 전날은 과제마다 순서를 순환했고 최신 Next는 따로 실행했다. 시간은 클라이언트 실행 시간 합계다.

| 조건 | 독립 검사 | 종합 통과 | 요청 | 초 | 입력 토큰 | 출력 토큰 |
|---|---:|---:|---:|---:|---:|---:|
| Next 기존 기본 32 | 6/6 | 6/6 | 61 | 123.63 | 503,675 | 8,933 |
| OpenCode | 6/6 | 6/6 | 41 | 71.89 | 244,456 | 4,665 |
| DSH | 6/6 | 5/6 | 39 | 92.42 | 244,690 | 5,819 |
| Next 현재 기본 상한 없음 | 6/6 | 6/6 | 62 | 151.92 | 526,300 | 9,050 |

[실행기](../scripts/next-regression/product_matrix.py)에 Next 바이너리, 새 결과 디렉터리, 클라이언트 이름들을 순서대로 준다. 현재 기본값은 마지막에 `--product`를 붙인다. [집계기](../scripts/next-regression/product_summary.py)에 결과 디렉터리를 주면 설정과 요청별 사용량을 검사한다. 각 실행은 격리한 Python 수정 과제이며 실사용 저장소 대표성은 미확인이다. 모델 별칭 litellm-head/default, thinking off, 온도 0, 출력 1536, 외부 48요청, 180초다. 별칭 뒤 가중치의 동일성은 확인하지 못했다. Next는 테스트 명령만 shell 허용, OpenCode는 pure, DSH는 별도 이미지와 workspace-write다. 사용자 개입 없이 실행했으며 실제 개입 필요도는 측정하지 않았다.

종합 통과에는 정상 종료·답변·범위·요구된 테스트 기록·독립 검사가 필요하다. DSH multi-file은 PASS로 답했고 bash 호출이 있었지만 인정된 테스트 기록이 비었다. 실행 누락과 평가기 인식 실패는 구별할 수 없다.

[파서 요청별 기록](regression-1214/product-matrix/parser.json)에서 previous는 직전 응답이 다음 요청 이력에 남긴 도구다. 최신 Next는 11.45초에 처음 변경했고 OpenCode는 13.65초였다. 완료는 각각 90.27초와 21.76초였다. 파서를 빼면 요청은 34 대 33, 입력은 106,211 대 168,964다. 파서에서는 28 대 8, 입력 420,089 대 75,492다. Next는 두 번 모두 도구 오류 3건과 테스트 기록 6회가 있었고, 마지막 테스트 수는 Next 9, OpenCode 6, DSH 7이다. 추가 테스트가 유용했을 가능성이 있다. 최신 Next의 첫 검증 안내는 16번째 요청에 나타나므로 앞선 비용 전체를 안내로 설명할 수 없다.

사후 검색(12월 17일) “site:arxiv.org coding agents trajectory efficiency redundant tool calls SWE bench verification”. [What Resolve Rate Hides](https://arxiv.org/abs/2607.06184)는 SWE-bench Verified의 2,500개 경로에서 성공한 실행도 실패 작업량이 다르고 반복 패턴은 난이도의 단서일 수 있음을 보였다. 여기서는 소규모 합성 과제라 반복 자체를 낭비로 판정하지 않는다. 다음은 편집마다 격리 복사본을 독립 채점해 최초 요구 충족 전 오류 복구와 이후 추가 검증을 분리한다. 추가 테스트의 결함 탐지력도 비교한 뒤 종료 정책을 판단한다.

**Codex는 비교 불가로 남겼다.** 로컬 Responses가 HTTP 404를 반환해 [텍스트·도구 변환기](../scripts/next-regression/matrix_responses.ts)를 사용했다. namespace를 지원하고 오프라인 웹 검색을 끈 뒤 bug에서 48요청, 변경 없음이었다. [4회 진단](../scripts/next-regression/matrix_probe.py)에서 exec_command가 실패했다. 임시 홈을 분리해도 bubblewrap 오류가 남았고, 동봉 bwrap을 읽기 전용으로 연결하자 user namespace 생성 오류가 확인됐다(9.83초, sandbox_error=true). 평가 환경을 바꿔야 하므로 나머지 셀을 중단했다. 변환기 테스트와 실제 명령 실행 가능성은 별개다. 이후 동일 격리 정책에서 명령 실행을 먼저 확인한 뒤 별도 조건으로 측정한다.

### 2026-12-17 · 실제 신고 두 건을 분리한 비교 계획

사전 검색 “site:arxiv.org SWE bench real issues fail to pass tests reproducibility agents variance”. [SWE-Bench Pro Verified](https://arxiv.org/abs/2609.08149)의 정답 노출과 요구 범위 불일치 지적을 반영한다. 여기서는 단일 저장소의 TUI 결함 두 건을 선별한다. 원래 코드가 공개 검사에 통과하고 숨긴 회귀 검사에 실패하며 당시 수정본이 둘 다 통과해야 유효하다. 스크롤 강조(d69edc9)와 한글 선택(616ac18)을 각각 부모 커밋에서 시작한다. Next와 OpenCode 순서를 바꾸고 각 1회 탐색 후 한쪽만 고쳤다면 역순으로 재확인한다. 48요청, 180초, 제품 비교의 모델 설정을 유지한다. 산출물과 종합 완료를 분리하고 양쪽 실패도 보고한다.

두 과제가 모두 같은 화면 모듈인 점을 보완하려고 첫 결과 집계 전 스트림 바이트 제한 설정(5852355)을 별도 추가했다. 양수 초과 거부와 0 허용을 검사하고 고정 오류 문구는 요구하지 않는다. 동일한 수정 전후 검사와 반복 기준을 적용한다.

#### 과제 구성과 판정

[실행기](../scripts/next-regression/history_pair.py)는 각 부모 커밋의 next 최상위 TypeScript 구현과 템플릿에 관련 공개 테스트 묶음만 넣는다. 모델에 수정 대상 파일을 명시한다. 실제 저장소 전체의 파일 탐색 능력까지는 측정하지 않는다. 별도 컨테이너에서 원본 공개 검사와 당시 회귀 검사를 다시 실행한다. 한글 선택 검사에서 표 폭 전용 테스트는 제외했다. 스트림은 [추가 경계 검사](../scripts/next-regression/stream_boundary.ts)로 기본 8 MiB와 한 바이트 초과, 0, 두 청크의 누적 제한을 확인했다. 초기 준비에서 git ls-tree의 하위 디렉터리 기준 때문에 소스 목록이 비어 공개 검사부터 실패해 폐기했고 --full-tree로 고쳤다. 세 과제 모두 수정 전 공개 통과·회귀 실패, 당시 수정본 양쪽 통과를 확인했다.

[집계기](../scripts/next-regression/history_report.py)는 양쪽 결과를 함께 확인한다. original은 기존 공개 검사, hidden은 회귀 사례가 포함된 검사, judge는 둘 다 통과, passed는 범위·검증 기록·답변·종료까지 통과다. test_runs의 1은 Python 실행기가 통과한 수다. 개별 Bun 테스트 수와 다르다. steps.json은 요청 시점에서 직전 도구명·인자 해시 및 결과 크기·해시를 기록한다. 해시가 달라도 줄 범위가 겹칠 수 있다.

스크롤 강조에서 Next는 외부 48회 한도까지 변경이 없었다. 요청 18~48에 남은 직전 행동은 모두 단일 read였고 31개 인자 해시와 31개 결과 해시가 각각 달랐다. OpenCode는 32.11초에 처음 수정하고 180초에 중단됐다. 마지막 상태는 공개·회귀 검사 모두 실패했다. 이 사례로 빠른 편집의 효과를 단정하거나 강제 편집을 도입할 근거는 없다.

세 과제에서 산출물 통과가 갈리지 않아 탐색 범위를 한 번 더 늘렸다. 같은 5852355의 별도 요구인 OpenAI·Anthropic 사용량 정규화와 합산 API를 네 번째 과제로 정했다. 기존 공개 테스트와 두 공급자의 당시 검사를 적용하고, 한쪽만 해결하면 역순으로 반복한다. 동일 커밋에서 분리한 두 과제는 독립적인 저장소 표본으로 취급하지 않는다.

한글 선택에서 Next는 shell 19건이 모두 평가기에서 거절됐다. 그중 18건의 인자 해시가 같다. 요청 29~48에서 이전 shell과 grep의 같은 인자 쌍이 10번 연속 나타났다. OpenCode는 35.64초부터 파일을 변경했으나 기존 검사만 통과했다. Next에만 테스트 명령 해시를 허용하는 평가기와 다른 클라이언트의 자체 권한 처리가 달라 명령 선택과 권한 정책이 섞여 있다. shell의 정확한 의도는 해시로 복원할 수 없다. 스크롤에서는 Next의 명시적 허가 거절이 0건이었다. 두 실패를 동일 원인으로 설명하지 않는다.

화면 과제 사후 검색(12월 17일) “site:arxiv.org SWE-agent agent computer interfaces search tools shell repeated failures agent coding”. [SWE-agent](https://arxiv.org/abs/2405.15793)는 저장소 탐색·편집·검증 인터페이스에 따라 성과가 달라짐을 보였다. 이 연구는 다른 모델과 SWE-bench를 사용했고 이번 권한 거절의 인과 근거가 되지 않는다. 다음에는 같은 권한 경계를 유지한 채 실행 가능한 명령과 대체 도구를 미리 명시하는 조건을 비교한다. 거절 수 감소만으로 개선으로 판정하지 않고 독립 검사와 종합 완료를 본다.

#### 실제 과제 결과

[8건 집계](regression-1214/history-pair/scores.csv) · [호출 기록](regression-1214/history-pair/steps.json). 표는 독립 검사 결과와 요청 수다. 종합 판정도 같았다.

| 과제 | Next | OpenCode |
|---|---|---|
| 스크롤 강조 | 실패 48 | 실패 38 |
| 한글 선택 | 실패 48 | 실패 48 |
| 스트림 크기 설정 | 통과 14 | 통과 10 |
| 토큰·캐시 집계 | 실패 17 | 실패 10 |

두 하네스 모두 1/4로, 한쪽만 통과해 역순 반복하는 조건은 없었다. 각 셀 1회이며 사용자 신고 두 건과 같은 커밋의 기능 두 건이다. 이 표로 일반 성능이나 동등성을 추정하지 않는다. 스트림은 모두 통과했고 집계에서는 두 하네스 모두 공개 테스트를 통과하고 RESULT=PASS라고 보고했지만 독립 검사에 실패했다. 격리 채점에서 실패 assertion이나 후보 패치를 보관하지 않아 어느 공급자 조건이 실패했는지 확인할 수 없다.

추가 사후 검색(12월 17일) “site:arxiv.org coding agents false positive plausible patches incomplete tests hidden SWE bench correctness”. [What Makes Good Data for Training Coding Agents?](https://arxiv.org/abs/2611.30207)는 SWE-Gym 훈련 과제에서 올바른 수정안을 거절하는 검사를 지적한다. 이번 소표본의 오류율로 옮길 수 없다. 5852355의 테스트 변경을 대조해 스트림 제한 테스트는 집계 과제에서 제외했고 두 공급자 사례와 SSE 도우미, contextTokens 가져오기가 추가됐음을 확인했다. 기준 수정 통과만으로 다른 유효한 구현의 오거절 가능성을 배제할 수 없다. 다음부터는 원문 없이 실패 검사 식별자와 실패 유형을 남긴다.

### 2026-12-17 · 셸 허가 거절의 분리

사전 검색 “site:arxiv.org tool use LLM documentation RestGPT Gorilla APIBench documentation retrieval hallucination”. [Gorilla](https://arxiv.org/abs/2305.15334)는 API 문서 검색과 호출 정확성을 다뤘다. 여기서는 학습이나 검색 대신 격리 평가기의 실제 허용 명령을 사전에 알려 한글 선택 과제의 19건 거절과 비교한다. 같은 Next 바이너리와 권한을 유지한다. 403과 서비스 오류 구분은 별도 제품 검사로 다룬다. 거절, 반복, 편집, 독립 검사와 종합 통과를 분리한다.

[4조건 결과](regression-1214/history-pair/permits.csv) · [집계기](../scripts/next-regression/permit_report.py). 기존 빌드에서 안내 없음/있음은 거절 19/0건, 403을 구분하는 빌드는 12/0건이었다. 안내한 두 건만 허용된 테스트를 한 번씩 실행했다. 네 건 모두 변경이 없고 독립 검사에 실패했다. 기존 빌드의 안내 조건은 read 반복으로 중단했고 나머지는 48회 상한에 닿았다. 셀당 1회로 19와 12의 차이를 제품 효과로 해석할 수 없다.

이력 평가기는 앞으로 허용된 테스트 argv와 탐색 도구를 공통 과제 안내에 명시한다. 기존 조건은 HISTORY_SHELL_GUIDE=0, Next 단독은 HISTORY_NEXT_ONLY=1로 재현한다. 이는 평가용 안내다. 실제 사용자 환경의 명령 목록은 달라질 수 있다. 이 실험의 403은 평가기가 반환했다. Next는 실제 게이트에서도 실행 허가 API의 403과 통신 실패를 구분하며 셸이 거절되면 동일 작업의 재시도와 우회를 피하도록 알린다. 기존 승인 및 서명 검사는 유지한다.

사후 검색(12월 17일) “site:arxiv.org agent tools failure recovery repeated errors feedback tool calling benchmark ToolSandbox”. [Loud Failures, Quiet Failures](https://arxiv.org/abs/2610.10062)는 주입한 도구 장애의 인식과 복구를 구별했다. 이번에는 실제 평가 규칙이 원인이며 사전 안내로 거절이 사라져도 편집으로 전환되지 않았다. 다음 관측은 첫 편집 전 조회 범위와 새로 얻은 근거다.

### 2026-12-17 · 거절 없는 한글 선택 과제의 탐색과 편집

사전 검색 “site:arxiv.org coding agents localization editing trajectory SWE bench relevant code retrieval Agentless”. [Small Agents with Semantic Search](https://arxiv.org/abs/2610.05099)는 파일 위치 탐색을 분리한다. 여기서는 파일명이 이미 주어져 있다. 616ac18 부모의 강조(3989)와 알림 행 높이(1212~1213)를 기준으로, 편집 전 read 반환과 grep 일치 줄을 기록한다. 수정안과 일치할 필요는 없다. 기존 허가 안내를 유지하고 기본 조건과 두 위치만 알려 준 진단 조건을 각 한 번 비교한다. 첫 변경, 독립 검사와 종합 통과가 기준이다. 위치 제공은 실제 제품에서 사용할 수 없는 사후 정보다.

사후 겸 반복 감지 실험 사전 검색(12월 17일) “site:arxiv.org coding agents loop detection repeated tool calls trajectory loops SWE bench”. [Deterministic Anchoring](https://arxiv.org/abs/2606.26979)는 구조 정보와 코드 검색 경로를 다루며 여기서 쓰는 정답 좌표의 효과나 반복 주기 길이를 입증하지 않는다. 기본 조건에서 두 위치 모두 요청 13까지 반환됐다. 위치 제공 시 독립 검사는 통과했지만 41번째에야 편집했고 이후 테스트가 없었다. 기본 조건의 요청 37~48 직전 네 구간의 인자와 결과 해시까지 세 번 같았다. 기존 안내와 독립적으로 2~4회 주기를 한 번 알리는 후보를 정답 위치 없이 비교한다. 반복 감소, 실제 변경 및 종합 완료를 구분한다.

#### 위치를 읽은 시점과 최초 편집

[기본·좌표 제공 순서의 기록](regression-1214/locations/comparison.json) · [후보](regression-1214/locations/cycle.json) · [집계](../scripts/next-regression/location_report.py). 반환 시점은 도구 결과가 포함된 다음 모델 요청 번호다. read로 확인된 tui.ts 줄 수는 첫 편집 묶음 전까지 집계했다. 전체 4,104줄이며 검색 결과는 포함하지 않는다.

| 조건 | 높이·강조 첫 반환 | 중복 포함 / 고유 줄 | 첫 편집 호출 | 독립 검사 | 종합 |
|---|---|---|---|---|---|
| 기본 | 10·13 | 4,498 / 3,164 | 없음 | 실패 | 실패 |
| 위치 제공 | 3·4 | 2,816 / 2,684 | 41 | 통과 | 실패 |
| 반복 안내 후보 | 9·12 | 4,236 / 4,054 | 없음 | 실패 | 실패 |

권한 거절은 모두 0건, 각각 한 번씩 외부 48요청을 소진했다. 위치 제공 조건은 60.61초에 첫 변경이 생겼다. 기록상 유일한 테스트가 변경 전이라 verified가 참이어도 변경 후 검증의 증거는 아니다. 조건별 편집 성공률이나 위치 제공의 인과 효과를 추정할 수 없다.

기본의 10번째 요청에서 일반 탐색 안내를 보내 기존 두 호출 교대 감시도 종료됐다. 뒤의 3782~3811, 3812~3911, 3912~4011, 4012~4104행 반복은 감시를 유지해도 두 호출 주기와 일치하지 않는다. [후보 패치](regression-1214/locations/cycle.patch)는 일반 안내 뒤에도 단일 조회 2~4개 주기를 감시한다. 앞 35회는 고유 조회로 대체하고 마지막 12회 패턴을 재생하니 44번째 요청에서 안내했다. 후보 포함 91개 검사 통과. 실제 후보 실행은 [대조](../scripts/next-regression/cycle_compare.py) 결과 요청 3부터 직전 행동 또는 반환값이 달랐고 반복 안내가 발동하지 않았다. 효과 미확인으로 후보는 패치로만 보존했다.

사후 검색(12월 17일) “site:arxiv.org coding agents successful failed trajectories search loops verification What Resolve Rate Hides”. [What Resolve Rate Hides](https://arxiv.org/abs/2607.06184)는 탐색 반복을 과제 난이도의 단서로 보며 원인으로 단정하지 않는다. 우리 단일 과제에서도 반복 없는 광범위 조회만으로 한도를 소진했다. 다음 비교는 정답 위치 없이 탐색 중 이미 확인한 요구별 근거와 아직 필요한 증거를 구별할 때 첫 유효 편집과 변경 후 검증이 앞당겨지는지 본다.

### 2026-12-17 · 첫 편집 전 탐색과 마지막 검증의 하네스 대조

사전 검색 “site:arxiv.org SWE-bench agents localization repair testing phases Agentless”. [Agentless](https://arxiv.org/abs/2407.01489)는 위치 탐색, 수정, 검증을 명시적으로 나눈다. 여기서는 제품의 자율적인 흐름을 관찰한다. 616ac18의 한글 선택 기본 조건과 동일한 과제, 위치 안내 없음, 기존 Next 기록에 DSH·OpenCode를 각 1회 추가한다. 첫 편집 제안과 실제 변경을 나누고 마지막 편집 뒤 테스트 및 독립 검사 여부를 확인한다. 셸 도구 형식과 강제 권한은 다르다.

#### 구현에서 확인한 차이

- Next의 next/chat.ts는 쓰기 도구가 있는 일반 턴에서 연속 탐색 네 라운드 후 한 번 안내한다. 수정 성공과 셸 결과에 따라 단계를 기록한다. 모든 편집 뒤 테스트 실행을 강제하지 않는다. next/fsafe.ts와 next/session.ts의 기본 읽기 상한은 50 KiB와 2,000줄이다.
- OpenCode 로컬 소스 b1dc1c3의 packages/opencode/src/session/system.ts:32는 별도 분기가 없는 모델에 default.txt를 택한다. session/prompt/default.txt:64–74는 주변 맥락 확인과 가능한 테스트를 주문한다. session/prompt.ts:1339,1454에서 설정된 마지막 단계에 메시지를 더한다. tool/read.ts:14–17의 기본 읽기 상한은 Next와 같다. tool/edit.ts:194–201의 LSP 진단은 실제 회귀 검사와 다르다. 이 실행에서 LSP가 동작했는지는 확인하지 못했다.
- DSH 설치본 0.2.2-rc.5의 dsh-agent-loop/lib/index.js:970–990은 도구 요청이 없으면 완료하고 도구 실행이 끝나면 부가 문맥을 다음 단계에 넣는다. dsh-tool-fs/lib/index.js:547,1381에는 부분 수정과 떨어진 여러 영역의 패치에 대한 지침이 있다. 이 과제의 첫 실행은 edit를 사용했다. 도구별 지침이 실제 편집 전환을 유발했다고 볼 수 없다.

소스는 로컬 참고본이다. 평가 바이너리와 설치 소스의 빌드 동일성 및 모든 동적 프롬프트는 검증하지 않았다. 세 조건의 workload.py 해시는 같지만 Next의 shell 인자 예시가 공통 지시에 포함됐고 DSH와 OpenCode의 bash 인터페이스와 다르다. DSH는 별도 이미지이고 Next만 평가기 명령 허가를 강제한다. 요청 번호에는 부가 호출도 포함되며 반환 기록은 바로 전 도구 묶음을 담은 요청으로 센다.

#### 한글 선택 과제의 실행 결과

[원문을 제외한 호출 경로](regression-1214/locations/peers.json)와 [집계 코드](../scripts/next-regression/peer_paths.py). Next는 앞서 측정한 기본 조건을 재사용했다. DSH 첫 실행에서 file_path와 들여쓰기 없는 Line 행을 기존 계측기가 해석하지 못해 위치는 미상으로 남기고 계측 보완 후 재실행했다. 1차의 other 표시는 파일 분류 실패다. 2차는 별도 실행이며 1차의 누락을 2차 값으로 대체하지 않았다.

| 실행 | 두 위치가 모두 반환된 요청 | 첫 편집 제안 | 첫 파일 변경(초) | 마지막 편집 뒤 지정 테스트 | 독립 검사 | 종료 |
|---|---:|---:|---:|---|---|---|
| Next | 13 | 없음 | 없음 | 해당 없음 | 실패 | 48요청 한도 |
| OpenCode | 7 | 없음 | 없음 | 해당 없음 | 실패 | 48요청 한도 |
| DSH 1차 | 미상 | 35 | 53.15 | 기록 없음 | 통과 | 48요청 한도 |
| DSH 2차 | 8 | 23 | 36.03 | 통과 | 통과 | 39번째 출력 길이 제한 |

Next의 37~48번째 요청 이력에서는 단일 read 네 개가 세 주기, OpenCode 15~44번째에서는 단일 grep 다섯 개가 여섯 주기 반복됐다. 각 위치의 도구명, 인자 및 결과 해시가 일치한다. Next와 OpenCode의 테스트 기록은 모두 변경 없는 상태에서 수집됐다. OpenCode는 이전 안내 없는 한글 과제에서는 편집했으므로 이번 행동을 제품의 고정 성향으로 해석하지 않는다.

DSH 2차는 23번째 요청에 검색 결과 15줄을 받고 두 edit를 제안했다. 35번째까지 edit 결과 17건, 36번째에 지정 테스트 결과, 이후 3개 요청에는 read 결과가 담겼다. 종료 사유는 max-tokens이고 마지막 모델 응답은 length였다. 독립 검사 통과는 최종 파일 기준이다. 테스트 직후에도 읽기를 이어간 이유는 관측할 수 없다. 종합 통과는 네 건 모두 없었다.

12월 17일 사후 검색 “site:arxiv.org SWE bench coding agents verification behavior tool use trajectories loops patch correctness tests” 및 “site:arxiv.org SWE-bench coding agents trajectory length completion premature termination verification token budget”. [What Resolve Rate Hides](https://arxiv.org/abs/2607.06184)의 실행 경로 분류와 [Deterministic Anchoring](https://arxiv.org/abs/2606.26979)의 탐색 지표를 참고했다. 두 연구의 벤치마크와 달리 여기서는 한 과제뿐이고 DSH만 두 번 관찰했다. 반복이 편집 실패를 일으켰는지, 편집에 필요한 근거가 부족해서 반복했는지 분리되지 않는다. 다음에는 정답 위치를 주지 않고 동일한 Next의 편집 전 상태에서 기존 흐름과 확인된 근거·남은 요구를 대조하는 조건을 비교한다. 독립 검사와 마지막 편집 이후 테스트 및 정상 보고를 별도로 평가한다. 제품 변경은 보류한다.

### 2026-12-17 · DSH 첫 편집 직전과 Next 동일 요청 번호 비교

사전 검색 “site:arxiv.org coding agents context editing tool feedback context length trajectory localization coding agent file editing ACI”. [What Context Does a Coding Agent Actually Need to Act?](https://arxiv.org/abs/2607.09691)는 정답 위치를 고정하고 맥락 표현을 바꾼다. 여기서는 정답 좌표 없이 Next 23번째 요청을 두 번 보내되 한쪽에만 최초 요청과 확보한 근거를 대조하는 지시를 한 번 붙인다. DSH 첫 편집 직전 두 건은 모두 grep, Next 같은 시점은 read였다. 검색 자체의 인과 실험은 아니다. 두 번 실행하고 요청 순서를 반대로 한다. 같은 상태의 즉시 편집 여부를 비교하고 한 번씩 각 조건을 실제로 이어간다. 별도 비교 응답은 실행하지 않고 48회 외부 한도 외 1회로 기록한다. 편집 전환과 독립 검사 및 수정 후 테스트를 구분한다.

#### 편집 직전의 요청 이력

| 실행·요청 | 입력 토큰 | 시스템 바이트 / 도구 수 | 최근 다섯 요청에 새로 나온 tui.ts 줄 | 다음 행동 |
|---|---:|---:|---|---|
| Next 23 | 56,847 | 1,230 / 13 | 116·120·50·118·178 | grep |
| DSH 2차 23 | 61,516 | 2,767 / 23 | 0·66·2·29·0 | edit 2건 |
| Next 35 | 66,639 | 1,230 / 13 | 0·0·0·0·0 | grep |
| DSH 1차 35 | 57,608 | 2,767 / 23 | 계측 불가 | edit 2건 |

시스템 바이트는 시스템 메시지 내용 배열의 JSON 직렬화 기준이다. 고유 줄은 직전 도구 결과에서 read·grep으로 인식된 tui.ts 줄 번호의 누적 차집합이다. 이전에 전달된 범위가 현재 맥락에 남아 있는지, 실제로 이해했는지는 알 수 없다. 첫 편집 직전의 DSH 두 건 모두 grep 결과 다음에 edit 두 건을 제안했다. Next도 35번째에는 다섯 요청 연속 새 줄이 없었지만 다시 검색했다. 검색 직후 또는 새 줄이 없을 때 무조건 편집시키는 정책의 근거로 삼기 어렵다.

DSH 설치본 dsh-tool-fs/lib/index.js:1455–1481은 방금 만들거나 편집한 경우를 제외하면 편집 전 읽기를 주문하며 file_path를 먼저 쓰도록 설명한다. Next의 next/session.ts:518 부근은 상대 경로와 일치 범위를 좁히는 방법을 명시한다. 두 도구 모두 기본적으로 한 곳을 찾아 문자열을 교체한다. 기존 평가 기록에는 시스템 본문과 스키마 원문이 없어 실제 조립된 문구의 동일성은 검증할 수 없다. 23번째에 DSH의 입력과 도구 수가 모두 더 많으므로 이 사례에서 짧은 입력이나 적은 도구 수를 성공의 필수 조건으로 볼 수 없다.

#### 요청 재확인 결과

[측정값](regression-1214/locations/decisions.json) · [요청 분기](../scripts/next-regression/decision_probe.py) · [안내와 응답 분류](../scripts/next-regression/decision_probe.ts) · [집계](../scripts/next-regression/decision_report.py). history_pair.py에서 HISTORY_NEXT_ONLY=1과 HISTORY_DECISION=guide 또는 control을 사용한다. 두 조건에 같은 모델 옵션을 적용했다. 한 쌍 안에서만 안내 이전 이력이 같고 두 쌍의 이력 해시는 다르다. 두 실행 모두 13번째까지 두 수정 지점이 반환됐고 명시적 거절은 없었다.

| 쌍 | 먼저 요청하고 폐기 | 실제 실행 | 종료 |
|---|---|---|---|
| A | 기본 read | 안내 read 2건 | 38회, 동일 grep 3회로 중단 |
| B | 안내 grep | 기본 grep | 48회 한도 |

안내는 두 경우 입력 247토큰을 추가했다. 즉시 편집 제안은 양쪽 모두 0/2였다. 두 실행 모두 파일 변경과 독립 통과가 없었다. 별도 요청은 각 1회로 실제 도구 실행에 포함하지 않았다. 출력된 도구 종류만 비교하며 같은 grep도 인자 동일성은 알 수 없다. 최초 요구 재제시와 수정 지시를 묶은 한 조건의 결과이며 각 요소의 효과를 분리할 수 없다.

사후 검색(12월 17일) “site:arxiv.org coding agent reminders interference interventions repeated search loops software engineering trajectories agent scaffolding”. [Deterministic Anchoring](https://arxiv.org/abs/2606.26979)은 검색과 읽기를 반복하는 흐름에서 구조적 관계를 다룬다. 이 검색 범위에서 이번 안내의 효과를 직접 검증한 논문은 확인하지 못했다. 안내는 제품에 반영하지 않는다. 다음은 일반 안내 없이 이미 읽은 곳의 함수명·줄 범위를 함께 제시하는 조건과 같은 길이의 위치 없는 조건을 비교한다. 정답 위치나 숨긴 검사 정보는 입력하지 않는다.

### 2026-12-17 · CroakCode에 자체 개선 작업 맡기기

사전 검색 “site:arxiv.org Darwin Godel Machine self improving coding agents evaluation held out”. [Darwin Gödel Machine](https://arxiv.org/abs/2505.22954)은 에이전트가 작성한 변경을 별도 코딩 과제로 검증한다. 여기서는 9dda8b5의 Next 바이너리와 소스를 분리하고 단일 개발 요청 수행 능력부터 본다. 대상은 일반 탐색 안내 후에도 같은 단일 조회가 2~4개 주기로 반복되는 현상이다. 기존 chat 테스트 보존, 새 테스트의 원본 실패·수정본 통과, 비공개 재생 통과, 수정 후 테스트 실행과 완료 보고를 각각 확인한다. 모델에는 기존 후보 패치와 채점 코드를 제공하지 않는다. 후보가 통과하면 별도 빌드에서 한글 선택 실사용 과제를 검증한다. 테스트 통과만으로 제품에 채택하지 않는다.

첫 실행 후 추가한 진단 조건은 새로운 원본 복사본에 순차 read 예시와 테스트 추가 방식만 명확히 한다. 첫 실행은 단일 조회의 주기를 병렬 배치 문제로 해석했다. 안내 두 부분이 함께 달라지고 실행별 편차가 있으므로 결과 차이를 한 문구의 인과 효과로 간주하지 않는다.

#### 자체 수정의 판정 범위

[실행기](../scripts/next-regression/self_trial.py)는 9dda8b5의 next 최상위 구현 파일, 두 템플릿, chat.test.ts를 일회용 컨테이너에 복제한다. 사용자 요청에 대상 파일과 반복 안내 형식을 명시했다. 같은 빌드의 Next가 작성한 패치를 [별도 집계기](../scripts/next-regression/self_report.py)로 추출했다. 독립 검사에는 이전에 보관한 반복 안내 후보의 테스트를 사용했다. 그 후보 코드는 작업 컨테이너에 제공하지 않았다. 실행기에서 허용하는 셸은 Bun 테스트를 호출하는 Python 실행기뿐이다.

| 조건 | 요청 | 첫 변경 | 종료 | 판정 |
|---|---:|---:|---:|---|
| [기본](regression-1214/self/first/result.json) | 48 | 42.73초 | 150.50초 | 병렬 배치로 오해, 테스트 실패 |
| [순차 예시](regression-1214/self/example/result.json) | 35 | 34.98초 | 101.38초 | 기존·추가·숨긴 검사 통과, 완료 보고 |

[첫 패치](regression-1214/self/first/candidate.patch)는 여러 도구가 한꺼번에 호출된 배치를 비교하고 일반 안내 뒤 기록을 멈추는 조건을 남겼다. 테스트 도우미도 변경했고 디버그용 model_error 기록이 남았다. [두 번째 패치](regression-1214/self/example/candidate.patch)는 안내 상태를 분리했다. 원인 보고에서 일반 안내 이후 관찰이 멈추는 문제와 두 호출만 비교하는 조건을 정확히 짚었다. 마지막 변경 이후 테스트를 통과했다.

추가 검토에서 두 번째 패치는 최대 여덟 항목의 창 전체를 절반씩 비교해 관련 없는 앞선 조회가 남는 경우를 놓쳤다. [접두 조회가 섞인 반례](regression-1214/self/prefix-cases.txt)를 원본 chat.test.ts에 붙여 후보 구현을 별도 확인하니 5개 중 4개 실패했다. 이 검사는 최초 통과 뒤 추가했다. [한글 선택 과제](regression-1214/self/example/transfer.json)는 48회, 76.69초, 편집 없음, 반복 안내 미발동이다. 수정 기능이 작동한 경우의 효과는 미확인이다.

SELF_REPAIR=1은 원본 실행 바이너리에 두 번째 패치가 적용된 소스를 맡긴다. X→A→B→A→B 한 가지 반례를 알려 주고 다른 길이와 주기의 경우까지 검사한다. 추출된 패치는 모두 9dda8b5 기준이다.

#### 반례를 받은 뒤의 보완

[보완 패치](regression-1214/self/repair/candidate.patch)와 [17요청 기록](regression-1214/self/repair/result.json). 첫 변경 27.78초, 43.22초에 오류 종료. 추가 반례와 기존 검사를 통과했으며 새로 작성한 테스트는 직전 후보에서 실패했다. 별도 빌드의 chat.test.ts와 원본 테스트에 반례를 붙인 prefix.test.ts도 모두 통과했다. 두 파일이 기존 테스트를 공유해 180회 실행 건수를 서로 다른 테스트 개수로 해석할 수 없다.

마지막 모델 요청들에서 같은 셸 인자 해시가 두 번 연속 확인되고 실행 기록의 마지막 테스트 수는 null이었다. 세 번째 동일 호출 중단과 일치하는 정황이 있지만 종료 사유 원문이 없어 확정하지 않는다. 정상 보고가 없고 셸 검증 기록이 완결되지 않아 종합 실패로 판정했다. 구현은 8개 창 안의 모든 구간을 검사하므로 홀수 길이의 불필요한 비교도 수행한다. 안내 문구도 길이와 무관하게 두 호출로 표현한다. 독립 검사 통과와 제품 채택을 분리한다.

사후 검색(12월 17일) “site:arxiv.org SWE bench plausible patches hidden tests incomplete agent patches generalization software repair test overfitting”. [Are Benchmark Tests Strong Enough?](https://arxiv.org/abs/2604.01518)는 기존 검사를 통과한 변형을 추가 테스트로 구별한다. 여기서는 대규모 변이 실험이 아니라 수동 코드 검토에서 나온 반례 다섯 개다. 한 사례의 통과를 자율 자기개선 능력으로 일반화하지 않는다.

[보완 빌드의 한글 선택 재측정](regression-1214/self/repair/transfer.json)도 80.12초, 48요청, 편집 없음으로 끝났다. 중복을 뺀 3,284줄이 반환됐고 권한 거절은 없었다. 두 후보 모두 이 과제에서 반복 안내가 발동하지 않았다. 따라서 탐색을 개선했다는 증거가 없고 안내가 발동했을 때의 효과도 미확인이다.

### 2026-12-17 · 반복 안내가 실제로 전송된 요청의 대조

사전 검색어는 “site:arxiv.org Wink coding agent runtime interventions task trajectory agent search loops 2602.17037”이다. [Wink](https://arxiv.org/abs/2602.17037)는 이상 행동이 감지된 에이전트에 교정 안내를 보낸다. 이번에는 CroakCode가 작성한 보완판에서 실제 반복 안내가 생성된 요청만 비교한다. 기존 한글 선택 과제의 읽기 좌표를 재생하며 검색·셸 호출과 원래 모델 응답은 복원하지 않는다. 마지막 네 조회가 두 번 반복된 직후의 모델 요청에서 안내 유무만 바꾼다. 조회 이력이 긴 조건과 짧은 조건 각각에서 호출 순서를 바꾸어 두 번씩 비교한다. 다음 응답의 편집·탐색 여부를 측정한다. 실제 수정과 테스트는 이 단계의 평가 범위 밖이다.

첫 비교에서 짧은 이력의 응답만 read에서 grep으로 바뀌었고 편집은 나오지 않았다. 같은 두 이력에서 이미 반환된 반복 구간을 안내에 함께 넣는 조건을 추가한다. 좌표는 마지막 반복 묶음에서 자동으로 가져온다. 원래 안내와 좌표를 함께 넣은 효과를 비교한다. 글자 수는 일치시키지 않는다.

#### 반복 안내 재생 결과

[측정 데이터](regression-1214/self/repeat-replay.json) · [실행기](../scripts/next-regression/repeat_replay.py). 보완 바이너리와 616ac18 부모의 동일한 과제로 기존 좌표를 순서대로 읽게 했다. 기록에서 분류한 read 35건과 핵심 범위가 이미 들어 있던 더 짧은 읽기 이력 11건에서 각각 마지막 네 구간이 두 번 반복됐다. 두 조건 모두 후보가 일반 탐색 안내 뒤 실제 반복 안내를 한 번 생성했다. 최초 준비에서 이미지 기본값을 고쳤고, 첫 비교에서는 모델 응답을 비교한 뒤 들어온 보조 요청을 다시 비교 대상으로 처리해 중단됐다. 보조 요청을 별도로 처리한 완료 실행만 집계했다.

| 재생 이력 | 안내 없음 | 반복 안내 | 반복 안내와 읽은 좌표 |
|---|---|---|---|
| 35개 읽기 | read 4/4 | read 4/4 | read 2/2 |
| 11개 읽기 | read 4/4 | grep 4/4 | grep 2/2 |

동일한 두 이력에 총 20회 모델 요청을 보냈다. 비교 순서를 앞뒤로 바꾸었고 두 번 실행한 배치의 대조 요청 이력 해시는 각각 일치했다. 길었던 기본 요청은 64,256 입력 토큰, 짧은 기본 요청은 18,619 토큰이었다. 반복 안내는 54토큰, 좌표는 추가로 53토큰이었다. 모델 별칭은 litellm-head/default, 온도 0, thinking off, 출력 1,536이다. 같은 도구 종류라도 인자나 의도가 같았는지는 기록하지 않았다. 모델 응답은 격리 컨테이너로 돌려보내지 않아 실제 편집과 테스트는 실행되지 않았다. 좌표 추가 조건은 실제 수정 위치 명시와 다르다.

사후 검색어는 “site:arxiv.org What Resolve Rate Hides search loops function selection completion behavior coding agents 2607.06184”이다. [What Resolve Rate Hides](https://arxiv.org/abs/2607.06184)는 최종 해결과 중간 수행 경로를 함께 분석한다. 이번 결과는 정체 안내가 조회 도구의 선택을 바꿀 수 있다는 증거를 제공한다. 편집 제안은 20회 모두 없었고 전체 수행 능력에 대한 효과도 미측정이다. 같은 프롬프트의 반복 응답은 다른 과제의 독립 표본이 아니다. 현재 후보의 제품 채택 판단을 유지한다.

보완 바이너리를 첫 인자로, 새 결과 디렉터리를 두 번째 인자로 넘긴다. 좌표 조건이 없는 첫 배치는 REPLAY_RANGES=0으로 재현한다.

### 2026-12-18 · 최종 파일 상태에 연결한 공개 검사와 독립 검사

[설계·결과·재현 절차](research/NEXT-EXPERIMENT.md#2026-12-18-실측-결과). Next의 집계 수정에서 독립 실행 4건과 같은 이력 분기 2쌍의 최종 공개 검사는 모두 통과했고 독립 검사는 모두 실패했다. 상태·검사 안내 조건 중 2건은 완료를 보고했고 2건은 외부 48요청 한도에서 종료했다. 스크롤 두 건은 편집이 없어 안내가 발동하지 않았다. [독립 실행](regression-1214/completion-state/independent.json) · [기본부터 분기](regression-1214/completion-state/paired.json) · [안내부터 분기](regression-1214/completion-state/paired-reverse.json)
