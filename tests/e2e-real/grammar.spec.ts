import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { test, expect, TOKEN } from './fixtures'
import { openCompose, typeRecipients, fillMessage, sendAndClose, waitParsed, newRecipient, unique } from './helpers-sending'
import { openPreferences } from './helpers-actions'

interface Seen { url: string, form: Record<string, string> }

function startFakeLanguageTool(seen: Seen[]): Promise<http.Server> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let raw = ''
      req.on('data', (c) => { raw += c })
      req.on('end', () => {
        const form = Object.fromEntries(new URLSearchParams(raw))
        seen.push({ url: req.url ?? '', form })
        const at = (form.text ?? '').indexOf('He go')
        const matches = at < 0 ? [] : [{ offset: at + 3, length: 2, message: 'Possible agreement error: use "goes".', replacements: [{ value: 'goes' }], rule: { id: 'SUBJECT_VERB' } }]
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ matches }))
      })
    })
    server.listen(0, '127.0.0.1', () => resolve(server))
  })
}

const stop = (s: http.Server) => new Promise<void>((resolve) => { s.closeAllConnections(); s.close(() => resolve()) })

test.describe('grammar check (LanguageTool on 127.0.0.1)', () => {
  test.use({ allowApiErrors: [['POST /api/grammar/check -> 503', /status of 503/], { scope: 'test' }] })

  test('off by default; with the switch on a mistake shows a hint, sending is never blocked, a stopped server is said once', async ({ app, request, baseURL, mailbox }) => {
    void mailbox
    const seen: Seen[] = []
    const lt = await startFakeLanguageTool(seen)
    const port = (lt.address() as AddressInfo).port
    let stopped = false
    try {
      const prefs = async () => (await request.get(`${baseURL}/api/preferences`, { headers: { 'x-leoposta-token': TOKEN } })).json()
      expect(await prefs()).toMatchObject({ grammarCheck: false, grammarPort: 8081 })

      await openCompose(app)
      await expect(app.getByTestId('grammar')).toHaveCount(0)
      await app.getByRole('button', { name: 'Close compose (Esc)' }).click()

      await openPreferences(app, 'General')
      await app.getByLabel('Check grammar with LanguageTool').check()
      await expect.poll(async () => (await prefs()).grammarCheck).toBe(true)
      const port$ = app.getByLabel('LanguageTool port')
      await expect(port$).toBeEnabled()
      await port$.fill(String(port))
      await port$.blur()
      await expect.poll(async () => (await prefs()).grammarPort).toBe(port)
      await app.getByRole('button', { name: 'Close preferences' }).click()

      const rcpt = await newRecipient('gr')
      const subject = unique('Grammar')
      await openCompose(app)
      await typeRecipients(app, 'to', rcpt.email)
      await fillMessage(app, subject, 'He go home.\n')
      await app.getByRole('button', { name: 'Check grammar' }).click()
      const hint = app.getByTestId('grammar-hint')
      await expect(hint).toHaveCount(1)
      await expect(hint).toContainText('go')
      await expect(hint).toContainText('Possible agreement error')
      await expect(hint).toContainText('goes')
      expect(await hint.evaluate((el) => getComputedStyle(el).textDecorationLine)).toBe('none')
      expect(seen.length).toBeGreaterThan(0)
      for (const s of seen) {
        expect(s.url).toBe('/v2/check')
        expect(Object.keys(s.form).sort()).toEqual(['language', 'text'])
        expect(s.form.text).toContain('He go home.')
        expect(s.form.text).not.toContain(rcpt.email)
        expect(s.form.text).not.toContain(subject)
      }

      await stop(lt)
      stopped = true
      await app.getByRole('button', { name: 'Check grammar' }).click()
      const notice = app.getByTestId('grammar-notice')
      await expect(notice).toContainText(`No LanguageTool server is running on 127.0.0.1:${port}`)
      await expect(app.getByTestId('grammar-hint')).toHaveCount(0)
      await app.locator('#compose-body').focus()
      await app.locator('#compose-subject').focus()
      await app.locator('#compose-body').focus()
      await app.locator('#compose-subject').focus()
      await expect(notice).toHaveCount(1)

      await sendAndClose(app)
      const [m] = await waitParsed(rcpt, 'INBOX')
      expect(m.subject).toBe(subject)
      expect(m.text).toContain('He go home.')
    } finally {
      if (!stopped) await stop(lt)
    }
  })
})
