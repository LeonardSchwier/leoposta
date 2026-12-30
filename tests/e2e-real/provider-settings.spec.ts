import http from 'node:http'
import { test, expect, IMAP_PORT, SMTP_PORT, PASSWORD, TOKEN, Mailbox, uniqueUser } from './fixtures'
import { autoconfigPort } from './stateDir'
import { openPreferences } from './helpers-actions'

const server = (element: string, type: string, host: string, port: number, socket: string) =>
  `<${element} type="${type}"><hostname>${host}</hostname><port>${port}</port><socketType>${socket}</socketType><username>%EMAILLOCALPART%</username></${element}>`

let database: http.Server
const asked: string[] = []

test.beforeAll(async () => {
  database = http.createServer((req, res) => {
    asked.push(req.url ?? '')
    if (req.url !== '/v1.1/example.test') { res.writeHead(404).end(); return }
    res.end(`<clientConfig><emailProvider id="example.test">${server('incomingServer', 'imap', 'imap.example.test', 993, 'SSL')}${server('outgoingServer', 'smtp', 'smtp.example.net', 587, 'STARTTLS')}</emailProvider></clientConfig>`)
  })
  await new Promise<void>((resolve) => database.listen(autoconfigPort(), '127.0.0.1', resolve))
})

test.afterAll(async () => { await new Promise((resolve) => database.close(resolve)) })

test('a new account gets its servers looked up by domain, and saves with what the form shows', async ({ app, request, baseURL }) => {
  const email = uniqueUser('lookup')
  const mailbox = uniqueUser('login')
  await new Mailbox(mailbox).with(async () => {})
  await openPreferences(app, 'Accounts')
  const lookUp = app.getByRole('button', { name: 'Look Up Server Settings' })

  await app.locator('#acct-email').fill('erika@nothing.invalid')
  await lookUp.click()
  await expect(app.getByText('No settings were found.')).toBeVisible()

  await app.locator('#acct-email').fill(email)
  await lookUp.click()
  await expect(app.locator('#imap-host')).toHaveValue('imap.example.test')
  await app.locator('#acct-email').fill('erika@other.invalid')
  await expect(app.locator('#imap-host')).toHaveValue('imap.example.com')
  await expect(app.locator('#smtp-host')).toHaveValue('smtp.example.com')
  await expect(app.locator('#acct-login')).toHaveCount(0)

  await app.locator('#acct-email').fill(email)
  await expect(app.getByText('No settings were found.')).toHaveCount(0)
  await lookUp.click()
  await expect(app.locator('#imap-host')).toHaveValue('imap.example.test')
  await expect(app.locator('#imap-port')).toHaveValue('993')
  await expect(app.getByLabel('IMAP SSL/TLS')).toBeChecked()
  await expect(app.locator('#smtp-host')).toHaveValue('smtp.example.net')
  await expect(app.locator('#smtp-port')).toHaveValue('587')
  await expect(app.getByLabel('SMTP SSL/TLS')).not.toBeChecked()
  await expect(app.getByRole('alert').filter({ hasText: 'smtp.example.net is outside your mail domain' })).toBeVisible()
  await expect(app.locator('#acct-login')).toHaveValue(email.split('@')[0])
  expect(asked.every((url) => !url.includes('@') && !url.includes('%40'))).toBe(true)

  await app.locator('#acct-login').fill(mailbox)
  await app.locator('#imap-host').fill('127.0.0.1')
  await app.locator('#imap-port').fill(String(IMAP_PORT))
  await app.getByLabel('IMAP SSL/TLS').uncheck()
  await app.locator('#smtp-host').fill('127.0.0.1')
  await app.locator('#smtp-port').fill(String(SMTP_PORT))
  await app.locator('#acct-pass').fill(PASSWORD)
  await app.getByRole('button', { name: 'Add account' }).click()
  await expect.poll(async () => {
    const list = await (await request.get(`${baseURL}/api/accounts`, { headers: { 'x-leoposta-token': TOKEN } })).json()
    const added = list.find((a: { email: string }) => a.email === email)
    return added && [added.imapUser, added.smtpUser]
  }).toEqual([mailbox, mailbox])
})

test('editing the same address during a lookup keeps its saved servers', async ({ app, user }) => {
  await openPreferences(app, 'Accounts')
  await app.locator('#acct-email').fill(user)
  let resume!: () => void
  const editing = new Promise<void>((resolve) => { resume = resolve })
  await app.route('**/api/autoconfig', async (route) => {
    const response = await route.fetch()
    await editing
    await route.fulfill({ response })
  })
  const finished = app.waitForResponse('**/api/autoconfig')
  await app.getByRole('button', { name: 'Look Up Server Settings' }).click()
  await app.getByRole('button', { name: 'Edit ' + user, exact: true }).click()
  await expect(app.locator('#acct-email')).toBeDisabled()
  resume()
  await finished
  await expect(app.locator('#imap-host')).toHaveValue('127.0.0.1')
  await expect(app.locator('#imap-port')).toHaveValue(String(IMAP_PORT))
})
