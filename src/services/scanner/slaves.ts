import type { Request, Response } from '../../protocols/modbusRtu'
import { uint } from '../../protocols/raw'

export interface ScanRange {
  start: number
  end: number
  address: number
  fn: 3 | 4
  timeout: number
}
export type Result = Response | { kind: 'timeout' }
export interface Reply {
  result: Result
  request: Request
  /** When the request was sent. */
  time: number
  ms: number
  tx: string
  rx: string
  /** Bytes that arrived before a timeout without forming a reply. Long ones are cut. */
  stray?: { hex: string; size: number }
  /** The reply came after the timeout, this many ms after sending. It was not used. */
  late?: number
  /** The reply to 06 equals the request, and this line may return what is sent. */
  unsure?: boolean
  /** The same registers, read back after writing them. */
  check?: Reply
}

/** A slow station is late every time. Its last delay explains a new timeout at once, so the page
 * does not switch between two explanations while a timed reading goes on. */
export function withDelay(reply: Reply, slow: { id: number; ms: number } | null): Reply {
  if (reply.late || reply.result.kind !== 'timeout' || slow?.id !== reply.request.id) return reply
  return { ...reply, late: slow.ms }
}

export function scanPlan(range: ScanRange): Request[] {
  const { start, end, address, fn, timeout } = range
  uint('起始 ID', start, 1, 247)
  uint('结束 ID', end, start, 247)
  uint('探测地址', address, 0, 65535)
  uint('等待时间', timeout, 20, 10000)
  if (fn !== 3 && fn !== 4) throw Error('扫描只支持只读功能码')
  return Array.from({ length: end - start + 1 }, (_, i) => ({
    id: start + i,
    fn,
    address,
    count: 1,
    values: [],
  }))
}
