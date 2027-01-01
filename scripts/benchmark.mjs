// Reproducible, local-only UI stress test. The generator emulates byte throughput, not UART hardware.
import { preview } from 'vite'
import { chromium } from '@playwright/test'
import { WebSocketServer } from 'ws'
import { readFile, unlink } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'

const server = await preview({ preview: { host: '127.0.0.1', port: 0, open: false } })
const socket = new WebSocketServer({ host: '127.0.0.1', port: 0 })
let browser
try {
  browser = await chromium.launch({ channel: process.env.BWL_CHANNEL || undefined })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const button = (name) => page.getByRole('button', { name, exact: true })
  await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/')
  await button('WebSocket').click()
  await page.getByLabel('WebSocket 地址').fill('ws://127.0.0.1:' + socket.address().port)
  const client = new Promise((resolve) => socket.once('connection', resolve))
  await button('连接设备').click()
  await page.getByText('WebSocket 已连接').waitFor()
  const ws = await client
  const interval = 10
  const duration = Number(process.env.BWL_BENCH_MS || 8000)
  const rate = Number(process.env.BWL_BENCH_BPS || 96000)
  const pad = (v) => String(v).padStart(6, '0')
  const line = (i) =>
    pad(i) + ',' + (50 * Math.sin(i * 0.005)).toFixed(3) + ',' + (30 * Math.cos(i * 0.01)).toFixed(3) + '\r\n'
  await page.evaluate(() => {
    const stats = (window.stats = { times: [], long: [], worst: 0 })
    const observe = new PerformanceObserver((items) => {
      for (const e of items.getEntries()) stats.long.push(e.duration)
    })
    observe.observe({ entryTypes: ['longtask'] })
    let last = performance.now()
    function record(t) {
      if (t > last) stats.times.push(t - last)
      last = t
      stats.worst = Math.max(stats.worst, document.querySelectorAll('.log-row').length)
      requestAnimationFrame(record)
    }
    requestAnimationFrame(record)
  })
  let total = 0,
    i = 0,
    switched = false
  const start = performance.now()
  while (performance.now() - start < duration) {
    const delta = performance.now() - start
    let chunk = ''
    while (total + chunk.length < (rate * (delta + interval)) / 1000) chunk += line(++i)
    if (chunk) ws.send(Buffer.from(chunk))
    total += chunk.length
    if (!switched && delta > duration / 2) {
      switched = true
      await button('HEX').click()
    }
    await wait(interval)
  }
  const elapsed = performance.now() - start
  await button('UTF-8').click()
  await page
    .locator('.log-row')
    .filter({ hasText: pad(i) + ',' })
    .last()
    .waitFor({ timeout: 5000 })
  await page.locator('.channel').first().waitFor()
  const flushed = performance.now() - start - elapsed
  const browserMetrics = await page.evaluate(() => {
    const { times, long, worst } = window.stats
    times.sort((a, b) => a - b)
    return {
      p95FrameMs: Number(times[Math.floor(times.length * 0.95)].toFixed(1)),
      maxFrameMs: Number(times.at(-1).toFixed(1)),
      over50ms: long.length,
      maxDOMRows: worst,
      channels: document.querySelectorAll('.channel').length,
      heapMB: Math.round(performance.memory.usedJSHeapSize / 1048576),
    }
  })
  const event = page.waitForEvent('download')
  await button('导出终端记录').click()
  const download = await event
  const file = await download.path()
  const rows = (await readFile(file, 'utf8')).replace(/^\uFEFF/, '').split('\r\n')
  await unlink(file)
  assert.deepEqual(errors, [])
  assert.equal(rows.length, Math.min(i, 2000))
  assert.ok(
    rows.every((row, n) => row.endsWith(line(i - rows.length + 1 + n).trimEnd())),
    'Unexpected sequence in retained data',
  )
  assert.ok(browserMetrics.maxDOMRows < 50)
  assert.equal(browserMetrics.channels, 3)
  console.log(
    JSON.stringify(
      {
        engine: browser.version(),
        elapsedMs: Math.round(elapsed),
        bytes: total,
        rows: i,
        bytesPerSec: Math.round((total * 1000) / elapsed),
        retained: rows.length,
        finalVisibleInMs: Math.round(flushed),
        ...browserMetrics,
      },
      null,
      2,
    ),
  )
} finally {
  for (const client of socket.clients) client.terminate()
  socket.close()
  if (browser) await browser.close()
  await server.close()
}
