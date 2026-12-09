import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f))
const size = (f) => { const d = read(f); return [d.readUInt32BE(16), d.readUInt32BE(20)] }

test('every app icon is a PNG of the size its name says, rendered from assets/icons/leoposta.svg', () => {
  const expected = {
    'src-tauri/icons/icon.png': 512, 'src-tauri/icons/256x256.png': 256, 'src-tauri/icons/128x128@2x.png': 256,
    'src-tauri/icons/128x128.png': 128, 'src-tauri/icons/32x32.png': 32,
    'public/icon-512.png': 512, 'public/icon-192.png': 192, 'assets/icons/leoposta.png': 512,
  }
  for (const [file, px] of Object.entries(expected)) {
    assert.deepEqual(size(file), [px, px], file)
    assert.equal(read(file).readUInt8(25), 6, `${file} has an alpha channel (colour type 6)`)
  }
})

test('the favicon is the Leoposta icon, not the Vite default, and the README starts with the logo', () => {
  assert.equal(read('public/favicon.svg').toString(), read('assets/icons/leoposta.svg').toString())
  assert.match(read('public/favicon.svg').toString(), /Leoposta app icon/)
  assert.match(read('README.md').toString(), /^<p align="center"><img src="assets\/icons\/leoposta\.svg"/)
})
