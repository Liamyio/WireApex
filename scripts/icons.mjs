// Draws the app icons from app-icon.svg. The header and the browser tab use public/icon.svg directly.
import { readFile } from 'node:fs/promises'
import { chromium } from '@playwright/test'

const svg = await readFile(new URL('app-icon.svg', import.meta.url), 'utf8')
// The system cuts the corners of these two itself, so the colour has to reach the edge.
const square = svg.replace('rx="14"', 'rx="0"')
// Android may cut this one to a circle, so the mark needs more room around it.
const roomy = square.replace('translate(10.88 10.88) scale(0.66)', 'translate(13.44 13.44) scale(0.58)')
const icons = {
  'pwa-192': [192, svg],
  'pwa-512': [512, svg],
  'maskable-512': [512, roomy],
  'apple-touch-icon': [180, square],
}
const browser = await chromium.launch()
const page = await browser.newPage()
for (const [name, [size, image]] of Object.entries(icons)) {
  await page.setViewportSize({ width: size, height: size })
  await page.setContent(`<style>body{margin:0}svg{display:block;width:${size}px}</style>${image}`)
  const path = new URL(`../public/${name}.png`, import.meta.url).pathname
  await page.screenshot({ path: decodeURIComponent(path), omitBackground: true })
  console.log(`public/${name}.png  ${size} px`)
}
await browser.close()
