// Checks the desktop app as a whole: node tests/desktop.mjs [path of the packed program]
// Uses its own settings folder and never opens a serial port. On macOS the port chooser is checked in
// a copy started by the system: Chromium looks for Bluetooth devices there, and macOS ends a program
// for that when the terminal it was started from has no Bluetooth permission text.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { _electron, chromium } from '@playwright/test'
import { WebSocketServer } from 'ws'

const packed = process.argv[2]
const dir = await mkdtemp(join(tmpdir(), 'wireapex-'))
const launch = () =>
  _electron.launch({
    executablePath: packed ?? createRequire(new URL('../desktop/package.json', import.meta.url))('electron'),
    args: [...(packed ? [] : [new URL('../desktop', import.meta.url).pathname]), ...quiet],
    env: { ...process.env, WIREAPEX_USER_DATA: join(dir, 'data') },
  })
// Otherwise macOS asks whether to reopen the windows after a crash.
const quiet = process.platform === 'darwin' ? ['-ApplePersistenceIgnoreState', 'YES'] : []
// An Intel build on Apple silicon starts slowly.
const SLOW = 20000
const step = (text) => console.log('✓ ' + text)
const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
server.on('connection', (socket) => socket.on('message', () => socket.send('温度:25.4')))

async function chooserTest() {
  const port = 9300 + Math.floor(Math.random() * 500)
  const bundle = packed.slice(0, packed.indexOf('.app/') + 4)
  const data = join(dir, 'chooser')
  execFileSync('open', [
    ...['-n', '-g', '--env', 'WIREAPEX_USER_DATA=' + data, bundle, '--args'],
    ...['--remote-debugging-port=' + port, ...quiet],
  ])
  let browser
  for (let i = 0; !browser; i++) {
    browser = await chromium.connectOverCDP('http://127.0.0.1:' + port).catch(() => undefined)
    if (!browser && i > 40) throw Error('没有启动')
    if (!browser) await new Promise((done) => setTimeout(done, 250))
  }
  try {
    const context = browser.contexts()[0]
    const page = context.pages()[0] ?? (await context.waitForEvent('page'))
    page.setDefaultTimeout(SLOW)
    const button = (name) => page.getByRole('button', { name, exact: true })
    await page.locator('.status', { hasText: '串口 未连接' }).waitFor()
    assert.equal(await page.evaluate(() => navigator.serial.getPorts().then((p) => p.length)), 0)
    for (const how of ['#cancel', 'Escape']) {
      const opening = context.waitForEvent('page', { timeout: 10000 })
      opening.catch(() => undefined)
      await button('连接设备').click()
      const chooser = await opening
      await chooser.locator('#list button').first().waitFor()
      if (how === '#cancel') {
        const names = await chooser.locator('#list button').allInnerTexts()
        console.log('  ' + names.join(' | ').replaceAll('\n', ' '))
        if (process.env.SHOT) await chooser.screenshot({ path: process.env.SHOT + '/chooser.png' })
      }
      const closed = chooser.waitForEvent('close')
      if (how === '#cancel') await chooser.click(how)
      else await chooser.keyboard.press(how).catch(() => undefined)
      await closed
      await button('连接设备').waitFor()
    }
    step('选择串口的窗口能列出端口，取消和 Esc 都能退出')
  } finally {
    const cdp = await browser.newBrowserCDPSession()
    await cdp.send('Browser.close').catch(() => undefined)
  }
}
if (packed && process.platform === 'darwin') await chooserTest()

let app = await launch()
try {
  let page = await app.firstWindow()
  const errors = []
  page.on('pageerror', (err) => errors.push(err.message))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  page.setDefaultTimeout(SLOW)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const online = (text) => page.locator('.status', { hasText: text }).waitFor()
  await online('串口 未连接')
  await page.locator('.transports').getByRole('button', { name: 'Mock' }).click()
  await button('连接设备').click()
  await online('Mock 已连接')
  await page.locator('.log-row').first().waitFor()
  console.log('  ' + (await page.evaluate(() => navigator.userAgent)))
  assert.equal(await page.evaluate(() => isSecureContext && typeof require), 'undefined')
  step('打开后停在串口、没有连接，选模拟设备后有数据，页面拿不到系统权限')

  await button('WebSocket').click()
  await page.getByLabel('WebSocket 地址', { exact: true }).fill(`ws://127.0.0.1:${server.address().port}/`)
  await button('连接设备').click()
  await online('WebSocket 已连接')
  await page.getByLabel('发送内容', { exact: true }).fill('hi')
  await button('发送').click()
  await page.locator('.log-view', { hasText: '温度:25.4' }).waitFor()
  step('本机的 ws:// 收发正常')

  const file = join(dir, 'export.bin')
  await app.evaluate(({ session }, path) => {
    session.defaultSession.on('will-download', (_, item) => item.setSavePath(path))
  }, file)
  await page.evaluate(() => {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob(['x'.repeat(5000)]))
    a.download = 'x.txt'
    a.click()
  })
  await assert.doesNotReject(async () => {
    for (let i = 0; (await stat(file).catch(() => ({ size: 0 }))).size !== 5000; i++) {
      if (i > 50) throw Error('没有存下文件')
      await new Promise((done) => setTimeout(done, 100))
    }
  })
  step('导出的文件能存到磁盘')

  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, dir)
  assert.equal(await page.evaluate(() => typeof showDirectoryPicker), 'function')

  // What the device sent was not exported: the first answer keeps the window, the second closes it.
  await page.mouse.click(5, 5)
  await app.evaluate(({ dialog }) => {
    globalThis.asked = 0
    dialog.showMessageBoxSync = () => globalThis.asked++
  })
  const close = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
  await close()
  await page.waitForTimeout(500)
  assert.equal(await app.evaluate(() => globalThis.asked), 1)
  assert.equal(app.windows().length, 1)
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '/main.png' })
  assert.deepEqual(errors, [])
  await page.evaluate(() => localStorage.setItem('bwl.hideMascot', 'true'))
  const exit = app.waitForEvent('close')
  await close().catch(() => undefined)
  await exit
  step('有记录没导出时关闭会先询问，确认后能关掉，页面没有报错')

  app = await launch()
  page = await app.firstWindow()
  await page.locator('.status').waitFor()
  assert.equal(await page.evaluate(() => localStorage.getItem('bwl.hideMascot')), 'true')
  step('重新打开后设置还在')
} finally {
  await app.close().catch(() => undefined)
  server.close()
  await rm(dir, { recursive: true, force: true })
}
