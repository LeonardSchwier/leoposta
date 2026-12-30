import { expect } from '@playwright/test'
import { execFile } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { connect, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:tls'
import { promisify } from 'node:util'

const execute = promisify(execFile)

interface DeviceTest {
  name: 'CredentialLaunchTest' | 'DavFileTest'
  provider: number
  port: 'tcp:19994' | 'tcp:19995'
  certificate: 'unlockCert' | 'davCert'
  args: string[]
  observe?: {
    output: (chunk: Buffer) => void
    watch: (app: Socket, server: Socket) => void
  }
}

export function requireDeviceStack() {
  expect(process.env.E2E_STACK_ID).toMatch(/^[1-9][0-9]{0,2}$/)
}

async function connectEmulator(observe?: DeviceTest['observe']) {
  const serial = process.env.ANDROID_SERIAL ?? ''
  const avd = process.env.LEOPOSTA_TEST_AVD ?? ''
  expect(serial).toMatch(/^emulator-[0-9]+$/)
  expect(avd).toMatch(/^[a-zA-Z0-9_-]+$/)
  requireDeviceStack()
  const adb = async (...args: string[]) => {
    try {
      const task = execute('adb', ['-s', serial, ...args], { timeout: 1_080_000 })
      if (observe && args.includes('instrument')) task.child.stdout?.on('data', observe.output)
      return (await task).stdout.trim()
    } catch (error) {
      if (args.includes('instrument')) throw new Error('Android instrumentation failed or timed out')
      throw error
    }
  }
  expect((await adb('emu', 'avd', 'name')).split(/\r?\n/)[0]).toBe(avd)
  expect(await adb('shell', 'getprop', 'ro.kernel.qemu')).toBe('1')
  expect(await adb('shell', 'getprop', 'ro.build.version.sdk')).toBe('29')
  expect(await adb('shell', 'getprop', 'sys.boot_completed')).toBe('1')
  return adb
}

export async function verifyDocumentPicker(run: string) {
  expect(run).toMatch(/^[a-f0-9]{16}$/)
  const adb = await connectEmulator()
  const output = await adb('shell', 'am', 'instrument', '-w', '-e', 'class',
    'org.schwier.leoposta.DavPickerTest', '-e', 'pickerRun', run,
    'org.schwier.leoposta.test/androidx.test.runner.AndroidJUnitRunner')
  expect(output).toMatch(/^OK \(1 test\)/m)
  expect(output).toContain('Document picker returned ' + run)
}

export async function runDevice(test: DeviceTest) {
  const adb = await connectEmulator(test.observe)
  const dir = await mkdtemp(join(tmpdir(), 'leoposta-device-'))
  const sockets = new Set<Socket>()
  let mapped = false
  const server = createServer(client => {
    const local = connect(test.provider, '127.0.0.1')
    test.observe?.watch(client, local)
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
    await adb('reverse', '--no-rebind', test.port, 'tcp:' + address.port)
    mapped = true
    const output = await adb('shell', 'am', 'instrument', '-w', '-e', 'class',
      'org.schwier.leoposta.' + test.name, ...test.args, '-e', test.certificate,
      new X509Certificate(cert).raw.toString('base64url'),
      'org.schwier.leoposta.test/androidx.test.runner.AndroidJUnitRunner')
    if (test.name === 'DavFileTest') expect(output).toMatch(/^OK \(2 tests\)/m)
    else expect(output).toMatch(/^OK \(1 test\)/m)
    return output
  } finally {
    for (const socket of sockets) socket.destroy()
    if (server.listening) server.close()
    try {
      if (mapped) await adb('reverse', '--remove', test.port)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
}
