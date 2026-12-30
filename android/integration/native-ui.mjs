import { execFile } from 'node:child_process'
import { randomBytes, X509Certificate } from 'node:crypto'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { connect } from 'node:net'
import { createServer } from 'node:tls'
import { promisify } from 'node:util'
import assert from 'node:assert/strict'
import { ImapFlow } from 'imapflow'
import { simpleParser } from 'mailparser'

const [directory, layout] = process.argv.slice(2)
const { ANDROID_SERIAL: device, E2E_STACK_ID: stack } = process.env
assert.match(device, /^emulator-[0-9]+$/)
assert.equal(stack, '77')
const imap = 3143 + 10 * Number(stack)
const smtp = 3587 + 10 * Number(stack)
const tls = { key: readFileSync(directory + '/key.pem'), cert: readFileSync(directory + '/cert.pem') }
const adb = (...args) => promisify(execFile)('adb', ['-s', device, ...args], { timeout: 1_200_000 })
const run = randomBytes(8).toString('hex')
const sender = `writer-${run}@example.test`
const recipient = `recipient-${run}@example.test`
const servers = []
const mappings = []
const sockets = new Set()

async function forward(port, upstream) {
  const server = createServer(tls, client => {
    const local = connect(upstream, '127.0.0.1')
    client.on('error', () => local.destroy())
    client.on('close', () => local.destroy())
    local.on('error', () => client.destroy())
    client.pipe(local).pipe(client)
  })
  server.on('tlsClientError', error => console.error('Loopback TLS failed', port, error.code))
  server.on('connection', socket => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  servers.push(server)
  await adb('reverse', '--no-rebind', `tcp:${port}`, `tcp:${server.address().port}`)
  mappings.push(port)
}

async function verify(user, folder) {
  const client = new ImapFlow({ host: '127.0.0.1', port: imap, secure: false, auth: { user, pass: 'pass' }, logger: false })
  await client.connect()
  try {
    const box = await client.mailboxOpen(folder, { readOnly: true })
    assert.equal(box.exists, 1, `Expected a single message in ${folder}`)
    const item = await client.fetchOne('1', { source: true })
    const parsed = await simpleParser(item.source)
    assert.equal(parsed.from?.value[0]?.address, sender)
    assert.equal(parsed.to?.value[0]?.address, recipient)
    assert.equal(parsed.subject, `Native delivery ${run}`)
    assert.equal(parsed.text?.trim(), `Written in Compose ${run}`)
    assert.ok(parsed.messageId)
    return parsed.messageId
  } finally { await client.logout() }
}

try {
  await forward(19894, imap)
  await forward(19466, smtp)
  const cert = new X509Certificate(tls.cert).raw.toString('base64url')
  const result = await adb('shell', 'am', 'instrument', '-w', '-e', 'class', 'org.schwier.leoposta.NativeDeliveryTest',
    '-e', 'deliveryRun', run, '-e', 'deliveryCert', cert, 'org.schwier.leoposta.test/androidx.test.runner.AndroidJUnitRunner')
  process.stdout.write(result.stdout)
  assert.match(result.stdout, /^OK \(1 test\)/m)
  const envelopes = readFileSync(`.e2e-real/stack-${stack}/smtp.jsonl`, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.equal(envelopes.length, 1)
  assert.equal(envelopes[0].from, sender)
  assert.deepEqual(envelopes[0].to, [recipient])
  const received = await verify(recipient, 'INBOX')
  const saved = await verify(sender, layout === 'dot' ? 'INBOX.Sent' : 'Sent')
  assert.equal(received, saved)
  console.log(`PASS: native Compose, SMTP delivery, recipient Inbox and sender Sent (${layout})`)
} finally {
  for (const port of mappings) await adb('reverse', '--remove', `tcp:${port}`).catch(() => {})
  for (const socket of sockets) socket.destroy()
  for (const server of servers) server.close()
}
