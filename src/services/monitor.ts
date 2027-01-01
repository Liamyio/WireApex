import type { Order, Request } from '../protocols/modbusRtu'
import { uint } from '../protocols/raw'
import type { Reply } from './scanner/slaves'
import { MAX_CHANNELS } from '../workers/waves'

export const pointTypes = {
  uint16: 1,
  int16: 1,
  hex: 1,
  uint32: 2,
  int32: 2,
  float32: 2,
  float64: 4,
} as const
export type PointType = keyof typeof pointTypes
export interface Point {
  id: string
  name: string
  address: number
  type: PointType
  order: Order
  scale: number
  unit: string
  /** Drawn as a curve. When it was never chosen, the first ones are. */
  plot?: boolean
}
export interface MonitorPlan {
  station: number
  fn: 3 | 4
  interval: number
  timeout: number
  points: Point[]
}
export interface Sample {
  request: Request
  /** Last good registers. Kept while later reads fail, so the page can show them as outdated. */
  values: number[] | null
  time: number
  failure: Reply | null
}
export interface WatchState {
  rounds: number
  failures: number
  interval: number
  /** How many points are drawn as curves. */
  plots: number
  samples: Sample[]
}
export const MAX_POINTS = 200
export const pointName = (p: Point) => p.name || `地址 ${p.address}`

export interface Curve {
  point: Point
  /** Unique among the curves. */
  name: string
}
/** The points to draw. HEX is a notation, not a number. */
export function plotted(points: Point[]): Curve[] {
  const chosen = points.filter((p) => p.type !== 'hex' && p.plot !== false).slice(0, MAX_CHANNELS)
  const names = new Set<string>()
  return chosen.map((point) => {
    const plain = pointName(point)
    let name = names.has(plain) ? `${plain} 地址 ${point.address}` : plain
    for (let i = 2; names.has(name); i++) name = `${plain} 地址 ${point.address} #${i}`
    names.add(name)
    return { point, name }
  })
}
export type PlotValue = readonly [name: string, value: number, unit: string]
/** The values of this reply that belong to a curve. */
export function plotValues(curves: Curve[], { request, result }: Reply): PlotValue[] {
  if (result.kind !== 'ok') return []
  return curves.flatMap(({ point, name }) => {
    const at = point.address - request.address
    const end = at + pointTypes[point.type]
    if (at < 0 || end > request.count) return []
    const value = Number(decodePoint(point, result.values.slice(at, end)))
    return Number.isFinite(value) ? [[name, value, point.unit] as const] : []
  })
}

export function checkPoint(p: Point) {
  uint('地址', p.address, 0, 65536 - pointTypes[p.type])
  if (!Number.isFinite(p.scale) || !p.scale) throw Error('倍率须为非零数字')
}

/** Reads neighbours together. Gaps are never read, as devices may reject undefined addresses. */
export function monitorRequests({ station, fn, points }: Pick<MonitorPlan, 'station' | 'fn' | 'points'>) {
  const spans = points
    .map((p) => [p.address, p.address + pointTypes[p.type]] as const)
    .sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const merged: [number, number][] = []
  for (const [from, to] of spans) {
    const last = merged.at(-1)
    if (last && from <= last[1] && Math.max(to, last[1]) - last[0] <= 125) last[1] = Math.max(to, last[1])
    else merged.push([from, to])
  }
  return merged.map(([address, end]): Request => ({
    id: station,
    fn,
    address,
    count: end - address,
    values: [],
  }))
}

export function checkMonitor(plan: MonitorPlan) {
  if (!plan.points.length) throw Error('请先添加要监控的数据')
  if (plan.points.length > MAX_POINTS) throw Error(`最多监控 ${MAX_POINTS} 项数据`)
  uint('从机 ID', plan.station, 1, 247)
  uint('读取间隔', plan.interval, 100, 3600000)
  uint('超时', plan.timeout, 20, 10000)
  plan.points.forEach(checkPoint)
}

export function decodePoint({ type, order, scale }: Point, registers: number[]): string {
  // CDAB and DCBA swap registers, BADC and DCBA swap the bytes inside each register.
  const words = order === 'CDAB' || order === 'DCBA' ? [...registers].reverse() : registers
  const swap = order === 'BADC' || order === 'DCBA'
  const view = new DataView(new ArrayBuffer(8))
  words.forEach((w, i) => view.setUint16(i * 2, w, swap))
  if (type === 'hex') return '0x' + view.getUint16(0).toString(16).toUpperCase().padStart(4, '0')
  const raw = {
    uint16: () => view.getUint16(0),
    int16: () => view.getInt16(0),
    uint32: () => view.getUint32(0),
    int32: () => view.getInt32(0),
    float32: () => view.getFloat32(0),
    float64: () => view.getFloat64(0),
  }[type]()
  const value = raw * scale
  if (!Number.isFinite(value)) return String(value)
  return String(Number(value.toPrecision(type === 'float32' ? 7 : 12)))
}

/** Values read from another station or with another function code are not shown for this plan. */
export function pointSample(
  point: Point,
  samples: Sample[],
  { station, fn }: { station: number; fn: MonitorPlan['fn'] },
) {
  const size = pointTypes[point.type]
  const sample = samples.find(
    ({ request: r }) =>
      r.id === station &&
      r.fn === fn &&
      point.address >= r.address &&
      point.address + size <= r.address + r.count,
  )
  if (!sample) return
  const at = point.address - sample.request.address
  return { sample, text: sample.values && decodePoint(point, sample.values.slice(at, at + size)) }
}
