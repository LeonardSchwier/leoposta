import http from 'node:http'
import * as openpgp from 'openpgp'
import { test, expect, uniqueUser } from './fixtures'
import { keyLookupPort } from './stateDir'
import { openPreferences } from './helpers-actions'

const known = uniqueUser('pub')
const asked: string[] = []
let server: http.Server

test.beforeAll(async () => {
  const { publicKey } = await openpgp.generateKey({ userIDs: [{ email: known }], format: 'armored' })
  server = http.createServer((req, res) => {
    asked.push(decodeURIComponent(req.url ?? ''))
    if (decodeURIComponent(req.url ?? '') !== `/by-email/${known}`) { res.writeHead(404).end(); return }
    res.end(publicKey)
  })
  await new Promise<void>((resolve) => server.listen(keyLookupPort(), '127.0.0.1', resolve))
})

test.afterAll(async () => { await new Promise((resolve) => server.close(resolve)) })

test('a missing key is searched online only after the switch is on and the button pressed', async ({ app, request, baseURL }) => {
  const compose = app.locator('.modal.compose')
  const openDraft = async () => {
    await app.locator('.compose-btn').click()
    await compose.locator('#compose-to').fill(known)
    await compose.getByLabel('Encrypt').check()
    await expect(compose.getByTestId('pgp-missing')).toContainText(known)
  }
  await openDraft()
  await expect(compose.getByRole('button', { name: 'Search online' })).toHaveCount(0)
  await app.keyboard.press('Escape')
  await compose.getByRole('button', { name: 'Discard' }).click()

  await openPreferences(app, 'Privacy & Safety')
  await app.getByLabel('Search for OpenPGP keys online').check()
  await app.keyboard.press('Escape')
  await openDraft()
  expect(asked).toEqual([])
  await compose.getByRole('button', { name: 'Search online' }).click()
  await expect(compose.locator('.pgp-found')).toContainText('from key server')
  await expect(compose.getByTestId('pgp-missing')).toHaveCount(0)
  const stored = await (await request.get(`${baseURL}/api/pgp/publics`, { headers: { 'x-leoposta-token': 'e2e-real-token' } })).json()
  expect(JSON.stringify(stored)).toContain(known)
})
