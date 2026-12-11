import { test, expect } from './fixtures'
import { appendRaw, openMessage, rawMessage } from './helpers-reading'

test('API rate limit: normal use is never throttled, a burst of wrong tokens gets 429 with Retry-After, the app keeps working', async ({ app, mailbox, user, request, baseURL }) => {
  const subjects = Array.from({ length: 6 }, (_, i) => `Rate mail ${i + 1}`)
  await appendRaw(mailbox, 'INBOX', subjects.map((subject) => rawMessage({ self: user, subject, body: `Body of ${subject}` })))
  await app.reload()

  for (const subject of subjects) {
    await openMessage(app, subject, { reload: false })
    await expect(app.locator('.message-content')).toContainText(`Body of ${subject}`)
  }

  const codes: number[] = []
  let limited: { retryAfter: string | undefined; error: string } | null = null
  for (let i = 0; i < 40; i++) {
    const res = await request.get(`${baseURL}/api/accounts`, { headers: { 'x-leoposta-token': `wrong-${i}` } })
    codes.push(res.status())
    if (res.status() === 429 && !limited) {
      limited = { retryAfter: res.headers()['retry-after'], error: (await res.json()).error }
    }
  }
  expect(codes.filter((c) => c === 401).length).toBeGreaterThan(0)
  expect(codes.filter((c) => c === 429).length).toBeGreaterThan(0)
  expect(codes.every((c) => c === 401 || c === 429)).toBe(true)
  expect(Number(limited?.retryAfter)).toBeGreaterThan(0)
  expect(limited?.error).toMatch(/^Too many requests\. Wait \d+ seconds and try again\.$/)

  await app.reload()
  await expect(app.locator('.sidebar')).toBeVisible()
  await openMessage(app, subjects[0], { reload: false })
  await expect(app.locator('.message-content')).toContainText(`Body of ${subjects[0]}`)
})
