import { describe, expect, it, vi } from 'vitest'
import type { Request } from '../src/protocols/modbusRtu'
import type { Point } from '../src/services/monitor'
import { ReadLog, readsXlsx, type ReadRecord } from '../src/services/readLog'
import type { Reply } from '../src/services/scanner/slaves'
import { textWidth } from '../src/services/xlsx'
import { readXlsx, shownTime } from './readXlsx'

const time = new Date(2026, 11, 29, 15, 0, 32, 7).getTime()
const request = (v: Partial<Request> = {}): Request => ({
  id: 1,
  fn: 3,
  address: 0,
  count: 2,
  values: [],
  ...v,
})
const reply = (v: Partial<Reply> = {}): Reply => ({
  request: request(),
  result: { kind: 'ok', values: [0x41cc, 0] },
  time,
  ms: 12,
  tx: '01 03 00 00 00 02 C4 0B',
  rx: '01 03 04 41 CC 00 00 6F C8',
  ...v,
})
const entry = (v: Partial<Reply> = {}, points?: Point[]) =>
  ({ time, source: points ? 'watch' : 'poll', connection: 'Mock', reply: reply(v), points }) as const
const point = (v: Partial<Point>): Point => ({
  id: 'p',
  name: '温度',
  address: 0,
  type: 'float32',
  order: 'ABCD',
  scale: 1,
  unit: '℃',
  ...v,
})
const tables = async (records: Parameters<ReadLog['add']>[0][]) => {
  const all = records.map((r, i) => ({ ...r, no: i + 1 }) as ReadRecord)
  const [requests, values] = readXlsx(Buffer.from(await (await readsXlsx(all)).arrayBuffer()))
  return { requests, values }
}

describe('read log', () => {
  it('knows whether something worth keeping was not exported yet', () => {
    const log = new ReadLog(vi.fn(), 10)
    log.add(entry(), true)
    expect(log.unsaved).toBe(false)
    log.add(entry())
    const written = log.all()
    log.add(entry())
    log.exported(written)
    expect(log.unsaved).toBe(true)
    log.exported(log.all())
    log.add(entry(), true)
    expect(log.unsaved).toBe(false)
    log.add(entry())
    log.clear()
    expect(log.unsaved).toBe(false)
  })
  it('drops the oldest entries at the limit, counts them and warns once before', () => {
    const warn = vi.fn()
    const log = new ReadLog(warn, 10)
    for (let i = 0; i < 8; i++) log.add(entry())
    expect(warn).not.toHaveBeenCalled()
    log.add(entry())
    expect(warn).toHaveBeenCalledOnce()
    expect(log.state.read()).toEqual({ count: 9, dropped: 0, used: 0.9 })
    for (let i = 0; i < 4; i++) log.add(entry())
    expect(log.state.read()).toEqual({ count: 10, dropped: 3, used: 1 })
    expect(log.all().map((r) => r.no)).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12, 13])
    expect(warn).toHaveBeenCalledOnce()
    log.clear()
    expect(log.state.read()).toEqual({ count: 0, dropped: 0, used: 0 })
  })
  it('also limits the total size', () => {
    const log = new ReadLog(() => {}, 1000, 5000)
    for (let i = 0; i < 100; i++) log.add(entry({ rx: '00 '.repeat(200) }))
    const { count, dropped } = log.state.read()
    expect(count).toBeLessThan(8)
    expect(count + dropped).toBe(100)
  })
})

describe('read log as an Excel file', () => {
  it('lists every request with its frames in the first sheet and one column per address in the second', async () => {
    const later: Partial<Reply> = { request: request({ address: 1 }), result: { kind: 'ok', values: [5, 6] } }
    const { requests, values } = await tables([entry(), entry(later)])
    expect([requests.name, values.name]).toEqual(['读取记录', '数值'])
    expect(requests.rows[0]).toMatchObject({
      序号: 1,
      来源: '定时读取',
      '从机 ID': 1,
      功能码: '0x03',
      起始地址: 0,
      数量: 2,
      结果: '正常',
      '耗时 (ms)': 12,
      数值或失败原因: '地址 0 = 16844，地址 1 = 0',
      发送报文: '01 03 00 00 00 02 C4 0B',
      收到报文: '01 03 04 41 CC 00 00 6F C8',
      连接: 'Mock',
    })
    expect(values.head).toEqual([
      '序号',
      '时间',
      '从机 ID',
      '功能码',
      '起始地址',
      '地址 0',
      '地址 1',
      '地址 2',
    ])
    expect(values.rows[0]).toMatchObject({ '地址 0': 16844, '地址 1': 0, '地址 2': undefined })
    expect(values.rows[1]).toMatchObject({ '地址 0': undefined, '地址 1': 5, '地址 2': 6 })
  })
  it('says which address each number belongs to, without cutting any off, and what the numbers are', async () => {
    const values = (count: number) => Array.from({ length: count }, (_, i) => 60000 + i)
    const read = (address: number, count: number) =>
      entry({ request: request({ address, count }), result: { kind: 'ok', values: values(count) } })
    const { requests, values: columns } = await tables([read(0, 8), read(65500, 16), read(100, 125)])
    const shown = requests.rows.map((r) => String(r['数值或失败原因']).split('\n'))
    expect(shown[0]).toEqual([
      '地址 0 = 60000，地址 1 = 60001，地址 2 = 60002',
      '地址 3 = 60003，地址 4 = 60004，地址 5 = 60005',
      '地址 6 = 60006，地址 7 = 60007',
    ])
    expect(shown[1].join('，').split('，')).toHaveLength(16)
    // All of a long one is in the second sheet.
    expect(shown[2].at(-2)).toBe('地址 115 = 60015')
    expect(shown[2].at(-1)).toBe('……共 125 个，全部在第二页「数值」里')
    expect(columns.rows[2]).toMatchObject({ '地址 224': 60124 })
    // The column holds every line, and the row every line of it.
    const width = Number(/<col min="10" max="10" width="(\d+)"/.exec(requests.xml)![1])
    const heights = [...requests.xml.matchAll(/<row r="\d+" ht="(\d+)"/g)].map((m) => Number(m[1]) / 15)
    expect(Math.max(...shown.flat().map(textWidth))).toBeLessThanOrEqual(width)
    expect(heights).toEqual(shown.map((lines) => lines.length))
    expect(requests.note).toContain('原始数')
    expect(requests.note).toContain('数据监控')
    expect(columns.note).toContain('原始数')
  })
  it('stores the time as a date with milliseconds in a column that is wide enough', async () => {
    const { requests, values } = await tables([entry()])
    for (const { rows, xml } of [requests, values]) {
      expect(shownTime(rows[0]['时间'])).toBe('2026-12-29 15:00:32.007')
      const width = Number(/<col min="2" max="2" width="(\d+)"/.exec(xml)![1])
      expect(width).toBeGreaterThan('2026-12-29 15:00:32.007'.length)
      expect(xml).toContain('<pane xSplit="2" ySplit="2" topLeftCell="C3"')
    }
  })
  it('explains each kind of failure and keeps failures out of the values', async () => {
    const silent: Partial<Reply> = { result: { kind: 'timeout' }, rx: '', ms: 500 }
    const own = reply().tx
    const { requests, values } = await tables([
      entry({ result: { kind: 'exception', code: 2 }, rx: '01 83 02 C0 F1' }),
      entry({ result: { kind: 'crc' } }),
      entry(silent),
      entry({ ...silent, stray: { hex: 'FF 01', size: 2 } }),
      entry({ ...silent, stray: { hex: own, size: 8 } }),
      entry({ ...silent, late: 152 }),
      { time, source: 'poll', connection: 'Mock', note: '连接断开' },
      entry(),
    ])
    const { rows } = requests
    expect(rows.map((r) => r['结果'])).toEqual([
      ...['异常响应', 'CRC 错误', '超时', '超时', '超时', '超时', '中断', '正常'],
    ])
    expect(rows.slice(0, 7).map((r) => r['数值或失败原因'])).toEqual([
      '异常码 0x02 寄存器地址越界',
      '应答的校验不对，数据可能已损坏',
      '没有收到任何数据',
      '收到 2 字节，但不是有效应答',
      '只收到自己发出的内容，设备没有应答',
      '设备约 150 ms 才回复，晚于超时',
      '连接断开',
    ])
    expect(rows[2]).toMatchObject({ '耗时 (ms)': undefined, 收到报文: undefined })
    expect(rows[3]).toMatchObject({ 收到报文: 'FF 01' })
    expect(rows[6]).toMatchObject({ '从机 ID': undefined, 发送报文: undefined, 连接: 'Mock' })
    expect(values.rows.map((r) => r['序号'])).toEqual([8])
  })
  it('adds the scaled monitor values, also for equal names', async () => {
    const points = [
      point({}),
      point({ type: 'int16', scale: -0.5 }),
      point({ type: 'hex', name: '原始', unit: '' }),
      point({ address: 1, type: 'int16', name: '', unit: '' }),
      point({ address: 9, name: '远' }),
    ]
    const { requests, values } = await tables([entry({}, points), entry()])
    expect(requests.rows[0]['数值或失败原因']).toBe(
      '温度 = 25.5 ℃，温度 = -8422 ℃，原始 = 0x41CC\n地址 1 = 0',
    )
    expect(requests.rows[1]['数值或失败原因']).toBe('地址 0 = 16844，地址 1 = 0')
    expect(values.rows[0]).toMatchObject({ '远 (℃)': undefined, '地址 0': 16844, 原始: '0x41CC' })
    expect(values.rows[0]).toMatchObject({
      '温度 (℃) 地址 0 float32': 25.5,
      '温度 (℃) 地址 0 int16': -8422,
      '地址 1 int16': 0,
    })
    expect(values.rows[1]['温度 (℃) 地址 0 float32']).toBeUndefined()
  })
  it('lists very mixed records by position', async () => {
    const wide = Array.from({ length: 9 }, (_, i) =>
      entry({
        request: request({ address: i * 125, count: 125 }),
        result: { kind: 'ok', values: Array.from({ length: 125 }, (_, n) => n) },
      }),
    )
    const { values } = await tables(wide)
    expect(values.rows[8]).toMatchObject({ 起始地址: 1000, '第 1 个寄存器': 0, '第 125 个寄存器': 124 })
  })
  it('keeps all rows of a long record, and any text as text', async () => {
    const name = '=1+1 <b> & "x"\u0007'
    const { requests, values } = await tables(
      Array.from({ length: 1200 }, (_, i) => ({
        ...entry({ result: { kind: 'ok', values: [i, 0] } }, i ? undefined : [point({ name, unit: '' })]),
        connection: `ws://x/?a=1&b="2"`,
      })),
    )
    expect(requests.rows).toHaveLength(1200)
    expect(requests.rows[1199]).toMatchObject({ 序号: 1200, 连接: 'ws://x/?a=1&b="2"' })
    expect(values.rows[1199]).toMatchObject({ 序号: 1200, '地址 0': 1199 })
    expect(values.head).toContain('=1+1 <b> & "x"')
    expect(requests.xml).toContain('<autoFilter ref="A2:M1202"/>')
  })
})
