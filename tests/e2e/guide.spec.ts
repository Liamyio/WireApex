import type { Page } from '@playwright/test'
import { button, expect, input, modbus, start, test } from './helpers'

const tip = (p: Page) => p.getByRole('tooltip')

test('the guide keeps the connection, a running task and the place in the text', async ({ page: p }) => {
  await start(p)
  await modbus(p)
  await input(p, '定时读取').check()
  await input(p, '轮询间隔').fill('200')
  await button(p, '开始读取').click()
  const count = async () => Number(await p.locator('.poll-status b').first().textContent())
  await expect.poll(count).toBeGreaterThan(1)
  await button(p, '功能介绍').click()
  const before = await count()
  await expect(button(p, '停止定时读取')).toBeVisible()
  await p.getByRole('navigation', { name: '介绍目录' }).getByRole('button', { name: '从机扫描' }).click()
  const heading = p.getByRole('heading', { name: '从机扫描', exact: true })
  await expect(heading).toBeInViewport()
  await expect(heading).toBeFocused()
  await expect.poll(count).toBeGreaterThan(before + 1)
  await button(p, 'Modbus RTU').click()
  await expect(button(p, '停止读取')).toBeEnabled()
  await button(p, '功能介绍').click()
  await expect(heading).toBeInViewport()
  await expect(p.locator('.status')).toContainText('已连接')
  await button(p, '停止定时读取').click()
})

test('tips on hover, for disabled buttons, in dialogs and by keyboard', async ({ page: p, browserName }) => {
  await start(p)
  await button(p, '波特率侦探').click()
  await button(p, '主动探测').hover()
  await expect(tip(p)).toContainText('试探消息')
  const [at, box] = [await button(p, '主动探测').boundingBox(), await tip(p).boundingBox()]
  expect(box!.y).toBeGreaterThanOrEqual(at!.y + at!.height)
  await button(p, '主动探测').click()
  await expect(tip(p)).toHaveCount(0)
  await expect(button(p, '主动探测')).toHaveAttribute('aria-pressed', 'true')

  await button(p, '断开连接').click()
  await button(p, '开始扫描').hover({ force: true })
  await expect(tip(p)).toContainText('现在不能点：请先连接设备')
  await button(p, '连接设备').click()

  await button(p, '通信终端').click()
  await button(p, '自动应答').click()
  await button(p, '开启应答').hover({ force: true })
  await expect(tip(p)).toContainText('先添加并勾选至少一条规则')
  expect(
    await tip(p).evaluate((el) => {
      const r = el.getBoundingClientRect()
      return r.top >= 0 && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight
    }),
  ).toBe(true)
  await p.keyboard.press('Escape')
  await expect(tip(p)).toHaveCount(0)

  await button(p, '搜索和筛选').focus()
  await p.keyboard.press('Tab')
  const save = button(p, '导出终端记录')
  // WebKit on macOS skips buttons unless a system setting is on.
  if (browserName === 'webkit') await save.focus()
  await expect(save).toBeFocused()
  await expect(tip(p)).toContainText('最多 2,000 条')
  await expect(save).toHaveAccessibleDescription(/最多 2,000 条/)
  await p.keyboard.press('Escape')
  await expect(tip(p)).toHaveCount(0)
  await expect(save).not.toHaveAttribute('aria-describedby')
})

test.describe('touch', () => {
  test.use({ viewport: { width: 360, height: 740 }, hasTouch: true })
  test('a long press explains without acting, but never holds back a stop', async ({
    page: p,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'needs raw touch events')
    await start(p)
    const cdp = await p.context().newCDPSession(p)
    const press = async (name: string, ms: number) => {
      const r = (await button(p, name).boundingBox())!
      const touchPoints = [{ x: r.x + r.width / 2, y: r.y + r.height / 2 }]
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints })
      await p.waitForTimeout(ms)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
    const time = button(p, '显示时间戳')
    await press('显示时间戳', 750)
    await expect(tip(p)).toContainText('精确到毫秒')
    await expect(time).toHaveAttribute('aria-pressed', 'true')
    await time.tap()
    await expect(tip(p)).toHaveCount(0)
    await expect(time).toHaveAttribute('aria-pressed', 'false')

    await button(p, '功能介绍').tap()
    await expect(p.getByRole('heading', { name: '我想做什么' })).toBeVisible()
    expect(await p.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true)
    await button(p, '功能介绍').tap()
    await expect(p.locator('.log-view')).toBeVisible()

    await button(p, '连接配置').tap()
    await press('断开连接', 750)
    await expect(button(p, '连接设备')).toBeVisible()
    await button(p, '通信终端').tap()
    await press('发送', 750)
    await expect(tip(p)).toContainText('现在不能点：请先连接设备')
  })
})
