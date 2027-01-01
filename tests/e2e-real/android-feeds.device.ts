import { test, expect } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { requireDeviceStack, runDevice } from './android-device'
import { observeDav } from './android-dav-observer'
import { Dav, ics } from './dav'
import { DAV_PORT } from './fixtures'
import contract from '../../docs/contracts/calendar-subscriptions.json' with { type: 'json' }

test('Android confirms a read-only calendar, retries an incomplete download, renames, refreshes on the hour and removes the saved copy', async () => {
  await exercise('refresh')
})

test('Android fills ten calendar subscriptions, prevents an eleventh download and restores the form after removal', async () => {
  await exercise('capacity')
})

async function exercise(mode: 'refresh' | 'capacity') {
  requireDeviceStack()
  const pin = process.env.LEOPOSTA_TEST_PIN ?? ''
  if (!/^[0-9]{6}$/.test(pin)) throw new Error('Set the six-digit disposable emulator PIN')
  const run = randomBytes(8).toString('hex')
  const dav = new Dav('feed-' + run)
  const folder = await dav.mkcalendar('schedule', 'Schedule')
  expect(await dav.list(folder)).toEqual({})
  const day = contract.day.replaceAll('-', '')
  const next = new Date(Date.parse(contract.day + 'T00:00:00Z') + 86_400_000).toISOString().slice(0, 10).replaceAll('-', '')
  function calendar(title: string, extra = false) {
    const daily = ics(contract.uid, ['SUMMARY:' + title, 'DTSTART;VALUE=DATE:' + day, 'DTEND;VALUE=DATE:' + next])
    if (!extra) return daily
    const previous = new Date(Date.parse(contract.day + 'T00:00:00Z'))
    previous.setUTCMonth(previous.getUTCMonth() - 1)
    const anchor = previous.toISOString().slice(0, 10).replaceAll('-', '')
    return daily.replace('END:VCALENDAR', ['BEGIN:VEVENT', 'UID:extra', 'SUMMARY:Additional visit',
      'DTSTART:' + anchor + 'T090000', 'RDATE:' + next + 'T150000', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n'))
  }
  const replies = mode === 'capacity'
    ? [contract.named]
    : [contract.invalid, calendar(contract.first), calendar(contract.second, true), contract.invalid, 'BEGIN:VCALENDAR\r\n']
  let interrupted = false
  const requests: number[] = []
  const controller = createServer((request, response) => {
    const index = requests.length
    const accepted = request.method === 'GET' && request.url === contract.path &&
      request.headers.host === 'localhost:19968' && !request.headers.authorization &&
      !request.headers['proxy-authorization'] && !request.headers.cookie && index < replies.length
    requests.push(accepted ? 200 : 400)
    response.writeHead(accepted ? 200 : 400, { 'Content-Type': 'text/calendar; charset=utf-8', Connection: 'close' })
    if (accepted && index === 4) {
      response.once('close', () => { interrupted = !response.writableEnded })
      response.write(replies[index])
    } else response.end(accepted ? replies[index] : '')
  })
  const observe = observeDav()
  const capacityArgs = mode === 'capacity' ? ['-e', 'feedCapacity', 'true'] : []
  const data = Buffer.from(JSON.stringify(contract)).toString('base64url')
  try {
    controller.listen(0, '127.0.0.1')
    await once(controller, 'listening')
    const address = controller.address()
    if (!address || typeof address === 'string') throw Error('Calendar provider did not bind on loopback')
    const output = await runDevice({
      name: 'FeedDeviceTest', provider: DAV_PORT, port: 'tcp:19969', certificate: 'feedCert',
      feed: { provider: address.port, port: 'tcp:19968' },
      args: ['-e', 'feedRun', run, '-e', 'feedPin', pin, '-e', 'feedData', data, ...capacityArgs],
      observe,
    })
    const marker = mode === 'capacity' ? 'Verified calendar capacity ' : 'Verified calendar subscription '
    expect(output).toContain(marker + run)
    expect(requests).toEqual(mode === 'capacity' ? [200] : [200, 200, 200, 200, 200])
    if (mode === 'refresh') await expect.poll(() => interrupted).toBe(true)
    observe.verify()
    expect(await dav.list(folder)).toEqual({})
  } finally {
    if (controller.listening) {
      const closed = once(controller, 'close')
      controller.close()
      controller.closeAllConnections()
      await closed
    }
  }
}
