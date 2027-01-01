// Draws the icons of the desktop app from app-icon.svg.
import { readFile } from 'node:fs/promises'
import { chromium } from '@playwright/test'

const svg = await readFile(new URL('app-icon.svg', import.meta.url), 'utf8')
// macOS leaves a tenth of the picture free on every side, Windows fills it.
const icons = { 'icon-mac': [1024, 824], 'icon-win': [512, 512] }
const browser = await chromium.launch()
const page = await browser.newPage()
for (const [name, [size, tile]] of Object.entries(icons)) {
  await page.setViewportSize({ width: size, height: size })
  await page.setContent(
    `<style>body{margin:0}svg{display:block;width:${tile}px;margin:${(size - tile) / 2}px}</style>${svg}`,
  )
  const path = new URL(`../desktop/build/${name}.png`, import.meta.url).pathname
  await page.screenshot({ path: decodeURIComponent(path), omitBackground: true })
}
await browser.close()
