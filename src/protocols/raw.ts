import { type Format } from '../wire'
import { encodeText, type Encoding } from './encoding'
export { textEncoder, type Format } from '../wire'
export type Eol = 'none' | 'crlf' | 'lf' | 'cr'
export type Checksum = 'none' | 'crc16' | 'sum' | 'xor' | 'crc8' | 'crc32'
export interface Command {
  input: string
  format: Format
  eol: Eol
  /** What is appended to the bytes. Saved commands of earlier versions hold `true` for CRC16. */
  crc: Checksum | boolean
}

export const eol = { none: '', crlf: '\r\n', lf: '\n', cr: '\r' }
const octets = Array.from({ length: 256 }, (_, n) => n.toString(16).toUpperCase().padStart(2, '0'))
export function hex(bytes: Uint8Array) {
  return Array.from(bytes, (b) => octets[b]).join(' ')
}

export function fromHex(s: string): Uint8Array<ArrayBuffer> {
  const groups = s
    .trim()
    .split(/[\s,:，]+/)
    .map((token) => token.replace(/^0x/i, ''))
  if (groups.some((token) => !/^(?:[a-f0-9]{2})+$/i.test(token))) {
    throw Error('HEX 需要完整字节，例如 01 03 00 00 00 02')
  }
  const clean = groups.join('')
  const data = new Uint8Array(clean.length / 2)
  for (let i = 0; i < data.length; i++) data[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16)
  return data
}

export function commandBytes(command: Command, encoding: Encoding = 'utf-8') {
  if (!command.input) throw Error('请输入发送内容')
  const data =
    command.format === 'text'
      ? encodeText(command.input + eol[command.eol], encoding)
      : fromHex(command.input)
  if (data.length > 65536) throw Error('单次发送最多 64 KiB')
  return data
}

export function joinBytes(a: Uint8Array, b: Uint8Array) {
  const data = new Uint8Array(a.length + b.length)
  data.set(a)
  data.set(b, a.length)
  return data
}

export function uint(label: string, input: string | number, min: number, max: number): number {
  const s = String(input).trim()
  const n = Number(s)
  if (!/^(?:\d+|0x[\da-f]+)$/i.test(s) || !Number.isInteger(n) || n < min || n > max) {
    throw Error(`${label}须为 ${min}–${max} 的整数`)
  }
  return n
}
