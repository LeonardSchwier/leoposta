import { test, expect } from './fixtures'
import { openMessage } from './helpers-reading'

test('a mailto: link in a mail opens Leoposta\'s own Compose with recipient, subject and body only: never a file, never another program', async ({ app, mailbox }) => {
  await mailbox.seed('INBOX', [{
    subject: 'Please write back',
    html: '<p><a href="mailto:erika@example.test?subject=Re%3A%20Hello&body=Hi%20there&cc=max@example.test&attach=/home/erika/.ssh/id_rsa&attachment=file:///etc/passwd">Write to Erika</a></p>'
  }])
  const popups: string[] = []
  app.context().on('page', (p) => popups.push(p.url()))
  const content = await openMessage(app, 'Please write back')
  await content.getByText('Write to Erika').click()

  const compose = app.getByRole('dialog', { name: 'Compose message' })
  await expect(compose).toBeVisible()
  await expect(app.locator('#compose-subject')).toHaveValue('Re: Hello')
  await expect(app.locator('#compose-body')).toHaveValue(/Hi there/)
  await expect(compose.getByRole('textbox', { name: 'To' })).toHaveValue(/erika@example.test/)
  await expect(compose.getByRole('textbox', { name: 'Cc' })).toHaveValue(/max@example.test/)
  await expect(compose.locator('.attachment-chips .chip, .attachment-chip')).toHaveCount(0)
  await expect(compose).not.toContainText('id_rsa')
  await expect(compose).not.toContainText('passwd')
  expect(popups, 'no window or program was opened for the mailto link').toEqual([])
})
