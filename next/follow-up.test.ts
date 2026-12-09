import { expect, test } from "bun:test"
import { suggestFollowUp } from "./follow-up"

test("MR·PR 언급은 MR 생성 제안으로 이어진다", () => {
  expect(suggestFollowUp("변경 사항을 MR로 올려야 합니다.")).toBe("create-mr")
  expect(suggestFollowUp("Open a pull request for this branch.")).toBe("create-mr")
})

test("테스트·커밋·빌드·배포·리뷰·문서 키워드를 구분한다", () => {
  expect(suggestFollowUp("테스트를 실행해야 합니다.")).toBe("run-tests")
  expect(suggestFollowUp("변경 사항을 커밋하세요.")).toBe("commit")
  expect(suggestFollowUp("빌드가 필요합니다.")).toBe("build")
  expect(suggestFollowUp("배포 준비가 끝났습니다.")).toBe("deploy")
  expect(suggestFollowUp("코드 리뷰가 필요합니다.")).toBe("review")
  expect(suggestFollowUp("README 문서를 갱신하세요.")).toBe("docs")
})

test("질문으로 끝나면 진행 확인을, 다음 단계 언급은 계속 진행을 제안한다", () => {
  expect(suggestFollowUp("지금 진행할까요?")).toBe("confirm")
  expect(suggestFollowUp("다음 단계로 넘어갑니다.")).toBe("continue")
})

test("특별한 단서가 없으면 제안하지 않는다", () => {
  expect(suggestFollowUp("완료했습니다.")).toBeNull()
  expect(suggestFollowUp("  ")).toBeNull()
})
