import { WebSocketServer, type WebSocket } from 'ws'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import type { Page } from '@playwright/test'
import { button, expect, input, start, startTyping, test } from './helpers'

const screen = (p: Page) => p.locator('.xterm-rows')
async function shell(p: Page) {
  await start(p)
  await input(p, '设备模式').selectOption('shell')
  await button(p, '命令行').click()
  await expect(screen(p)).toContainText('mock-board')
}

/** One USB adapter that can be unplugged and that restarts a tiny board on RTS. */
async function fakeSerial(p: Page) {
  await p.addInitScript(() => {
    const log: string[] = []
    let plugged = true
    let known = true
    let rx: ReadableStreamDefaultController<Uint8Array> | undefined
    const serial = new EventTarget()
    const make = () => {
      const port = Object.assign(new EventTarget(), {
        readable: null as ReadableStream<Uint8Array> | null,
        writable: null as WritableStream<Uint8Array> | null,
        getInfo: () => ({ usbVendorId: 0x1a86, usbProductId: 0x7523 }),
        open: async (o: SerialOptions) => {
          log.push('open ' + o.baudRate)
          port.readable = new ReadableStream({ start: (c) => void (rx = c) })
          port.writable = new WritableStream({
            write: (d) => {
              const text = new TextDecoder().decode(d)
              log.push('TX ' + JSON.stringify(text))
              rx!.enqueue(new TextEncoder().encode(text))
            },
          })
        },
        setSignals: async (s: SerialOutputSignals) => {
          log.push(`DTR ${Number(s.dataTerminalReady)} RTS ${Number(s.requestToSend)}`)
        },
        close: async () => {
          log.push('close')
          port.readable = port.writable = null
        },
      })
      return port
    }
    let port = make()
    Object.assign(window, {
      serialLog: log,
      receive: (text: string) => rx!.enqueue(new TextEncoder().encode(text)),
      unplug: () => {
        plugged = false
        port.dispatchEvent(new Event('disconnect'))
        serial.dispatchEvent(new Event('disconnect'))
      },
      plug: (forgotten?: string) => {
        plugged = true
        known = !forgotten
        port = make()
        serial.dispatchEvent(new Event('connect'))
      },
    })
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: Object.assign(serial, {
        getPorts: async () => (plugged && known ? [port] : []),
        requestPort: async () => {
          known = true
          return port
        },
      }),
    })
  })
  const call = (name: string, arg?: string) =>
    p.evaluate(([n, a]) => (window as unknown as Record<string, (a?: string) => void>)[n!](a), [name, arg])
  const log = () => p.evaluate(() => (window as unknown as { serialLog: string[] }).serialLog)
  return { call, log }
}

test('command line: colours, Tab, arrows, Ctrl+C, special keys and quiet records', async ({ page: p }) => {
  await shell(p)
  await p.locator('.xterm').click()
  await p.keyboard.type('help')
  await expect(screen(p)).not.toContainText('# help')
  await startTyping(p)
  await p.keyboard.type('ec')
  await p.keyboard.press('Tab')
  await p.keyboard.type('hllo')
  for (let i = 0; i < 3; i++) await p.keyboard.press('ArrowLeft')
  await p.keyboard.type('e')
  await p.keyboard.press('Enter')
  await expect(screen(p)).toContainText('# echo hello')
  await button(p, '上').click()
  await expect(screen(p).locator('> div', { hasText: '# echo hello' })).toHaveCount(2)
  await button(p, 'Ctrl+C').click()
  await p.keyboard.type('top\r')
  await expect(screen(p)).toContainText('按 Ctrl+C 停止')
  await p.keyboard.press('Control+c')
  await expect(screen(p)).toContainText('^C')
  await p.keyboard.type('log\r')
  await expect(screen(p)).toContainText('sensor: timeout')
  // Other work cannot use the bus until the input stops.
  await button(p, 'Modbus RTU').click()
  await expect(p.locator('.stop-all')).toHaveText('停止命令行输入')
  await button(p, '通信终端').click()
  await button(p, '记录').click()
  await expect(p.locator('.log-row .tx')).toHaveCount(0)
  await expect(p.locator('.log-view')).toContainText('echo hello')
  const error = p.locator('.log-row', { hasText: 'sensor: timeout' }).locator('.log-data > span').first()
  await expect(error).toHaveCSS('color', 'rgb(178, 63, 64)')
  await expect(button(p, '发送')).toBeEnabled()
  await button(p, '命令行').click()
  await expect(button(p, '开始输入')).toBeEnabled()
})

test('GBK on screen and in records, search, filter and filtered export', async ({ page: p }) => {
  await shell(p)
  await startTyping(p)
  await p.keyboard.type('gbk\rlog\r')
  await expect(screen(p)).toContainText('retry 1')
  await expect(screen(p)).not.toContainText('这一行是')
  await button(p, 'GBK').click()
  await expect(screen(p)).toContainText('这一行是 GBK 编码')
  await button(p, '记录').click()
  await expect(p.locator('.log-view')).toContainText('这一行是 GBK 编码')
  await button(p, 'UTF-8').click()
  await expect(p.locator('.log-view')).not.toContainText('这一行是')
  await button(p, 'GBK').click()
  await input(p, '发送内容').fill('温度')
  await button(p, '发送').click()
  await button(p, 'HEX').click()
  await expect(p.locator('.log-row:has(.tx)')).toContainText('CE C2 B6 C8 0D 0A')
  await button(p, 'UTF-8').click()
  await p.locator('.log-view').focus()
  await p.keyboard.press('Control+f')
  await input(p, '搜索记录').fill('SENSOR')
  await expect(p.locator('.search-count')).toHaveText('2 条')
  await expect(p.locator('.log-row')).toHaveCount(2)
  await expect(p.locator('.hit').first()).toHaveText('sensor')
  const download = p.waitForEvent('download')
  await button(p, '导出终端记录').click()
  const stream = await (await download).createReadStream()
  let text = ''
  for await (const part of stream) text += part
  expect(text.trim().split('\r\n')).toHaveLength(2)
  await p.getByLabel('只显示结果').uncheck()
  expect(await p.locator('.log-row').count()).toBeGreaterThan(2)
  await button(p, '上一条结果').click()
  await expect(p.locator('.log-row.current')).toContainText('timeout')
  await button(p, '上一条结果').click()
  await expect(p.locator('.log-row.current')).toContainText('retry 1')
  await p.reload()
  await expect(button(p, 'UTF-8')).toHaveAttribute('aria-pressed', 'true')
})

test('recording starts only on request, survives clearing and ends on stop', async ({ page: p }) => {
  await p.addInitScript(() => {
    const files: Record<string, string> = {}
    Object.assign(window, { files })
    const dir = {
      name: 'uart-logs',
      getFileHandle: async (name: string) => ({
        createWritable: async () => {
          let added = ''
          return {
            seek: async () => {},
            write: async (blob: Blob) => void (added += await blob.text()),
            close: async () => void (files[name] = (files[name] ?? '') + added),
          }
        },
      }),
    }
    Object.assign(window, { showDirectoryPicker: async () => dir })
  })
  const files = () => p.evaluate(() => (window as unknown as { files: Record<string, string> }).files)
  await start(p)
  expect(await files()).toEqual({})
  await button(p, '持续存文件').click()
  await button(p, '选择文件夹并开始').click()
  await expect(p.locator('.record-status')).toContainText('正在存到「uart-logs」')
  await button(p, '清屏').click()
  await input(p, '发送内容').fill('AT+VER?')
  await button(p, '发送').click()
  await expect(p.locator('.log-view')).toContainText('Mock 1.0')
  await button(p, '清屏').click()
  await button(p, '断开连接').click()
  await button(p, '连接设备').click()
  await expect(p.locator('.log-row.mark')).toContainText('已连接')
  // The first sample may arrive before the note about the connection.
  await expect(p.locator('.log-row').nth(3)).toBeVisible()
  await button(p, '停止存文件').click()
  await expect(p.locator('.record-status')).toHaveCount(0)
  await expect.poll(async () => Object.values(await files()).join('')).toContain('停止记录')
  const saved = await files()
  expect(Object.keys(saved)).toHaveLength(1)
  const [text] = Object.values(saved)
  expect(text).toMatch(/TX  AT\+VER\?[^]*RX  WireApex Mock 1\.0[^]*--  已断开[^]*--  已连接[^]*RX  CH1/)
})

test('WebSocket comes back by itself, repeated sending does not', async ({ page: p }) => {
  let server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo
  const peers: WebSocket[] = []
  const seen: string[] = []
  const listen = () =>
    server.on('connection', (socket) => {
      peers.push(socket)
      socket.send('hello')
      socket.on('message', (m) => seen.push(m.toString()))
    })
  listen()
  try {
    await start(p)
    await button(p, 'WebSocket').click()
    await input(p, 'WebSocket 地址').fill(`ws://127.0.0.1:${port}/`)
    await button(p, '连接设备').click()
    await expect(p.locator('.log-view')).toContainText('hello')
    await input(p, '发送内容').fill('ping')
    await input(p, '循环发送').check()
    await input(p, '循环间隔').fill('50')
    await button(p, '循环发送').click()
    await expect.poll(() => seen.length).toBeGreaterThan(2)
    for (const socket of peers) socket.terminate()
    await new Promise((done) => server.close(done))
    await expect(p.locator('.status')).toContainText('等待重连')
    await expect(p.locator('.log-view')).toContainText('连接断开，等待重连')
    server = new WebSocketServer({ port, host: '127.0.0.1' })
    listen()
    seen.length = 0
    await expect(p.locator('.status')).toContainText('已连接', { timeout: 12000 })
    await expect(p.locator('.log-view')).toContainText('已重新连接')
    // Records from before the loss are still there.
    await expect(p.locator('.log-view')).toContainText('ping')
    await expect(button(p, '循环发送')).toBeEnabled()
    await p.waitForTimeout(400)
    expect(seen).toEqual([])
    for (const socket of peers) socket.terminate()
    await expect(p.locator('.status')).toContainText('等待重连')
    await button(p, '停止重连').click()
    await expect(p.locator('.status')).toContainText('未连接')
    const { length } = peers
    await p.waitForTimeout(2500)
    expect(peers).toHaveLength(length)
  } finally {
    for (const socket of peers) socket.terminate()
    server.close()
  }
})

test('a rate that the Mac driver cannot set on a CH340 gets a hint with rates that work', async ({
  page: p,
}) => {
  await p.addInitScript(() => void Object.defineProperty(navigator, 'platform', { value: 'MacIntel' }))
  await fakeSerial(p)
  await start(p)
  const hint = p.getByText(/设不准/)
  await input(p, '波特率').selectOption('921600')
  await expect(button(p, '串口')).toBeVisible()
  await expect(hint).toHaveCount(0)
  await button(p, '串口').click()
  await input(p, '波特率').selectOption('921600')
  await expect(hint).toHaveText(/设不准 921600，实际约 857143.*都改成 460800 或 1000000/)
  for (const rate of ['460800', '1500000', '115200']) {
    await input(p, '波特率').selectOption(rate)
    await expect(hint).toHaveCount(0)
  }
})

test('serial: confirmed typing and pasting, reset pulse, replug without sending', async ({ page: p }) => {
  const { call, log } = await fakeSerial(p)
  await start(p)
  await button(p, '串口').click()
  await button(p, '连接设备').click()
  await expect(p.locator('.status')).toContainText('串口 已连接')
  await button(p, '命令行').click()
  // A question to the terminal must not be answered while the input is off.
  await call('receive', '\x1b[6nready# ')
  await expect(screen(p)).toContainText('ready#')
  await button(p, '开始输入').click()
  const dialog = p.getByRole('dialog')
  await expect(dialog).toContainText('按下的每个键都会立即发给设备')
  await button(p, '取消').click()
  await p.locator('.xterm').click()
  await p.keyboard.type('x')
  expect(await log()).toEqual(['open 115200'])
  await button(p, '开始输入').click()
  await dialog.getByRole('button', { name: '开始输入' }).click()
  await expect(p.locator('.xterm-helper-textarea')).toBeFocused()
  await p.keyboard.type('a\r')
  await expect.poll(async () => (await log()).slice(1)).toEqual(['TX "a"', 'TX "\\r"'])
  const paste = (text: string) =>
    p.locator('.xterm-helper-textarea').evaluate((node, value) => {
      const clipboardData = new DataTransfer()
      clipboardData.setData('text/plain', value)
      node.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
    }, text)
  await paste('one\ntwo')
  await expect(dialog).toContainText('2 行')
  await button(p, '取消').click()
  expect(await log()).toHaveLength(3)
  await paste('one\ntwo')
  await button(p, '确认发送').click()
  await expect.poll(async () => (await log()).at(-1)).toBe('TX "one\\rtwo"')
  await button(p, '复位 ESP').click()
  await expect
    .poll(async () => (await log()).slice(-3))
    .toEqual(['DTR 0 RTS 0', 'DTR 0 RTS 1', 'DTR 1 RTS 1'])
  await p.getByRole('switch', { name: 'DTR' }).click()
  await expect.poll(async () => (await log()).at(-1)).toBe('DTR 0 RTS 1')
  await button(p, '复位 ESP').click()
  await expect
    .poll(async () => (await log()).slice(-3))
    .toEqual(['DTR 0 RTS 0', 'DTR 0 RTS 1', 'DTR 0 RTS 0'])
  await expect(p.getByRole('switch', { name: 'DTR' })).toHaveAttribute('aria-checked', 'false')
  await expect(button(p, '停止输入')).toBeVisible()
  const { length } = await log()
  await call('unplug')
  await expect(p.locator('.status')).toContainText('等待重连')
  await p.waitForTimeout(1500)
  expect((await log()).slice(length)).toEqual(['close'])
  await call('plug')
  await expect(p.locator('.status')).toContainText('串口 已连接')
  // The chosen line levels come back, the typing does not.
  expect((await log()).slice(length)).toEqual(['close', 'open 115200', 'DTR 0 RTS 0'])
  await expect(button(p, '开始输入')).toBeEnabled()
  await p.locator('.xterm').click()
  await p.keyboard.type('b')
  await p.waitForTimeout(200)
  expect((await log()).at(-1)).toBe('DTR 0 RTS 0')
  // An adapter without a serial number has to be chosen again. The records stay.
  await call('unplug')
  await expect(p.locator('.status')).toContainText('等待重连')
  await call('plug', 'forgotten')
  await p.waitForTimeout(1500)
  await expect(p.locator('.status')).toContainText('等待重连')
  await button(p, '重新选择串口').click()
  await expect(p.locator('.status')).toContainText('串口 已连接')
  await button(p, '记录').click()
  await expect(p.locator('.log-row.mark', { hasText: '已重新连接' })).toHaveCount(2)
})

for (const width of [320, 390])
  test(`terminal tools fit a ${width} px phone`, async ({ page: p }) => {
    await p.setViewportSize({ width, height: 740 })
    await start(p)
    const fits = () => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)
    await button(p, '搜索和筛选').click()
    expect(await fits()).toBe(true)
    for (const name of ['清屏', '持续存文件', '关闭搜索']) {
      const box = (await button(p, name).boundingBox())!
      expect(box.x + box.width).toBeLessThanOrEqual(width)
    }
    await button(p, '命令行').click()
    await expect(p.locator('.xterm')).toBeVisible()
    expect(await fits()).toBe(true)
    const box = (await button(p, '同步窗口大小').boundingBox())!
    expect(box.x + box.width).toBeLessThanOrEqual(width)
  })
