import type { AddressInfo } from 'node:net'
import { readFile } from 'node:fs/promises'
import { WebSocketServer, type WebSocket } from 'ws'
import type { Page } from '@playwright/test'
import { button, connectTo, expect, input, modbus, practice, start, test } from './helpers'

/** Answers like an ESP module with AT commands: it repeats each command first and is busy until its
 * answer is out. `log` holds what it received and what it finished, in order. */
function module() {
  const log: string[] = []
  const answers: Record<string, string[]> = {
    AT: ['OK'],
    'AT+CWMODE=1': ['OK'],
    'AT+CWJAP="BOOKS","12345678"': ['WIFI CONNECTED', 'WIFI GOT IP', '', 'OK'],
    'AT+CIPSEND=5': ['OK', '>'],
    hello: ['Recv 5 bytes', '', 'SEND OK'],
    'AT+NOPE': ['ERROR'],
  }
  let peer: WebSocket | undefined
  let busy = false
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  server.on('connection', (socket) => {
    peer = socket
    socket.on('message', (m, binary) => {
      if (binary) return void log.push((m as Buffer).toString('hex'))
      const command = m.toString()
      const name = command.trimEnd()
      log.push(busy ? `busy: ${name}` : JSON.stringify(command))
      const answer = answers[name]
      if (!answer || busy) return
      busy = true
      socket.send(name + '\r\r\n')
      answer.forEach((line, i) =>
        setTimeout(
          () => {
            const last = i === answer.length - 1
            if (last) busy = false
            socket.send(line === '>' ? line : line + '\r\n')
            if (last) log.push(line)
          },
          30 * (i + 1),
        ),
      )
    })
  })
  return {
    log,
    port: () => (server.address() as AddressInfo).port,
    drop: () => peer?.terminate(),
    close: () => {
      peer?.terminate()
      server.close()
    },
  }
}
async function add(p: Page, commands: string, match: string, wait = 2000, eol = 'crlf') {
  await button(p, '添加指令').click()
  await input(p, '指令内容').fill(commands)
  await input(p, '指令行尾').selectOption(eol)
  await input(p, '匹配内容').fill(match)
  await input(p, '等待时间').fill(String(wait))
  await button(p, '保存指令').click()
}
const rows = (p: Page) => p.locator('.rule-list li')
const JOIN = 'AT+CWJAP="BOOKS","12345678"'

test('an AT module gets each command after its answer, and nothing more once an answer stays away', async ({
  page: p,
}) => {
  const { log, port, close } = module()
  try {
    await start(p)
    await connectTo(p, port())
    await button(p, '顺序发送').click()
    await expect(button(p, '开始发送')).toBeDisabled()
    // Several lines at once.
    await add(p, `AT\n\nAT+CWMODE=1\n${JOIN}\nAT+CIPSEND=5`, 'OK')
    await expect(rows(p)).toHaveCount(4)
    await button(p, '编辑 AT+CIPSEND=5').click()
    await input(p, '匹配内容').fill('>')
    await button(p, '保存指令').click()
    await add(p, 'hello', 'Recv 5 bytes', 2000, 'none')
    await add(p, 'AT+CWMODE=1', 'OK')
    await button(p, '开始发送').click()
    await expect(p.getByRole('status')).toContainText('已按顺序发完 6 条指令')
    // The network name contains OK, so the repeated command must not count as the answer. The last
    // command waits for the whole answer, not only for the line that was asked for.
    expect(log).toEqual([
      '"AT\\r\\n"',
      'OK',
      '"AT+CWMODE=1\\r\\n"',
      'OK',
      JSON.stringify(JOIN + '\r\n'),
      'OK',
      '"AT+CIPSEND=5\\r\\n"',
      '>',
      '"hello"',
      'SEND OK',
      '"AT+CWMODE=1\\r\\n"',
      'OK',
    ])
    await button(p, '顺序发送').click()
    await expect(rows(p).locator('.reply-ok')).toHaveCount(6)
    await expect(rows(p).nth(2)).toContainText(/1[1-9]\d ms 收到|2\d\d ms 收到/)

    log.length = 0
    await add(p, 'AT+NOPE', 'OK', 300)
    const wrong = rows(p).filter({ hasText: 'AT+NOPE' })
    for (let i = 0; i < 4; i++) await wrong.getByRole('button', { name: '上移' }).click()
    await rows(p).first().getByRole('checkbox').uncheck()
    await expect(rows(p).locator('.reply-ok')).toHaveCount(0)
    await button(p, '开始发送').click()
    const failure = '第 3 条「AT+NOPE」等了 300 ms，没有收到「OK」，已停止'
    await expect(p.getByRole('status')).toContainText(failure)
    await expect(p.locator('.log-row.mark')).toContainText(failure)
    await p.waitForTimeout(300)
    expect(log).toEqual(['"AT+CWMODE=1\\r\\n"', 'OK', '"AT+NOPE\\r\\n"', 'ERROR'])
    await button(p, '顺序发送').click()
    await expect(rows(p).nth(1)).toContainText('ms 收到')
    await expect(rows(p).nth(2)).toContainText('没等到')
    await expect(button(p, '开始发送')).toBeEnabled()
  } finally {
    close()
  }
})

test('pauses, stopping, a lost connection, and a write that is confirmed first', async ({ page: p }) => {
  const { log, port, drop, close } = module()
  // The usual intervals grow so long that they can miss a command.
  const received = (count: number) => expect.poll(() => log.length, { intervals: [30] }).toBe(count)
  try {
    await start(p)
    await connectTo(p, port())
    await button(p, '顺序发送').click()
    await add(p, 'one\ntwo\nthree', '', 900)
    await expect(rows(p).first()).toContainText('不等回复，停 900 ms')
    await button(p, '开始发送').click()
    await expect(button(p, '顺序发送中 · 1/3')).toBeVisible()
    await expect(button(p, '发送')).toHaveCount(0)
    await button(p, 'Modbus RTU').click()
    await expect(p.locator('.stop-all')).toContainText('停止顺序发送')
    await received(2)
    await p.locator('.stop-all').click()
    await button(p, '通信终端').click()
    await expect(button(p, '发送')).toBeEnabled()
    await p.waitForTimeout(1000)
    expect(log).toEqual(['"one\\r\\n"', '"two\\r\\n"'])

    // Neither a new connection nor a reload goes on by itself.
    await button(p, '顺序发送').click()
    await button(p, '开始发送').click()
    await received(3)
    drop()
    await expect(p.locator('.status')).toContainText('等待重连')
    await expect(p.locator('.status')).toContainText('已连接', { timeout: 9000 })
    await p.waitForTimeout(1000)
    expect(log).toHaveLength(3)
    await expect(button(p, '顺序发送')).toBeVisible()

    await button(p, '顺序发送').click()
    await button(p, '添加指令').click()
    await input(p, '指令的格式').selectOption('hex')
    await input(p, '指令校验').selectOption('crc16')
    await input(p, '指令内容').fill('01 06 00 05 00 07')
    await button(p, '保存指令').click()
    await button(p, '开始发送').click()
    const ask = p.getByRole('dialog', { name: '按顺序发送' })
    await expect(ask).toContainText('共 4 条，依次发送。「01 06 00 05 00 07」可能是 Modbus 写寄存器报文')
    await expect(ask.locator('.raw')).toContainText('01 06 00 05 00 07 D8 09')
    await button(p, '取消').click()
    await p.waitForTimeout(150)
    expect(log).toHaveLength(3)
    await p.reload()
    await practice(p)
    await button(p, '顺序发送').click()
    await expect(rows(p)).toHaveCount(4)
    expect(log).toHaveLength(3)
  } finally {
    close()
  }
})

test('practice with the simulated device, binary answers and a settings file', async ({ page: p }) => {
  await start(p)
  await button(p, '顺序发送').click()
  await button(p, '填入模拟设备示例').click()
  await button(p, '开始发送').click()
  await expect(p.getByRole('status')).toContainText('已按顺序发完 2 条指令')
  await button(p, '顺序发送').click()
  const saving = p.waitForEvent('download')
  await button(p, '导出').click()
  const file = await (await saving).path()
  expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ app: 'WireApex', kind: 'sequence' })
  for (const name of ['AT', 'AT+VER?']) await button(p, `删除 ${name}`).click()
  await expect(rows(p)).toHaveCount(0)
  await button(p, '添加指令').click()
  await input(p, '指令的格式').selectOption('hex')
  await input(p, '指令校验').selectOption('crc16')
  await input(p, '指令内容').fill('01 03 00 00 00 01\n01 04 00 00 00 01')
  await input(p, '等到的格式').selectOption('hex')
  await input(p, '匹配内容').fill('OK')
  await button(p, '保存指令').click()
  await expect(p.getByRole('dialog', { name: '添加指令' })).toContainText('HEX 需要完整字节')
  await input(p, '匹配内容').fill('01 ?? 02')
  await button(p, '保存指令').click()
  await p.keyboard.press('Escape')
  await modbus(p)
  await button(p, '通信终端').click()
  await button(p, '顺序发送').click()
  await button(p, '开始发送').click()
  await expect(p.getByRole('status')).toContainText('已按顺序发完 2 条指令')

  await button(p, '顺序发送').click()
  await p.getByRole('dialog').getByLabel('导入文件').setInputFiles(file)
  await expect(rows(p)).toHaveCount(2)
  await expect(rows(p).last()).toContainText('AT+VER?')
  await expect(p.getByRole('dialog')).toHaveCount(1)
})
