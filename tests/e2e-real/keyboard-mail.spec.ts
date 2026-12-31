import { test, expect } from './fixtures'
import { addrs, newRecipient, openMessage, typeRecipients, unique, waitParsed, waitSeeded } from './helpers-sending'

test('N and R accept ordinary typing and Ctrl+Enter delivers one new message and one threaded reply', async ({ app, mailbox, user }) => {
  const recipient = await newRecipient('keys')
  const question = unique('Keyboard question')
  const original = '<keyboard-question@example.test>'
  const root = '<keyboard-root@example.test>'
  await mailbox.seed('INBOX', [{
    from: `Erika Muster <${recipient.email}>`, subject: question, text: 'Original request',
    messageId: original, references: root,
  }])
  await app.reload()
  await expect(app.locator('.message-list').getByText(question, { exact: true })).toBeVisible()
  const compose = app.locator('.modal.compose')
  const subject = compose.locator('#compose-subject')
  const body = compose.locator('#compose-body')
  const send = async (text: string) => {
    await body.pressSequentially(text)
    await expect.poll(async () => (await body.inputValue()).startsWith(text)).toBe(true)
    await body.press('Control+Enter')
    await expect(compose).toHaveCount(0, { timeout: 30_000 })
  }

  await app.keyboard.press('n')
  await waitSeeded(app)
  await typeRecipients(app, 'to', recipient.email)
  const title = unique('Keyboard note')
  await subject.pressSequentially(title)
  await expect(subject).toHaveValue(title)
  const note = 'can j and k move here?'
  await send(note)
  const [delivered] = await waitParsed(recipient, 'INBOX')
  expect(delivered.subject).toBe(title)
  expect(delivered.text?.trim()).toBe(note)
  expect(addrs(delivered.to)).toEqual([recipient.email])
  expect(delivered.inReplyTo).toBeUndefined()

  await openMessage(app, question)
  await mailbox.waitFor('INBOX', messages => messages.length === 1 && messages[0].flags.includes('\\Seen'))
  await app.keyboard.press('r')
  await waitSeeded(app)
  await expect(compose.locator('#compose-to')).toHaveValue(`Erika Muster <${recipient.email}>`)
  await expect(subject).toHaveValue(`Re: ${question}`)
  await expect(body).toHaveValue(/> Original request/)
  await expect(body).toBeFocused()
  const answer = 'reply using a d s u v?'
  await send(answer)

  const inbox = await waitParsed(recipient, 'INBOX', 2)
  const sent = await waitParsed(mailbox, 'Sent', 2)
  for (const messages of [inbox, sent]) {
    expect(messages).toHaveLength(2)
    expect(messages.map(message => message.subject).sort()).toEqual([title, `Re: ${question}`].sort())
    const reply = messages.find(message => message.subject === `Re: ${question}`)!
    expect(addrs(reply.from)).toEqual([user])
    expect(addrs(reply.to)).toEqual([recipient.email])
    expect(reply.inReplyTo).toBe(original)
    expect(reply.references).toEqual([root, original])
    expect(reply.text).toContain(answer)
    expect(reply.text).toContain('> Original request')
  }
  expect((await mailbox.messages('INBOX')).map(message => message.subject)).toEqual([question])
})

test('Shift+ArrowDown and Shift+ArrowUp extend selection and S stars only the selected IMAP messages', async ({ app, mailbox }) => {
  const subjects = ['First note', 'Second note', 'Third note', 'Last note']
  const now = Date.now()
  await mailbox.seed('INBOX', subjects.map((subject, index) => ({
    subject, text: subject, date: new Date(now - index * 60_000),
  })))
  await app.reload()
  await expect(app.locator('.message-row .message-subject')).toHaveText(subjects)
  await app.keyboard.press('j')
  await expect(app.locator('.message-view .message-subject')).toHaveText(subjects[0])
  await app.keyboard.press('j')
  await expect(app.locator('.message-view .message-subject')).toHaveText(subjects[1])
  const selected = app.locator('.message-row.selected .message-subject')
  await app.keyboard.press('Shift+ArrowDown')
  await expect(selected).toHaveText(subjects.slice(1, 3))
  await app.keyboard.press('Shift+ArrowUp')
  await expect(selected).toHaveText([subjects[1]])
  await app.keyboard.press('Shift+ArrowUp')
  await expect(selected).toHaveText(subjects.slice(0, 2))

  const stars = async () => {
    const messages = await mailbox.messages('INBOX')
    return {
      subjects: messages.map(message => message.subject).sort(),
      starred: messages.filter(message => message.flags.includes('\\Flagged')).map(message => message.subject).sort(),
    }
  }
  const all = [...subjects].sort()
  expect(await stars()).toEqual({ subjects: all, starred: [] })
  await app.keyboard.press('s')
  await expect.poll(stars).toEqual({ subjects: all, starred: subjects.slice(0, 2).sort() })
})

test('slash finds a To recipient without matching Cc and the palette runs a filtered command', async ({ app, mailbox }) => {
  const route = 'route-only@example.test'
  await mailbox.seed('INBOX', [
    { subject: 'Carbon only', cc: route, text: 'Notes for review' },
    { subject: 'Recipient only', to: route, text: 'Notes for review' },
  ])
  await app.reload()
  const subjects = app.locator('.message-row .message-subject')
  await expect(subjects).toHaveCount(2)
  await app.keyboard.press('/')
  const field = app.locator('[data-search-input]')
  await expect(field).toBeFocused()
  await field.fill(route)
  await expect(subjects).toHaveText(['Recipient only'])
  await field.press('Escape')
  await expect(subjects).toHaveCount(2)
  await app.keyboard.press('Control+k')
  const palette = app.locator('.palette .palette-input')
  await expect(palette).toBeFocused()
  await palette.fill('Keyboard Shortcuts')
  await expect(app.locator('.palette-item').first()).toContainText('Keyboard Shortcuts')
  await palette.press('Enter')
  const help = app.getByRole('dialog', { name: 'Keyboard Shortcuts' })
  await expect(help).toBeVisible()
  await app.keyboard.press('Escape')
  await expect(help).toHaveCount(0)
  const messages = await mailbox.messages('INBOX')
  expect(messages.map(message => message.subject).sort()).toEqual(['Carbon only', 'Recipient only'])
  expect(messages.some(message => message.flags.includes('\\Seen'))).toBe(false)
})
