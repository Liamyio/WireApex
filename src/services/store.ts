export class Store<T> {
  private listeners = new Set<() => void>()
  constructor(private value: T) {}
  read = () => this.value
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  set(next: T) {
    this.value = next
    for (const fn of this.listeners) fn()
  }
  patch(next: Partial<T>) {
    this.set({ ...this.value, ...next })
  }
}

export function delay(ms: number, signal: AbortSignal) {
  return new Promise<void>((ok, fail) => {
    signal.throwIfAborted()
    const cancel = () => {
      clearTimeout(timer)
      fail(signal.reason)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel)
      ok()
    }, ms)
    signal.addEventListener('abort', cancel, { once: true })
  })
}

/** Stop waiting for an operation that cannot be cancelled itself, such as opening a port. */
export function within<T>(task: Promise<T>, ms: number, signal: AbortSignal, message: string) {
  return new Promise<T>((ok, fail) => {
    const end = (settle: () => void) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      settle()
    }
    const cancel = () => end(() => fail(signal.reason))
    const timer = setTimeout(() => end(() => fail(Error(message))), ms)
    signal.addEventListener('abort', cancel, { once: true })
    task.then(
      (value) => end(() => ok(value)),
      (err) => end(() => fail(err)),
    )
    if (signal.aborted) cancel()
  })
}

export function errorMessage(err: unknown) {
  if (err instanceof DOMException && err.name === 'NotFoundError') return '已取消串口选择'
  if (err instanceof DOMException && err.name === 'AbortError') return '已取消'
  if (err instanceof DOMException && err.name === 'SecurityError')
    return '浏览器未允许访问设备，请检查站点权限'
  if (err instanceof DOMException && err.name === 'NetworkError')
    return '串口打不开，可能正被其他软件占用，或不支持这组参数'
  return err instanceof Error ? err.message : String(err)
}
