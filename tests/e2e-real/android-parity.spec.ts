import { test, expect } from './fixtures'
import {
  envelopesFor, fillMessage, newRecipient, sendAndClose,
  sentPath, typeRecipients, unique, waitParsed
} from './helpers-sending'

test('phone width sends a single message and preserves the Sent identity', async ({ app, mailbox }) => {
  await app.setViewportSize({ width: 393, height: 852 })
  const recipient = await newRecipient()
  const subject = unique('Mobile Grüße')
  await app.getByRole('button', { name: 'New Message', exact: true }).click()
  await typeRecipients(app, 'to', recipient.email)
  await fillMessage(app, subject, 'Bis morgen.')
  await sendAndClose(app)
  const [delivered] = await waitParsed(recipient, 'INBOX')
  expect(delivered.subject).toBe(subject)
  expect(delivered.text?.trim()).toBe('Bis morgen.')
  await sentPath(mailbox)
  const [copy] = await waitParsed(mailbox, 'Sent')
  expect(delivered.messageId).toBeTruthy()
  expect(copy.messageId).toBe(delivered.messageId)
  expect(await envelopesFor(subject)).toHaveLength(1)
})
