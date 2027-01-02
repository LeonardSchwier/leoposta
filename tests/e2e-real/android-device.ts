import { expect } from '@playwright/test'
import { relaySearch } from '../../android/integration/refuse-search.mjs'
import { execFile } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer as createControlServer } from 'node:https'
import { connect, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:tls'
import { promisify } from 'node:util'
import { clipboardFixture, deviceStorageTests, verifyStorageResults } from '../../scripts/android-parity-local.js'
import { androidTiming } from '../../scripts/android-parity-timing.js'
import { changePorts, deviceTransitions } from '../../scripts/android-parity-transition.js'

const timing = androidTiming(process.env)
export const deviceTimeout = timing.timeout
const execute = promisify(execFile)

interface Forward {
  provider: number
  port: string
}

type DeviceTest = Forward & {
  args: string[]
  observe?: {
    output: (chunk: Buffer) => void
    accept?: (socket: Socket) => void
    watch: (app: Socket, server: Socket) => void
  }
} & (
  | { name: 'InviteDeviceTest', disconnectMailOn?: string, port: 'tcp:19983', certificate: 'inviteCert', dav: Forward & { port: 'tcp:19982' }, smtp: Forward & { port: 'tcp:19469' } }
  | {
    name: 'StatusDeviceTest', port: 'tcp:19980', certificate: 'statusCert',
    dav: Forward & { port: 'tcp:19979' }, smtp: Forward & { port: 'tcp:19466' },
    disconnectMailOn: string, reconnect: { connectOn: string, inspect: (signal: AbortSignal) => Promise<void> }
  }
  | {
    name: 'FolderOrderDeviceTest', port: 'tcp:19977', certificate: 'orderCert', disconnectMailOn?: string,
    reconnect?: { connectOn: string, disconnectOn: string, inspect: (signal: AbortSignal) => Promise<void> }
  }
  | { name: 'SignerDeviceTest', port: 'tcp:19978', certificate: 'signersCert' }
  | { name: 'PublicImportDeviceTest', port: 'tcp:19970', certificate: 'publicImportCert' }
  | { name: 'AddressBookTest', port: 'tcp:19991', certificate: 'addressCert', dav: Forward & { port: 'tcp:19992' } }
  | {
    name: 'ContactSuggestionsDeviceTest', port: 'tcp:19975', certificate: 'suggestCert',
    dav: Forward & { port: 'tcp:19974' }, smtp: Forward & { port: 'tcp:19465' }
  }
  | { name: 'NativeDocumentsTest', port: 'tcp:19993', certificate: 'documentCert' }
  | { name: 'AlertLaunchTest', port: 'tcp:19998', certificate: 'alertCert' }
  | {
    name: 'CopiesDeviceTest', disconnectMailOn?: string, port: 'tcp:19981', certificate: 'copiesCert',
    reconnect?: { connectOn: string, disconnectOn: string, inspect: (signal: AbortSignal) => Promise<void> }
  }
  | { name: 'ContactFieldsTest', port: 'tcp:19999', certificate: 'contactCert' }
  | { name: 'TaskDetailsDeviceTest' | 'TaskLockTest', port: 'tcp:19989', certificate: 'taskCert' }
  | { name: 'CredentialLaunchTest', port: 'tcp:19994', certificate: 'unlockCert' }
  | { name: 'DavFileTest', port: 'tcp:19995', certificate: 'davCert' }
  | { name: 'RecoveryDeliveryTest', port: 'tcp:19996', certificate: 'recoveryCert', smtp: Forward & { port: 'tcp:19467' } }
  | {
    name: 'QueuedDeliveryDeviceTest', port: 'tcp:19972', certificate: 'queueCert', smtp: Forward & { port: 'tcp:19463' },
    disconnectMailOn: string, reconnect: { connectOn: string, inspect: (signal: AbortSignal) => Promise<void> }
  }
  | { name: 'FormattedReplyDeviceTest', port: 'tcp:19973', certificate: 'richReplyCert', smtp: Forward & { port: 'tcp:19464' } }
  | { name: 'KeyboardMailTest', port: 'tcp:19988', certificate: 'keyCert', smtp: Forward & { port: 'tcp:19468' } }
  | { name: 'InboxRulesTest', port: 'tcp:19987', certificate: 'ruleCert' }
  | { name: 'AgendaDeviceTest', port: 'tcp:19984', certificate: 'agendaCert' }
  | { name: 'SeriesDeviceTest', port: 'tcp:19967', certificate: 'seriesCert' }
  | { name: 'FeedDeviceTest', port: 'tcp:19969', certificate: 'feedCert', feed: Forward & { port: 'tcp:19968' } }
  | { name: 'OfflineDavDeviceTest', port: 'tcp:19985', certificate: 'offlineCert' }
  | { name: 'DavCollectionsTest', port: 'tcp:19986', certificate: 'collectionCert' }
  | { name: 'CombinedInboxTest', port: 'tcp:19997', certificate: 'inboxCert' }
)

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
      const timeout = !args.includes('instrument') ? 30_000
        : args.includes('cleanup') ? 120_000
        : args.includes('recoveryPhase') ? 600_000 : 1_080_000
      if (args.includes('instrument')) args.splice(args.length - 1, 0, ...timing.args)
      const task = execute('adb', ['-s', serial, ...args], { timeout: deviceTimeout(timeout) })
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

export async function verifyBlockedNotifications(run: string, pin: string) {
  expect(run).toMatch(/^[a-f0-9]{16}$/)
  expect(/^[0-9]{6}$/.test(pin)).toBe(true)
  const adb = await connectEmulator()
  const output = await adb('shell', 'am', 'instrument', '-w', '-e', 'class',
    'org.schwier.leoposta.AlertPermissionTest', '-e', 'blockedRun', run, '-e', 'blockedPin', pin,
    'org.schwier.leoposta.test/androidx.test.runner.AndroidJUnitRunner')
  expect(output).toMatch(/^OK \(1 test\)/m)
  expect(output).toContain('Blocked notifications verified ' + run)
  expect(output).toContain('Notifications restored ' + run)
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

export async function verifyDeviceStorage() {
  const adb = await connectEmulator()
  const paste = clipboardFixture(process.env.LEOPOSTA_TEST_AVD, process.env.LEOPOSTA_TEST_CLIPBOARD_AVD)
  const job = await adb('shell', 'am', 'instrument', '-w', '-e', 'class',
    'org.schwier.leoposta.NetworkJobsTest#catchUpKeepsOnePeriodicNetworkJob',
    'org.schwier.leoposta.test/androidx.test.runner.AndroidJUnitRunner')
  expect(job).toMatch(/^OK \(1 test\)/m)
  const names = new Set(deviceStorageTests.map(id => 'org.schwier.leoposta.' + id.split('.')[0]))
  const output = await adb('shell', 'am', 'instrument', '-w', '-r', '-e', 'class', [...names].join(','),
    ...paste,
    'org.schwier.leoposta.test/androidx.test.runner.AndroidJUnitRunner')
  return verifyStorageResults(output)
}

export async function stopTestApp() {
  const adb = await connectEmulator()
  await adb('shell', 'am', 'force-stop', 'org.schwier.leoposta')
}

export async function cleanupInvite(run: string) {
  expect(run).toMatch(/^[a-f0-9]{16}$/)
  const adb = await connectEmulator()
  const output = await adb('shell', 'am', 'instrument', '-w', '-e', 'class',
    'org.schwier.leoposta.InviteDeviceTest', '-e', 'inviteRun', run, '-e', 'invitePhase', 'cleanup',
    'org.schwier.leoposta.test/androidx.test.runner.AndroidJUnitRunner')
  expect(output).toMatch(/^OK \(1 test\)/m)
}

export async function cleanupRecovery(run: string) {
  expect(run).toMatch(/^[a-f0-9]{16}$/)
  const adb = await connectEmulator()
  const output = await adb('shell', 'am', 'instrument', '-w', '-e', 'class',
    'org.schwier.leoposta.RecoveryDeliveryTest', '-e', 'recoveryRun', run, '-e', 'recoveryPhase', 'cleanup',
    'org.schwier.leoposta.test/androidx.test.runner.AndroidJUnitRunner')
  expect(output).toMatch(/^OK \(1 test\)/m)
  expect(output).toContain('Recovery cleanup passed ' + run + ' pid=')
}

export async function runDevice(test: DeviceTest) {
  const stop = 'disconnectMailOn' in test ? test.disconnectMailOn : undefined
  const cycle = 'reconnect' in test ? test.reconnect : undefined
  const signals = stop ? [stop] : []
  if (cycle) {
    signals.push(cycle.connectOn)
    if ((test.name === 'CopiesDeviceTest' || test.name === 'FolderOrderDeviceTest') && test.reconnect) signals.push(test.reconnect.disconnectOn)
  }
  const routes = test.name === 'StatusDeviceTest' ? [test.port, test.smtp.port, test.dav.port]
    : test.name === 'QueuedDeliveryDeviceTest' ? [test.port, test.smtp.port] : [test.port]
  const cancel = new AbortController()
  const transitions = deviceTransitions(signals, disconnectMail, connectMail)
  const destinations = new Map<string, string>()
  const adb = await connectEmulator(test.observe)
  const dir = await mkdtemp(join(tmpdir(), 'leoposta-device-'))
  const sockets = new Set<Socket>()
  const servers: Server[] = []
  const mapped = new Set<string>()
  async function forward(server: Server, port: string) {
    server.on('connection', socket => {
      sockets.add(socket)
      if (test.name === 'AlertLaunchTest' && port === test.port) test.observe?.accept?.(socket)
      socket.on('close', () => sockets.delete(socket))
    })
    servers.push(server)
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing TLS endpoint')
    const endpoint = 'tcp:' + address.port
    await adb('reverse', '--no-rebind', port, endpoint)
    mapped.add(port)
    destinations.set(port, endpoint)
  }
  function changeSignal() {
    return AbortSignal.any([cancel.signal, AbortSignal.timeout(60_000)])
  }
  async function connectMail() {
    if (!cycle || routes.some(port => mapped.has(port) || !destinations.has(port))) return false
    return changePorts(changeSignal(), routes, async (port: string) => {
      const endpoint = destinations.get(port)
      if (!endpoint) throw Error('Missing relay destination')
      await adb('reverse', '--no-rebind', port, endpoint)
      mapped.add(port)
    }, cycle.inspect)
  }
  async function disconnectMail() {
    if (!('disconnectMailOn' in test) || !routes.every(port => mapped.has(port))) return false
    return changePorts(changeSignal(), routes, async (port: string) => {
      await adb('reverse', '--remove', port)
      if (!mapped.delete(port)) throw Error('Relay was already disconnected')
    })
  }
  try {
    await execute('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
      '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost',
      '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem')])
    const cert = await readFile(join(dir, 'cert.pem'))
    const key = await readFile(join(dir, 'key.pem'))
    const endpoints: Forward[] = [test]
    if ('smtp' in test) endpoints.push(test.smtp)
    if ('dav' in test) endpoints.push(test.dav)
    if ('feed' in test) endpoints.push(test.feed)
    for (const { provider, port } of endpoints) {
      const server = createServer({ cert, key, minVersion: 'TLSv1.2' }, client => {
        const local = connect(provider, '127.0.0.1')
        const observed = test.name === 'InviteDeviceTest' || test.name === 'StatusDeviceTest'
          ? port === test.dav.port : test.name !== 'FeedDeviceTest' || port === test.port
        if (observed) {
          test.observe?.watch(client, local)
        }
        client.on('close', () => local.destroy()).on('error', () => local.destroy())
        local.on('error', () => client.destroy())
        if (test.name === 'KeyboardMailTest' && test.args.includes('browse') && port === test.port) {
          local.pipe(client)
          relaySearch(client, local, 'reject-keyboard-search')
        } else client.pipe(local).pipe(client)
      })
      await forward(server, port)
    }
    if (signals.length) {
      const control = createControlServer({ cert, key, minVersion: 'TLSv1.2' }, (request, response) => {
        const step = request.method === 'POST' && request.url === '/' ? request.headers['x-leoposta-step'] : undefined
        response.once('close', () => {
          if (!response.writableFinished) cancel.abort()
        })
        void transitions.change(step).then(ok => {
          if (response.destroyed) return
          response.writeHead(ok ? 204 : 409, { Connection: 'close' })
          response.end()
        })
      })
      await forward(control, 'tcp:19976')
    }
    const output = await adb('shell', 'am', 'instrument', '-w', '-e', 'class',
      'org.schwier.leoposta.' + test.name, ...test.args, '-e', test.certificate,
      new X509Certificate(cert).raw.toString('base64url'),
      'org.schwier.leoposta.test/androidx.test.runner.AndroidJUnitRunner')
    if (test.name === 'DavFileTest' || test.name === 'PublicImportDeviceTest') expect(output).toMatch(/^OK \(2 tests\)/m)
    else expect(output).toMatch(/^OK \(1 test\)/m)
    expect(await transitions.finish()).toBe(true)
    for (const signal of signals) expect(output).toContain(signal)
    return output
  } finally {
    cancel.abort()
    for (const socket of sockets) socket.destroy()
    for (const server of servers) if (server.listening) server.close()
    try {
      await transitions.finish()
      const results = await Promise.allSettled([...mapped].map(port => adb('reverse', '--remove', port)))
      for (const result of results) if (result.status === 'rejected') throw result.reason
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
}
