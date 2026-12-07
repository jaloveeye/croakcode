// croakcode 포크는 대화를 외부 공유 서버(opncd.ai 또는 enterprise.url)로 올리지 않는다.
// 업스트림 `Share.Session.share`와 같은 문구로 거부해, TUI·슬래시 명령의 사용성만 맞춘다.
export const SHARE_REFUSED_MESSAGE = "croakcode는 대화를 외부 공유 서버에 올리지 않습니다."
export const SHARE_IDLE_MESSAGE = "이 세션은 공유 중이 아니다. croakcode는 외부 공유 서버를 사용하지 않는다."

/** `/share`는 외부 업로드를 시도하지 않고 항상 거부한다. */
export function shareSession(): string {
  return SHARE_REFUSED_MESSAGE
}

/** `/unshare`는 원격 공유가 없다는 사실만 알린다(멱등). */
export function unshareSession(): string {
  return SHARE_IDLE_MESSAGE
}
