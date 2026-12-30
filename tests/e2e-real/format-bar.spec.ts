import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'
import { openMailbox, row } from './helpers-actions'
import { fillMessage, newRecipient, openCompose, sendAndClose, typeRecipients, unique, waitParsed } from './helpers-sending'

const select = (page: Page, word: string) => page.locator('#compose-body').evaluate((el, text) => {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const at = node.textContent!.indexOf(text)
    if (at < 0) continue
    const range = document.createRange()
    range.setStart(node, at)
    range.setEnd(node, at + text.length)
    getSelection()!.removeAllRanges()
    getSelection()!.addRange(range)
    return
  }
  throw new Error(`not found: ${text}`)
}, word)

test('the formatting bar formats plain text and it arrives formatted', async ({ app, mailbox }) => {
  const to = await newRecipient()
  const subject = unique('Format')
  await openCompose(app)
  await typeRecipients(app, 'to', to.email)
  await fillMessage(app, subject, 'alpha bravo charlie delta echo\nfoxtrot')
  const body = app.locator('#compose-body')
  const bar = app.getByRole('toolbar', { name: 'Formatting' })
  await body.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(0, 5))
  await bar.getByRole('button', { name: 'Bold' }).click()
  await expect(body).toHaveAttribute('contenteditable', 'true')
  await body.focus()
  await bar.getByRole('button', { name: 'Text size' }).click()
  await expect(body).toBeFocused()
  await body.press('Escape')
  await expect(bar.getByRole('group')).toHaveCount(0)
  await expect(app.getByRole('alertdialog')).toHaveCount(0)
  await select(app, 'bravo')
  await bar.getByRole('button', { name: 'Italic' }).click()
  await select(app, 'charlie')
  const choose = async (list: string, option: string) => {
    await bar.getByRole('button', { name: list }).click()
    await bar.getByRole('button', { name: option, exact: true }).click()
  }
  await choose('Text size', 'Very large')
  await select(app, 'delta')
  await choose('Text colour', 'Red')
  await select(app, 'echo')
  await bar.getByRole('button', { name: 'Link', exact: true }).click()
  const dialog = app.getByRole('dialog', { name: 'Add Link' })
  await expect(dialog.getByLabel('Address')).toBeFocused()
  await dialog.getByLabel('Address').fill('javascript:alert(1)')
  await dialog.getByRole('button', { name: 'Add' }).click()
  await expect(dialog.getByRole('alert')).toBeVisible()
  await dialog.getByLabel('Address').fill('example.com/plan')
  await dialog.getByRole('button', { name: 'Add' }).click()
  await expect(body.getByRole('link', { name: 'echo' })).toHaveAttribute('href', 'https://example.com/plan')
  await select(app, 'foxtrot')
  await bar.getByRole('button', { name: 'Bulleted list' }).click()
  await expect(body.locator('li')).toHaveText('foxtrot')
  await app.getByRole('button', { name: 'Save Draft' }).click()
  await waitParsed(mailbox, 'Drafts')
  await openMailbox(app, 'Drafts')
  await row(app, subject).locator('.message-subject').click()
  await expect(body.locator('li')).toHaveText('foxtrot')
  await sendAndClose(app)
  const [message] = await waitParsed(to, 'INBOX')
  const html = message.html as string
  expect(html).toMatch(/font-weight: ?(bold|700)[^>]*>alpha|<(b|strong)>alpha/)
  expect(html).toMatch(/font-style: ?italic[^>]*>bravo|<(i|em)>bravo/)
  expect(html).toMatch(/font-size: ?x-large[^>]*>charlie/)
  expect(html).toMatch(/color: ?rgb\(224, 27, 36\)[^>]*>delta/)
  expect(html).toContain('href="https://example.com/plan"')
  expect(html).toContain('<li>')
  expect(message.text).toContain('foxtrot')
})

test('remove formatting takes style and link away again', async ({ app }) => {
  await openCompose(app)
  await fillMessage(app, unique('Unformat'), 'alpha')
  const body = app.locator('#compose-body')
  const bar = app.getByRole('toolbar', { name: 'Formatting' })
  await body.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(5, 5))
  await bar.getByRole('button', { name: 'Link', exact: true }).click()
  const dialog = app.getByRole('dialog', { name: 'Add Link' })
  await dialog.getByLabel('Address').fill('mailto:erika@example.test')
  await dialog.getByRole('button', { name: 'Add' }).click()
  await select(app, 'mailto:erika@example.test')
  await bar.getByRole('button', { name: 'Bold' }).click()
  await select(app, 'mailto:erika@example.test')
  await bar.getByRole('button', { name: 'Remove formatting' }).click()
  await expect(body.locator('a, b, strong, [style*="bold"]')).toHaveCount(0)
  await expect(body).toContainText('alphamailto:erika@example.test')
})

test('formatting several plain lines keeps them, from the keyboard too', async ({ app }) => {
  await openCompose(app)
  await fillMessage(app, unique('Lines'), 'one  two\n\nthree\nfour')
  const body = app.locator('#compose-body')
  const bar = app.getByRole('toolbar', { name: 'Formatting' })
  await body.press('Control+a')
  await bar.getByRole('button', { name: 'Text size' }).press('Enter')
  await bar.getByRole('button', { name: 'Very large' }).press('Enter')
  await expect(body).toHaveAttribute('contenteditable', 'true')
  await expect.poll(async () => (await body.innerText()).replace(/\u00a0/g, ' ').trim()).toBe('one  two\n\nthree\nfour')
  await expect(body.locator('[style*="x-large"]').first()).toBeVisible()
  await body.press('Control+a')
  await bar.getByRole('button', { name: 'Text size' }).click()
  await bar.getByRole('button', { name: 'Normal' }).click()
  await expect(body.locator('[style*="large"]')).toHaveCount(0)
  await bar.getByRole('button', { name: 'Text colour' }).click()
  await bar.getByRole('button', { name: 'Text colour' }).press('Escape')
  await expect(bar.getByRole('group')).toHaveCount(0)
  await expect(body).toBeVisible()
})

test('cancelling the link dialog leaves plain text plain', async ({ app }) => {
  await openCompose(app)
  await fillMessage(app, unique('Cancel'), 'alpha')
  const body = app.locator('#compose-body')
  await app.getByRole('toolbar', { name: 'Formatting' }).getByRole('button', { name: 'Link', exact: true }).click()
  await app.getByRole('dialog', { name: 'Add Link' }).getByLabel('Address').press('Escape')
  await expect(body).toHaveValue('alpha')
  await expect(body).toBeFocused()
})

test('Default and Normal also end colour and size for what is typed next', async ({ app }) => {
  const to = await newRecipient()
  await openCompose(app)
  await typeRecipients(app, 'to', to.email)
  await fillMessage(app, unique('Typing'), 'Hello\n\n')
  const body = app.locator('#compose-body')
  const bar = app.getByRole('toolbar', { name: 'Formatting' })
  await body.press('Control+End')
  const choose = async (list: string, option: string) => {
    await bar.getByRole('button', { name: list }).click()
    await bar.getByRole('button', { name: option, exact: true }).click()
  }
  await choose('Text colour', 'Red')
  await body.pressSequentially('red')
  await choose('Text colour', 'Default')
  await body.pressSequentially(' plain')
  await choose('Text size', 'Very large')
  await body.pressSequentially(' big')
  await choose('Text size', 'Normal')
  await body.pressSequentially(' small')
  const look = () => body.evaluate(el => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    const found: Record<string, string> = {}
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const style = getComputedStyle(node.parentElement!)
      for (const word of ['Hello', 'red', 'plain', 'big', 'small']) if (node.textContent!.includes(word)) found[word] = `${style.color} ${style.fontSize}`
    }
    return found
  })
  await expect.poll(async () => {
    const seen = await look()
    return [seen.plain === seen.Hello, seen.small === seen.Hello, seen.red !== seen.Hello, seen.big !== seen.Hello]
  }).toEqual([true, true, true, true])
  await expect.poll(async () => (await body.innerText()).replace(/\u00a0/g, ' ')).toBe('Hello\n\nred plain big small')
  await sendAndClose(app)
  const [message] = await waitParsed(to, 'INBOX')
  expect(message.text).toContain('Hello\n\nred plain big small')
  expect(message.html).not.toMatch(/rgb\(1, 1, 1\)|xxx-large/)
})

test('a toolbar button pressed from the subject field formats at the last place in the body', async ({ app }) => {
  await openCompose(app)
  await fillMessage(app, unique('Place'), 'first\nsecond')
  const body = app.locator('#compose-body')
  const bar = app.getByRole('toolbar', { name: 'Formatting' })
  await body.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(0, 5))
  await bar.getByRole('button', { name: 'Italic' }).click()
  await select(app, 'first')
  await app.getByPlaceholder('Subject').click()
  await bar.getByRole('button', { name: 'Bold' }).click()
  await expect.poll(() => body.locator('b, strong, [style*="bold"]').allInnerTexts()).toEqual(['first'])
})
