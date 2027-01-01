import type { CallKey, Calls, Input, Output } from '../workers/messages'
import type { Direction } from '../wire'

type Pending = { ok: (v: Calls[CallKey][1]) => void; fail: (err: Error) => void }
export class Engine {
  private worker = new Worker(new URL('../workers/engine.worker.ts', import.meta.url), { type: 'module' })
  private pending = new Map<number, Pending>()
  private serial = 0
  private generation = 0
  private dead = false
  constructor(
    onEvent: (e: Exclude<Output, { type: 'return' }>, cleared: boolean) => void,
    onError: (msg: string) => void,
  ) {
    this.worker.onmessage = ({ data: event }: MessageEvent<Output>) => {
      if (event.type !== 'return')
        return onEvent(event, event.type === 'logs' && event.generation !== this.generation)
      const handler = this.pending.get(event.id)
      this.pending.delete(event.id)
      if (event.error) handler?.fail(Error(event.error))
      else handler?.ok(event.value)
    }
    this.worker.onerror = () => {
      this.stop()
      onError('后台解析器已停止，请刷新工作台')
    }
  }
  send(message: Input) {
    if (message.type === 'clear' || message.type === 'reset') this.generation++
    if (!this.dead) this.worker.postMessage(message)
  }
  bytes(dir: Direction, source: Uint8Array, time = Date.now(), textMessage = false) {
    // Ownership of a full RX buffer may be transferred. TX can be resent by a timer.
    const data =
      dir === 'RX' && source.buffer instanceof ArrayBuffer && source.byteLength === source.buffer.byteLength
        ? (source as Uint8Array<ArrayBuffer>)
        : new Uint8Array(source)
    if (!this.dead)
      this.worker.postMessage({ type: 'bytes', dir, data, time, textMessage } satisfies Input, [data.buffer])
  }
  call<K extends CallKey>(key: K, body: Calls[K][0]): Promise<Calls[K][1]> {
    return new Promise((ok, fail) => {
      if (this.dead) return fail(Error('后台解析器不可用'))
      const id = ++this.serial
      this.pending.set(id, { ok: (value) => ok(value as Calls[K][1]), fail })
      this.send({ type: 'call', id, key, body })
    })
  }
  stop() {
    this.dead = true
    this.worker.terminate()
    for (const p of this.pending.values()) p.fail(Error('后台解析器已停止'))
    this.pending.clear()
  }
}
