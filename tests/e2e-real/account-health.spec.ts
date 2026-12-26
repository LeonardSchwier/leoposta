import { test, expect, TOKEN } from './fixtures'
import { offlineStatus } from './helpers-offline'
import { openPreferences } from './helpers-actions'

const H = { 'x-leoposta-token': TOKEN }

test('Account Health names a broken outgoing server, opens the account settings, and reports it fixed', async ({ app, request, baseURL, user }) => {
  const url = `${baseURL}/api/accounts/${encodeURIComponent(user)}`
  const original = (await (await request.get(`${baseURL}/api/accounts`, { headers: H })).json() as { smtpPort: number }[])[0].smtpPort
  await openPreferences(app, 'Account Health')
  const card = app.getByTestId('health-account')
  await expect(card).toContainText(user)
  await expect(card).toContainText('Sign-in for mail and sending works')

  expect((await request.put(url, { headers: H, data: { smtpPort: 1 } })).status()).toBe(200)
  await card.getByRole('button', { name: 'Check Again' }).click()
  await expect(app.getByTestId('health-smtp')).toContainText('Sending does not work')
  await expect(app.getByTestId('health-smtp')).toContainText('connection refused')
  await app.getByTestId('health-smtp').getByRole('button', { name: 'Account Settings' }).click()
  await expect(app.getByRole('tab', { name: 'Accounts', exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(app.getByRole('dialog', { name: 'Preferences' }).getByLabel('Email', { exact: false }).first()).toHaveValue(user)

  expect((await request.put(url, { headers: H, data: { smtpPort: original } })).status()).toBe(200)
  await app.getByRole('tab', { name: 'Account Health', exact: true }).click()
  await expect(card).toContainText('Sign-in for mail and sending works')
  await expect(app.getByTestId('health-smtp')).toHaveCount(0)
})

test('Account Health resumes a paused account', async ({ app, request, baseURL, user }) => {
  expect((await request.post(`${baseURL}/api/offline/pause`, { headers: H, data: { email: user, paused: true } })).status()).toBe(200)
  await openPreferences(app, 'Account Health')
  await app.getByTestId('health-paused').getByRole('button', { name: 'Resume' }).click()
  await expect(app.getByTestId('health-paused')).toHaveCount(0)
  await expect.poll(async () => (await offlineStatus(request, baseURL!, user) as { paused?: string }).paused).not.toBe('user')
})
