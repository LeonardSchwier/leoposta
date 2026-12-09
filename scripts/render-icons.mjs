import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const svg = fs.readFileSync(path.join(ROOT, 'assets/icons/leoposta.svg'), 'utf8')
const TARGETS = [
  ['src-tauri/icons/icon.png', 512],
  ['src-tauri/icons/256x256.png', 256],
  ['src-tauri/icons/128x128@2x.png', 256],
  ['src-tauri/icons/128x128.png', 128],
  ['src-tauri/icons/32x32.png', 32],
  ['public/icon-512.png', 512],
  ['public/icon-192.png', 192],
  ['assets/icons/leoposta.png', 512],
]

const browser = await chromium.launch()
try {
  for (const [file, size] of TARGETS) {
    const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 })
    await page.setContent(`<html><body style="margin:0;background:transparent"><div style="width:${size}px;height:${size}px">${svg.replace('<svg ', `<svg width="${size}" height="${size}" `)}</div></body></html>`)
    const png = await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } })
    fs.writeFileSync(path.join(ROOT, file), png)
    await page.close()
  }
} finally {
  await browser.close()
}
console.log(`rendered ${TARGETS.length} icons`)
