import { Ansi, type Span } from '../protocols/ansi'
import type { Encoding } from '../protocols/encoding'
import { fromHex } from '../protocols/raw'
import type { LogEntry } from './messages'

const clean = (data: string) =>
  data
    .replace(/[\n\r]+$/g, '')
    .replace(/\r/g, '␍')
    .replace(/\n/g, '␊')
    .replace(/[\x00-\x08\x0b-\x0c\x0e-\x1f\x7f]/g, '·')

export interface RowContent {
  text: string
  spans?: Span[]
}
/** Turns received bytes into rows. Characters and colours may continue in the next row. */
export class RowText {
  private ansi = new Ansi()
  private chars: Record<Encoding, TextDecoder> = {
    'utf-8': new TextDecoder(),
    gbk: new TextDecoder('gbk'),
  }
  constructor(private encoding: Encoding) {}

  stream(data: Uint8Array, open: boolean, utf8 = false): RowContent {
    const decoder = this.chars[utf8 ? 'utf-8' : this.encoding]
    const { text, spans } = this.ansi.feed(decoder.decode(data, { stream: open }))
    // Every replaced character keeps its position, only the end can get shorter.
    const shown = clean(text)
    const kept = spans?.flatMap((s) =>
      s.at < shown.length ? [{ ...s, end: Math.min(s.end, shown.length) }] : [],
    )
    return kept?.length ? { text: shown, spans: kept } : { text: shown }
  }
  single(data: Uint8Array): RowContent {
    return { text: clean(new TextDecoder(this.encoding).decode(data)) }
  }
}

/** Shows the kept bytes again in another encoding. */
export function decodeAgain(rows: LogEntry[], encoding: Encoding): LogEntry[] {
  const decoder = new RowText(encoding)
  return rows.map((row) => {
    if (!row.size) return row
    const data = fromHex(row.hex)
    const { text, spans } = row.stream
      ? decoder.stream(data, row.stream === 'open', row.utf8)
      : decoder.single(data)
    return { ...row, text, spans }
  })
}
