import { textEncoder } from '../wire'

export type Encoding = 'utf-8' | 'gbk'

/** Browsers decode GBK but only encode UTF-8, so the reverse table comes from the decoder. */
let table: Map<string, number> | undefined
function gbkTable() {
  if (table) return table
  table = new Map()
  const decoder = new TextDecoder('gbk')
  const pair = new Uint8Array(2)
  for (let lead = 0x81; lead <= 0xfe; lead++) {
    for (let trail = 0x40; trail <= 0xfe; trail++) {
      if (trail === 0x7f) continue
      pair[0] = lead
      pair[1] = trail
      const char = decoder.decode(pair)
      // An unassigned pair decodes to U+FFFD, possibly followed by the trail byte itself.
      if ([...char].length === 1 && char !== '\uFFFD' && !table.has(char))
        table.set(char, (lead << 8) | trail)
    }
  }
  return table
}

export function encodeText(text: string, encoding: Encoding = 'utf-8'): Uint8Array<ArrayBuffer> {
  if (encoding === 'utf-8') return textEncoder.encode(text)
  const map = gbkTable()
  const out: number[] = []
  for (const char of text) {
    const code = char.codePointAt(0)!
    const pair = map.get(char)
    if (code < 0x80) out.push(code)
    else if (pair !== undefined) out.push(pair >>> 8, pair & 255)
    else throw Error(`GBK 编码里没有「${char}」，请改用 UTF-8 或 HEX 发送`)
  }
  return Uint8Array.from(out)
}
