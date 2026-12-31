import { expect, test } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import order from '../../docs/contracts/mailbox-order.json' with { type: 'json' }
import { requireDeviceStack, runDevice } from './android-device'
import { IMAP_PORT, Mailbox, mbox } from './fixtures'

async function exercise(cache: boolean) {
  requireDeviceStack()
  const pin = process.env.LEOPOSTA_TEST_PIN ?? ''
  if (!/^[0-9]{6}$/.test(pin)) throw Error('Set the six-digit disposable emulator PIN')
  const run = randomBytes(8).toString('hex')
  const mailbox = new Mailbox('order-' + run + '@example.test')
  const subjects = Array.from({ length: order.count }, (_, i) => order.subject + (i + 1))
  const flags = (i: number) => i % 2 ? ['\\Seen'] : ['\\Flagged']
  await mailbox.seed('INBOX', subjects.map((subject, i) => ({
    subject, text: subject, date: new Date(Date.parse(order.firstDay + 'T00:00:00Z') + i * 86_400_000),
    flags: flags(i)
  })))
  const snapshot = async () => mailbox.with(async client => {
    const lock = await client.getMailboxLock(mbox('INBOX'))
    try {
      if (!client.mailbox) throw Error('Missing inbox')
      const validity = String(client.mailbox.uidValidity)
      const rows = []
      for await (const row of client.fetch('1:*', { uid: true, envelope: true, flags: true })) {
        rows.push({ uid: row.uid, subject: row.envelope?.subject, flags: [...(row.flags ?? [])].sort() })
      }
      return { validity, next: client.mailbox.uidNext, rows }
    } finally {
      lock.release()
    }
  })
  const before = await snapshot()
  expect(before.rows.map(row => row.subject)).toEqual(subjects)
  expect(before.rows.map(row => row.flags)).toEqual(subjects.map((_, i) => flags(i)))
  const uids = before.rows.map(row => row.uid)
  expect(new Set(uids).size).toBe(order.count)
  const contract = Buffer.from(JSON.stringify({ ...order, validity: before.validity, uids, next: before.next })).toString('base64url')
  const delivery = order.subject + (order.count + 1)
  const target = before.rows.find(row => row.subject === order.subject + 60)
  if (!target) throw Error('Missing overlapping message')
  expect(target.flags).toEqual(['\\Seen'])
  const expected = cache ? {
    validity: before.validity,
    next: before.next + 1,
    rows: [
      ...before.rows.map(row => row.uid === target.uid ? { ...row, flags: ['\\Flagged', '\\Seen'] } : row),
      { uid: before.next, subject: delivery, flags: [] }
    ]
  } : before
  const output = await runDevice({
    name: 'FolderOrderDeviceTest', provider: IMAP_PORT, port: 'tcp:19977', certificate: 'orderCert',
    disconnectMailOn: cache ? 'Disconnect order IMAP ' + run : undefined,
    reconnect: cache ? {
      connectOn: 'Reconnect order IMAP ' + run,
      disconnectOn: 'Disconnect order again ' + run,
      inspect: async signal => {
        expect(await snapshot()).toEqual(before)
        signal.throwIfAborted()
        await mailbox.with(async client => {
          signal.throwIfAborted()
          const lock = await client.getMailboxLock(mbox('INBOX'))
          try {
            if (!client.mailbox || String(client.mailbox.uidValidity) !== before.validity) throw Error('Inbox changed')
            signal.throwIfAborted()
            await client.messageFlagsAdd([target.uid], ['\\Flagged'], { uid: true })
          } finally {
            lock.release()
          }
        })
        signal.throwIfAborted()
        await mailbox.seed('INBOX', [{
          subject: delivery, text: delivery, date: new Date(Date.parse(order.firstDay + 'T00:00:00Z') + order.count * 86_400_000)
        }])
        signal.throwIfAborted()
        expect(await snapshot()).toEqual(expected)
      }
    } : undefined,
    args: ['-e', 'orderMode', cache ? 'cache' : 'pages', '-e', 'orderRun', run, '-e', 'orderPin', pin, '-e', 'orderData', contract]
  })
  expect(output).toContain((cache ? 'Verified offline folder order ' : 'Verified folder order ') + run)
  if (cache) expect(output).toContain('Verified cached launch ' + run)
  expect(await snapshot()).toEqual(expected)
}

test('Android switches a 125-message inbox between newest and oldest first and pages both ways without changing flags', async () => {
  await exercise(false)
})

test('Android keeps the newest 100 messages after offline paging fails and shows the refreshed star in both folder orders', async () => {
  await exercise(true)
})
