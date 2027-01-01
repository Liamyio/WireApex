import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { compileRule, matchesRule, MESSAGE_GAP, Responder, type ReplyRule } from '../src/protocols/autoReply'
import { fromHex, textEncoder } from '../src/protocols/raw'
import { withCRC } from '../src/protocols/modbusRtu'
import {
  checkMonitor,
  decodePoint,
  monitorRequests,
  plotted,
  plotValues,
  pointSample,
  type Point,
  type PointType,
} from '../src/services/monitor'
import { parseProfile, profileText, readMonitor, readRules } from '../src/services/profiles'

const rule = (v: Partial<ReplyRule>): ReplyRule => ({
  id: 'r',
  on: true,
  name: '',
  format: 'text',
  mode: 'equal',
  match: 'PING',
  matchCrc: false,
  reply: { format: 'text', input: 'PONG', eol: 'crlf', crc: 'none' },
  delay: 0,
  ...v,
})
const point = (v: Partial<Point>): Point => ({
  id: 'p',
  name: '',
  address: 0,
  type: 'uint16',
  order: 'ABCD',
  scale: 1,
  unit: '',
  ...v,
})
const utf8 = (s: string) => textEncoder.encode(s)

describe('reply rules', () => {
  const hits = (v: Partial<ReplyRule>, data: Uint8Array) => matchesRule(compileRule(rule(v)), data)
  it('compares text without its line ending', () => {
    expect(hits({}, utf8('PING\r\n'))).toBe(true)
    expect(hits({}, utf8('PING 1'))).toBe(false)
    expect(hits({ mode: 'start' }, utf8('PING 1'))).toBe(true)
    expect(hits({ mode: 'start' }, utf8('a PING'))).toBe(false)
    expect(hits({ mode: 'contains', match: '温度' }, utf8('当前温度:25'))).toBe(true)
  })
  it('matches HEX with wildcards, and a valid CRC when required', () => {
    const hex = { format: 'hex', match: '01 03 00 ?? 00 01' } as const
    const frame = fromHex('01 03 00 07 00 01')
    expect(hits(hex, frame)).toBe(true)
    expect(hits({ ...hex, match: '010300??0001' }, frame)).toBe(true)
    expect(hits(hex, withCRC(frame))).toBe(false)
    expect(hits({ ...hex, matchCrc: true }, withCRC(frame))).toBe(true)
    expect(hits({ ...hex, matchCrc: true }, fromHex('01 03 00 07 00 01 00 00'))).toBe(false)
    expect(hits({ ...hex, match: '07 00', mode: 'contains' }, frame)).toBe(true)
    expect(hits({ ...hex, match: '03 00', mode: 'start' }, frame)).toBe(false)
  })
  it.each([
    { match: ' ' },
    { format: 'hex' as const, match: '?? ??' },
    { format: 'hex' as const, match: '1' },
    { delay: 60001 },
    { delay: NaN },
    { reply: { format: 'text' as const, input: '', eol: 'none' as const, crc: false } },
  ])('rejects %o', (v) => {
    expect(() => compileRule(rule(v))).toThrow()
  })
})

describe('message boundaries', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())
  function setup(...rules: Partial<ReplyRule>[]) {
    if (!rules.length) rules = [{}]
    const seen: number[] = []
    const responder = new Responder(
      rules.map((v) => compileRule(rule(v))),
      (i) => seen.push(i),
    )
    return { seen, responder }
  }
  it('answers each complete line at once and an unterminated one after a pause', () => {
    const { seen, responder } = setup({}, { match: 'STOP' })
    responder.feed(utf8('PI'))
    responder.feed(utf8('NG\r\nother\nSTOP\r\nPING'))
    expect(seen).toEqual([0, 1])
    vi.advanceTimersByTime(MESSAGE_GAP)
    expect(seen).toEqual([0, 1, 0])
    vi.advanceTimersByTime(1000)
    expect(seen).toHaveLength(3)
  })
  it('joins split binary frames, including one with a line feed byte', () => {
    const { seen, responder } = setup({ format: 'hex', match: '01 0A 02' })
    responder.feed(fromHex('01 0A'))
    vi.advanceTimersByTime(MESSAGE_GAP - 5)
    responder.feed(fromHex('02'))
    expect(seen).toEqual([])
    vi.advanceTimersByTime(MESSAGE_GAP)
    expect(seen).toEqual([0])
  })
  it('uses the first matching rule and never answers one message twice', () => {
    const { seen, responder } = setup(
      { mode: 'contains', match: 'P' },
      {},
      { format: 'hex', match: '50', mode: 'start' },
    )
    responder.feed(utf8('PING\n'))
    vi.advanceTimersByTime(MESSAGE_GAP)
    expect(seen).toEqual([0])
  })
  it('joins a line that a slow link delivers with pauses, without answering it twice', () => {
    const { seen, responder } = setup({}, { match: 'STATUS' })
    responder.feed(utf8('PI'))
    vi.advanceTimersByTime(200)
    responder.feed(utf8('NG\r\n'))
    expect(seen).toEqual([0])
    responder.feed(utf8('PING'))
    vi.advanceTimersByTime(200)
    responder.feed(utf8('\r\n'))
    vi.advanceTimersByTime(200)
    expect(seen).toEqual([0, 0])
    // An unknown message without a line break does not spoil the next one.
    responder.feed(utf8('FOO'))
    vi.advanceTimersByTime(200)
    responder.feed(utf8('STATUS\n'))
    expect(seen).toEqual([0, 0, 1])
  })
  it('keeps WebSocket text messages apart', () => {
    const { seen, responder } = setup()
    responder.feed(utf8('PI'))
    responder.end(true)
    responder.feed(utf8('NG\n'))
    responder.end(true)
    expect(seen).toEqual([])
  })
  it('recognises its own replies coming back, but not a device that repeats them slowly', () => {
    const echoing: boolean[] = []
    const responder = new Responder([compileRule(rule({}))], (_, echo) => echoing.push(echo))
    const round = (pause: number) => {
      responder.sent(utf8('PING\r\n'))
      vi.advanceTimersByTime(pause)
      responder.feed(utf8('PING\n'))
    }
    for (let i = 0; i < 100; i++) round(1000)
    expect(echoing).not.toContain(true)
    for (let i = 0; i < 50; i++) round(10)
    expect(echoing.indexOf(true)).toBe(149)
    responder.stop()
  })
  it('ignores oversized messages and stops its timer', () => {
    const { seen, responder } = setup({ mode: 'contains' })
    responder.feed(utf8('x'.repeat(5000) + 'PING\n'))
    vi.advanceTimersByTime(MESSAGE_GAP)
    responder.feed(utf8('PING'))
    responder.stop()
    vi.advanceTimersByTime(1000)
    expect(seen).toEqual([])
  })
})

describe('monitored values', () => {
  it.each<[PointType, number[], string]>([
    ['uint16', [0xfffe], '65534'],
    ['int16', [0xfffe], '-2'],
    ['hex', [0x00af], '0x00AF'],
    ['uint32', [0xffff, 0xfffe], '4294967294'],
    ['int32', [0xffff, 0xfffe], '-2'],
    ['float32', [0x41cc, 0], '25.5'],
    ['float64', [0x4039, 0x8000, 0, 0], '25.5'],
  ])('decodes %s', (type, words, text) => {
    expect(decodePoint(point({ type }), words)).toBe(text)
  })
  it('applies byte order, scale and drops float noise', () => {
    expect(decodePoint(point({ type: 'float32', order: 'CDAB' }), [0, 0x41cc])).toBe('25.5')
    expect(decodePoint(point({ type: 'float32', order: 'BADC' }), [0xcc41, 0])).toBe('25.5')
    expect(decodePoint(point({ type: 'float32', order: 'DCBA' }), [0, 0xcc41])).toBe('25.5')
    expect(decodePoint(point({ order: 'BADC' }), [0x0100])).toBe('1')
    expect(decodePoint(point({ scale: 0.1 }), [3])).toBe('0.3')
  })
  it('merges neighbours, never reads gaps and stays within 125 registers', () => {
    const at = (address: number, type: PointType = 'uint16') => point({ address, type })
    const spans = (points: Point[]) =>
      monitorRequests({ station: 3, fn: 4, points }).map((r) => [r.address, r.count])
    expect(spans([at(5), at(0, 'float32'), at(2), at(1)])).toEqual([
      [0, 3],
      [5, 1],
    ])
    const many = Array.from({ length: 100 }, (_, i) => at(i * 2, 'uint32'))
    expect(spans(many)).toEqual([
      [0, 124],
      [124, 76],
    ])
  })
  it('finds a value in its own block', () => {
    const [request] = monitorRequests({ station: 1, fn: 3, points: [point({ address: 10, type: 'uint32' })] })
    const sample = { request, values: [0, 7], time: 1, failure: null }
    const plan = { station: 1, fn: 3 } as const
    expect(pointSample(point({ address: 11 }), [sample], plan)?.text).toBe('7')
    expect(pointSample(point({ address: 11, type: 'uint32' }), [sample], plan)).toBeUndefined()
    expect(pointSample(point({ address: 11 }), [sample], { ...plan, station: 2 })).toBeUndefined()
    expect(pointSample(point({ address: 11 }), [sample], { ...plan, fn: 4 })).toBeUndefined()
  })
  it('checks the plan before any request', () => {
    const plan = { station: 1, fn: 3 as const, interval: 1000, timeout: 500, points: [point({})] }
    expect(() => checkMonitor(plan)).not.toThrow()
    for (const bad of [
      { points: [] },
      { station: 0 },
      { interval: 50 },
      { points: [point({ address: 65535, type: 'float32' })] },
      { points: [point({ scale: 0 })] },
    ])
      expect(() => checkMonitor({ ...plan, ...bad })).toThrow()
  })
})

describe('settings files', () => {
  it('round-trips both kinds and refuses the wrong one', () => {
    const rules = [rule({ name: '心跳', format: 'hex', match: '01 ??', matchCrc: true, delay: 20 })]
    const file = profileText('auto-reply', rules)
    const [back] = readRules(parseProfile('auto-reply', file))
    expect({ ...back, id: 'r' }).toEqual(rules[0])
    expect(() => parseProfile('monitor', file)).toThrow('对应')
    const config = {
      station: '3',
      fn: 4 as const,
      interval: '500',
      timeout: '200',
      points: [point({ name: '温度', type: 'float32', order: 'CDAB', scale: 0.1, unit: '℃' })],
    }
    const read = readMonitor(parseProfile('monitor', profileText('monitor', config)))
    expect({ ...read, points: read.points.map((p) => ({ ...p, id: 'p' })) }).toEqual(config)
  })
  it('keeps every checksum, and the CRC16 tick of earlier versions', () => {
    const kinds = ['crc16', 'sum', 'none', true, false, 'md5', undefined]
    const rules = kinds.map((crc) => ({ ...rule({}), reply: { ...rule({}).reply, crc } }))
    const back = readRules(parseProfile('auto-reply', profileText('auto-reply', rules)))
    expect(back.map((r) => r.reply.crc)).toEqual(['crc16', 'sum', 'none', 'crc16', 'none', 'none', 'none'])
  })
  it('still opens files from before the app was renamed', () => {
    const file = profileText('auto-reply', [rule({ name: '心跳' })])
    expect(JSON.parse(file).app).toBe('WireApex')
    const [back] = readRules(parseProfile('auto-reply', file.replace('WireApex', 'BestWireLens')))
    expect(back.name).toBe('心跳')
  })
  it('names the broken entry and rejects foreign files', () => {
    expect(() => readRules([rule({}), { match: 'x' }])).toThrow('第 2 条')
    expect(() => readMonitor({ points: [{ address: 'x' }] })).toThrow('第 1 项')
    expect(() => readMonitor(null)).toThrow()
    expect(() => parseProfile('monitor', 'nope')).toThrow('JSON')
    expect(() => parseProfile('monitor', '{"app":"other","kind":"monitor"}')).toThrow('WireApex')
  })
})

describe('curves of the monitor', () => {
  const p = (v: Partial<Point>): Point => ({
    id: String(v.address),
    name: '',
    address: 0,
    type: 'uint16',
    order: 'ABCD',
    scale: 1,
    unit: '',
    ...v,
  })
  it('draws the first 16 numbers unless told otherwise, under different names', () => {
    const many = Array.from({ length: 20 }, (_, i) => p({ address: i }))
    expect(plotted(many)).toHaveLength(16)
    many[0].plot = false
    many[1].type = 'hex'
    expect(plotted(many)[0].point.address).toBe(2)
    expect(plotted(many).at(-1)!.point.address).toBe(17)
    const same = [p({ name: 'T' }), p({ name: 'T', address: 1 }), p({ name: 'T', address: 1 })]
    expect(new Set(plotted(same).map((c) => c.name)).size).toBe(3)
  })
  it('takes the values that a reply holds and leaves out the others', () => {
    const curves = plotted([
      p({ name: 'T', address: 2, scale: 0.1, unit: '℃' }),
      p({ name: 'F', address: 3, type: 'float32' }),
      p({ name: 'X', address: 9 }),
    ])
    const request = { id: 1, fn: 3 as const, address: 2, count: 3, values: [] }
    const reply = { request, time: 0, ms: 1, tx: '', rx: '' }
    const ok = { kind: 'ok' as const, values: [255, 0x7fc0, 0] }
    // The float holds NaN.
    expect(plotValues(curves, { ...reply, result: ok })).toEqual([['T', 25.5, '℃']])
    expect(plotValues(curves, { ...reply, result: { kind: 'timeout' } })).toEqual([])
  })
})
