/** assistant 응답을 보고 입력창에 제안할 다음 행동. */
export type FollowUpKind =
  | "create-mr"
  | "run-tests"
  | "commit"
  | "build"
  | "deploy"
  | "review"
  | "docs"
  | "confirm"
  | "continue"

/**
 * 응답에서 다음에 할 법한 행동을 뽑는다. 모델 호출 없이 키워드로만 판단해
 * 응답 직후 바로 Tab 제안을 띄울 수 있게 한다.
 */
export function suggestFollowUp(text: string): FollowUpKind | null {
  const value = text.trim()
  if (!value) return null
  const lower = value.toLowerCase()
  const matches = (pattern: RegExp) => pattern.test(lower)
  if (matches(/\b(mr|pr)\b|merge request|pull request|머지\s*리퀘스트|풀\s*리퀘스트/)) return "create-mr"
  if (matches(/테스트|test(?:s|ing)?\b|pytest|vitest|jest/)) return "run-tests"
  if (matches(/커밋|commit/)) return "commit"
  if (matches(/빌드|build/)) return "build"
  if (matches(/배포|deploy|release/)) return "deploy"
  if (matches(/리뷰|review/)) return "review"
  if (matches(/문서|readme|\bdocs?\b/)) return "docs"
  if (/[?？]\s*$/.test(value) || matches(/까요|할까요|shall i|should i|would you like|do you want/)) return "confirm"
  if (matches(/다음\s*단계|next step|continue/)) return "continue"
  return null
}
