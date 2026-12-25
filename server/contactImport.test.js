import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const TOKEN = 'test-token-import-validators'
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-import-test-'))
process.env.LEOPOSTA_TOKEN = TOKEN
process.env.LEOPOSTA_DATA_DIR = DATA_DIR
delete process.env.LEOPOSTA_IMAP_PASS
delete process.env.LEOPOSTA_SMTP_PASS

let davLastBody = null
const fakeDav = http.createServer((req, res) => {
  if (req.method === 'PUT') {
    const chunks = []
    req.on('data', (b) => chunks.push(b))
    req.on('end', () => { davLastBody = Buffer.concat(chunks).toString('utf8') })
  }
  res.writeHead(200, { 'content-type': 'application/xml', etag: '"test-etag"' })
  res.end('<?xml version="1.0"?><multistatus xmlns="DAV:"/>')
})
await new Promise((resolve) => fakeDav.listen(0, '127.0.0.1', resolve))

const { createApp } = await import('./index.js')

let server
let base
const authed = { 'x-leoposta-token': TOKEN }

function seedOneAccount() {
  const body = JSON.stringify({
    name: 'import-test@example.com',
    email: 'import-test@example.com',
    imapHost: 'imap.example.com', 'imapPort': '993', 'imapUser': 'import-test-example-com',
    'smtpHost': 'smtp.example.com', 'smtpPort': '465', 'smtpUser': 'import-test-example-com',
    password: 'x', 'imapTls': true, 'smtpTls': true,
    davUrl: `http://127.0.0.1:${fakeDav.address().port}/dav/import-test/`,
  })
  return fetch(`${base}/api/accounts`, { method: 'POST', headers: { ...authed, 'content-type': 'application/json' }, body })
    .then((r) => r.json())
}

before(async () => {
  await new Promise((resolve) => server = createApp().listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${server.address().port}`
})

after(async () => {
  await new Promise((resolve) => server.close(resolve))
  await new Promise((resolve, reject) => fakeDav.close((e) => e ? reject(e) : resolve()))
  fs.rmSync(DATA_DIR, { recursive: true, force: true })
})

test('POST /api/contacts/import rejects an empty blob with 400 and no DAV PUT', async () => {
  await seedOneAccount()
  davLastBody = null
  const res = await fetch(`${base}/api/contacts/import`, {
    method: 'POST',
    headers: { ...authed, 'content-type': 'application/json' },
    body: JSON.stringify({ book: '/dav/path', vcf: '' }),
  })
  assert.equal(res.status, 400)
  const body = await res.json()
  assert.match(body.error, /book and vcf required|no cards/i)
  assert.equal(davLastBody, null, 'no PUT should have gone to the DAV server')
})

test('POST /api/contacts/import rejects a card without VERSION with 400', async () => {
  davLastBody = null
  const bad = 'BEGIN:VCARD\r\nUID:ghost\r\nEND:VCARD\r\n'
  const res = await fetch(`${base}/api/contacts/import`, {
    method: 'POST',
    headers: { ...authed, 'content-type': 'application/json' },
    body: JSON.stringify({ book: '/dav/path', vcf: bad }),
  })
  assert.equal(res.status, 400)
  assert.match((await res.json()).error, /VERSION|missing/i)
  assert.equal(davLastBody, null, 'no PUT should have gone to the DAV server')
})

test('POST /api/contacts/import rejects an oversized card with 400', async () => {
  davLastBody = null
  const big = 'BEGIN:VCARD\r\nVERSION:4.0\r\nFN:' + 'x'.repeat(70 * 1024) + '\r\nEND:VCARD\r\n'
  const res = await fetch(`${base}/api/contacts/import`, {
    method: 'POST',
    headers: { ...authed, 'content-type': 'application/json' },
    body: JSON.stringify({ book: '/dav/path', vcf: big }),
  })
  assert.equal(res.status, 400)
  assert.match((await res.json()).error, /too large/i)
})

const importVcf = (vcf) => fetch(`${base}/api/contacts/import`, {
  method: 'POST',
  headers: { ...authed, 'content-type': 'application/json' },
  body: JSON.stringify({ book: '/dav/path', vcf }),
})

test('POST /api/contacts/import takes the first 500 cards and reports the ones over the limit', async () => {
  const many = 'BEGIN:VCARD\r\nVERSION:4.0\r\nUID:u\r\nEND:VCARD\r\n'.repeat(502)
  const res = await importVcf(many)
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.equal(body.imported, 500)
  assert.equal(body.total, 502)
  assert.equal(body.failed.length, 2)
  assert.match(body.failed[0].error, /limit of 500/)
})

test('POST /api/contacts/import imports the good cards next to broken and oversized ones', async () => {
  const good = 'BEGIN:VCARD\r\nVERSION:4.0\r\nUID:ok\r\nFN:Ok\r\nEND:VCARD\r\n'
  const big = 'BEGIN:VCARD\r\nVERSION:4.0\r\nFN:' + 'x'.repeat(70 * 1024) + '\r\nEND:VCARD\r\n'
  const res = await importVcf(good + big + 'BEGIN:VCARD\r\nUID:nov\r\nEND:VCARD\r\n')
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.deepEqual([body.imported, body.total, body.failed.length], [1, 3, 2])
  assert.match(body.failed[0].error, /too large/)
  assert.match(body.failed[1].error, /VERSION/)
})

test('POST /api/contacts/import accepts valid cards and PUTs each to DAV', async () => {
  davLastBody = null
  const ok = 'BEGIN:VCARD\r\nVERSION:4.0\r\nUID:A1\r\nFN:Alice\r\nEND:VCARD\r\n' +
            'BEGIN:VCARD\r\nVERSION:4.0\r\nUID:B1\r\nFN:Bob\r\nEND:VCARD\r\n'
  const res = await fetch(`${base}/api/contacts/import`, {
    method: 'POST',
    headers: { ...authed, 'content-type': 'application/json' },
    body: JSON.stringify({ book: '/dav/path', vcf: ok }),
  })
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.equal(body.imported, 2)
  assert.equal(body.total, 2)
  assert.ok(davLastBody)
})

test('PUT /api/contact rejects a card without VERSION with 400', async () => {
  davLastBody = null
  const bad = 'BEGIN:VCARD\r\nUID:ghost\r\nEND:VCARD\r\n'
  const res = await fetch(`${base}/api/contact`, {
    method: 'PUT',
    headers: { ...authed, 'content-type': 'application/json' },
    body: JSON.stringify({ book: '/dav/path', vcf: bad }),
  })
  assert.equal(res.status, 400)
  assert.match((await res.json()).error, /VERSION|missing/i)
  assert.equal(davLastBody, null)
})

test('PUT /api/contact rejects an oversized card with 400', async () => {
  davLastBody = null
  const big = 'BEGIN:VCARD\r\nVERSION:4.0\r\nUID:x\r\nFN:' + 'x'.repeat(70 * 1024) + '\r\nEND:VCARD\r\n'
  const res = await fetch(`${base}/api/contact`, {
    method: 'PUT',
    headers: { ...authed, 'content-type': 'application/json' },
    body: JSON.stringify({ book: '/dav/path', vcf: big }),
  })
  assert.equal(res.status, 400)
  assert.match((await res.json()).error, /too large/i)
})

test('PUT /api/contact accepts a valid card and PUTs it to the DAV server', async () => {
  davLastBody = null
  const good = 'BEGIN:VCARD\r\nVERSION:4.0\r\nUID:good-01\r\nFN:Carol\r\nEND:VCARD\r\n'
  const res = await fetch(`${base}/api/contact`, {
    method: 'PUT',
    headers: { ...authed, 'content-type': 'application/json' },
    body: JSON.stringify({ book: '/dav/path', vcf: good }),
  })
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.equal(body.success, true)
  assert.match(body.uid, /good-01/)
  assert.ok(davLastBody && davLastBody.includes('good-01'))
})

const IMPORT_LIMIT = 35 * 1024 * 1024

const IMPORTS = [
  { route: '/api/contacts/import', field: 'vcf', target: { book: '/dav/path' }, file: 'BEGIN:VCARD\r\nVERSION:4.0\r\nUID:big-01\r\nFN:Erika Muster\r\nEND:VCARD\r\n' },
  { route: '/api/calendar/import', field: 'ics', target: { calendar: '/dav/path' }, file: 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:big-02\r\nDTSTART:20261215T090000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n' }
]

function postOfSize({ route, field, target, file }, bytes) {
  const envelope = (pad) => JSON.stringify({ ...target, [field]: file + pad })
  const body = envelope('x'.repeat(bytes - Buffer.byteLength(envelope(''))))
  assert.equal(Buffer.byteLength(body), bytes)
  return fetch(`${base}${route}`, { method: 'POST', headers: { ...authed, 'content-type': 'application/json' }, body })
}

for (const imp of IMPORTS) {
  test(`POST ${imp.route} takes a file up to the limit`, async () => {
    davLastBody = null
    const res = await postOfSize(imp, IMPORT_LIMIT)
    assert.equal(res.status, 200)
    assert.equal((await res.json()).imported, 1)
    assert.ok(davLastBody.includes('big-0'))
  })

  test(`POST ${imp.route} answers a file over the limit with a readable error and writes nothing`, async () => {
    davLastBody = null
    const res = await postOfSize(imp, IMPORT_LIMIT + 1)
    assert.equal(res.status, 413)
    assert.deepEqual(await res.json(), { error: 'The file is too large to import (the limit is 35 MB).', code: 'too_large' })
    assert.equal(davLastBody, null)
  })
}
