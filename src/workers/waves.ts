const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i
export const MAX_CHANNELS = 16

/**
 * CSV, FireWater `any:ch0,ch1` frames and channel:value or channel=value lines. Reject entire invalid rows.
 * A lone `name:value` stays a named channel. `image:` introduces a FireWater picture, not samples.
 */
export function parseLine(line: string): [string, number][] | null {
  if (!line.trim() || line.length > 2048) return null
  const fields = line.trim().replace(/,$/, '').split(',')
  if (fields.length > MAX_CHANNELS) return null
  const prefix = /^([^:]*):[^:]*$/.exec(fields[0])
  if (prefix && fields.length > 1 && fields.slice(1).every((field) => !/[:=]/.test(field))) {
    if (prefix[1].trim() === 'image' || /[\u0000-\u001f\ufffd]/.test(prefix[1])) return null
    fields[0] = fields[0].slice(prefix[1].length + 1)
  }
  const channels: [string, number][] = []
  const named = /[:=]/.test(fields[0])
  const names = new Set<string>()
  for (let i = 0; i < fields.length; i++) {
    const parts = fields[i].split(/[:=]/)
    if (parts.length !== (named ? 2 : 1)) return null
    const name = named ? parts[0].trim() : `CH${i + 1}`
    const s = parts[named ? 1 : 0].trim()
    if (!name || name.length > 32 || /[\u0000-\u001f\ufffd]/.test(name) || names.has(name)) return null
    if (!numeric.test(s) || !Number.isFinite(Number(s))) return null
    names.add(name)
    channels.push([name, Number(s)])
  }
  return channels
}

export interface Trace {
  name: string
  // Keep a channel's color when other channels temporarily leave the visible window.
  slot: number
  /** Only curves of the monitor come with one. */
  unit?: string
  // The first point may precede the window so that the line leaves through its left edge.
  points: Float64Array<ArrayBuffer>
  value: number
  // Raw extremes inside the window. Reduction keeps them, so narrow spikes count.
  min: number
  max: number
  /** Estimated from arrival times, in milliseconds. Null when there is no trustworthy value. */
  period: number | null
}
export interface WaveSnapshot {
  traces: Trace[]
  end: number
  start: number
  samples: number
}

export class RingBuffer {
  private time: Float64Array
  private data: Float64Array
  private write = 0
  length = 0
  constructor(readonly capacity = 65536) {
    this.time = new Float64Array(capacity)
    this.data = new Float64Array(capacity)
  }
  push(t: number, value: number) {
    this.time[this.write] = t
    this.data[this.write] = value
    this.write = (this.write + 1) % this.capacity
    this.length = Math.min(this.length + 1, this.capacity)
  }
  private index(n: number) {
    return (this.write - this.length + n + this.capacity) % this.capacity
  }
  get last() {
    return this.data[this.index(this.length - 1)]
  }
  get latest() {
    return this.time[this.index(this.length - 1)]
  }

  timeAt(n: number) {
    return this.time[this.index(n)]
  }
  valueAt(n: number) {
    return this.data[this.index(n)]
  }
  /** Position of the first sample at or after a time. */
  find(start: number) {
    let lo = 0,
      hi = this.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (this.time[this.index(mid)] < start) lo = mid + 1
      else hi = mid
    }
    return lo
  }

  /** Ordered extrema per bucket retain narrow spikes while bounding work on the UI thread. */
  extract(start: number, columns: number) {
    const lo = this.find(start)
    const stride = Math.max(1, Math.ceil((this.length - lo) / Math.max(1, columns)))
    const out = new Float64Array(4 * Math.ceil((this.length - lo) / stride) + 6)
    let count = 0
    const put = (n: number) => {
      const i = this.index(n)
      out[count++] = this.time[i]
      out[count++] = this.data[i]
    }
    if (lo > 0 && lo < this.length) put(lo - 1)
    for (let i = lo; i < this.length; i += stride) {
      const limit = Math.min(this.length, i + stride)
      let min = i,
        max = i
      for (let j = i + 1; j < limit; j++) {
        const k = this.index(j)
        if (this.data[k] < this.data[this.index(min)]) min = j
        if (this.data[k] > this.data[this.index(max)]) max = j
      }
      if (i === lo && min !== i && max !== i) put(i)
      put(Math.min(min, max))
      if (min !== max) put(Math.max(min, max))
      if (limit === this.length && min !== limit - 1 && max !== limit - 1) put(limit - 1)
    }
    return out.slice(0, count)
  }
}

const LOOKBACK = 3
const MAX_CYCLES = 8
const HYSTERESIS = 0.15
const TOLERANCE = 0.15
const MIN_SAMPLES_PER_CYCLE = 4

/** Times at which samples lo..end pass the middle level, confirmed by clearing a band on both sides. */
function crossings(ring: RingBuffer, lo: number) {
  let min = Infinity,
    max = -Infinity
  for (let i = lo; i < ring.length; i++) {
    const v = ring.valueAt(i)
    if (v < min) min = v
    if (v > max) max = v
  }
  const rising: number[] = [],
    falling: number[] = []
  if (!(max - min > Math.max(Math.abs(min), Math.abs(max)) * 1e-9)) return { rising, falling }
  const middle = min / 2 + max / 2
  const band = (max / 2 - min / 2) * 2 * HYSTERESIS
  let side = 0,
    at = 0
  for (let i = lo; i < ring.length; i++) {
    const v = ring.valueAt(i)
    if (i > lo) {
      const before = ring.valueAt(i - 1)
      if (before < middle !== v < middle) {
        const t = ring.timeAt(i - 1)
        at = t + ((ring.timeAt(i) - t) * (middle - before)) / (v - before)
      }
    }
    const next = v >= middle + band ? 1 : v <= middle - band ? -1 : side
    if (side && next !== side) (next > 0 ? rising : falling).push(at)
    side = next
  }
  return { rising, falling }
}

function periodFrom(ring: RingBuffer, from: number, now: number, limit: number) {
  const { rising, falling } = crossings(ring, ring.find(from))
  const cycles: number[] = []
  for (const all of [rising, falling]) {
    const edges = all.slice(-MAX_CYCLES - 1)
    for (let i = 1; i < edges.length; i++) cycles.push(edges[i] - edges[i - 1])
  }
  if (cycles.length < 3) return null
  const median = [...cycles].sort((a, b) => a - b)[cycles.length >> 1]
  const steady = cycles.filter((n) => Math.abs(n - median) <= median * TOLERANCE)
  if (steady.length < cycles.length * 0.8) return null
  const period = steady.reduce((sum, n) => sum + n, 0) / steady.length
  if (!(period > 0) || period > limit) return null

  // A signal that went flat, or a source that went quiet, no longer has this period.
  const last = Math.max(rising.at(-1)!, falling.at(-1)!)
  if (ring.latest - last > period * 1.5 || now - ring.latest > Math.max(period, 2000)) return null
  const first = Math.min(rising.at(-MAX_CYCLES - 1) ?? rising[0], falling.at(-MAX_CYCLES - 1) ?? falling[0])
  const begin = ring.find(first),
    end = ring.find(last)
  if (((end - begin) * period) / (last - first) < MIN_SAMPLES_PER_CYCLE) return null
  for (let i = begin + 1; i <= end; i++) if (ring.timeAt(i) - ring.timeAt(i - 1) > period / 2) return null
  return period
}

/**
 * Period of a regular signal in milliseconds, or null for flat, irregular, interrupted or sparse data
 * and for periods longer than the window. The window alone comes first, so an old spike is soon forgotten.
 */
export function estimatePeriod(ring: RingBuffer, now: number, span: number) {
  return periodFrom(ring, now - span, now, span) ?? periodFrom(ring, now - span * LOOKBACK, now, span)
}

interface Channel {
  /** Set for curves of the monitor, also when it is empty. */
  unit?: string
  ring: RingBuffer
  period: number | null
  // The conditions of the last estimate. It is refreshed less often than the curve.
  measured: number
  span: number
}
const PERIOD_REFRESH = 250

export class WaveStore {
  private channels = new Map<string, Channel>()
  private samples = 0
  append(line: string, time: number) {
    const values = parseLine(line)
    if (!values) return
    this.add(values, time)
  }
  add(values: readonly (readonly [name: string, value: number, unit?: string])[], time: number) {
    this.samples++
    for (const [name, value, unit] of values) {
      let channel = this.channels.get(name)
      if (!channel) {
        if (this.channels.size >= MAX_CHANNELS) continue
        channel = { ring: new RingBuffer(), period: null, measured: -Infinity, span: 0 }
        this.channels.set(name, channel)
      }
      if (unit !== undefined) channel.unit = unit
      channel.ring.push(time, value)
    }
  }
  /** Makes room by dropping the curves of the monitor that are not among these names. */
  keep(names: string[]) {
    for (const [name, { unit }] of this.channels)
      if (unit !== undefined && !names.includes(name)) this.channels.delete(name)
  }
  /** The window always spans the full duration. An ended recording is aligned to its last sample. */
  snapshot(now: number, span: number, width: number, ended = false): WaveSnapshot {
    if (ended && this.channels.size) now = Math.max(...[...this.channels.values()].map((c) => c.ring.latest))
    const start = now - span
    const traces: Trace[] = []
    let nextSlot = 0
    for (const [name, channel] of this.channels) {
      const slot = nextSlot++
      const { ring } = channel
      if (ring.latest < start) continue
      const points = ring.extract(start, width)
      let min = Infinity,
        max = -Infinity
      for (let i = 0; i < points.length; i += 2) {
        if (points[i] < start) continue
        min = Math.min(min, points[i + 1])
        max = Math.max(max, points[i + 1])
      }
      const age = now - channel.measured
      if (ended || channel.span !== span || age < 0 || age >= PERIOD_REFRESH) {
        channel.period = estimatePeriod(ring, now, span)
        channel.measured = now
        channel.span = span
      }
      traces.push({
        name,
        slot,
        unit: channel.unit,
        points,
        value: ring.last,
        min,
        max,
        period: channel.period,
      })
    }
    return { traces, start, end: now, samples: this.samples }
  }
}
