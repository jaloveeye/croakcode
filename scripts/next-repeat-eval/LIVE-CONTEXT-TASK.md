# live-context 장기 작업 검증 — 작업 상태 (완료)

## 요구 (사용자)
- 실제 모델로 장기 다파일 작업 실행, 맥락 복구가 끝까지 이어지는지 확인.
- 요약으로 넘어간 요청 / 이미 끝난 도구의 실행 횟수 / 최종 파일을 각각 기록해 판정.
- 완료 기준: 같은 턴 종료, 완료한 도구 재실행 없음, 최종 산출물 독립 검증 통과.
- 이후: 현재 입력/최신 도구 배치만으로 한도 초과하는 경우의 복구, 검증된 장기 과제를 릴리스 전 회귀에 연결.

## 산출물
- 실행기: scripts/next-repeat-eval/live-context.ts (신규)
- 판정기: scripts/next-repeat-eval/judge-live-context.py (신규)
- 기록: next/EQUIVALENCE.md(#실제-모델-장기-턴의-맥락-복구), next/GOAL.md(row 7 + 변경 이력), next/HARNESS.md(장기 턴 맥락 복구)

## 계약 정합 (수정 내용)
- trace 이벤트 키: `type`(event 아님), context_summary 완료는 `outcome`=="completed" (status 아님).
- 관측 필드: runner `purpose`(요약/대화), judge도 `purpose` 사용으로 통일.
- 판정 대상: workdir가 아니라 workdir/project.
- 통과 계산: boolean 체크만 집계(정보 필드 test_count=None 제외).
- 모드별 체크: 대조군은 no_summary/no_resumed/outcome_error/no_tests/no_contract_answer.
- 재실행 판정: 호출 ID 중복 여부(no_replayed_calls). 같은 파일 재작성은 별도 신호(checkpoint_written_once).

## 실행 결과 (실제 게이트 croak)
| 실행 | 결과 | 요청 | 주입 400 | 요약 | 요약 뒤 첫 바이트 | checkpoint 실행 | 진단 읽기 | 산출물 |
|---|---|---:|---|---:|---:|---:|---:|---|
| 복구 1 | 완료 | 10 | 90330→41250 / 50480→2183 | 1 (3280B) | 13969 | 2 | 1 | 통과 |
| 복구 2 | 완료 | 8 | 90255→41250 / 50405→2183 | 1 (4083B) | 14331 | 1 | 1 | 통과 |
| 대조 | error | 4 | 92728→41250 / 52878→2183 | 0 | — | 1 | 1 | 미평가 |

## 판정
- 대조: passed=True(기준선 정상).
- 복구 2: passed=True(전부 통과).
- 복구 1: passed=False, failed=['checkpoint_written_once'] — 하네스 재실행 아님(ID 다름), 모델이 요약 뒤 동일 내용을 새 호출로 재작성. 호출 ID 전부 유일, artifact 통과.

## 검증 명령
- bun build ./scripts/next-repeat-eval/live-context.ts --target bun --outfile /tmp/lc-bundle.js → OK
- python3 -B scripts/next-repeat-eval/judge-self.py → OK
- python3 scripts/next-repeat-eval/judge-live-context.py /tmp/lc-run-2 → passed

## 남은 작업 (후속)
- 요약 뒤 모델이 완료 단계를 재실행하지 않게 하는 요청/요약 설계.
- 현재 입력/최신 도구 배치만으로 한도 초과하는 경우 복구.
- 검증된 장기 과제를 릴리스 전 회귀에 연결.
