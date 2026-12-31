import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, createSecureContext, TLSSocket } from 'node:tls'
import { connect, createServer as tcpServer } from 'node:net'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { relaySearch } from './refuse-search.mjs'

const dir = process.argv[2]
const tls = { key: readFileSync(dir + '/key.pem'), cert: readFileSync(dir + '/cert.pem') }
const servers = []
for (const [port, upstream] of [[19893, 3903], [19465, 4347]]) {
  const server = createServer(tls, client => {
    const local = connect(upstream, '127.0.0.1')
    client.on('error', () => local.destroy())
    local.on('error', () => client.destroy())
    client.pipe(local).pipe(client)
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  servers.push(server)
}
const filingSignal = dir + '/filing'
const filing = createServer(tls, client => {
  const local = connect(3903, '127.0.0.1')
  let tail = Buffer.alloc(0)
  const signalDuringListing = chunk => {
    const data = Buffer.concat([tail, chunk])
    if (data.includes('* LIST ')) {
      local.off('data', signalDuringListing)
      writeFileSync(filingSignal, '', { mode: 0o600 })
      tail = Buffer.alloc(0)
    } else tail = Buffer.from(data.subarray(-6))
  }
  local.on('data', signalDuringListing)
  client.on('close', () => local.destroy())
  client.on('error', () => local.destroy())
  local.on('error', () => client.destroy())
  client.pipe(local).pipe(client)
})
filing.listen(0, '127.0.0.1')
await once(filing, 'listening')
servers.push(filing)
const refuseInboxSearch = createServer(tls, client => {
  const local = connect(3903, '127.0.0.1')
  client.on('close', () => local.destroy())
  client.on('error', () => local.destroy())
  local.on('error', () => client.destroy())
  local.pipe(client)
  relaySearch(client, local)
})
refuseInboxSearch.listen(0, '127.0.0.1')
await once(refuseInboxSearch, 'listening')
servers.push(refuseInboxSearch)
const secureContext = createSecureContext(tls)
for (const [port, upstream, imap] of [[19143, 3903, true], [19587, 4347, false]]) {
  const listener = tcpServer(client => {
    const local = connect(upstream, '127.0.0.1')
    client.on('error', () => local.destroy())
    client.on('close', () => local.destroy())
    local.on('error', () => client.destroy())
    local.once('data', () => {
      client.write(imap ? '* OK [CAPABILITY IMAP4rev1 STARTTLS] test\r\n' : '220 localhost test\r\n')
      let buffer = ''
      const command = chunk => {
        buffer += chunk.toString('ascii')
        if (buffer.length > 1024) return client.destroy()
        if (!buffer.endsWith('\r\n')) return
        const line = buffer.trim()
        buffer = ''
        if (!imap && /^EHLO /i.test(line)) return client.write('250-localhost\r\n250 STARTTLS\r\n')
        const tag = line.split(' ')[0]
        if (imap && /^\w+ CAPABILITY$/i.test(line)) {
          return client.write('* CAPABILITY IMAP4rev1 STARTTLS\r\n' + tag + ' OK done\r\n')
        }
        if (!(imap ? /^\w+ STARTTLS$/i : /^STARTTLS$/i).test(line)) return client.destroy()
        client.off('data', command)
        client.write(imap ? tag + ' OK begin TLS\r\n' : '220 begin TLS\r\n')
        const secure = new TLSSocket(client, { isServer: true, secureContext })
        secure.on('error', () => local.destroy())
        secure.pipe(local).pipe(secure)
      }
      client.on('data', command)
    })
  })
  listener.listen(port, '127.0.0.1')
  await once(listener, 'listening')
  servers.push(listener)
}
async function run(test, options = []) {
  const child = spawn('java', ['-Djava.net.preferIPv4Stack=true', ...options, '-cp', process.argv[3],
    'android/integration/' + test + '.java'], { stdio: 'inherit' })
  const [status] = await once(child, 'exit')
  return status ?? 1
}
try {
  process.exitCode = await run('UntrustedCertificate') || await run('Delivery', [
    '-Dtest.filingSignal=' + filingSignal, '-Dtest.filingPort=' + filing.address().port,
    '-Dtest.refuseInboxSearch=' + refuseInboxSearch.address().port,
    '-Djavax.net.ssl.trustStore=' + dir + '/trust', '-Djavax.net.ssl.trustStorePassword=fixture'
  ])
} finally {
  for (const server of servers) server.close()
  rmSync(filingSignal, { force: true })
}
