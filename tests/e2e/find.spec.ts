import type { Page } from '@playwright/test'
import { button, expect, expectArtwork, input, start, test } from './helpers'

const dialog = (p: Page) => p.getByRole('dialog', { name: '自动找端口' })

/** Three granted ports: one held by another program, one noisy without a device, one RS-485 bus
 * whose adapter echoes requests and whose station 3 answers only at 9600 8E1. */
async function fakePorts(p: Page, delay = 0) {
  await p.addInitScript((delay) => {
    const log: string[] = []
    Object.assign(window, { serialLog: log })
    const withCrc = (bytes: number[]) => {
      let crc = 0xffff
      for (const b of bytes) {
        crc ^= b
        for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1
      }
      return Uint8Array.from([...bytes, crc & 255, crc >>> 8])
    }
    const make = (
      name: string,
      usbProductId: number,
      reply?: (d: Uint8Array, line: string) => Uint8Array[],
    ) => {
      const port = Object.assign(new EventTarget(), {
        readable: null as ReadableStream<Uint8Array> | null,
        writable: null as WritableStream<Uint8Array> | null,
        getInfo: () => ({ usbVendorId: 0x1a86, usbProductId }),
        open: async (o: SerialOptions) => {
          if (!reply) throw new DOMException('Failed to open serial port.', 'NetworkError')
          const line = `${o.baudRate} ${o.dataBits}${o.parity![0]}${o.stopBits}`
          log.push(`${name} open ${line}`)
          let rx: ReadableStreamDefaultController<Uint8Array>
          port.readable = new ReadableStream({
            start(c) {
              rx = c
            },
          })
          port.writable = new WritableStream({
            write(d) {
              log.push(`${name} TX ${[...d].map((b) => b.toString(16).padStart(2, '0')).join(' ')}`)
              const { readable } = port
              const answer = () => {
                if (port.readable === readable) for (const r of reply(d, line)) rx.enqueue(r)
              }
              if (delay) setTimeout(answer, delay)
              else answer()
            },
          })
        },
        close: async () => {
          log.push(`${name} ${port.readable?.locked || port.writable?.locked ? 'locked' : 'close'}`)
          port.readable = port.writable = null
        },
      })
      return port
    }
    const ports = [
      make('busy', 1),
      make('noise', 2, () => [Uint8Array.of(3, 3, 2, 0, 9, 1, 1)]),
      make('bus', 3, (d, line) => {
        const echo = d.slice()
        if (line !== '9600 8e1' || d[0] !== 3) return [echo]
        return [echo, withCrc([3, 3, 2, 0, 42])]
      }),
    ]
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: Object.assign(new EventTarget(), {
        getPorts: async () => ports,
        requestPort: async () => {
          log.push('request')
          return ports[0]
        },
      }),
    })
  }, delay)
  return () => p.evaluate(() => (window as unknown as { serialLog: string[] }).serialLog)
}

test('finds the port, line setting and station, ignoring busy ports, echo and noise', async ({ page: p }) => {
  const log = await fakePorts(p)
  await start(p)
  await button(p, '串口').click()
  await expect(input(p, '串口设备')).toContainText('CH34x 1A86:0003')
  await button(p, '自动找端口').click()
  const d = dialog(p)
  await expect(d.getByRole('group', { name: '要找的串口' }).getByRole('button')).toHaveCount(3)
  await d.getByLabel('结束站号').fill('4')
  await d.getByLabel('等待 (ms)').fill('60')
  await button(p, '开始查找').click()

  // Nothing is opened or sent before the user has seen targets and frames.
  const ask = p.getByRole('dialog', { name: '自动找端口' }).filter({ hasText: '即将发送的报文' })
  await expect(ask).toContainText('CH34x 1A86:0003')
  await expect(ask).toContainText('03 03 00 00 00 01')
  expect(await log()).toEqual([])
  await button(p, '取消').click()
  await expect(button(p, '开始查找')).toBeEnabled()
  expect(await log()).toEqual([])

  await button(p, '开始查找').click()
  await button(p, '确认发送').click()
  await expectArtwork(p, 'scanning')
  await expect(d.locator('[data-outcome=done]')).toContainText('找到 1 个设备', { timeout: 20000 })
  await expect(d.locator('.detected')).toBeInViewport({ ratio: 1 })
  await expect(d.locator('.detected')).toContainText('站号 3')
  await expect(d.locator('.detected')).toContainText('CH34x 1A86:0003')
  await expect(d.locator('.detected')).toContainText('9600 · 8E1')
  await expect(d).toContainText('CH34x 1A86:0001：串口打不开')
  await expect(p.locator('.status')).toContainText('未连接')

  const found = await log()
  expect(found).not.toContain('noise locked')
  expect(found).not.toContain('bus locked')
  expect(found.filter((x) => x.startsWith('bus open'))).toEqual(['bus open 9600 8n1', 'bus open 9600 8e1'])
  expect(found.at(-1)).toBe('bus close')
  // Station 4 is still asked on the matching line. Only read requests are ever sent.
  expect(found.filter((x) => x.startsWith('bus TX 04'))).toHaveLength(2)
  for (const x of found.filter((x) => x.includes(' TX '))) expect(x).toMatch(/TX 0[1-4] 03 00 00 00 01 /)

  await button(p, '用它连接').click()
  await expect(p.locator('.status')).toContainText('串口 已连接')
  await expect(p.locator('.port-label')).toContainText('1A86:0003')
  await expect(input(p, '波特率')).toHaveValue('9600')
  await expect(p.locator('.param-link')).toContainText('8E1')
  expect((await log()).at(-1)).toBe('bus open 9600 8e1')
  expect(await log()).not.toContain('request')
  await button(p, 'Modbus RTU').click()
  await expect(input(p, '从机 ID')).toHaveValue('3')
})

test('stopping a search closes the port and keeps the page usable', async ({ page: p }) => {
  const log = await fakePorts(p)
  await start(p)
  await button(p, '串口').click()
  await button(p, '自动找端口').click()
  await dialog(p).getByLabel('结束站号').fill('247')
  await button(p, '开始查找').click()
  await button(p, '确认发送').click()
  await expect.poll(async () => (await log()).filter((x) => x.includes(' TX ')).length).toBeGreaterThan(2)
  await button(p, '停止').click()
  await expect(dialog(p).locator('[data-outcome=stopped]')).toBeVisible()
  const count = (await log()).length
  expect((await log()).at(-1)).toBe('noise close')
  await p.waitForTimeout(400)
  expect(await log()).toHaveLength(count)
  await p.keyboard.press('Escape')
  await input(p, '串口设备').selectOption({ label: 'CH34x 1A86:0003' })
  await button(p, '连接设备').click()
  await expect(p.locator('.status')).toContainText('串口 已连接')
})

test('Mock practice: search recovers the simulated rate', async ({ page: p }) => {
  await start(p)
  await input(p, '设备模式').selectOption('modbus')
  await button(p, '模拟设备参数').click()
  await input(p, '设备实际波特率').selectOption('19200')
  await button(p, '应用参数').click()
  await button(p, '自动找端口').click()
  await button(p, '开始查找').click()
  await expect(dialog(p).locator('[data-outcome=done]')).toContainText('找到 2 个设备', { timeout: 20000 })
  await expect(dialog(p).locator('.detected').first()).toContainText('19200 · 8N1')
  await button(p, '用它连接').last().click()
  await expect(p.locator('.status')).toContainText('Mock 已连接')
  await expect(input(p, '波特率')).toHaveValue('19200')
  await button(p, 'Modbus RTU').click()
  await expect(input(p, '从机 ID')).toHaveValue('7')
})

test('a device that answers after the waiting time is still found', async ({ page: p }) => {
  await fakePorts(p, 400)
  await start(p)
  await button(p, '串口').click()
  await button(p, '自动找端口').click()
  const d = dialog(p)
  await d.getByLabel('结束站号').fill('4')
  await d.getByLabel('等待 (ms)').fill('60')
  await button(p, '开始查找').click()
  await button(p, '确认发送').click()
  await expect(d.locator('[data-outcome=done]')).toContainText('找到 1 个设备', { timeout: 25000 })
  await expect(d.locator('.detected')).toContainText('站号 3')
  await expect(d.locator('.detected')).toContainText('9600 · 8E1')
  await expect(d.locator('.detected')).toContainText(/反应较慢，约 4\d\d ms/)
})

test('a very slow device is found by the slow search', async ({ page: p }) => {
  test.setTimeout(60000)
  await fakePorts(p, 1200)
  await start(p)
  await button(p, '串口').click()
  await button(p, '自动找端口').click()
  const d = dialog(p)
  for (const rate of ['19200', '38400', '115200']) await button(p, rate).click()
  await d.getByLabel('结束站号').fill('3')
  await d.getByLabel('等待 (ms)').fill('60')
  await button(p, '开始查找').click()
  await button(p, '确认发送').click()
  await expect(d.locator('[data-outcome=done]')).toContainText('找到 0 个设备', { timeout: 15000 })
  await button(p, '放慢再找一遍').click()
  await button(p, '确认发送').click()
  await expect(d.locator('[data-outcome=done]')).toContainText('找到 1 个设备', { timeout: 30000 })
  await expect(d.getByLabel('放慢查找，照顾反应慢的设备')).toBeChecked()
})
