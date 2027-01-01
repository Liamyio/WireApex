import { describe, expect, it } from 'vitest'
import { fromHex, textEncoder } from '../src/protocols/raw'
import { bestBaud, legible, scoreBaud } from '../src/services/scanner/baud'
import { scanPlan } from '../src/services/scanner/slaves'
import { TerminalStream } from '../src/workers/stream'
import { decodeAgain } from '../src/workers/rowText'
import { encodeText } from '../src/protocols/encoding'
import { estimatePeriod, parseLine, RingBuffer, WaveStore } from '../src/workers/waves'
import { periodText, readings } from '../src/components/workbench/plot'
import { synth } from '../src/transports/mockDevice'

const bytes = (s: string) => textEncoder.encode(s)
const sample = (baud: number, data: Uint8Array) => ({ baud, ...scoreBaud(data) })
describe('baud detection', () => {
  it('prefers structured text to uniform noise independent of candidate order', () => {
    const valid = sample(9600, bytes(synth(1, 'csv') + synth(1.03, 'csv')))
    const noise = sample(
      115200,
      Uint8Array.from({ length: 256 }, (_, i) => i),
    )
    expect(noise.entropy).toBe(8)
    expect(valid.lines).toBe(2)
    expect(valid.points).toBeGreaterThan(85)
    expect(bestBaud([noise, valid], false)?.baud).toBe(9600)
  })
  it('does not produce a best baud for silence, near ties or constant bytes', () => {
    const readable = sample(1, bytes('温度:32.6\r\n温度:32.8\r\n'))
    expect(readable.readable).toBe(1)
    expect(bestBaud([readable, { ...readable, baud: 2 }], false)).toBeUndefined()
    expect(bestBaud([sample(3, new Uint8Array()), sample(4, bytes('A'.repeat(100)))], false)).toBeUndefined()
  })
  it('returns finite zero scores for a BOM-only UTF-8 sample', () => {
    const bom = sample(9600, fromHex('EF BB BF'))
    expect(bom.points).toBe(0)
    expect(bom.readable).toBe(0)
    expect(bestBaud([bom], false)).toBeUndefined()
  })
  it('matches text keywords and anchored binary prefixes, optional RTU check', () => {
    expect(scoreBaud(bytes('+OK\r\n'), { format: 'text', value: 'OK' }).matched).toBe(true)
    expect(scoreBaud(fromHex('00 01 03 00'), { format: 'hex', value: '01 03' }).matched).toBe(false)
    const rtu = { format: 'hex' as const, value: '01 03', checkRtu: true }
    expect(scoreBaud(fromHex('01 03 00 00 00 01 84 0A'), rtu).matched).toBe(false)
    expect(scoreBaud(fromHex('01 03 02 00 0A 38 43'), rtu).matched).toBe(true)
    expect(scoreBaud(fromHex('01 03 00 00 00 01 84 0A 01 03 02 00 0A 38 43 FF'), rtu).matched).toBe(true)
    expect(
      scoreBaud(fromHex('01 03 00 00 00 01 00 00'), { format: 'hex', value: '01 03', checkRtu: true })
        .matched,
    ).toBe(false)
    expect(scoreBaud(bytes('LOG LOG LOG\r\n'), { format: 'text', value: 'OK' }).points).toBe(0)
  })
  it('only produces unicast read requests, IDs 1 through 247', () => {
    const args = { start: 1, end: 247, address: 0, fn: 3 as const, timeout: 100 }
    const plan = scanPlan(args)
    expect(plan.length).toBe(247)
    expect(plan.at(-1)?.id).toBe(247)
    expect(plan.every((x) => x.fn === 3 && x.count === 1)).toBe(true)
    expect(() => scanPlan({ ...args, start: 0 })).toThrow()
    expect(() => scanPlan({ ...args, end: 248 })).toThrow()
    expect(() => scanPlan({ ...args, start: 7, end: 1 })).toThrow()
  })
})

describe('stream processing', () => {
  it('preserves UTF-8 and CR LF across chunks, handles multiple lines at once', () => {
    const rows: string[] = []
    const stream = new TerminalStream((x) => rows.push(x))
    const data = bytes('温度:23.1\r\n1,2,3\n')
    stream.feed('RX', data.slice(0, 2), 0, false)
    stream.feed('RX', data.slice(2), 1, false)
    const logs = stream.take(20)
    expect(rows).toEqual(['温度:23.1\r\n', '1,2,3\n'])
    expect(logs[0].text).toBe('温度:23.1')
    expect(logs[0].hex.endsWith('0D 0A')).toBe(true)
    expect(logs.reduce((n, e) => e.size + n, 0)).toBe(data.length)
  })
  it('flushes unframed packets without losing a later completed wave line', () => {
    const lines: string[] = []
    const stream = new TerminalStream((x) => lines.push(x))
    stream.feed('RX', bytes('12,'), 0, false)
    expect(stream.take(90)[0].text).toBe('12,')
    stream.feed('RX', bytes('23\n'), 105, false)
    expect(stream.take(120)[0].text).toBe('23')
    expect(lines).toEqual(['12,23\n'])
    stream.feed('RX', fromHex('01 03 0A 00 FF'), 200, true)
    expect(stream.take(210)[0].hex).toBe('01 03 0A 00 FF')
  })
  it.each(['utf-8', 'gbk'] as const)('keeps characters whole where a long line is cut, %s', (encoding) => {
    const text = 'a' + '温度正常，'.repeat(900)
    const data = encodeText(text, encoding)
    const stream = new TerminalStream(() => {})
    stream.setEncoding(encoding)
    stream.feed('TX', data, 0, false)
    for (let i = 0; i < data.length; i += 700) stream.feed('RX', data.slice(i, i + 700), i, false)
    const logs = stream.take(1e6)
    for (const dir of ['TX', 'RX']) {
      const rows = logs.filter((r) => r.dir === dir)
      expect(rows.length).toBeGreaterThan(3)
      expect(rows.map((r) => r.text).join('')).toBe(text)
      expect(rows.reduce((n, r) => n + r.size, 0)).toBe(data.length)
    }
    expect(decodeAgain(logs, encoding).map((r) => r.text)).toEqual(logs.map((r) => r.text))
  })
  it('limits bursts to the newest 2000 lines', () => {
    const stream = new TerminalStream(() => {})
    stream.feed('RX', bytes('A\n'.repeat(5000) + 'B\n'), 0, false)
    const logs = stream.take(40)
    expect(logs).toHaveLength(2000)
    expect(logs.at(-1)?.text).toBe('B')
  })
})

describe('wave engine', () => {
  it('accepts FireWater / CSV / named channels with scientific notation', () => {
    expect(parseLine('12.5, 34.0, 100\r\n')).toEqual([
      ['CH1', 12.5],
      ['CH2', 34],
      ['CH3', 100],
    ])
    expect(parseLine('temp:25.4,pwm:1200\n')).toEqual([
      ['temp', 25.4],
      ['pwm', 1200],
    ])
    expect(parseLine('a=-2.5e-4, b=+1,')).toEqual([
      ['a', -0.00025],
      ['b', 1],
    ])
  })
  it('drops a FireWater prefix but keeps a lone named value', () => {
    const pair = [
      ['CH1', 1.5],
      ['CH2', -2],
    ]
    for (const line of ['samples:1.5,-2\n', '温度 1: 1.5, -2\r\n', ':1.5,-2'])
      expect(parseLine(line)).toEqual(pair)
    expect(parseLine('samples:1.5\n')).toEqual([['samples', 1.5]])
  })
  it.each([
    'xxx',
    '1,,2',
    'a:1,b:2,3',
    'a=1,2',
    'a:b:1,2',
    'image:1,2',
    'a:1,,2',
    'a:1,a:2',
    'a:',
    '3,Infinity',
    '1e400',
    'NaN',
    '',
    ',',
  ])('rejects invalid line %s', (line) => {
    expect(parseLine(line)).toBeNull()
  })
  it('wraps in chronological order and preserves extrema when reducing samples', () => {
    const ring = new RingBuffer(5)
    for (const [i, value] of [10, 5, 0, 9, -4, 99, 2].entries()) ring.push(i, value)
    expect(ring.length).toBe(5)
    expect(Array.from(ring.extract(3, 100))).toEqual([2, 0, 3, 9, 4, -4, 5, 99, 6, 2])
    expect(Array.from(ring.extract(0, 1))).toEqual([2, 0, 4, -4, 5, 99, 6, 2])
    expect(ring.last).toBe(2)
  })
  it('draws values of the monitor with their unit and drops those of an earlier run', () => {
    const store = new WaveStore()
    store.append('a:1', 100)
    store.keep(['温度', '湿度'])
    store.add(
      [
        ['温度', 25.5, '℃'],
        ['湿度', 60, ''],
      ],
      100,
    )
    const shown = () => store.snapshot(101, 1000, 500).traces.map((t) => [t.name, t.value, t.unit])
    expect(shown()).toEqual([
      ['a', 1, undefined],
      ['温度', 25.5, '℃'],
      ['湿度', 60, ''],
    ])
    store.keep(['温度'])
    expect(shown().map(([name]) => name)).toEqual(['a', '温度'])
  })
  it('keeps the same color slot when one source stops reporting and returns', () => {
    const store = new WaveStore()
    store.append('temp:18,humidity:55', 100)
    const slots = (time: number) => store.snapshot(time, 1000, 500).traces.map((t) => [t.name, t.slot])
    expect(slots(101)).toEqual([
      ['temp', 0],
      ['humidity', 1],
    ])
    store.append('humidity:54', 1300)
    expect(slots(1301)).toEqual([['humidity', 1]])
    store.append('temp:19', 1600)
    expect(slots(1601)).toEqual([
      ['temp', 0],
      ['humidity', 1],
    ])
  })
  it('tracks channel names rather than assuming a fixed field order', () => {
    const store = new WaveStore()
    store.append('a:4,b:7', 1)
    store.append('b:8,a:5', 2)
    expect(store.snapshot(3, 100, 500).traces.map((t) => t.value)).toEqual([5, 8])
  })
})

describe('fixed time window', () => {
  it.each([1, 2, 5, 10, 30, 60].map((s) => s * 1000))('keeps the scale of a %i ms window', (span) => {
    const store = new WaveStore()
    const t0 = 1e12
    store.append('999', t0)
    for (let t = 40; t <= 2 * span; t += 40) {
      store.append('1', t0 + t)
      const shot = store.snapshot(t0 + t, span, 860)
      expect(shot.end - shot.start).toBe(span)
      expect(shot.end).toBe(t0 + t)
      expect(shot.traces[0].max).toBe(t <= span ? 999 : 1)
    }
  })
  it('adds one earlier point for the line, but not for the extremes', () => {
    const store = new WaveStore()
    for (const [t, v] of [
      [0, 50],
      [900, 90],
      [1100, 3],
      [1500, 7],
    ])
      store.append(String(v), t)
    const [trace] = store.snapshot(2000, 1000, 500).traces
    expect(Array.from(trace.points)).toEqual([900, 90, 1100, 3, 1500, 7])
    expect([trace.value, trace.min, trace.max]).toEqual([7, 3, 7])
  })
  it('finds a one-sample spike in reduced data', () => {
    const store = new WaveStore()
    for (let t = 0; t < 20000; t++) store.append(t === 12345 ? '-80' : '1', t)
    const [trace] = store.snapshot(20000, 20000, 100).traces
    expect(trace.points.length).toBeLessThan(700)
    expect([trace.min, trace.max]).toEqual([-80, 1])
  })
  it('aligns an ended recording with its last sample for every window', () => {
    const store = new WaveStore()
    for (let t = 0; t <= 8000; t += 100) store.append(String(t), 1000 + t)
    for (const span of [1000, 5000]) {
      const shot = store.snapshot(999999, span, 500, true)
      expect([shot.start, shot.end]).toEqual([9000 - span, 9000])
      expect([shot.traces[0].min, shot.traces[0].max]).toEqual([8000 - span, 8000])
    }
    expect(new WaveStore().snapshot(5000, 1000, 500, true).traces).toEqual([])
  })
})

describe('period estimate', () => {
  let seed = 1
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647
  const record = (f: (t: number) => number, dt: number, length: number, jitter = 0) => {
    const ring = new RingBuffer()
    for (let t = 0; t <= length; t += dt) ring.push(t + jitter * random(), f(t))
    return ring
  }
  const wave = (period: number) => (t: number) => 5 + 3 * Math.sin((2 * Math.PI * t) / period)
  const measure = (ring: RingBuffer, span = 5000) => estimatePeriod(ring, ring.latest, span)

  it.each([10, 40, 100, 200])('measures 1 Hz sampled every %i ms', (dt) => {
    expect(Math.abs(measure(record(wave(1000), dt, 15000))! - 1000)).toBeLessThan(15)
  })
  it('measures square waves, pulses, uneven arrival and noise', () => {
    expect(measure(record((t) => (t % 500 < 250 ? 0 : 1), 10, 5000))).toBeCloseTo(500, 0)
    expect(measure(record((t) => (t % 500 < 20 ? 1 : 0), 10, 5000))).toBeCloseTo(500, 0)
    expect(Math.abs(measure(record(wave(1000), 40, 15000, 30))! - 1000)).toBeLessThan(20)
    const noisy = record((t) => wave(1000)(t) + 0.8 * (random() - 0.5), 20, 15000)
    expect(Math.abs(measure(noisy)! - 1000)).toBeLessThan(20)
  })
  it('measures the main cycle of the mock channels', () => {
    for (const [i, hz] of [0.67, 0.41, 0.92].entries()) {
      const ring = record((t) => Number(synth(t / 1000, 'csv').split(',')[i]), 40, 20000)
      expect(Math.abs(measure(ring)! * hz - 1000)).toBeLessThan(40)
    }
  })
  it('gives no value for flat, irregular, sparse, slow or short signals', () => {
    expect(measure(record(() => 5, 20, 15000))).toBeNull()
    expect(measure(record((t) => t, 20, 15000))).toBeNull()
    expect(measure(record(wave(1000), 400, 15000))).toBeNull()
    expect(measure(record(wave(6000), 20, 30000))).toBeNull()
    expect(measure(record(wave(1000), 20, 1200))).toBeNull()
    expect(measure(new RingBuffer())).toBeNull()
  })
  it('almost never reads a period into random noise', () => {
    let found = 0
    for (let i = 0; i < 300; i++) if (measure(record(random, 20, 15000)) !== null) found++
    for (let i = 0; i < 300; i++) {
      let v = 0
      if (measure(record(() => (v = v * 0.9 + random() - 0.5), 20, 15000)) !== null) found++
    }
    expect(found).toBeLessThanOrEqual(6)
  })
  it('drops the value once the signal stops, and recovers from a single spike', () => {
    const stopped = record((t) => (t < 10000 ? wave(1000)(t) : 5), 20, 12000)
    expect(measure(stopped)).toBeNull()
    const running = record(wave(1000), 20, 15000)
    expect(estimatePeriod(running, 15000 + 1900, 5000)).not.toBeNull()
    expect(estimatePeriod(running, 15000 + 2100, 5000)).toBeNull()
    const spike = record((t) => (t === 8000 ? 1000 : wave(1000)(t)), 20, 15000)
    expect(Math.abs(measure(spike)! - 1000)).toBeLessThan(10)
    const gap = new RingBuffer()
    for (let t = 0; t < 15000; t += 20) if (t < 11000 || t > 11900) gap.push(t, wave(1000)(t))
    expect(measure(gap)).toBeNull()
  })
})

describe('readings', () => {
  it('keeps digits aligned and useful for small, large and signed values', () => {
    expect(readings([25.4, 1, -100])).toEqual(['25.40', '1.00', '-100.00'])
    expect(readings([0.0123, 0, 0.0456])).toEqual(['0.0123', '0.0000', '0.0456'])
    expect(readings([1234567, 0, 2])).toEqual(['1234567', '0', '2'])
    expect(readings([-0.001, 1, 2])).toEqual(['0.00', '1.00', '2.00'])
    expect(readings([0, 0, 0])).toEqual(['0', '0', '0'])
    expect(readings([3e12, 0, 1])).toEqual(['3.00e+12', '0', '1.00e+0'])
    expect([null, 20, 99.96, 999.6, 1492].map(periodText)).toEqual([
      '—',
      '20.0 ms',
      '100 ms',
      '1.00 s',
      '1.49 s',
    ])
  })
})

describe('batched lines', () => {
  const arrivals = (messages: [number, string][], text = true) => {
    const times: number[] = []
    const stream = new TerminalStream((_, t) => times.push(t))
    for (const [time, data] of messages) {
      if (text) stream.endLine()
      stream.feed('RX', bytes(data), time, false)
      if (text) stream.endMessage(time)
    }
    return times
  }
  it('spreads the lines of one WebSocket message over the time since the last one', () => {
    expect(
      arrivals([
        [1000, '1\n'],
        [1100, '1\n2\n3\n4\n'],
      ]),
    ).toEqual([1000, 1025, 1050, 1075, 1100])
    expect(
      arrivals([
        [1000, '1\n'],
        [1100, '1\n2'],
      ])[2],
    ).toBe(1100)
  })
  it('fills steady intervals up to 2 s, but only 200 ms after an irregular pause', () => {
    const batch = '1\n2\n'
    const at = (times: number[]) => arrivals(times.map((t) => [t, batch]))
    expect(at([1000, 1500, 2000])).toEqual([1000, 1000, 1400, 1500, 1750, 2000])
    expect(at([1000, 1500, 2100]).slice(4)).toEqual([1800, 2100])
    expect(at([1000, 1500, 3000]).slice(4)).toEqual([2900, 3000])
    expect(at([1000, 4000, 7000]).slice(4)).toEqual([6900, 7000])
  })
  it('does not join an unfinished chunk to the next text message', () => {
    const lines: string[] = []
    const stream = new TerminalStream((x) => lines.push(x))
    stream.feed('RX', bytes('9'), 1, false)
    stream.endLine()
    stream.feed('RX', bytes('1,2'), 2, false)
    stream.endMessage(2)
    expect(lines).toEqual(['1,2'])
  })
})

describe('message boundaries', () => {
  it('accepts two text messages without line endings and does not introduce synthetic bytes', () => {
    const lines: string[] = []
    const stream = new TerminalStream((x) => lines.push(x))
    for (const line of ['a:1', 'a:2']) {
      stream.feed('RX', bytes(line), 1, false)
      stream.endMessage(1)
    }
    expect(lines).toEqual(['a:1', 'a:2'])
    expect(stream.take(3).map((r) => r.hex)).toEqual(['61 3A 31', '61 3A 32'])
  })
  it('does not mix an incomplete record from a disconnected source with a new device', () => {
    const lines: string[] = []
    const stream = new TerminalStream((x) => lines.push(x))
    stream.feed('RX', bytes('10,'), 1, false)
    stream.clear()
    stream.feed('RX', bytes('20,30\n'), 2, false)
    expect(lines).toEqual(['20,30\n'])
    expect(stream.take(100)).toHaveLength(1)
  })
})

it('a readable answer that does not match is worth a second question', () => {
  const ask = (text: string | Uint8Array) =>
    legible(
      scoreBaud(typeof text === 'string' ? new TextEncoder().encode(text) : text, {
        format: 'text',
        value: 'OK',
      }),
    )
  expect(ask('AT\r\n\r\nERROR\r\n')).toBe(true)
  expect(ask('AT\r\n\r\nOK\r\n')).toBe(false)
  expect(ask('')).toBe(false)
  expect(ask('AT')).toBe(false)
  expect(ask(new Uint8Array([0xf8, 0x00, 0x86, 0x0d, 0x0a]))).toBe(false)
})
