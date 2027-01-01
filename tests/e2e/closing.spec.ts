import type { AddressInfo } from 'node:net'
import { WebSocketServer } from 'ws'
import type { Page } from '@playwright/test'
import { button, connectTo, expect, exported, input, modbus, start, test } from './helpers'
import { withCRC } from '../../src/protocols/modbusRtu'

/** Tries to leave and stays. Tells whether the browser asked. */
async function asks(p: Page) {
  const prevented = await p.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    return event.defaultPrevented
  })
  if (prevented) {
    const asked = p.waitForEvent('dialog')
    await p.close({ runBeforeUnload: true })
    const dialog = await asked
    expect(dialog.type()).toBe('beforeunload')
    await dialog.dismiss()
  }
  return prevented
}

test('asks before closing only while records of a real device were not exported', async ({ page: p }) => {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  server.on('connection', (socket) =>
    socket.on('message', (data) =>
      socket.send(
        String(data).startsWith('AT') ? 'OK\r\n' : Buffer.from(withCRC(Uint8Array.of(1, 3, 2, 0, 42))),
      ),
    ),
  )
  try {
    await start(p)
    // The simulated device sends all the time and its readings are practice.
    await modbus(p)
    await button(p, '读取寄存器').click()
    await expect(p.locator('.read-log:visible')).toContainText('1 条')
    expect(await asks(p)).toBe(false)

    await connectTo(p, (server.address() as AddressInfo).port)
    expect(await asks(p)).toBe(false)
    await button(p, '通信终端').click()
    await input(p, '发送内容').fill('AT')
    await button(p, '发送').click()
    await expect(p.locator('.log-view')).toContainText('OK')
    expect(await asks(p)).toBe(true)
    const saving = p.waitForEvent('download')
    await button(p, '导出终端记录').click()
    await saving
    expect(await asks(p)).toBe(false)

    await button(p, 'Modbus RTU').click()
    await input(p, '寄存器数量').fill('1')
    await button(p, '读取寄存器').click()
    await expect(p.locator('.read-log:visible')).toContainText('2 条')
    await expect(button(p, '读取寄存器')).toBeEnabled()
    expect(await asks(p)).toBe(true)
    await p.getByLabel('没导出时提醒').uncheck()
    expect(await asks(p)).toBe(false)
    await p.getByLabel('没导出时提醒').check()
    await exported(p)
    expect(await asks(p)).toBe(false)
  } finally {
    server.close()
  }
})
