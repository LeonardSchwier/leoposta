import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

const toPattern = (route) => route.replace(/^[A-Z]+ /, '').replace(/^(?!\/api)/, '/api')

test('docs/api.md names every route the server mounts', () => {
  const routes = JSON.parse(read('server/routes.snapshot.json'))
  const doc = read('docs/api.md')
  const missing = routes.filter((r) => !doc.includes(toPattern(r)))
  assert.deepEqual(missing, [])
})

const DOCS = ['README.md', 'ARCHITECTURE.md', 'SECURITY.md', 'CONTRIBUTING.md', 'docs/README.md', 'docs/api.md', 'docs/features.md', 'docs/adr/README.md']

test('relative links in the main documents point at files that exist', () => {
  const broken = []
  for (const file of DOCS) {
    const text = read(file)
    for (const m of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      const target = m[1].split('#')[0]
      if (!target || /^(https?:|mailto:)/.test(target)) continue
      if (!fs.existsSync(path.join(ROOT, path.dirname(file), target))) broken.push(`${file}: ${m[1]}`)
    }
  }
  assert.deepEqual(broken, [])
})
