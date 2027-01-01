import { chromium } from '@playwright/test'
import { WebSocketServer, type WebSocket } from 'ws'
import type { AddressInfo } from 'node:net'
import { VirtualBus } from '../../src/protocols/virtualSlave'
import { hex } from '../../src/protocols/raw'
import { button, expect, expectArtwork, input, practice, start, test } from './helpers'

test('loopback WebSocket: UTF-8, binary, cancel, guarded writes, guarded range scan and disconnect', async ({
  page: p,
}) => {
  const bus = new VirtualBus()
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  const peers: WebSocket[] = []
  const frames: { binary: boolean; value: string }[] = []
  server.on('connection', (socket) => {
    peers.push(socket)
    socket.on('message', (message, binary) => {
      const bytes = new Uint8Array(message as Buffer)
      frames.push({ binary, value: binary ? hex(bytes) : message.toString() })
      if (binary) {
        const reply = bus.respond(bytes, 0)
        if (reply) {
          socket.send(reply.subarray(0, 2))
          socket.send(reply.subarray(2))
        }
      } else socket.send('温度:25.4,pwm:1200')
    })
  })
  try {
    await start(p)
    await button(p, 'WebSocket').click()
    const endpoint = 'ws://127.0.0.1:' + (server.address() as AddressInfo).port + '/uart'
    await input(p, 'WebSocket 地址').fill(endpoint)
    await button(p, '连接设备').click()
    await expect(p.locator('.status')).toContainText('WebSocket 已连接')
    await input(p, '发送内容').fill('你好')
    await button(p, '发送').click()
    await expect(p.locator('.log-view')).toContainText('温度:25.4')
    expect(frames[0]).toEqual({ binary: false, value: '你好\r\n' })
    await expect(button(p, '温度')).toBeVisible()
    await input(p, '发送格式').selectOption('hex')
    await input(p, '发送内容').fill('01 03 00 00 00 02')
    await input(p, '发送校验').selectOption('crc16')
    await button(p, '发送').click()
    await expect.poll(() => frames[1]).toEqual({ binary: true, value: '01 03 00 00 00 02 C4 0B' })
    await input(p, '发送内容').fill('01 06 00 00 00 64')
    await button(p, '发送').click()
    await expect(p.getByRole('dialog')).toContainText('01 06 00 00 00 64')
    await button(p, '取消').click()
    expect(frames.length).toBe(2)
    await button(p, '波特率侦探').click()
    await expect(p.locator('.unsupported')).toContainText('WebSocket')
    await expect(button(p, '开始扫描')).toHaveCount(0)
    await button(p, 'Modbus RTU').click()
    await input(p, '功能码').selectOption('6')
    await input(p, '写入值').fill('100')
    await button(p, '写入寄存器').click()
    await expect(p.getByRole('dialog')).toContainText(endpoint)
    await expect(p.getByRole('dialog')).toContainText('01 06 00 00 00 64')
    expect(frames.length).toBe(2)
    await button(p, '取消').click()
    await button(p, '写入寄存器').click()
    await button(p, '确认发送').click()
    await expect(p.locator('.receipt')).toContainText('写入已核对')
    expect(frames.length).toBe(4)
    expect(frames[2].binary).toBe(true)
    await input(p, '功能码').selectOption('3')
    await button(p, '读取寄存器').click()
    await expect(p.locator('.receipt')).toContainText('正常响应')
    await expect(p.locator('.reg-wrap tbody tr').first()).toContainText('100')
    await button(p, '从机扫描').click()
    await input(p, '结束 ID').fill('3')
    await input(p, '等待 (ms)').fill('130')
    await button(p, '开始扫描').click()
    await expect(p.getByRole('dialog')).toContainText('01 03 00 00 00 01 84 0A')
    await expect(p.getByRole('dialog')).toContainText('03 03 00 00 00 01')
    expect(frames.length).toBe(5)
    await button(p, '确认发送').click()
    await expect(p.locator('.station')).toHaveCount(3)
    expect(frames.length).toBe(8)
    await expect(p.locator('.station.reply-ok')).toHaveText('1')
    await input(p, '断线自动重连').click()
    peers[0].close()
    await expect(p.locator('.status')).toContainText('未连接')
  } finally {
    for (const socket of peers) socket.terminate()
    server.close()
  }
})

test('simulated Web Serial: request once, cancel before release, passive silence and proactive confirmation', async ({
  page: p,
}) => {
  await p.addInitScript(() => {
    const events: string[] = []
    Object.assign(window, { events })
    let stream: ReadableStreamDefaultController<Uint8Array>
    let baud: number
    let spoiled = false
    const port = Object.assign(new EventTarget(), {
      readable: null as ReadableStream<Uint8Array> | null,
      writable: null as WritableStream<Uint8Array> | null,
      open: async (opts: SerialOptions) => {
        events.push('open ' + opts.baudRate)
        baud = opts.baudRate
        const src = new ReadableStream<Uint8Array>({
          start(ctrl) {
            stream = ctrl
          },
          cancel() {
            events.push('cancel')
          },
        })
        const dest = new WritableStream<Uint8Array>({
          write(data) {
            events.push('TX ' + new TextDecoder().decode(data).trim())
            // Like a real module: what came in at a wrong rate spoils the next command.
            if (baud === 9600) stream.enqueue(new TextEncoder().encode(spoiled ? '\r\nERROR\r\n' : 'OK\r\n'))
            spoiled = baud !== 9600
          },
        })
        const getReader = src.getReader.bind(src)
        Object.defineProperty(src, 'getReader', {
          value: () => {
            const reader = getReader()
            const release = reader.releaseLock.bind(reader)
            reader.releaseLock = () => {
              events.push('release reader')
              release()
            }
            return reader
          },
        })
        const getWriter = dest.getWriter.bind(dest)
        dest.getWriter = () => {
          const writer = getWriter()
          const release = writer.releaseLock.bind(writer)
          writer.releaseLock = () => {
            events.push('release writer')
            release()
          }
          return writer
        }
        port.readable = src
        port.writable = dest
      },
      close: async () => {
        events.push(port.readable?.locked || port.writable?.locked ? 'locked' : 'close')
        port.readable = port.writable = null
      },
      getInfo: () => ({ usbVendorId: 0x1234, usbProductId: 0xabcd }),
    })
    Object.defineProperty(navigator, 'serial', {
      value: {
        requestPort: async () => {
          events.push('request')
          return port
        },
      },
      configurable: true,
    })
  })
  const events = () => p.evaluate(() => (window as unknown as { events: string[] }).events)
  await start(p)
  await button(p, '串口').click()
  await button(p, '连接设备').click()
  await expect(p.locator('.port-label')).toContainText('1234:ABCD')
  await input(p, '波特率').selectOption('9600')
  await expect
    .poll(events)
    .toEqual(['request', 'open 115200', 'cancel', 'release reader', 'release writer', 'close', 'open 9600'])
  await button(p, '波特率侦探').click()
  await input(p, '采样时长').fill('140')
  for (const rate of [460800, 921600, 57600, 38400, 19200]) await button(p, String(rate)).click()
  await button(p, '开始扫描').click()
  await expect(p.locator('.detected')).toContainText('设备没有主动发数据')
  // The offered button only switches over. Sending still takes the start button and a confirmation.
  await button(p, '改用主动探测').click()
  await expect(button(p, '主动探测')).toHaveAttribute('aria-pressed', 'true')
  await expect(p.locator('.detected')).toContainText('再点「开始扫描」')
  await expect(input(p, '探测报文')).toBeInViewport()
  expect((await events()).filter((x) => x.startsWith('TX'))).toEqual([])
  await button(p, '开始扫描').click()
  await expect(p.getByRole('dialog')).toContainText('41 54 0D 0A')
  await expect(p.getByRole('dialog')).toContainText('1234:ABCD')
  await p.keyboard.press('Escape')
  expect((await events()).filter((x) => x.startsWith('TX'))).toEqual([])
  await button(p, '开始扫描').click()
  await button(p, '确认发送').click()
  await expect(p.locator('.detected')).toContainText('匹配 9600')
  await button(p, '断开连接').click()
  await expect(p.locator('.status')).toContainText('未连接')
  const log = await events()
  expect(log.filter((x) => x.startsWith('TX'))).toEqual(['TX AT', 'TX AT', 'TX AT'])
  expect(log.filter((x) => x === 'request')).toHaveLength(1)
  expect(log).not.toContain('locked')
  for (const [i, action] of log.entries())
    if (action === 'close')
      expect(log.slice(i - 3, i)).toEqual(['cancel', 'release reader', 'release writer'])
})

test('production manifest, icons, installed service worker and offline mock restart', async ({
  page: p,
  context,
  browserName,
}) => {
  await start(p)
  const info = await p.evaluate(async () => {
    const manifest = await (await fetch('/manifest.webmanifest')).json()
    const icons = await Promise.all(
      manifest.icons.map(async (icon: { src: string }) => {
        const img = new Image()
        img.src = icon.src
        await img.decode()
        return [img.naturalWidth, img.naturalHeight]
      }),
    )
    await navigator.serviceWorker.ready
    return {
      icons,
      display: manifest.display,
      names: [manifest.name, manifest.short_name, document.title],
      // Installed apps and stored settings belong to this id, whatever the app is called.
      id: manifest.id,
      theme: manifest.theme_color,
      backdrop: manifest.background_color,
      browserTheme: document.querySelector('meta[name="theme-color"]')?.getAttribute('content'),
    }
  })
  expect(info).toEqual({
    icons: [
      [192, 192],
      [512, 512],
      [512, 512],
    ],
    display: 'standalone',
    names: ['WireApex · 极讯', 'WireApex', 'WireApex · 极讯 - 通信调试工具'],
    id: '/',
    theme: '#fffdfa',
    backdrop: '#f6f3ee',
    browserTheme: '#fffdfa',
  })
  await p.reload()
  await expect.poll(() => p.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
  if (browserName === 'chromium') {
    // Edge disallows installing in private browsing. Use a temporary, isolated
    // non-private profile for this check and keep the user's own profile untouched.
    const profile = await chromium.launchPersistentContext('', {
      channel: process.env.BWL_CHANNEL || undefined,
    })
    try {
      const page = await profile.newPage()
      await page.goto(p.url())
      await page.evaluate(async () => {
        await navigator.serviceWorker.ready
      })
      const client = await profile.newCDPSession(page)
      const res = await client.send('Page.getInstallabilityErrors')
      expect(res.installabilityErrors).toEqual([])
      await client.detach()
    } finally {
      await profile.close()
    }
  }
  await context.setOffline(true)
  await p.reload()
  await practice(p)
  await expect(p.locator('.channel')).toHaveCount(3)
  await expect(p.locator('.log-view')).toContainText('CH1:')
  await expectArtwork(p, 'connected')
  await button(p, '暂停').click()
  await expectArtwork(p, 'wavePause')
  await button(p, '断开连接').click()
  await expectArtwork(p, 'idle')
  await context.setOffline(false)
})
