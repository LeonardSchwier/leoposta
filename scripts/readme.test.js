import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8')

test('every image the README shows exists, and the screenshots are 1280 x 800 PNGs (phone layout 420 x 800) in a light and a dark variant', () => {
  const files = [...readme.matchAll(/(?:src|srcset)="(assets\/[^"]+)"/g)].map((m) => m[1])
  assert.ok(files.length >= 9, `found ${files.length} images`)
  for (const f of files) assert.ok(fs.existsSync(path.join(ROOT, f)), f)
  for (const f of files.filter((x) => x.startsWith('assets/screenshots/'))) {
    const d = fs.readFileSync(path.join(ROOT, f))
    assert.deepEqual([d.readUInt32BE(16), d.readUInt32BE(20)], path.basename(f).startsWith('narrow-') ? [420, 800] : [1280, 800], f)
    const twin = f.replace(/-(light|dark)\.png$/, (_, t) => `-${t === 'light' ? 'dark' : 'light'}.png`)
    assert.ok(fs.existsSync(path.join(ROOT, twin)), `${f} has no ${twin}`)
  }
})

test('the README shows only fictional data: no address outside the reserved test domains', () => {
  const found = [...readme.matchAll(/[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g)].map((m) => m[1].toLowerCase())
  for (const domain of found) assert.match(domain, /(^|\.)(test|example|invalid|localhost)$|^example\.(com|org|net)$/, domain)
})
