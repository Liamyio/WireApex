import type { AddressInfo } from 'node:net'
import { WebSocketServer } from 'ws'
import type { Page } from '@playwright/test'
import { requestFrame, withCRC, word } from '../../src/protocols/modbusRtu'
import { VirtualBus } from '../../src/protocols/virtualSlave'
import { button, connectTo, expect, exported, input, start, test } from './helpers'

/** The virtual bus behind a real connection. On station 1 register 0 holds 16844, register 40 holds 0,
 * and there is no register 100. Like many devices it does not listen before its reply is out.
 * It accepts any value, but keeps none above `limit`. */
function device() {
  const bus = new VirtualBus()
  const line = { delay: 5, echo: false, silent: false, limit: 65535, writeOnly: -1 }
  let busy = false
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  server.on('connection', (socket) =>
    socket.on('message', (message) => {
      const bytes = new Uint8Array(message as Buffer)
      const { delay, echo, silent, limit, writeOnly } = line
      const [id, fn, address] = [bytes[0], bytes[1], word(bytes, 2)]
      if (echo) socket.send(bytes)
      let reply = silent || busy ? undefined : bus.respond(bytes, 0)
      if (!reply) return
      if (fn === 6 && word(bytes, 4) > limit)
        bus.respond(requestFrame({ id, fn, address, count: 1, values: [limit] }), 0)
      if (fn === 3 && address === writeOnly) reply = withCRC(Uint8Array.of(id, 0x83, 2))
      const answer = reply
      busy = true
      setTimeout(() => {
        busy = false
        socket.send(answer)
      }, delay)
    }),
  )
  return { line, server, port: () => (server.address() as AddressInfo).port }
}
const receipt = (p: Page) => p.locator('.receipt:visible')
async function read(p: Page, address: number, timeout: number) {
  await input(p, '功能码').selectOption('3')
  await input(p, '起始地址').fill(String(address))
  await input(p, '寄存器数量').fill('1')
  await input(p, '超时 (ms)').fill(String(timeout))
  await button(p, '读取寄存器').click()
}
async function write(p: Page, address: number, value = 7) {
  await input(p, '功能码').selectOption('6')
  await input(p, '起始地址').fill(String(address))
  await input(p, '写入值').fill(String(value))
  await button(p, '写入寄存器').click()
  await button(p, '确认发送').click()
}

test('a reply after the timeout never passes as the value of another register', async ({ page: p }) => {
  const { line, server, port } = device()
  line.delay = 150
  try {
    await start(p)
    await connectTo(p, port())
    await button(p, 'Modbus RTU').click()
    await button(p, '数据监控').click()
    await input(p, '监控功能码').selectOption('3')
    for (const address of [0, 40]) {
      await button(p, '添加数据').click()
      await input(p, '寄存器地址').fill(String(address))
      await button(p, '保存数据').click()
    }
    await input(p, '监控间隔 (ms)').fill('100')
    await input(p, '监控超时 (ms)').fill('100')
    const cell = (address: number, n: number) =>
      p
        .locator('.watch-table tbody tr')
        .filter({ hasText: `地址 ${address}` })
        .locator('td')
        .nth(n)
    await button(p, '开始监控').click()
    await expect(p.getByText(/已读取 [4-9] 轮/)).toBeVisible()
    for (const address of [0, 40]) {
      await expect(cell(address, 1)).toHaveText('—')
      await expect(cell(address, 3)).toHaveText('回复太慢')
    }
    await expect(p.getByText(/设备约 1[5-9]\d ms 才回复.*建议把超时改成 400 ms/)).toBeVisible()
    // One click is enough, also while it runs. The rounds go on counting.
    await button(p, '改成 400 ms').click()
    await expect(input(p, '监控超时 (ms)')).toHaveValue('400')
    await expect(cell(0, 1)).toHaveText('16844')
    await expect(cell(40, 1)).toHaveText('0')
    await expect(p.getByText(/才回复|超时已改成/)).toHaveCount(0)
    await expect(p.getByText(/已读取 [1-9]\d* 轮，失败 [1-9]\d* 次/)).toBeVisible()
    await button(p, '停止监控').click()

    // By hand, without a pause between the two.
    await button(p, '寄存器读写').click()
    await read(p, 0, 100)
    await expect(receipt(p)).toContainText(/超时/)
    await read(p, 40, 400)
    await expect(receipt(p)).toContainText('正常响应')
    await expect(p.locator('.reg-wrap tbody td').last()).toHaveText('0')
    await read(p, 0, 100)
    await expect(receipt(p)).toContainText('回复太慢，已超时')
    await button(p, '改成 400 ms').click()
    await expect(input(p, '超时 (ms)')).toHaveValue('400')
    await expect(receipt(p)).toContainText('超时已改成 400 ms，下一次读写时生效')
    await button(p, '读取寄存器').click()
    await expect(receipt(p)).toContainText('正常响应')
    // Timed reading takes it over without a new start.
    await input(p, '超时 (ms)').fill('100')
    await input(p, '定时读取').check()
    await input(p, '轮询间隔').fill('100')
    await button(p, '开始读取').click()
    await button(p, '改成 400 ms').click()
    await expect(receipt(p)).toContainText('正常响应')
    await expect(button(p, '停止读取')).toBeEnabled()
    await button(p, '停止读取').click()
    await input(p, '定时读取').uncheck()
    // More than twice the timeout.
    line.delay = 1400
    await read(p, 0, 600)
    await read(p, 40, 600)
    await read(p, 40, 2000)
    await expect(receipt(p)).toContainText('正常响应')
    line.silent = true
    await read(p, 0, 100)
    await expect(receipt(p)).toContainText('没有收到任何数据')

    const { rows } = await exported(p)
    const values = (address: number) =>
      rows.filter((r) => r['起始地址'] === address && r['结果'] === '正常').map((r) => r['数值或失败原因'])
    expect(new Set(values(0))).toEqual(new Set(['地址 0 = 16844']))
    expect(new Set(values(40))).toEqual(new Set(['地址 40 = 0']))
    expect(rows.filter((r) => /约 1[45]00 ms/.test(String(r['数值或失败原因'])))).toHaveLength(2)
    expect(rows[0]).toMatchObject({ 结果: '超时' })
    expect(rows[0]['数值或失败原因']).toMatch(/^设备约 1[5-9]\d ms 才回复，晚于超时$/)
  } finally {
    server.close()
  }
})

test('a scan names stations that answer too late, and a silent one does not slow down the others', async ({
  page: p,
}) => {
  const { line, server, port } = device()
  line.delay = 180
  try {
    await start(p)
    await connectTo(p, port())
    await button(p, 'Modbus RTU').click()
    await button(p, '从机扫描').click()
    await input(p, '结束 ID').fill('9')
    await input(p, '等待 (ms)').fill('60')
    await button(p, '开始扫描').click()
    await button(p, '确认发送').click()
    const began = Date.now()
    await expect(p.locator('.station')).toHaveCount(9)
    expect(Date.now() - began).toBeLessThan(3000)
    await expect(p.getByText(/站号 1、7 有回复，但比等待时间晚/)).toBeVisible()
    await p.locator('.station').first().click()
    await expect(receipt(p)).toContainText('回复太慢，已超时')
    await expect(button(p, '使用此站号')).toBeEnabled()
    await button(p, '改成 400 ms').click()
    await expect(input(p, '等待 (ms)')).toHaveValue('400')
    await expect(p.getByText('等待已改成 400 ms，请重新扫描')).toBeVisible()
    await input(p, '结束 ID').fill('1')
    await button(p, '开始扫描').click()
    await button(p, '确认发送').click()
    await expect(p.locator('.station.reply-ok')).toHaveText('1')
  } finally {
    server.close()
  }
})

test('writing with 06 is only confirmed by the device, not by the echo of the line', async ({ page: p }) => {
  const { line, server, port } = device()
  try {
    await start(p)
    line.echo = true
    line.delay = 60
    await connectTo(p, port())
    await button(p, 'Modbus RTU').click()
    await input(p, '功能码').selectOption('6')
    await input(p, '写完读回来核对').uncheck()
    // Nothing is known about this line yet.
    await write(p, 100)
    await expect(receipt(p)).toContainText('0x02 寄存器地址越界')
    await write(p, 5)
    await expect(receipt(p)).toContainText('写入已确认')
    line.silent = true
    await write(p, 6)
    await expect(receipt(p)).toContainText('超时静默')
    await expect(receipt(p)).toContainText('只收到自己发出的内容，设备没有应答')

    // A line without echo. The first write cannot tell, one read settles it.
    line.echo = line.silent = false
    await button(p, '断开连接').click()
    await button(p, '连接设备').click()
    await expect(p.locator('.status')).toContainText('WebSocket 已连接')
    await write(p, 5, 8)
    await expect(receipt(p)).toContainText('写入待核对')
    await expect(receipt(p)).toContainText('也可能只是线路的回显')
    await read(p, 5, 500)
    await expect(receipt(p)).toContainText('正常响应')
    await write(p, 5, 9)
    await expect(receipt(p)).toContainText('写入已确认')

    // The adapter is swapped while connected, so what was learned is wrong.
    line.echo = true
    await write(p, 100)
    await expect(receipt(p)).toContainText('0x02 寄存器地址越界')
  } finally {
    server.close()
  }
})

test('written registers are read back and compared', async ({ page: p }) => {
  const { line, server, port } = device()
  try {
    await start(p)
    await connectTo(p, port())
    await button(p, 'Modbus RTU').click()
    await input(p, '功能码').selectOption('6')
    await input(p, '写入值').fill('7')
    await input(p, '起始地址').fill('5')
    await button(p, '写入寄存器').click()
    const ask = p.getByRole('dialog', { name: '写入寄存器' })
    await expect(ask).toContainText('写完再读一次这些地址来核对')
    await expect(ask.locator('.raw')).toHaveText(/^01 06 00 05 00 07 .. ..\n01 03 00 05 00 01 .. ..$/)
    await button(p, '确认发送').click()
    // Settles the first write as well, although this line could still have an echo.
    await expect(receipt(p)).toContainText('写入已核对')
    await expect(receipt(p)).toContainText('01 03 02 00 07')

    // The device takes the value, but keeps another one.
    line.limit = 50
    await write(p, 5, 90)
    await expect(receipt(p)).toContainText('读回来的值不一样')
    await expect(p.locator('.reg-wrap tbody td')).toHaveText(['0x0005', '0x005A', '90', '50'])
    await expect(p.locator('.reg-wrap tbody td.danger')).toHaveText('50')
    await input(p, '功能码').selectOption('16')
    await input(p, '写入值（逗号分隔）').fill('1, 2, 3')
    await button(p, '写入寄存器').click()
    await button(p, '确认发送').click()
    await expect(receipt(p)).toContainText('写入已核对')
    await expect(p.locator('.reg-wrap tbody tr')).toHaveCount(3)
    await expect(p.locator('.reg-wrap th')).toHaveCount(3)

    line.writeOnly = 5
    await write(p, 5, 8)
    await expect(receipt(p)).toContainText('写入已确认')
    await expect(receipt(p)).toContainText(/没能读回来核对：异常码 0x02 寄存器地址越界。这个地址可能只能写/)

    // A refused write is not read back.
    await write(p, 100, 8)
    await expect(receipt(p)).toContainText('0x02 寄存器地址越界')
    await expect(receipt(p).locator('.tx')).toHaveCount(1)

    // Only the echo of the line comes back, for the write and for the reading.
    await button(p, '断开连接').click()
    await button(p, '连接设备').click()
    await expect(p.locator('.status')).toContainText('WebSocket 已连接')
    line.echo = line.silent = true
    await write(p, 6)
    await expect(receipt(p)).toContainText('写入待核对')
    await expect(receipt(p)).toContainText('没能读回来核对：只收到自己发出的内容，设备没有应答')
  } finally {
    server.close()
  }
})
