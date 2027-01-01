import { button, expect, expectArtwork, start, test } from './helpers'

test('light workbench with readable data, even when the device prefers dark', async ({ page: p }) => {
  await p.emulateMedia({ colorScheme: 'dark' })
  await start(p)
  await expectArtwork(p, 'connected')
  await expect(p.locator('.workspace')).toHaveCSS('color-scheme', 'light')
  await expect(p.locator('.channel')).toHaveCount(3)
  const contrasts = await p.evaluate(() => {
    function luminance(css: string) {
      const [r, g, b] = css.match(/[\d.]+/g)!.map((component) => {
        const value = Number(component) / 255
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
      })
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const ratio = (element: Element, surface: Element) => {
      const bg = luminance(getComputedStyle(surface).backgroundColor)
      const fg = luminance(getComputedStyle(element).color)
      return (Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05)
    }
    const first = (s: string) => document.querySelector(s)!
    return {
      paper: luminance(getComputedStyle(first('.terminal-content')).backgroundColor),
      values: [
        ...['.log-data', '.log-row time', '.log-row .rx'].map((s) =>
          ratio(first(s), first('.terminal-content')),
        ),
        ...[...document.querySelectorAll('.legend b, .legend th, .channel span')].map((el) =>
          ratio(el, first('.scope')),
        ),
        ratio(first('.send-btn'), first('.send-btn')),
        ratio(first('.status'), first('.status')),
      ],
    }
  })
  expect(contrasts.paper).toBeGreaterThan(0.9)
  expect(Math.min(...contrasts.values)).toBeGreaterThanOrEqual(4.5)
})

test('narrow terminal fits mock samples without clipping, with and without timestamps', async ({
  page: p,
}) => {
  await start(p)
  await p.evaluate(() => document.fonts.ready.then(() => undefined))
  for (const width of [320, 375, 389, 390, 412]) {
    await p.setViewportSize({ width, height: 812 })
    const last = p.locator('.log-row').last()
    await expect.poll(() => last.evaluate((el) => el.classList.contains('stacked'))).toBe(width < 390)
    const fits = () => p.locator('.log-view').evaluate((el) => el.scrollWidth <= el.clientWidth)
    await expect.poll(fits).toBe(true)
    await button(p, '显示时间戳').click()
    await expect(last.locator('time')).toHaveCount(0)
    await expect(last).not.toHaveClass(/stacked/)
    await expect.poll(fits).toBe(true)
    await button(p, '显示时间戳').click()
    await expect(last.locator('time')).toHaveCount(1)
  }
})

test('if a bundled illustration is damaged, a warm vector fallback can load', async ({ page: p }) => {
  await p.route('**/assets/connected-*.webp', (route) =>
    route.fulfill({ status: 200, contentType: 'image/webp', body: 'invalid' }),
  )
  await start(p)
  const avatar = p.locator('.mascot img')
  await expect(avatar).toHaveAttribute('src', /connected-[\w-]+\.svg$/)
  await expect.poll(() => avatar.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
  await button(p, '暂停').click()
  await expectArtwork(p, 'wavePause')
})
