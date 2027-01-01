import { hex } from '../protocols/raw'
import type { Encoding } from '../protocols/encoding'
import { RowText, type RowContent } from './rowText'
import type { LogEntry } from './messages'
import type { Direction } from '../wire'

const MAX_LINE = 2048
const MAX_PENDING = 2000
// Lines of one batch are spread over the time since the previous batch, up to these limits.
const MAX_SPREAD = 200
const MAX_STEADY_SPREAD = 2000
const decoders = { 'utf-8': new TextDecoder(), gbk: new TextDecoder('gbk') }

/** Splits only by complete lines. Keep a separate partial record for the waveform parser. */
export class TerminalStream {
  private serial = 0
  private buf = new Uint8Array(MAX_LINE)
  private used = 0
  private logged = 0
  private at = 0
  private previous = 0
  private interval = 0
  private continued = false
  private overflow = false
  private rows = new RowText('utf-8')
  private encoding: Encoding = 'utf-8'
  private utf8 = false
  /** Typed characters come back one by one. While held, only complete lines become rows. */
  hold = false
  private pending: LogEntry[] = []
  constructor(private onLine: (line: string, time: number) => void) {}

  setEncoding(encoding: Encoding) {
    this.flush(true)
    this.encoding = encoding
    this.rows = new RowText(encoding)
  }
  private row(dir: LogEntry['dir'], data: Uint8Array, time: number, content?: Partial<LogEntry>) {
    this.pending.push({
      id: ++this.serial,
      dir,
      time,
      size: data.length,
      hex: hex(data),
      ...((content as RowContent | undefined) ?? this.rows.single(data)),
    })
  }
  get waiting() {
    return this.pending.length
  }
  mark(text: string, time: number) {
    this.flushPart()
    this.row('mark', new Uint8Array(), time, { text })
  }

  private flush(end: boolean) {
    const segment = this.buf.subarray(this.logged, this.used)
    if (segment.length) {
      this.row('RX', segment, this.at, {
        ...this.rows.stream(segment, !end, this.utf8),
        stream: end ? 'end' : 'open',
        ...(this.utf8 ? { utf8: true } : {}),
      })
      this.logged = this.used
    }
    if (end) {
      this.logged = this.used = 0
      this.continued = false
    }
  }
  private flushPart() {
    if (this.used === this.logged) return
    this.flush(false)
    this.continued = true
  }
  /** Leaves out the beginning of a character that goes on after the end. */
  private wholeChars(data: Uint8Array, more: boolean) {
    for (let cut = 0; more && cut < 4; cut++) {
      const part = data.subarray(0, data.length - cut)
      try {
        new TextDecoder(this.encoding, { fatal: true }).decode(part)
        return part
      } catch {
        /* not text, or cut inside a character */
      }
    }
    return data
  }
  private decode(data: Uint8Array) {
    return decoders[this.utf8 ? 'utf-8' : this.encoding].decode(data)
  }

  feed(dir: Direction, data: Uint8Array, time: number, binary: boolean, utf8 = false) {
    if (binary || dir === 'TX') {
      this.flush(binary)
      for (let i = 0; i < data.length;) {
        const part = this.wholeChars(data.subarray(i, i + MAX_LINE), i + MAX_LINE < data.length)
        this.row(dir, part, time)
        i += part.length
      }
      return
    }
    if (utf8 !== this.utf8) this.flush(true)
    this.utf8 = utf8
    const from = this.batchStart(time)
    for (let i = 0; i < data.length; i++) {
      const b = data[i]
      if (this.used === MAX_LINE) {
        // The line goes on in the next row, and so may the last character.
        this.flush(false)
        this.logged = this.used = 0
        this.overflow = true
      }
      if (!this.used || this.continued) this.at = time
      this.continued = false
      this.buf[this.used++] = b
      if (b === 10) {
        if (!this.overflow) {
          const text = this.decode(this.buf.subarray(0, this.used))
          this.onLine(text, from + ((time - from) * (i + 1)) / data.length)
        }
        this.overflow = false
        this.flush(true)
      }
    }
  }

  // A slow device that reports at a steady pace fills the whole interval. After an irregular pause
  // the lines more likely belong to the last moments.
  private batchStart(time: number) {
    const { previous, interval } = this
    this.previous = time
    if (!previous || time < previous) {
      this.interval = 0
      return time
    }
    const gap = (this.interval = time - previous)
    const steady = gap <= MAX_STEADY_SPREAD && Math.abs(gap - interval) <= interval / 4
    return steady ? previous : Math.max(previous, time - MAX_SPREAD)
  }

  // WebSocket text frames have an unambiguous end, even without CR/LF.
  // Preserve the original bytes in the terminal and never manufacture a newline.
  endMessage(time: number) {
    if (this.used && !this.overflow) this.onLine(this.decode(this.buf.subarray(0, this.used)), time)
    this.endLine()
  }
  // Drops an unfinished line but keeps the arrival times, which the next batch still needs.
  endLine() {
    this.flush(true)
    this.overflow = false
  }
  boundary() {
    this.endLine()
    this.previous = this.interval = 0
  }
  clear() {
    this.boundary()
    this.pending = []
  }
  /** The screen only needs the newest rows. A recording takes them `all`. */
  take(now: number, all = false) {
    if (!this.hold && now - this.at >= 80) this.flushPart()
    const rows = all ? this.pending : this.pending.slice(-MAX_PENDING)
    this.pending = []
    return rows
  }
}
