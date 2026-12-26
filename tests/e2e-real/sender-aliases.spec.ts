import { test, expect } from './fixtures'
import { openMailbox, openPreferences, row } from './helpers-actions'
import { newRecipient, openCompose } from './helpers-sending'

test('an alias is added, chosen as sender, and a reply goes out from the address the mail was sent to', async ({ app, mailbox, user }) => {
  const alias = `shop-${user}`
  await openPreferences(app, 'Accounts')
  await app.getByRole('button', { name: `Edit ${user}` }).click()
  await app.getByLabel('Other addresses, one per line').fill(`Muster Shop <${alias}>`)
  await app.getByRole('button', { name: 'Update', exact: true }).click()
  await expect(app.getByLabel('Other addresses, one per line')).toHaveValue('')
  await app.keyboard.press('Escape')

  const rcptBox = await newRecipient()
  const rcpt = rcptBox.email
  const compose = app.locator('.modal.compose')
  await openCompose(app)
  await compose.getByLabel('From').selectOption(alias)
  await compose.locator('#compose-to').fill(rcpt)
  await compose.locator('#compose-subject').fill('From the shop')
  await compose.locator('#compose-body').fill('hello')
  await compose.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(compose).toHaveCount(0)
  await rcptBox.waitFor('INBOX', (m) => m.some((x) => x.subject === 'From the shop' && x.from === alias))

  await mailbox.seed('INBOX', [{ subject: 'To the shop', from: rcpt, to: alias, text: 'order' }])
  await openMailbox(app, 'Inbox')
  await row(app, 'To the shop').locator('.message-subject').click()
  await app.locator('.message-view').getByRole('button', { name: 'Reply', exact: true }).click()
  await expect(compose.getByLabel('From')).toHaveValue(alias)
})
