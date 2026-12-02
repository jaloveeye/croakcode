// TUI 제어 요청/응답 큐. upstream croakcode의 `server/shared/tui-control.ts`와 같은
// 요청(`{ path, body }`)·응답(`unknown`) 왕복을 in-process 큐로 제공한다.
// `/tui/control/next`는 요청이 들어올 때까지 기다리고, `/tui/control/response`가 응답을 넣는다.
export type TuiRequest = { path: string; body: unknown }

type Waiter<T> = {
  resolve: (value: T) => void
  reject: (error: unknown) => void
  signal?: AbortSignal
  onAbort?: () => void
}

class PromiseQueue<T> {
  private items: T[] = []
  private waiters: Waiter<T>[] = []

  push(item: T): void {
    const waiter = this.waiters.shift()
    if (waiter) {
      this.detach(waiter)
      waiter.resolve(item)
      return
    }
    this.items.push(item)
  }

  next(signal?: AbortSignal): Promise<T> {
    const item = this.items.shift()
    if (item !== undefined) return Promise.resolve(item)
    if (signal?.aborted) return Promise.reject(abortError())
    return new Promise<T>((resolve, reject) => {
      const waiter: Waiter<T> = { resolve, reject, signal }
      if (signal) {
        waiter.onAbort = () => {
          const index = this.waiters.indexOf(waiter)
          if (index >= 0) this.waiters.splice(index, 1)
          reject(abortError())
        }
        signal.addEventListener("abort", waiter.onAbort, { once: true })
      }
      this.waiters.push(waiter)
    })
  }

  clear(): void {
    this.items.length = 0
    for (const waiter of this.waiters.splice(0)) {
      this.detach(waiter)
      waiter.reject(abortError())
    }
  }

  private detach(waiter: Waiter<T>): void {
    if (waiter.signal && waiter.onAbort) waiter.signal.removeEventListener("abort", waiter.onAbort)
  }
}

function abortError(): Error {
  const error = new Error("tui 제어 대기가 취소됐다")
  error.name = "AbortError"
  return error
}

const requests = new PromiseQueue<TuiRequest>()
const responses = new PromiseQueue<unknown>()

/** TUI가 처리할 요청을 큐에 넣는다. 대기 중인 `nextTuiRequest`가 있으면 바로 전달한다. */
export function submitTuiRequest(request: TuiRequest): void {
  requests.push(request)
}

/** 다음 TUI 요청을 기다린다. signal이 abort되면 대기를 취소한다. */
export function nextTuiRequest(signal?: AbortSignal): Promise<TuiRequest> {
  return requests.next(signal)
}

/** TUI가 보낸 응답을 큐에 넣는다. 대기 중인 `nextTuiResponse`가 있으면 바로 전달한다. */
export function submitTuiResponse(body: unknown): void {
  responses.push(body)
}

/** 다음 TUI 응답을 기다린다. signal이 abort되면 대기를 취소한다. */
export function nextTuiResponse(signal?: AbortSignal): Promise<unknown> {
  return responses.next(signal)
}

/** 서버 재시작/테스트 사이에 대기 중인 요청·응답을 비운다. */
export function resetTuiControl(): void {
  requests.clear()
  responses.clear()
}
