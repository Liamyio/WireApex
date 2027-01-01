import { fromHex, textEncoder, type Format } from '../../protocols/raw'
import { validCRC } from '../../protocols/modbusRtu'

export const baudOptions = [115200, 9600, 460800, 921600, 57600, 38400, 19200, 1500000, 74880]
export const extraBauds = [1200, 2400, 4800, 14400, 28800, 230400, 1000000, 2000000]
export type Match = { format: Format; value: string; checkRtu?: boolean }
export interface Score {
  size: number
  readable: number
  lines: number
  entropy: number
  points: number
  matched: boolean
}
export interface BaudResult extends Score {
  baud: number
  error?: string
}

export function patternBytes(match: Match) {
  if (!match.value) throw Error('请填写预期关键字或 HEX 帧头')
  const bytes = match.format === 'hex' ? fromHex(match.value) : textEncoder.encode(match.value)
  if (bytes.length > 256) throw Error('匹配条件不超过 256 字节')
  return bytes
}

export function matches(data: Uint8Array, pattern: Match): boolean {
  if (!data.length) return false
  if (pattern.format === 'text') return new TextDecoder().decode(data).includes(pattern.value)
  const prefix = patternBytes(pattern)
  // A plain header must begin a record. CRC-checked RTU frames can safely resync
  // after unrelated bytes. In particular, a locally echoed 03 request is not a reply.
  for (let offset = 0; offset + prefix.length <= data.length; offset++) {
    if (data[offset] !== prefix[0]) continue
    if (!pattern.checkRtu && offset && data[offset - 1] !== 10 && data[offset - 1] !== 13) continue
    if (!prefix.every((v, i) => data[offset + i] === v)) continue
    if (!pattern.checkRtu) return true
    const fn = data[offset + 1]
    const count = data[offset + 2]
    let size: number
    if (fn === 3 || fn === 4) {
      if (!count || count > 250 || count % 2) continue
      size = 5 + count
    } else if (fn === 6 || fn === 16) size = 8
    else if (fn & 128) size = 5
    else size = data.length - offset
    if (
      size >= prefix.length &&
      size <= 256 &&
      offset + size <= data.length &&
      validCRC(data.subarray(offset, offset + size))
    )
      return true
  }
  return false
}

/** A clear text answer, only not the expected one. Bytes sent at the wrong rates before can sit in the
 * device's input and spoil the first command at the right rate, which then gets an ERROR. */
export const legible = (score: Score) => !score.matched && score.readable >= 0.95 && score.lines > 0

/** Text heuristics, not a probability. Entropy alone is meaningless on short messages. */
export function scoreBaud(data: Uint8Array, pattern?: Match): Score {
  const size = data.length
  if (!size) return { size, readable: 0, lines: 0, entropy: 0, points: 0, matched: false }
  const freq = new Uint32Array(256)
  for (const b of data) freq[b]++
  let entropy = 0
  for (const f of freq) if (f) entropy -= (f / size) * Math.log2(f / size)
  let good = 0,
    total = 0,
    lines = 0,
    line = 0
  for (const char of new TextDecoder().decode(data)) {
    const cp = char.codePointAt(0)!
    total++
    if ((cp >= 32 && !(cp >= 127 && cp <= 159) && cp !== 65533) || cp === 9 || cp === 10 || cp === 13) good++
    if (cp === 10 || cp === 13) {
      if (line >= 2 && line <= 1024) lines++
      line = 0
    } else line++
  }
  // TextDecoder can consume the entire sample as a UTF-8 BOM.
  const readable = total ? good / total : 0
  const structure = Math.min(1, lines / 2)
  const diversity = Math.max(0, Math.min(1, (entropy - 0.35) / 1.9, (7.9 - entropy) / 2.2))
  const confidence = total ? Math.min(1, size / 20) * (entropy < 0.3 ? 0.2 : 1) : 0
  const matched = pattern ? matches(data, pattern) : false
  const points = pattern
    ? matched
      ? 100
      : 0
    : Math.round(confidence * (65 * readable ** 2 + 20 * structure * readable + 15 * diversity))
  return { size, readable, lines, entropy, points, matched }
}

export function bestBaud(results: BaudResult[], active: boolean): BaudResult | undefined {
  const ranked = results.filter((r) => r.size && !r.error).sort((a, b) => b.points - a.points)
  if (active) return ranked.find((r) => r.matched)
  if (!ranked.length || ranked[0].points < 55 || ranked[0].readable < 0.75) return
  if (ranked[1] && ranked[0].points - ranked[1].points < 5) return
  return ranked[0]
}
