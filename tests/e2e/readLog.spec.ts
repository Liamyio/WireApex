import type { AddressInfo } from 'node:net'
import { WebSocketServer, type WebSocket } from 'ws'
import type { Page } from '@playwright/test'
import { withCRC } from '../../src/protocols/modbusRtu'
import { shownTime } from '../readXlsx'
import { button, connectTo, expect, exported, input, modbus, start, test } from './helpers'

const status = (p: Page) => p.locator('.poll-status:visible')
const bar = (p: Page) => p.locator('.read-log:visible')

test('timed reading shows its progress for constant values, and every read can be exported', async ({
  page: p,
}) => {
  await start(p)
  await modbus(p)
  await expect(bar(p)).toHaveCount(0)
  await input(p, '定时读取').check()
  await input(p, '轮询间隔').fill('150')
  await button(p, '开始读取').click()
  await expect(status(p)).toContainText(/正在定时读取 · 已读取 [3-9] 次 · 上次读取 \d\d:\d\d:\d\d/)
  // Exporting does not disturb the running task.
  const early = await exported(p)
  expect(early.rows.length).toBeGreaterThan(2)
  await button(p, '停止读取').click()
  await expect(status(p)).toContainText('定时读取已停止')
  const count = Number(await status(p).locator('b').first().textContent())
  await expect(bar(p)).toContainText(`读取记录 ${count} 条`)

  // The monitor and single reads go to the same records.
  await button(p, '数据监控').click()
  await button(p, '填入模拟设备示例').click()
  await button(p, '开始监控').click()
  await expect(bar(p)).toContainText(`读取记录 ${count + 1} 条`)
  await button(p, '停止监控').click()
  const { name, rows, values } = await exported(p)
  expect(name).toMatch(/^WireApex-读取记录-\d{8}-\d{6}\.xlsx$/)
  expect(rows).toHaveLength(count + 1)
  expect(rows[0]).toMatchObject({ 序号: 1, 来源: '定时读取', 结果: '正常' })
  expect(rows[0]).toMatchObject({ 发送报文: '01 03 00 00 00 08 44 0C' })
  expect(rows[0]['数值或失败原因']).toMatch(
    /^地址 0 = 16844，地址 1 = 0，地址 2 = 17136\n(.*\n)*.*，?地址 7 = 1$/,
  )
  expect(Math.abs(Date.now() - new Date(shownTime(rows[0]['时间'])).getTime())).toBeLessThan(60000)
  expect(rows[count]).toMatchObject({ 来源: '数据监控', 功能码: '0x04' })
  expect(rows[count]['数值或失败原因']).toMatch(/^温度 = [\d.]+ ℃，湿度 = [\d.]+ %/)
  expect(values[0]).toMatchObject({ 序号: 1, '地址 0': 16844 })
  expect(Math.round(Number(values[count]['温度 (℃)']) / 10)).toBeGreaterThanOrEqual(2)

  await button(p, '清空记录').click()
  await button(p, '确认清空').click()
  await expect(bar(p)).toHaveCount(0)
})

test('export explains failures and a lost connection, and keeps the records', async ({ page: p }) => {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  const good = Buffer.from(withCRC(Uint8Array.of(1, 3, 2, 0, 42)))
  const broken = Buffer.from(good)
  broken[4] ^= 0xff
  const answers = [good, broken, Buffer.from('ff0102', 'hex'), null, Buffer.from('018302c0f1', 'hex')]
  let peer!: WebSocket
  let asked = 0
  server.on('connection', (socket) => {
    peer = socket
    socket.on('message', () => {
      const answer = asked < answers.length ? answers[asked] : good
      asked++
      if (answer) socket.send(answer)
    })
  })
  try {
    await start(p)
    await connectTo(p, (server.address() as AddressInfo).port)
    await button(p, 'Modbus RTU').click()
    await input(p, '寄存器数量').fill('1')
    await input(p, '超时 (ms)').fill('150')
    await input(p, '定时读取').check()
    await input(p, '轮询间隔').fill('200')
    await button(p, '开始读取').click()
    await expect(status(p)).toContainText(/已读取 [6-9] 次（失败 4 次）/)
    peer.terminate()
    await expect(status(p)).toContainText('定时读取已停止')
    const { rows } = await exported(p)
    expect(rows.slice(0, 6).map((r) => r['结果'])).toEqual([
      '正常',
      'CRC 错误',
      '超时',
      '超时',
      '异常响应',
      '正常',
    ])
    expect(rows[1]['收到报文']).toBe(broken.toString('hex').toUpperCase().match(/../g)!.join(' '))
    const why = (row: (typeof rows)[0]) => row['数值或失败原因']
    expect(rows[2]).toMatchObject({ 收到报文: 'FF 01 02' })
    expect(why(rows[2])).toContain('收到 3 字节')
    expect(rows[3]).toMatchObject({ 收到报文: undefined, 数值或失败原因: '没有收到任何数据' })
    expect(why(rows[4])).toContain('寄存器地址越界')
    expect(rows.at(-1)).toMatchObject({ 结果: '中断' })
    expect(why(rows.at(-1)!)).toContain('断开')
    // Neither the loss nor a new session removes what was recorded.
    await button(p, '停止重连').click()
    await button(p, 'Mock').click()
    await expect(bar(p)).toContainText(`读取记录 ${rows.length} 条`)
  } finally {
    server.close()
  }
})
