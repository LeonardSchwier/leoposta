import http from 'node:http'
import { test, expect, smtpLog, TOKEN } from './fixtures'

function raw(baseURL: string, path: string, headers: Record<string, string>, method = 'GET', body?: string) {
  const u = new URL(baseURL)
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string }>((resolve, reject) => {
    const req = http.request({ host: u.hostname, port: Number(u.port), path, method, headers }, (res) => {
      let text = ''
      res.on('data', (c) => (text += c))
      res.on('end', () => resolve({ status: res.statusCode || 0, headers: res.headers, text }))
    })
    req.on('error', reject)
    if (body) req.write(body)
    req.end()
  })
}

test('DNS rebinding: a foreign Host header reaches neither the bundle nor the API', async ({ baseURL }) => {
  const host = { host: `rebind.attacker.example:${new URL(baseURL!).port}` }
  const doc = await raw(baseURL!, '/', host)
  expect(doc.status).toBe(403)
  const api = await raw(baseURL!, '/api/accounts', { ...host, 'x-leoposta-token': TOKEN })
  expect(api.status).toBe(403)
  expect(JSON.parse(api.text)).toEqual({ error: 'host_not_allowed' })
  expect((await raw(baseURL!, '/api/accounts', { 'x-leoposta-token': TOKEN })).status).toBe(200)
})

test('a page on localhost:3000 is not trusted with the token or the API', async ({ baseURL }) => {
  const origin = { origin: 'http://localhost:3000' }
  const doc = await raw(baseURL!, '/', origin)
  expect(doc.status).toBe(403)
  expect(doc.headers['access-control-allow-origin']).toBeUndefined()
  const post = await raw(baseURL!, '/api/accounts', { ...origin, 'x-leoposta-token': TOKEN, 'content-type': 'application/json' }, 'POST', JSON.stringify({ email: 'evil@example.test' }))
  expect(post.status).toBe(403)
})

test('the app is served with a strict CSP and still works under it', async ({ app, mailbox, baseURL }) => {
  const doc = await raw(baseURL!, '/', {})
  const csp = String(doc.headers['content-security-policy'] || '')
  expect(doc.headers['x-content-type-options']).toBe('nosniff')
  expect(doc.headers['cross-origin-resource-policy']).toBe('same-origin')
  expect(csp).toContain("script-src 'self'")
  expect(csp).toContain("object-src 'none'")
  expect(csp).toContain("frame-ancestors 'none'")
  await mailbox.seed('INBOX', [{ subject: 'CSP check', html: '<p>Rendered <b>under</b> the CSP</p>' }])
  await app.reload()
  await app.getByText('CSP check').first().click({ position: { x: 2, y: 2 } })
  await expect(app.locator('.message-content').getByText('under')).toBeVisible()
})

test('a file path or URL in place of mail text is refused by send and drafts', async ({ account, user, mailbox, baseURL }) => {
  void account
  const headers = { 'x-leoposta-token': TOKEN, 'x-account': user, 'content-type': 'application/json' }
  const subject = `file-read ${Date.now()}`
  const hostile = [
    { body: { path: '/etc/passwd' } },
    { bodyHtml: { path: '/etc/passwd' } },
    { attachments: [{ filename: 'a.txt', content: { path: '/etc/passwd' } }] },
    { attachments: [{ filename: 'a.txt', content: { href: `${baseURL}/api/health` } }] }
  ]
  for (const fields of hostile) {
    for (const path of ['/api/send', '/api/drafts']) {
      const res = await raw(baseURL!, path, headers, 'POST', JSON.stringify({ to: [user], subject, ...fields }))
      expect(res.status).toBe(400)
      expect(JSON.parse(res.text).error).toContain('must be text')
    }
  }
  expect(smtpLog().filter((m) => m.raw.includes(subject))).toHaveLength(0)
  const appeared = await mailbox.with(async (c) => {
    let found = 0
    for (const box of await c.list()) {
      const lock = await c.getMailboxLock(box.path)
      try { found += ((await c.search({ header: { subject } })) || []).length } finally { lock.release() }
    }
    return found
  })
  expect(appeared).toBe(0)
})
