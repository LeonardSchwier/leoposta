import { test, expect } from './fixtures'
import { expectList } from './helpers-folders'

test.use({ allowApiErrors: [[/\/api\/idle\?\S* -> 500 suspended/, /status of 500/], { scope: 'test' }] })

test('after the new-mail stream was refused while the computer slept, new mail appears when the window becomes visible again and later mail arrives live', async ({ app, mailbox }) => {
  test.setTimeout(90_000)
  await mailbox.seed('INBOX', [{ subject: 'Before the sleep', text: 'Old mail.', date: new Date(Date.UTC(2026, 11, 1, 10)) }])

  let refused = 0
  await app.route('**/api/idle**', (route) => {
    refused += 1
    return route.fulfill({ status: 500, contentType: 'text/plain', body: 'suspended' })
  })
  await app.reload()
  await expectList(app, ['Before the sleep'])
  await expect.poll(() => refused, { timeout: 30_000 }).toBeGreaterThan(0)
  await app.unroute('**/api/idle**')

  await mailbox.seed('INBOX', [{ subject: 'Arrived during the sleep', text: 'New mail.', date: new Date(Date.UTC(2026, 11, 2, 10)) }])
  await app.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expectList(app, ['Arrived during the sleep', 'Before the sleep'])

  await mailbox.seed('INBOX', [{ subject: 'Pushed after the resume', text: 'Live mail.', date: new Date(Date.UTC(2026, 11, 3, 10)) }])
  await expectList(app, ['Pushed after the resume', 'Arrived during the sleep', 'Before the sleep'])
})
