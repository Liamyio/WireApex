import { decodePoint, pointName, pointTypes, type Point } from './monitor'
import { describe } from './replyText'
import type { Reply } from './scanner/slaves'
import { Store } from './store'
import { excelTime, textWidth, xlsx, type Cell, type Sheet } from './xlsx'

export type ReadSource = 'once' | 'poll' | 'watch'
export interface ReadEntry {
  /** Counts on after old entries were dropped, so a gap at the start stays visible in the export. */
  no: number
  /** When the request was sent. */
  time: number
  source: ReadSource
  connection: string
  reply: Reply
  /** What the monitor showed, to decode the values again when exporting. */
  points?: Point[]
}
/** Something that ended the reading without a reply, such as a pulled plug. */
export interface ReadNote {
  no: number
  time: number
  source: ReadSource
  connection: string
  note: string
}
export type ReadRecord = ReadEntry | ReadNote
export interface ReadLogState {
  count: number
  dropped: number
  /** Share of the limit in use, 0 to 1. */
  used: number
}

export const MAX_READS = 100_000
const MAX_READ_SIZE = 64 * 1024 * 1024
export const NEARLY_FULL = 0.9
const empty: ReadLogState = { count: 0, dropped: 0, used: 0 }

// An estimate in bytes. Long replies reach the size limit before the number of entries does.
const sizeOf = (r: ReadRecord) =>
  200 +
  ('reply' in r
    ? r.reply.rx.length +
      (r.reply.stray?.hex.length ?? 0) +
      (r.reply.result.kind === 'ok' ? r.reply.result.values.length * 8 : 0)
    : 0)

/** Every Modbus read of this page. Lives in memory only, and survives reconnecting. */
export class ReadLog {
  readonly state = new Store<ReadLogState>(empty)
  private records: ReadRecord[] = []
  private size = 0
  private next = 1
  private warned = false
  /** The newest record that is worth keeping and not in an exported file. */
  private fresh?: ReadRecord

  constructor(
    private onNearlyFull: () => void,
    private maxCount = MAX_READS,
    private maxSize = MAX_READ_SIZE,
  ) {}

  get unsaved() {
    return !!this.fresh
  }
  /** Call this with the records that were written to a file. More may have come in since. */
  exported(records: ReadRecord[]) {
    if (this.fresh && records.includes(this.fresh)) this.fresh = undefined
  }
  /** `practice` marks readings of the simulated device, which nobody needs to keep. */
  add(record: Omit<ReadEntry, 'no'> | Omit<ReadNote, 'no'>, practice = false) {
    const full = { ...record, no: this.next++ }
    if (!practice) this.fresh = full
    this.records.push(full)
    this.size += sizeOf(full)
    let old = 0
    while (this.records.length - old > this.maxCount || this.size > this.maxSize)
      this.size -= sizeOf(this.records[old++])
    if (old) this.records.splice(0, old)
    const { dropped } = this.state.read()
    const used = Math.max(this.records.length / this.maxCount, this.size / this.maxSize)
    this.state.set({ count: this.records.length, dropped: dropped + old, used })
    if (used >= NEARLY_FULL && !this.warned) {
      this.warned = true
      this.onNearlyFull()
    }
  }
  all() {
    return [...this.records]
  }
  clear() {
    this.records = []
    this.size = 0
    this.next = 1
    this.warned = false
    this.fresh = undefined
    this.state.set(empty)
  }
}

const sources: Record<ReadSource, string> = { once: '单次读取', poll: '定时读取', watch: '数据监控' }
const kinds = { ok: '正常', exception: '异常响应', timeout: '超时', crc: 'CRC 错误' }
const code = (n: number) => '0x' + n.toString(16).toUpperCase().padStart(2, '0')

const MAX_COLUMNS = 1000
const pointKey = (p: Point) => JSON.stringify([p.name, p.unit, p.address, p.type, p.order, p.scale])
const covers = ({ request: r }: Reply, p: Point) =>
  p.address >= r.address && p.address + pointTypes[p.type] <= r.address + r.count
const isEntry = (r: ReadRecord): r is ReadEntry => 'reply' in r
/** The values the monitor showed. Undefined for a point that this reply does not contain. */
const decode = (reply: Reply, points: Point[]) =>
  points.map((p) => {
    if (reply.result.kind !== 'ok' || !covers(reply, p)) return
    const at = p.address - reply.request.address
    const text = decodePoint(p, reply.result.values.slice(at, at + pointTypes[p.type]))
    // The hex type is a notation, not a number.
    return p.type !== 'hex' && Number.isFinite(Number(text)) ? Number(text) : text
  })
/** Room for a title and its filter button. */
const widthFor = (title: string) => Math.min(60, textWidth(title) + 4)

const VALUE_WIDTH = 52
/** More would make a row very high. The second sheet has all of them. */
const MAX_SHOWN = 16
/** Fills each line with whole entries. */
function linesOf(entries: string[]) {
  const lines: string[] = []
  for (const entry of entries.slice(0, MAX_SHOWN)) {
    const longer = lines.length ? `${lines.at(-1)}，${entry}` : entry
    if (lines.length && textWidth(longer) <= VALUE_WIDTH) lines[lines.length - 1] = longer
    else lines.push(entry)
  }
  if (entries.length > MAX_SHOWN) lines.push(`……共 ${entries.length} 个，全部在第二页「数值」里`)
  return lines.join('\n')
}

/** One sheet lists every request with its frames and fits a screen. The other one has a column per
 * register, which gets very wide when different addresses were read. */
export function readsXlsx(records: ReadRecord[]) {
  return xlsx([requestSheet(records), valueSheet(records.filter(isEntry))])
}

function requestSheet(records: ReadRecord[]): Sheet {
  const bad = (value: string): Cell => ({ value, style: 'bad' })
  /** With the names from the monitor where there are any, else the plain registers. */
  function shown({ reply: { request, result }, reply, points }: ReadEntry): Cell {
    const values = points
      ? decode(reply, points).flatMap((value, i) =>
          value === undefined ? [] : `${pointName(points[i])} = ${value} ${points[i].unit}`.trim(),
        )
      : result.kind === 'ok'
        ? result.values.map((value, i) => `地址 ${request.address + i} = ${value}`)
        : []
    return { value: linesOf(values), style: 'lines' }
  }
  function row(r: ReadRecord): Cell[] {
    const start = [r.no, excelTime(r.time), sources[r.source]]
    if (!isEntry(r)) return [...start, '', '', '', '', bad('中断'), '', bad(r.note), '', '', r.connection]
    const { request, result, ms, tx, rx, stray } = r.reply
    const good = result.kind === 'ok'
    return [
      ...start,
      ...[request.id, code(request.fn), request.address, request.count],
      good ? kinds.ok : bad(kinds[result.kind]),
      // A timeout has no response time, only the waiting time that was set.
      result.kind === 'timeout' ? '' : ms,
      good ? shown(r) : bad(describe(r.reply)),
      tx,
      rx || (stray?.hex ?? ''),
      r.connection,
    ]
  }
  return {
    name: '读取记录',
    note: '单次和定时读取的「地址 0 = 16844」是设备寄存器里的原始数，要按说明书换算。想直接得到「温度 = 25.5 ℃」，请在「数据监控」里填好名称、类型和单位，再从那里读取。',
    head: [
      ...['序号', '时间', '来源', '从机 ID', '功能码', '起始地址', '数量', '结果', '耗时 (ms)'],
      ...['数值或失败原因', '发送报文', '收到报文', '连接'],
    ],
    widths: [7, 24, 10, 10, 9, 12, 8, 10, 12, VALUE_WIDTH, 25, 64, 36],
    count: records.length,
    row: (i) => row(records[i]),
    fixed: 2,
  }
}

function valueSheet(entries: ReadEntry[]): Sheet {
  const good = entries.filter((e) => e.reply.result.kind === 'ok')
  const addresses = new Set<number>()
  const points = new Map<string, Point>()
  const seen = new Set<Point[]>()
  const spans = new Set<string>()
  for (const { reply, points: list } of good) {
    const { address, count } = reply.request
    if (!spans.has(`${address} ${count}`)) {
      spans.add(`${address} ${count}`)
      for (let i = 0; i < count; i++) addresses.add(address + i)
    }
    if (list && !seen.has(list)) {
      seen.add(list)
      for (const p of list) points.set(pointKey(p), p)
    }
  }
  // A spreadsheet has a limited width, so very mixed records are listed by position instead.
  const byAddress = addresses.size <= MAX_COLUMNS
  const columns = byAddress
    ? [...addresses].sort((a, b) => a - b)
    : Array.from({ length: good.reduce((n, e) => Math.max(n, e.reply.request.count), 0) }, (_, i) => i)
  const named = [...points.values()]
  // A plain address is the title of the raw values.
  const titles = named.map((p) => (p.name || `地址 ${p.address} ${p.type}`) + (p.unit ? ` (${p.unit})` : ''))
  const keys = new Map(named.map((p, i) => [pointKey(p), i]))
  const slots = new Map([...seen].map((list) => [list, list.map((p) => keys.get(pointKey(p))!)]))
  const nameHead = titles.map((t, i) => {
    const { name, address, type } = named[i]
    const clear = !name || titles.indexOf(t) === titles.lastIndexOf(t)
    return clear ? t : `${t} 地址 ${address} ${type}`
  })
  function row({ no, time, reply, points: list }: ReadEntry): Cell[] {
    const { request, result } = reply
    const values = result.kind === 'ok' ? result.values : []
    const decoded: Cell[] = named.map(() => '')
    if (list) decode(reply, list).forEach((value, i) => (decoded[slots.get(list)![i]] = value ?? ''))
    return [
      ...[no, excelTime(time), request.id, code(request.fn), request.address],
      ...decoded,
      ...columns.map((c) => values[byAddress ? c - request.address : c] ?? ''),
    ]
  }
  return {
    name: '数值',
    note: '每行是一次成功的读取。标题只写了地址的列是寄存器里的原始数，要按说明书换算。用「数据监控」读到的，换算好的结果在它们前面的列里。',
    head: [
      ...['序号', '时间', '从机 ID', '功能码', '起始地址'],
      ...nameHead,
      ...columns.map((n) => (byAddress ? `地址 ${n}` : `第 ${n + 1} 个寄存器`)),
    ],
    widths: [7, 24, 10, 9, 12, ...nameHead.map((t) => Math.max(12, widthFor(t))), byAddress ? 12 : 18],
    count: good.length,
    row: (i) => row(good[i]),
    fixed: 2,
  }
}
