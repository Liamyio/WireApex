import { validCRC } from './modbusRtu'
import type { Encoding } from './encoding'
import { commandBytes, fromHex, uint, type Command, type Format } from './raw'

export type MatchMode = 'equal' | 'start' | 'contains'
export interface ReplyRule {
  id: string
  on: boolean
  name: string
  format: Format
  mode: MatchMode
  match: string
  /** HEX only. The message must end with a valid CRC16, which is left out of `match`. */
  matchCrc: boolean
  reply: Command
  delay: number
}
/** `bytes` uses -1 for any byte. */
export interface CompiledRule {
  format: Format
  mode: MatchMode
  text: string
  bytes: number[]
  crc: boolean
  encoding: Encoding
}
export const MAX_RULES = 50

type Expected = Pick<ReplyRule, 'format' | 'mode' | 'match' | 'matchCrc'>
export function compileMatch(rule: Expected, encoding: Encoding): CompiledRule {
  if (!rule.match.trim()) throw Error('请填写要匹配的内容')
  let bytes: number[] = []
  if (rule.format === 'hex') {
    const tokens = rule.match
      .trim()
      .split(/[\s,，]+/)
      .flatMap((t) => (/^(?:[\da-f?]{2})+$/i.test(t) ? t.match(/../g)! : [t]))
    bytes = tokens.map((t) => (t === '??' ? -1 : [...fromHex(t)][0]))
    if (bytes.every((b) => b < 0)) throw Error('匹配内容不能全是通配符')
  }
  return {
    format: rule.format,
    mode: rule.mode,
    text: rule.format === 'text' ? rule.match : '',
    bytes,
    crc: rule.format === 'hex' && rule.matchCrc,
    encoding,
  }
}
export function compileRule(rule: ReplyRule, encoding: Encoding = 'utf-8') {
  const compiled = compileMatch(rule, encoding)
  commandBytes(rule.reply, encoding)
  uint('回复延时', rule.delay, 0, 60000)
  return compiled
}

const decoders = { 'utf-8': new TextDecoder(), gbk: new TextDecoder('gbk') }
export function matchesRule(rule: CompiledRule, data: Uint8Array) {
  if (rule.format === 'text') {
    const text = decoders[rule.encoding].decode(data).replace(/[\r\n]+$/, '')
    if (rule.mode === 'equal') return text === rule.text
    return rule.mode === 'start' ? text.startsWith(rule.text) : text.includes(rule.text)
  }
  if (rule.crc && !validCRC(data)) return false
  const body = rule.crc ? data.subarray(0, -2) : data
  const spare = body.length - rule.bytes.length
  if (spare < 0 || (rule.mode === 'equal' && spare)) return false
  const last = rule.mode === 'contains' ? spare : 0
  for (let at = 0; at <= last; at++) if (rule.bytes.every((b, i) => b < 0 || b === body[at + i])) return true
  return false
}

/** Text ends at a line break or a pause. Binary has no terminator, so only a pause ends it. */
export const MESSAGE_GAP = 30
const MAX_MESSAGE = 4096
// An adapter that returns our own replies answers itself. A device repeating our text is slower.
const ECHO_WINDOW = 100
const MAX_ECHOES = 50
export function trimEnd(data: Uint8Array) {
  let size = data.length
  while (size && (data[size - 1] === 10 || data[size - 1] === 13)) size--
  return data.subarray(0, size)
}
/** What follows the first copy of `command`, or everything without one. */
function after(data: Uint8Array, command: Uint8Array) {
  for (let at = 0; at + command.length <= data.length; at++)
    if (command.every((b, i) => b === data[at + i])) return data.subarray(at + command.length)
  return data
}
export class Responder {
  private batch: number[] = []
  private line: number[] = []
  private part: number[] = []
  private answered = false
  private timer?: ReturnType<typeof setTimeout>
  private own: Uint8Array = new Uint8Array()
  private sentAt = -Infinity
  private echoes = 0
  constructor(
    private rules: CompiledRule[],
    private onMatch: (index: number, echoing: boolean) => void,
    /** A command that the device may repeat. Its copy never matches. */
    private command?: Uint8Array,
  ) {}
  private check(format: Format, data: number[]) {
    if (!data.length || data.length > MAX_MESSAGE) return false
    const bytes = Uint8Array.from(data)
    const answer = this.command ? after(bytes, this.command) : bytes
    const index = this.rules.findIndex((r) => r.format === format && matchesRule(r, answer))
    if (index < 0) return false
    const message = trimEnd(bytes)
    const echo =
      performance.now() - this.sentAt <= ECHO_WINDOW &&
      message.length === this.own.length &&
      message.every((b, i) => b === this.own[i])
    this.echoes = echo ? this.echoes + 1 : 0
    this.answered = true
    this.onMatch(index, this.echoes >= MAX_ECHOES)
    return true
  }
  private endLine() {
    const { line, part } = this
    this.line = []
    this.part = []
    // What came before a pause may have been a message of its own, without a line break.
    if (!this.check('text', line) && part.length < line.length) this.check('text', part)
  }
  feed(data: Uint8Array) {
    clearTimeout(this.timer)
    for (const b of data) {
      for (const buffer of [this.line, this.part, this.batch])
        if (buffer.length <= MAX_MESSAGE) buffer.push(b)
      if (b === 10) this.endLine()
    }
    this.timer = setTimeout(() => this.end(), MESSAGE_GAP)
  }
  /** The first matching rule wins. A message answered as text is not answered again as HEX.
   * Slow links also pause within a line, so its start is kept unless the end is `certain`. */
  end(certain = false) {
    clearTimeout(this.timer)
    const { part, batch } = this
    this.part = []
    this.batch = []
    if (this.check('text', part) || certain) this.line = []
    if (!this.answered) this.check('hex', batch)
    this.answered = false
  }
  /** Tells what was sent, to recognise an echo. */
  sent(data: Uint8Array) {
    this.own = trimEnd(data).slice()
    this.sentAt = performance.now()
  }
  stop() {
    clearTimeout(this.timer)
  }
}
