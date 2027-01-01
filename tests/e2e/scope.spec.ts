import type { AddressInfo } from 'node:net'
import type { Page } from '@playwright/test'
import { WebSocketServer } from 'ws'
import { button, expect, input, practice, start, test } from './helpers'

const cells = (p: Page, channel: string) =>
  p
    .locator('.legend tbody tr')
    .filter({ has: button(p, channel) })
    .locator('td')
const reading = async (p: Page, channel: string, column: number) =>
  (await cells(p, channel).nth(column).textContent())!
const canvas = (p: Page) => p.locator('canvas').evaluate((el: HTMLCanvasElement) => el.toDataURL())

/** Sends one text message per interval. The callback gets the elapsed time in milliseconds. */
async function connect(p: Page, every: number, message: (t: number, n: number) => string) {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  server.on('connection', (socket) => {
    const begin = Date.now()
    let n = 0
    const send = () => socket.send(message(Date.now() - begin, n++))
    send()
    const timer = setInterval(send, every)
    socket.on('close', () => clearInterval(timer))
  })
  await start(p)
  await button(p, 'WebSocket').click()
  await input(p, 'WebSocket 地址').fill(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/scope`)
  await button(p, '连接设备').click()
  await expect(p.locator('.status')).toContainText('WebSocket 已连接')
  return () => {
    for (const socket of server.clients) socket.terminate()
    server.close()
  }
}

test('batched FireWater lines give value, range and period, and stay readable after the end', async ({
  page: p,
}) => {
  const wave = (t: number) => (50 + 20 * Math.sin((2 * Math.PI * t) / 800)).toFixed(3)
  const stop = await connect(p, 100, (t) =>
    [80, 60, 40, 20, 0].map((ago) => `samples:${wave(t - ago)},7`).join('\n'),
  )
  try {
    await expect(p.locator('.channel')).toHaveCount(2)
    await expect.poll(() => reading(p, 'CH1', 4), { timeout: 12000 }).toMatch(/^(7[6-9]|8[0-4])\d ms$/)
    expect(Number(await reading(p, 'CH1', 2))).toBeCloseTo(30, 0)
    expect(Number(await reading(p, 'CH1', 3))).toBeCloseTo(70, 0)
    expect(await cells(p, 'CH2').allTextContents()).toEqual(['CH2', '7.00', '7.00', '7.00', '—', ''])

    await button(p, '暂停').click()
    // The table follows the last drawn frame in a render of its own, a few milliseconds after the click.
    await p.waitForTimeout(100)
    const frozen = [await p.locator('.legend').textContent(), await canvas(p)]
    await p.waitForTimeout(400)
    expect([await p.locator('.legend').textContent(), await canvas(p)]).toEqual(frozen)

    await button(p, '断开连接').click()
    await expect(p.locator('.status')).toContainText('未连接')
    const five = await canvas(p)
    await input(p, '时间窗口').selectOption('1')
    await expect.poll(async () => (await canvas(p)) !== five).toBe(true)
    await expect(p.locator('.channel')).toHaveCount(2)
    await expect.poll(() => reading(p, 'CH1', 4)).toMatch(/^(7[6-9]|8[0-4])\d ms$/)
  } finally {
    stop()
  }
})

test('time keeps its scale from the first sample and an early spike leaves on the left', async ({
  page: p,
}) => {
  // Position of the leftmost drawn sample as a share of the canvas width.
  const left = () =>
    p.locator('canvas').evaluate((el: HTMLCanvasElement) => {
      const { data, width } = el.getContext('2d')!.getImageData(0, 0, el.width, el.height)
      let first = width
      for (let i = 0; i < data.length; i += 4)
        if (data[i + 3] > 200 && data[i] > 160 && data[i + 1] < 100 && data[i + 2] < 75)
          first = Math.min(first, (i / 4) % width)
      return first / width
    })
  const stop = await connect(p, 40, (_, n) => (n === 0 ? '1000' : '1'))
  try {
    await expect(button(p, 'CH1')).toBeVisible()
    await expect.poll(left).toBeLessThan(0.95)
    const a = await left()
    const t = Date.now()
    await p.waitForTimeout(1500)
    const b = await left()
    const seconds = (Date.now() - t) / 1000
    expect(a).toBeGreaterThan(0.6)
    // The plot covers about nine tenths of the canvas and five seconds.
    expect(Math.abs((a - b) / seconds - 0.18)).toBeLessThan(0.04)
    expect(await reading(p, 'CH1', 3)).toBe('1000.00')
    await expect.poll(() => reading(p, 'CH1', 3), { timeout: 8000 }).toBe('1.00')
  } finally {
    stop()
  }
})

test('channel names and units are stored per connection type, without the address', async ({ page: p }) => {
  await start(p)
  await button(p, '放大波形').click()
  await button(p, '设置 CH1').click()
  await expect(input(p, '显示名称')).toBeFocused()
  await p.keyboard.press('Escape')
  await expect(p.getByRole('dialog')).toHaveCount(0)
  await expect(p.locator('.scope')).toHaveClass(/expanded/)
  await p.keyboard.press('Escape')
  await expect(p.locator('.scope')).not.toHaveClass(/expanded/)

  await button(p, '设置 CH1').click()
  await input(p, '显示名称').fill('CH2')
  await button(p, '保存').click()
  await expect(p.getByRole('alert')).toContainText('同名')
  await input(p, '显示名称').fill(' 电机温度 ')
  await input(p, '单位').fill('°C')
  await input(p, '单位').press('Enter')
  await expect(button(p, '电机温度')).toContainText('°C')
  await button(p, '电机温度').click()
  await expect(button(p, '电机温度')).toHaveAttribute('aria-pressed', 'false')

  await p.reload()
  await practice(p)
  await expect(button(p, '电机温度')).toBeVisible()
  const stop = await connect(p, 50, () => '1,2,3')
  try {
    await expect(button(p, 'CH1')).toBeVisible()
    await button(p, '设置 CH1').click()
    await input(p, '单位').fill('V')
    await button(p, '保存').click()
    await expect(button(p, 'CH1')).toContainText('V')
    const stored = await p.evaluate(() => JSON.stringify({ ...localStorage }))
    expect(stored).toContain('电机温度')
    expect(stored).not.toContain('127.0.0.1')
  } finally {
    stop()
  }
  await button(p, 'Mock').click()
  await button(p, '连接设备').click()
  await button(p, '设置 电机温度').click()
  await input(p, '显示名称').fill('')
  await input(p, '单位').fill('')
  await button(p, '保存').click()
  await expect(button(p, 'CH1')).toBeVisible()
})

test('readings fit phones and small desktops', async ({ page: p }) => {
  await start(p)
  await expect.poll(() => reading(p, 'CH3', 4), { timeout: 12000 }).toMatch(/ s$/)
  for (const [width, height] of [
    [1366, 820],
    [1000, 700],
    [830, 640],
    [390, 844],
    [320, 640],
  ]) {
    await p.setViewportSize({ width, height })
    if (width < 821) await button(p, '波形示波器').click()
    await expect(p.locator('.channel')).toHaveCount(3)
    const size = await p.evaluate(() => {
      const table = document.querySelector('.legend')!
      return {
        fits: table.scrollWidth <= table.clientWidth && document.body.scrollWidth <= innerWidth,
        plot: document.querySelector('.canvas-wrap')!.clientWidth,
      }
    })
    expect(size.fits, `${width}px`).toBe(true)
    expect(size.plot, `${width}px`).toBeGreaterThan(220)
  }
})
