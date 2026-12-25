import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

const TOKEN = 'mailinput-token-0123456789abcdef'
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-mailinput-'))
process.env.LEOPOSTA_TOKEN = TOKEN
process.env.LEOPOSTA_DATA_DIR = DATA_DIR

const { createApp } = await import('./index.js')
const { state } = await import('./lib/state.js')
const { buildDraftSource } = await import('./lib/drafts.js')
const { buildSentSource, createSmtpTransporter } = await import('./lib/imap.js')
const { buildEntity } = await import('./lib/pgpSend.js')

const SECRET = 'TOP-SECRET-FILE-CONTENT'
const secretFile = path.join(DATA_DIR, 'secret.txt')
fs.writeFileSync(secretFile, SECRET)

const EMAIL = 'erika@example.test'
const headers = { 'x-leoposta-token': TOKEN, 'x-account': EMAIL, 'content-type': 'application/json' }

let server
let base
let smtp
let received = ''

function fakeSmtp() {
  return net.createServer((socket) => {
    let data = false
    socket.on('error', () => {})
    socket.write('220 test\r\n')
    socket.on('data', (chunk) => {
      const text = chunk.toString()
      if (data) {
        received += text
        if (received.endsWith('\r\n.\r\n')) { data = false; socket.write('250 ok\r\n') }
        return
      }
      if (/^EHLO/i.test(text)) socket.write('250-test\r\n250 AUTH PLAIN\r\n')
      else if (/^AUTH/i.test(text)) socket.write('235 ok\r\n')
      else if (/^DATA/i.test(text)) { data = true; socket.write('354 go\r\n') }
      else if (/^QUIT/i.test(text)) socket.end('221 bye\r\n')
      else socket.write('250 ok\r\n')
    })
  })
}

before(async () => {
  smtp = fakeSmtp()
  await new Promise((resolve) => smtp.listen(0, '127.0.0.1', resolve))
  state.accounts = [{
    id: 'a', name: 'Erika Muster', email: EMAIL, imapHost: '127.0.0.1', imapPort: 1, imapTls: false,
    imapUser: EMAIL, imapPass: 'x', smtpHost: '127.0.0.1', smtpPort: smtp.address().port, smtpTls: false, smtpPass: 'x'
  }]
  await new Promise((resolve) => { server = createApp().listen(0, '127.0.0.1', resolve) })
  base = `http://127.0.0.1:${server.address().port}`
})

after(async () => {
  server.closeAllConnections?.()
  await new Promise((resolve) => server.close(resolve))
  await new Promise((resolve) => smtp.close(resolve))
  fs.rmSync(DATA_DIR, { recursive: true, force: true })
})

const post = (url, body) => fetch(`${base}${url}`, { method: 'POST', headers, body: JSON.stringify(body) })

const HOSTILE = [
  ['body as a path', { body: { path: secretFile } }],
  ['bodyHtml as a path', { bodyHtml: { path: secretFile } }],
  ['body as a URL', { body: { href: 'http://127.0.0.1:9/x' } }],
  ['attachment content as a path', { attachments: [{ filename: 'a.txt', content: { path: secretFile } }] }],
  ['attachment content as a URL', { attachments: [{ filename: 'a.txt', content: { href: 'http://127.0.0.1:9/x' } }] }],
  ['attachment that is not an object', { attachments: [null] }]
]

for (const [name, fields] of HOSTILE) {
  test(`send, schedule and drafts refuse ${name} with 400`, async () => {
    for (const [url, extra] of [['/api/send', {}], ['/api/send', { scheduled: '2099-01-01T00:00:00Z' }], ['/api/send', { undoDelay: 120 }], ['/api/drafts', {}]]) {
      const before = state.scheduledMessages.length
      const res = await post(url, { to: ['r@example.test'], subject: 's', ...fields, ...extra })
      assert.equal(res.status, 400, `${url} ${JSON.stringify(extra)}`)
      assert.match((await res.json()).error, /must be text/)
      assert.equal(state.scheduledMessages.length, before)
    }
  })
}

test('the draft, sent-copy and PGP builders never read a file', async () => {
  await assert.rejects(buildDraftSource({ email: EMAIL }, { body: { path: secretFile } }))
  await assert.rejects(buildSentSource({ from: EMAIL, text: { path: secretFile } }), /File access rejected/)
  await assert.rejects(buildEntity({ text: { path: secretFile } }), /File access rejected/)
  await assert.rejects(buildEntity({ text: 'x', attachments: [{ filename: 'a', path: secretFile }] }), /File access rejected/)
})

test('the SMTP transport never reads a file, so a stored hostile message is not sent', async () => {
  const transporter = createSmtpTransporter(state.accounts[0])
  await assert.rejects(transporter.sendMail({ from: EMAIL, to: 'r@example.test', text: { path: secretFile } }), /File access rejected/)
  await assert.rejects(transporter.sendMail({ from: EMAIL, to: 'r@example.test', html: { href: 'http://127.0.0.1:9/x' } }), /Url access rejected/)
  await assert.rejects(transporter.sendMail({ from: EMAIL, to: 'r@example.test', attachments: [{ path: secretFile }] }), /File access rejected/)
  assert.ok(!received.includes(SECRET) && !received.includes(Buffer.from(SECRET).toString('base64')))
})

test('a normal mail with a base64 attachment still goes out', async () => {
  received = ''
  const res = await post('/api/send', { to: ['r@example.test'], subject: 's', body: 'hi', attachments: [{ filename: 'a.txt', content: Buffer.from('payload').toString('base64') }] })
  assert.equal(res.status, 200)
  assert.ok(received.includes(Buffer.from('payload').toString('base64')))
})

test('only mailBuild.js talks to nodemailer, so no builder can forget to close file access', () => {
  const root = new URL('.', import.meta.url).pathname
  const offenders = []
  for (const dir of ['lib', 'lib/offline', 'routes']) {
    for (const file of fs.readdirSync(path.join(root, dir))) {
      if (!file.endsWith('.js') || file.endsWith('.test.js') || file === 'mailBuild.js') continue
      if (/from 'nodemailer('|\/lib\/(mail-composer|mime-node))/.test(fs.readFileSync(path.join(root, dir, file), 'utf-8'))) offenders.push(`${dir}/${file}`)
    }
  }
  assert.deepEqual(offenders, [])
})
