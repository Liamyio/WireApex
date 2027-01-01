import type { AddressInfo } from 'node:net'
import { readFile } from 'node:fs/promises'
import { WebSocketServer, type WebSocket } from 'ws'
import type { Page } from '@playwright/test'
import { button, expect, input, modbus, practice, start, test } from './helpers'

async function addRule(p: Page, match: string, reply: string, hex = false, mode = 'equal') {
  await button(p, '添加规则').click()
  await input(p, '匹配方式').selectOption(mode)
  if (hex) {
    await input(p, '收到的格式').selectOption('hex')
    await p.getByLabel(/要求末尾 CRC16/).check()
    await input(p, '回复的格式').selectOption('hex')
    await input(p, '回复校验').selectOption('crc16')
  }
  await input(p, '匹配内容').fill(match)
  await input(p, '回复内容').fill(reply)
  await button(p, '保存规则').click()
}

test('auto reply on a real connection: confirm, answer, stop, no restart, loop guard', async ({
  page: p,
}) => {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  const got: string[] = []
  let peer!: WebSocket
  let echo: ((text: string) => string) | undefined
  server.on('connection', (socket) => {
    peer = socket
    socket.on('message', (m, binary) => {
      got.push(binary ? (m as Buffer).toString('hex') : m.toString())
      if (echo) socket.send(echo(m.toString()))
    })
  })
  try {
    await start(p)
    await button(p, 'WebSocket').click()
    await input(p, 'WebSocket 地址').fill(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/`)
    await button(p, '连接设备').click()
    await expect(p.locator('.status')).toContainText('WebSocket 已连接')
    await button(p, '自动应答').click()
    await addRule(p, 'PING', 'PONG')
    await addRule(p, '01 03 00 ?? 00 01', '01 03 02 00 2A', true)
    await expect(p.locator('.rule-list li')).toHaveCount(2)

    peer.send('PING\r\n')
    await button(p, '开启应答').click()
    const ask = p.getByRole('dialog', { name: '开启自动应答' })
    await expect(ask).toContainText('50 4F 4E 47 0D 0A')
    await expect(ask).toContainText('01 03 02 00 2A 39 9B')
    await expect(ask).not.toContainText('反复触发')
    await button(p, '取消').click()
    peer.send('PING\r\n')
    await p.waitForTimeout(150)
    expect(got).toEqual([])

    await button(p, '自动应答').click()
    await button(p, '开启应答').click()
    await button(p, '确认发送').click()
    await expect(button(p, '停止应答')).toBeEnabled()
    peer.send('PING\r\n')
    peer.send('NOPE\r\n')
    await expect.poll(() => got).toEqual(['PONG\r\n'])
    peer.send(Buffer.from('01030007', 'hex'))
    peer.send(Buffer.from('000135cb', 'hex')) // valid CRC, split in two
    await expect.poll(() => got).toEqual(['PONG\r\n', '010302002a399b'])
    await expect(button(p, '自动应答中 · 2')).toBeVisible()
    await expect(button(p, '发送')).toHaveCount(0)
    await button(p, 'Modbus RTU').click()
    await expect(p.locator('.stop-all')).toContainText('停止自动应答')
    await button(p, '通信终端').click()
    await button(p, '停止应答').click()
    peer.send('PING\r\n')
    await p.waitForTimeout(150)
    expect(got).toHaveLength(2)

    // Rules survive a reload, but nothing is sent until switched on again.
    await p.reload()
    await practice(p)
    await button(p, '自动应答').click()
    await expect(p.locator('.rule-list li')).toHaveCount(2)
    await expect(button(p, '开启应答')).toBeEnabled()
    await p.keyboard.press('Escape')

    // A peer that returns our own reply must not run forever.
    await button(p, 'WebSocket').click()
    await input(p, 'WebSocket 地址').fill(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/`)
    await button(p, '连接设备').click()
    await expect(p.locator('.status')).toContainText('WebSocket 已连接')
    await button(p, '自动应答').click()
    await addRule(p, 'LOOP', 'LOOP', false, 'contains')
    await button(p, '开启应答').click()
    await expect(ask).toContainText('「LOOP」的回复本身也符合匹配条件')
    await button(p, '确认发送').click()
    await expect(button(p, '停止应答')).toBeEnabled()
    echo = (text) => text
    peer.send('LOOP\r\n')
    await expect(p.getByRole('status')).toContainText('收到自己刚发出的内容')
    await expect(button(p, '停止应答')).toHaveCount(0)
    const sent = got.length
    await p.waitForTimeout(200)
    expect(got.length).toBeLessThanOrEqual(sent + 1)

    // Nor one that keeps triggering the rule with a text of its own.
    echo = undefined
    await button(p, '自动应答').click()
    await button(p, '开启应答').click()
    await button(p, '确认发送').click()
    await expect(button(p, '停止应答')).toBeEnabled()
    echo = (text) => 'again ' + text
    peer.send('LOOP\r\n')
    await expect(p.getByRole('status')).toContainText('回复过于频繁')
    await expect(button(p, '停止应答')).toHaveCount(0)
  } finally {
    peer?.terminate()
    server.close()
  }
})

test('Mock practice: replies to the simulated samples without a device', async ({ page: p }) => {
  await start(p)
  await button(p, '自动应答').click()
  await addRule(p, 'CH1', 'OK', false, 'start')
  await button(p, '开启应答').click()
  await expect(button(p, '停止应答')).toBeEnabled()
  await expect(p.getByRole('button', { name: /^自动应答中 · [3-9]/ })).toBeVisible()
  await expect(p.locator('.log-view')).toContainText('OK')
  await button(p, '停止应答').click()
  await expect(button(p, '发送')).toBeEnabled()
})

test('monitor: live scaled values, failures marked, settings file and no automatic start', async ({
  page: p,
}) => {
  await start(p)
  await modbus(p)
  await button(p, '数据监控').click()
  await button(p, '填入模拟设备示例').click()
  await input(p, '监控间隔 (ms)').fill('150')
  await input(p, '监控超时 (ms)').fill('100')
  const row = (name: string) => p.locator('.watch-table tbody tr').filter({ hasText: name })
  await expect(row('温度')).toContainText('—')
  await button(p, '开始监控').click()
  await expect(row('温度').locator('td').nth(1)).toHaveText(/^2[3-7](\.\d+)? ℃$/)
  await expect(row('湿度').locator('td').nth(1)).toHaveText(/^\d\d(\.\d+)? %$/)
  const count = () => row('计数').locator('td').nth(1).textContent()
  const before = await count()
  await expect.poll(count).not.toBe(before)
  await expect(button(p, '添加数据')).toBeDisabled()
  await button(p, '通信终端').click()
  await expect(p.locator('.stop-all')).toContainText('停止数据监控')
  await button(p, 'Modbus RTU').click()
  await button(p, '停止监控').click()
  // The curves are next to the table. The window has grown to fit the interval of the readings.
  const legend = p.getByRole('table', { name: '通道读数' })
  await expect(legend).toContainText('温度℃')
  await expect(legend).toContainText('湿度%')
  await expect(legend).not.toContainText('计数')
  await button(p, '画曲线 计数').click()
  await expect(button(p, '画曲线 计数')).toHaveAttribute('aria-pressed', 'true')
  // Values stay readable after stopping, but never appear under another station.
  await expect(row('温度').locator('td').nth(1)).toContainText('.')
  await input(p, '监控从机 ID').fill('7')
  await expect(row('温度').locator('td').nth(1)).toHaveText('— ℃')
  await input(p, '监控从机 ID').fill('1')

  // Address 200 does not exist on the virtual slave. The other values stay live.
  await button(p, '添加数据').click()
  await input(p, '名称').fill('越界')
  await input(p, '寄存器地址').fill('200')
  await input(p, '连续个数').fill('2')
  await button(p, '保存数据').click()
  await expect(p.locator('.watch-table tbody tr')).toHaveCount(5)
  await button(p, '编辑 计数').click()
  await input(p, '倍率').fill('0')
  await button(p, '保存数据').click()
  await expect(p.getByRole('dialog')).toContainText('非零')
  await input(p, '倍率').fill('0.1')
  await button(p, '保存数据').click()
  await button(p, '开始监控').click()
  await expect(row('越界 1')).toContainText('寄存器地址越界')
  await expect(row('温度').locator('td').nth(1)).toContainText('℃')
  await expect(row('温度').locator('.danger')).toHaveCount(0)
  await expect(legend).toContainText('计数')
  await button(p, '停止监控').click()

  const saving = p.waitForEvent('download')
  await button(p, '导出').click()
  const file = await (await saving).path()
  expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ app: 'WireApex', kind: 'monitor' })
  await button(p, '删除 温度').click()
  await p.reload()
  await button(p, 'Modbus RTU').click()
  await button(p, '数据监控').click()
  await expect(p.locator('.watch-table tbody tr')).toHaveCount(4)
  await expect(button(p, '开始监控')).toBeDisabled()
  await p.getByLabel('导入文件').setInputFiles(file)
  await expect(p.locator('.watch-table tbody tr')).toHaveCount(5)
  await p.getByLabel('导入文件').setInputFiles({
    name: 'x.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{}'),
  })
  await expect(p.getByRole('status')).toContainText('不是对应的')
  await expect(p.locator('.watch-table tbody tr')).toHaveCount(5)
})
