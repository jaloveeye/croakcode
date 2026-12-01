import { describe, expect, test } from "bun:test"
import { SHARE_IDLE_MESSAGE, SHARE_REFUSED_MESSAGE, shareSession, unshareSession } from "./share"

describe("session share", () => {
  test("/share 는 외부 업로드 없이 거부한다", () => {
    expect(shareSession()).toBe(SHARE_REFUSED_MESSAGE)
    expect(SHARE_REFUSED_MESSAGE).toContain("외부 공유 서버에 올리지 않습니다")
  })

  test("/unshare 는 공유 중이 아님을 알린다", () => {
    expect(unshareSession()).toBe(SHARE_IDLE_MESSAGE)
    expect(SHARE_IDLE_MESSAGE).toContain("공유 중이 아니다")
  })
})
