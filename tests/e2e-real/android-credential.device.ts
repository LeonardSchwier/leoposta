import { test, expect } from '@playwright/test'
import { execFile } from 'node:child_process'
import { randomBytes, X509Certificate } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { connect, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:tls'
import { promisify } from 'node:util'
import { observeIdleDelivery } from '../../scripts/android-idle.js'
import { Mailbox, IMAP_PORT } from './fixtures'

const execute = promisify(execFile)

test('Android 10 unlocks once, reads the selected message and notifies in the background via IMAP IDLE', async () => {
  const serial = process.env.ANDROID_SERIAL ?? ''
  const avd = process.env.LEOPOSTA_TEST_AVD ?? ''
  const pin = process.env.LEOPOSTA_TEST_PIN ?? ''
  expect(serial).toMatch(/^emulator-[0-9]+$/)
  expect(avd).toMatch(/^[a-zA-Z0-9_-]+$/)
  expect(process.env.E2E_STACK_ID).toMatch(/^[1-9][0-9]{0,2}$/)
  if (!/^[0-9]{6}$/.test(pin)) throw new Error('Set the six-digit disposable emulator PIN')
  const run = randomBytes(8).toString('hex')
  const box = new Mailbox(`unlock-${run}@example.test`)
  const next = 'Background ' + run
  const proof = observeIdleDelivery(run, () => box.seed('INBOX', [{ subject: next, text: 'Private ' + run }]))
  const adb = async (...args: string[]) => {
    try {
      const task = execute('adb', ['-s', serial, ...args], { timeout: 1_080_000 })
      if (args.includes('unlockRun')) task.child.stdout?.on('data', proof.output)
      return (await task).stdout.trim()
    } catch (error) {
      if (args.includes('unlockPin')) throw new Error('Android instrumentation failed or timed out')
      throw error
    }
  }
  expect((await adb('emu', 'avd', 'name')).split(/\r?\n/)[0]).toBe(avd)
  expect(await adb('shell', 'getprop', 'ro.kernel.qemu')).toBe('1')
  expect(await adb('shell', 'getprop', 'ro.build.version.sdk')).toBe('29')
  expect(await adb('shell', 'getprop', 'sys.boot_completed')).toBe('1')

  await box.seed('INBOX', [{ subject: 'Device ' + run, text: 'Opened ' + run }])
  const before = await box.messages('INBOX')
  expect(before).toHaveLength(1)
  expect(before[0].flags).not.toContain('\\Seen')

  const dir = await mkdtemp(join(tmpdir(), 'leoposta-lock-'))
  const sockets = new Set<Socket>()
  let mapped = false
  const port = 'tcp:19994'
  const server = createServer(client => {
    const local = connect(IMAP_PORT, '127.0.0.1')
    proof.watch(client, local)
    client.on('close', () => local.destroy()).on('error', () => local.destroy())
    local.on('error', () => client.destroy())
    client.pipe(local).pipe(client)
  })
  server.on('connection', socket => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  try {
    await execute('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
      '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost',
      '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem')])
    const cert = await readFile(join(dir, 'cert.pem'))
    server.setSecureContext({ cert, key: await readFile(join(dir, 'key.pem')), minVersion: 'TLSv1.2' })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing TLS endpoint')
    await adb('reverse', '--no-rebind', port, 'tcp:' + address.port)
    mapped = true
    const output = await adb('shell', 'am', 'instrument', '-w', '-e', 'class',
      'org.schwier.leoposta.CredentialLaunchTest', '-e', 'unlockRun', run, '-e', 'unlockPin', pin,
      '-e', 'unlockCert', new X509Certificate(cert).raw.toString('base64url'),
      'org.schwier.leoposta.test/androidx.test.runner.AndroidJUnitRunner')
    expect(output).toMatch(/^OK \(1 test\)/m)
    expect(output).toContain('Credential retry and recreation passed ' + run)
    await proof.verify()
    expect(output).toContain('Private IDLE notification passed ' + run)
    const after = await box.messages('INBOX')
    expect(after).toHaveLength(2)
    expect(after[0].uid).toBe(before[0].uid)
    expect(after[0].flags).toContain('\\Seen')
    expect(after[1].uid).toBeGreaterThan(after[0].uid)
    expect(after[1].subject).toBe(next)
    expect(after[1].flags).not.toContain('\\Seen')
  } finally {
    for (const socket of sockets) socket.destroy()
    if (server.listening) server.close()
    try {
      if (mapped) await adb('reverse', '--remove', port)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
})
