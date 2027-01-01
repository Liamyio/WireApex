import { joinBytes, uint } from './raw'

export type FunctionCode = 3 | 4 | 6 | 16
export interface Request {
  id: number
  fn: FunctionCode
  address: number
  count: number
  values: number[]
}
export type Response =
  { kind: 'ok'; values: number[] } | { kind: 'exception'; code: number } | { kind: 'crc' }

export const exceptionText: Record<number, string> = {
  1: '不支持的功能码',
  2: '寄存器地址越界',
  3: '数据值非法',
  4: '设备故障',
  5: '已接受，正在处理',
  6: '设备忙',
  8: '存储奇偶校验错误',
  10: '网关路径不可用',
  11: '网关目标无响应',
}

export function crc16(data: Uint8Array) {
  let value = 0xffff
  for (const byte of data) {
    value ^= byte
    for (let i = 0; i < 8; i++) value = value & 1 ? (value >>> 1) ^ 0xa001 : value >>> 1
  }
  return value
}

export function withCRC(bytes: Uint8Array) {
  const crc = crc16(bytes)
  return joinBytes(bytes, Uint8Array.of(crc & 255, crc >>> 8))
}
export function validCRC(frame: Uint8Array) {
  return frame.length >= 4 && crc16(frame) === 0
}
export const word = (data: Uint8Array, offset: number) => data[offset] * 256 + data[offset + 1]
export const split = (value: number) => [value >> 8, value & 255]

export function validateRequest(req: Request) {
  const { id, fn, count, address, values } = req
  uint('从机 ID', id, 1, 247)
  if (![3, 4, 6, 16].includes(fn)) throw Error('不支持的功能码')
  uint('起始地址', address, 0, 65535)
  uint('寄存器数量', count, 1, fn === 16 ? 123 : fn === 6 ? 1 : 125)
  if (address + count > 65536) throw Error('最后一个寄存器地址不能超过 65535')
  if (values.length !== (fn === 6 || fn === 16 ? count : 0)) throw Error('写入值数量不匹配')
  for (const v of values) uint('寄存器值', v, 0, 65535)
}

export function requestFrame(req: Request) {
  validateRequest(req)
  const { id, fn, count, address, values } = req
  const data = [id, fn, ...split(address), ...split(fn === 6 ? values[0] : count)]
  if (fn === 16) data.push(count * 2, ...values.flatMap(split))
  return withCRC(new Uint8Array(data))
}

/** Only accept replies for the transaction in flight. RTU has no transaction ID. */
export function responseFrame(frame: Uint8Array, request: Request): Response | null {
  const { id, fn, count, address, values } = request
  if (frame[0] !== id) return null
  if (frame[1] === (fn | 0x80) && frame.length === 5) {
    if (!validCRC(frame)) return { kind: 'crc' }
    return frame[2] === 0 ? null : { kind: 'exception', code: frame[2] }
  }
  if (frame[1] !== fn) return null
  if (fn === 3 || fn === 4) {
    if (frame[2] !== count * 2 || frame.length !== 5 + count * 2) return null
    if (!validCRC(frame)) return { kind: 'crc' }
    return { kind: 'ok', values: Array.from({ length: count }, (_, i) => word(frame, 3 + 2 * i)) }
  }
  if (frame.length !== 8 || word(frame, 2) !== address || word(frame, 4) !== (fn === 6 ? values[0] : count))
    return null
  return validCRC(frame) ? { kind: 'ok', values: [...values] } : { kind: 'crc' }
}

export interface ReplyMatch {
  frame: Uint8Array
  result: Response
  /** The request itself came back before this frame, so the line returns what is sent. */
  echoed: boolean
  /** A damaged frame, and what may be a copy of 06, can still be followed by the real reply. */
  final: boolean
}

/** Resynchronise on the next matching address, function, length and CRC.
 * A truncated frame or garbage prefix must not swallow a later good reply. */
export class ReplyFramer {
  private tail: Uint8Array<ArrayBuffer> = new Uint8Array()
  private sent: Uint8Array
  private copies = 0
  /** Many half-duplex lines return what is sent, so a copy of the request is skipped. Only the reply
   * to 06 is itself such a copy. There the first one passes, unless the line is known to `echo`,
   * and a frame that follows it is the real reply. */
  constructor(
    readonly request: Request,
    private echo = false,
  ) {
    this.sent = requestFrame(request)
  }
  push(block: Uint8Array): ReplyMatch | undefined {
    const data = joinBytes(this.tail, block)
    const { sent } = this
    const { id, fn, count, values } = this.request
    let partial = data.length
    // Counts only when nothing better follows in this block.
    let weak: ReplyMatch | undefined
    for (let i = 0; i < data.length; i++) {
      if (data[i] !== id) continue
      let same = 1
      while (same < sent.length && data[i + same] === sent[same]) same++
      if (same === sent.length) {
        this.copies++
        const frame = data.slice(i, i + same)
        i += same - 1
        if (fn !== 6 || (this.echo && this.copies === 1)) continue
        const echoed = this.copies > 1
        const result: Response = { kind: 'ok', values: [...values] }
        const match = { frame, result, echoed, final: echoed }
        if (echoed) return this.finish(match)
        weak = match
        continue
      }
      // The rest of a copy may come with the next block.
      const copying = i + same === data.length
      if (copying) partial = Math.min(partial, i)
      const code = data[i + 1]
      if (code !== fn && code !== (fn | 0x80)) continue
      const read = code === 3 || code === 4
      if (read && data[i + 2] !== undefined && data[i + 2] !== count * 2) continue
      const size = read ? 5 + count * 2 : code & 128 ? 5 : 8
      if (i + size > data.length) {
        partial = Math.min(partial, i)
        continue
      }
      const frame = data.slice(i, i + size)
      const result = responseFrame(frame, this.request)
      if (!result) continue
      const match = { frame, result, echoed: this.copies > 0, final: result.kind !== 'crc' }
      if (match.final) return this.finish(match)
      if (!copying && weak?.result.kind !== 'crc') weak = match
    }
    this.tail = data.slice(partial)
    return weak
  }
  private finish(match: ReplyMatch) {
    this.tail = new Uint8Array()
    return match
  }
}

export const orders = {
  ABCD: [0, 1, 2, 3],
  CDAB: [2, 3, 0, 1],
  BADC: [1, 0, 3, 2],
  DCBA: [3, 2, 1, 0],
} as const
export type Order = keyof typeof orders

export function decodeOrders(first: number, next?: number) {
  const data = [...split(first), ...split(next ?? 0)]
  return (Object.keys(orders) as Order[]).map((order) => {
    const indices = orders[order]
    const view = new DataView(Uint8Array.from(indices, (n) => data[n]).buffer)
    const hasFirst = next !== undefined || indices[0] < 2
    return {
      order,
      int16: hasFirst ? view.getInt16(0) : null,
      uint16: hasFirst ? view.getUint16(0) : null,
      int32: next === undefined ? null : view.getInt32(0),
      float32: next === undefined ? null : view.getFloat32(0),
    }
  })
}

/** Guard write commands sent via the raw terminal, including batched RTU telegrams.
 * The normal Modbus editor always asks separately before writing. */
export function containsWrite(data: Uint8Array) {
  for (let i = 0; i + 1 < data.length; i++) {
    const fn = data[i + 1]
    if (fn !== 6 && fn !== 16) continue
    if (i === 0) return true
    const size = fn === 6 ? 8 : 9 + data[i + 6]
    if (data[i] <= 247 && i + size <= data.length && validCRC(data.subarray(i, i + size))) return true
  }
  return false
}
