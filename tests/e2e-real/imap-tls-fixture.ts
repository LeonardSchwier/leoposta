import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { connect, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer } from 'node:tls'
import { promisify } from 'node:util'

export async function withImapTls<T>(
  providerPort: number,
  run: (endpoint: { port: number, certificate: string, connections: () => number }) => Promise<T>
): Promise<T> {
  if (!Number.isInteger(providerPort) || providerPort < 1 || providerPort > 65535) throw new RangeError('Invalid IMAP test port')
  const host = '127.0.0.1'
  const dir = await mkdtemp(resolve(tmpdir(), 'leoposta-imap-'))
  try {
    const certificate = join(dir, 'cert.pem')
    const privateKey = join(dir, 'key.pem')
    await promisify(execFile)('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
      '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:' + host, '-keyout', privateKey, '-out', certificate])
    const sockets = new Set<Socket>()
    function track(socket: Socket) {
      sockets.add(socket)
      socket.on('error', () => socket.destroy())
      socket.once('close', () => sockets.delete(socket))
    }
    let handshakes = 0
    const server = createServer({ cert: await readFile(certificate), key: await readFile(privateKey), minVersion: 'TLSv1.2' }, client => {
      handshakes++
      const provider = connect(providerPort, host)
      track(provider)
      client.on('error', () => client.destroy())
      client.once('close', () => provider.destroy())
      provider.once('close', () => client.destroy())
      client.pipe(provider).pipe(client)
    })
    server.on('connection', track)
    try {
      server.listen(0, host)
      await once(server, 'listening')
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('Missing local IMAP TLS endpoint')
      return await run({ port: address.port, certificate, connections: () => handshakes })
    } finally {
      const closed = server.listening ? new Promise<void>(done => server.close(() => done())) : undefined
      for (const socket of sockets) socket.destroy()
      await closed
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
