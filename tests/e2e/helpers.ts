import { readFile } from 'node:fs/promises'
import { test as base, expect, type Page } from '@playwright/test'
import type { MascotState } from '../../src/components/mascot/mascotAssets'
import { readXlsx } from '../readXlsx'
export const test = base.extend<{ errors: string[] }>({
  errors: [
    async ({ page }, use) => {
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      await use(errors)
      expect(errors).toEqual([])
    },
    { auto: true },
  ],
})
export { expect }
export const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
export const input = (p: Page, name: string) => p.getByLabel(name, { exact: true })
const pose = (p: Page) => p.locator('.mascot')

// Check what the browser actually decoded, in addition to the session state.
export async function expectArtwork(p: Page, state: MascotState) {
  await expect(pose(p)).toHaveAttribute('data-state', state)
  const artwork = pose(p).locator('img')
  await expect(artwork).toBeVisible()
  await expect
    .poll(() =>
      artwork.evaluate((img: HTMLImageElement) =>
        img.complete && img.naturalWidth > 0 ? new URL(img.currentSrc).pathname : '',
      ),
    )
    .toMatch(new RegExp('^/(assets/' + state + '-[\\w-]+\\.webp|mascot/' + state + '\\.(png|webp|gif))$'))
}
export async function start(p: Page) {
  await p.goto('/')
  await practice(p)
}
/** Connects the simulated device. Nothing is connected when the page opens. */
export async function practice(p: Page) {
  await expect(p.locator('.status')).toContainText('串口 未连接')
  await p.locator('.transports').getByRole('button', { name: 'Mock' }).click()
  await button(p, '连接设备').click()
  await expect(p.locator('.status')).toContainText('Mock 已连接')
  await button(p, '通信终端').click()
  await expect(p.locator('.log-row').first()).toBeVisible()
}
export async function modbus(p: Page) {
  await button(p, 'Modbus RTU').click()
  await button(p, '切换到虚拟从机').click()
}
export async function connectTo(p: Page, port: number) {
  await button(p, 'WebSocket').click()
  await input(p, 'WebSocket 地址').fill(`ws://127.0.0.1:${port}/`)
  await button(p, '连接设备').click()
  await expect(p.locator('.status')).toContainText('WebSocket 已连接')
}
/** Saves the read records and opens the file like a spreadsheet program. */
export async function exported(p: Page) {
  const saving = p.waitForEvent('download')
  await button(p, '导出表格').click()
  const file = await saving
  const [requests, values] = readXlsx(await readFile(await file.path()))
  return { name: file.suggestedFilename(), rows: requests.rows, values: values.rows }
}
/** The cursor reaches the screen a few frames after the click. Keys before that are not sent. */
export async function startTyping(p: Page) {
  await button(p, '开始输入').click()
  await expect(p.locator('.xterm-helper-textarea')).toBeFocused()
  await p.waitForTimeout(100)
}
