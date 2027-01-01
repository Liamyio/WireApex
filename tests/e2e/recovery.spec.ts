import { cpSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { serveCopy } from '../serveCopy'
import { button, expect, input, practice, start, startTyping, test } from './helpers'

/** Gives every script and style sheet a new name, as a build of changed code does. */
function release(dist: string) {
  const assets = join(dist, 'assets')
  const names = readdirSync(assets).flatMap((name) => {
    const next = name.replace(/-[\w-]{8}\.(js|css)$/, '-NewBuild.$1')
    return next === name ? [] : [[name, next]]
  })
  for (const [name, next] of names) renameSync(join(assets, name), join(assets, next))
  const texts = [
    join(dist, 'index.html'),
    join(dist, 'sw.js'),
    ...names.map(([, next]) => join(assets, next)),
  ]
  for (const file of texts) {
    let text = readFileSync(file, 'utf8')
    for (const [name, next] of names) text = text.replaceAll(name, next)
    // The page itself keeps its name, so the list of files has to say that it changed.
    writeFileSync(file, text.replace(/(url:"index\.html",revision:")[^"]+/, '$1next'))
  }
}

test('an update is offered while the server keeps running, and the open page keeps working', async ({
  page: p,
}) => {
  const app = await serveCopy((dist) => cpSync('dist', dist, { recursive: true }))
  try {
    await p.goto(app.url)
    await practice(p)
    await p.evaluate(async () => void (await navigator.serviceWorker.ready))
    release(app.dist)

    // The files of this version are gone now. What the page has not used yet must still open.
    await button(p, '命令行').click()
    await expect(p.locator('.xterm')).toBeVisible()
    await expect(p.locator('.status')).toContainText('Mock 已连接')

    await p.reload()
    await practice(p)
    const arrow = button(p, '更新应用并重新载入（请先断开设备）')
    await expect(arrow).toBeVisible()
    await expect(p.locator('script[src*="NewBuild"]')).toHaveCount(0)
    await button(p, '断开连接').click()
    await arrow.click()
    await expect(p.locator('script[src*="NewBuild"]')).toHaveCount(1)
    await expect(p.locator('.status')).toContainText('串口 未连接')
    await expect(arrow).toHaveCount(0)
  } finally {
    await app.stop()
  }
})

test('a command line that cannot open says so, and everything else keeps working', async ({ page: p }) => {
  await p.addInitScript(() => {
    // Only the terminal screen uses this, at the moment it opens.
    const real = window.IntersectionObserver
    window.IntersectionObserver = class {
      constructor() {
        throw Error('blocked')
      }
    } as unknown as typeof IntersectionObserver
    Object.assign(window, { repair: () => (window.IntersectionObserver = real) })
  })
  await start(p)
  await input(p, '设备模式').selectOption('shell')
  await button(p, '命令行').click()
  const notice = p.getByRole('alert')
  await expect(notice).toContainText('命令行没有打开成功')
  await button(p, '重试').click()
  await expect(notice).toContainText('命令行没有打开成功')

  await button(p, '记录').click()
  await expect(notice).toHaveCount(0)
  await input(p, '发送内容').fill('echo still-here')
  await button(p, '发送').click()
  await expect(
    p.locator('.log-row').filter({ hasText: 'RX' }).filter({ hasText: 'still-here' }),
  ).not.toHaveCount(0)
  await expect(p.locator('.status')).toContainText('Mock 已连接')

  await button(p, '命令行').click()
  await expect(notice).toBeVisible()
  await p.evaluate(() => (window as unknown as { repair: () => void }).repair())
  await button(p, '重试').click()
  await expect(notice).toHaveCount(0)
  await expect(p.locator('.xterm-rows')).toContainText('still-here')
  await startTyping(p)
  await p.keyboard.type('echo typed-here\n')
  await expect(p.locator('.xterm-rows')).toContainText('typed-here')
  await button(p, '停止输入').click()
})
