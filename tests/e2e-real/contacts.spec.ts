import { test, expect, TOKEN, accountBody, smtpLog } from './fixtures'
import { Dav } from './dav'
import contract from '../../docs/contracts/contact-suggestions.json' with { type: 'json' }
import type { Page } from '@playwright/test'

const H = { 'x-leoposta-token': TOKEN }

async function openContacts(app: Page) {
  await app.locator('.sidebar').getByRole('button', { name: /Contacts/ }).click()
  await expect(app.locator('.contacts')).toBeVisible()
}

const card = (uid: string, lines: string[], version = '3.0') =>
  ['BEGIN:VCARD', `VERSION:${version}`, `UID:${uid}`, ...lines, 'END:VCARD', ''].join('\r\n')

test.describe('contacts', () => {
  test('discovers address books, lists cards, creates / edits / deletes a contact on the server', async ({ app, user }) => {
    const dav = new Dav(user)
    const book = await dav.mkaddressbook('people', 'People')
    await dav.mkaddressbook('work', 'Work')
    await dav.put(`${book}seed.vcf`, card('seed-1', ['FN:Seeded Person', 'N:Person;Seeded;;;', 'EMAIL:seeded@example.test', 'BDAY:19800101']), 'text/vcard')

    await openContacts(app)
    await expect(app.locator('.c-item', { hasText: 'People' })).toBeVisible()
    await expect(app.locator('.c-item', { hasText: 'Work' })).toBeVisible()
    await app.locator('.c-item', { hasText: 'People' }).click()
    await expect(app.locator('.row .nm', { hasText: 'Seeded Person' })).toBeVisible()

    await app.getByRole('button', { name: '+ New contact' }).click()
    await app.getByLabel('Create in').selectOption({ label: 'People' })
    await app.getByLabel('Name').fill('Zoë Example')
    await app.getByLabel('Email').fill('zoe@example.test')
    await app.getByLabel('Phone').fill('+49 30 1234')
    await app.getByLabel('Notes').fill('first line\nsecond line, with comma; and semicolon')
    await app.getByLabel('Street').fill('Hauptstraße 5')
    await app.getByLabel('City').fill('Köln')
    await app.getByRole('button', { name: 'Create', exact: true }).click()
    await expect(app.locator('.row .nm', { hasText: 'Zoë Example' })).toBeVisible()

    let cards = Object.values(await dav.list(book))
    const created = cards.find((c) => c.includes('zoe@example.test'))!
    expect(created, JSON.stringify(cards)).toBeTruthy()
    const unfolded = created.replace(/\r?\n[ \t]/g, '')
    expect(unfolded).toContain('FN:Zoë Example')
    expect(unfolded).toContain('NOTE:first line\\nsecond line\\, with comma\\; and semicolon')
    expect(unfolded).toMatch(/ADR[^:]*:;;Hauptstraße 5;Köln;/)

    await app.locator('.row', { hasText: 'Seeded Person' }).click()
    await expect(app.getByLabel('Name')).toHaveValue('Seeded Person')
    await app.getByLabel('Name').fill('Seeded Renamed')
    await app.getByLabel('Organization').fill('ACME')
    await app.getByRole('button', { name: 'Save changes' }).click()
    await expect(app.locator('.row .nm', { hasText: 'Seeded Renamed' })).toBeVisible()
    cards = Object.values(await dav.list(book))
    expect(cards).toHaveLength(2)
    const edited = cards.find((c) => c.includes('UID:seed-1'))!
    expect(edited).toContain('FN:Seeded Renamed')
    expect(edited).toContain('ORG:ACME')
    expect(edited).toContain('BDAY:19800101')

    app.once('dialog', (d) => d.accept())
    await app.getByRole('button', { name: 'Delete contact Zoë Example' }).click()
    await expect(app.locator('.row .nm', { hasText: 'Zoë Example' })).toHaveCount(0)
    cards = Object.values(await dav.list(book))
    expect(cards.some((c) => c.includes('zoe@example.test'))).toBe(false)
    expect(cards).toHaveLength(1)
  })

  test('imports a .vcf with several vCard 3.0 / 4.0 cards and unicode; search finds them', async ({ app, user }) => {
    const dav = new Dav(user)
    const book = await dav.mkaddressbook('people', 'People')
    const vcf = [
      card('imp-1', ['FN:Ærøskøbing Ånd', 'EMAIL;TYPE=INTERNET:aero@example.test']),
      card('imp-2', ['FN:Иван Петров', 'EMAIL:ivan@example.test', 'TEL;VALUE=uri:tel:+7-495-1'], '4.0'),
      card('imp-3', ['N:Suzuki;Hanako;;;', 'item1.EMAIL:hanako@example.test', 'ORG:株式会社テスト'])
    ].join('')
    await openContacts(app)
    await expect(app.locator('.c-item', { hasText: 'People' })).toBeVisible()
    await app.locator('input[type=file][accept*=".vcf"]').setInputFiles({ name: 'people.vcf', mimeType: 'text/vcard', buffer: Buffer.from(vcf, 'utf8') })
    await expect(app.getByTestId('toast')).toContainText('Imported 3 of 3 contact(s)')
    for (const n of ['Ærøskøbing Ånd', 'Иван Петров', 'Hanako Suzuki']) await expect(app.locator('.row .nm', { hasText: n })).toBeVisible()
    expect(Object.keys(await dav.list(book))).toHaveLength(3)

    await app.locator('.contacts input[type=search]').fill('иван')
    await expect(app.locator('.row .nm')).toHaveText(['Иван Петров'])
    await app.locator('.contacts input[type=search]').fill('テスト')
    await expect(app.locator('.row .nm')).toHaveText(['Hanako Suzuki'])
    await app.locator('.contacts input[type=search]').fill('')
    await expect(app.locator('.row .nm')).toHaveCount(3)
  })

  test('editing one field keeps the types and the other properties of the card; search misses say so; & in a book name', async ({ app, user }) => {
    const dav = new Dav(user)
    const book = await dav.mkaddressbook('people', 'Friends &amp; Family')
    await dav.put(`${book}k.vcf`, card('keep-1', ['FN:Erika Muster', 'N:Muster;Erika;;;', 'EMAIL;TYPE=WORK:erika@example.test', 'TEL;TYPE=WORK:+49 30 1', 'ORG:ACME;Sales', 'ADR;TYPE=WORK:;;Hauptstr. 1;Köln;;50667;DE']), 'text/vcard')

    await openContacts(app)
    await expect(app.locator('.c-item .c-name')).toHaveText(['Friends & Family'])
    await app.locator('.contacts input[type=search]').fill('nobody-here')
    await expect(app.locator('.contacts .hint')).toHaveText('No contacts match "nobody-here".')
    await app.locator('.contacts input[type=search]').fill('')

    const opener = app.getByRole('button', { name: 'Edit contact Erika Muster' })
    await opener.focus()
    await app.keyboard.press('Enter')
    await expect(app.getByLabel('Name')).toBeFocused()
    await app.getByLabel('Phone').fill('+49 30 2')
    await app.keyboard.press('Enter')
    await expect(app.getByRole('dialog', { name: 'Edit contact' })).toHaveCount(0)
    await expect(app.locator('.row .d2', { hasText: '+49 30 2' })).toBeVisible()
    const [stored] = Object.values(await dav.list(book))
    const unfolded = stored.replace(/\r?\n[ \t]/g, '')
    for (const line of ['EMAIL;TYPE=WORK:erika@example.test', 'TEL;TYPE=WORK:+49 30 2', 'ORG:ACME;Sales', 'ADR;TYPE=WORK:;;Hauptstr. 1;Köln;;50667;DE']) expect(unfolded).toContain(line)
  })

  test('an import takes the good cards and names the rejected ones', async ({ app, user }) => {
    const dav = new Dav(user)
    const book = await dav.mkaddressbook('people', 'People')
    const vcf = card('good-1', ['FN:Good Card', 'EMAIL:good@example.test']) + 'BEGIN:VCARD\r\nUID:no-version\r\nEND:VCARD\r\n'
    await openContacts(app)
    await expect(app.locator('.c-item', { hasText: 'People' })).toBeVisible()
    await app.locator('input[type=file][accept*=".vcf"]').setInputFiles({ name: 'mixed.vcf', mimeType: 'text/vcard', buffer: Buffer.from(vcf, 'utf8') })
    await expect(app.getByTestId('toast')).toContainText('Imported 1 of 2 contact(s), 1 rejected')
    await expect(app.getByTestId('toast')).toContainText('VERSION')
    await expect(app.locator('.row .nm', { hasText: 'Good Card' })).toBeVisible()
    expect(Object.keys(await dav.list(book))).toHaveLength(1)
  })

  test('a complete address typed in Compose is not replaced by a contact that contains it', async ({ app, user }) => {
    const dav = new Dav(user)
    const book = await dav.mkaddressbook('people', 'People')
    await dav.put(`${book}j.vcf`, card('jan-1', ['FN:Jan Example', 'EMAIL:jan@example.test']), 'text/vcard')
    await app.locator('.compose-btn').click()
    const to = app.locator('#compose-to')
    await to.fill('an@example.test')
    await expect(app.getByRole('listbox').getByText('jan@example.test')).toBeVisible()
    await to.press('Enter')
    await expect(to).toHaveValue('an@example.test')
  })

  test('recipient autocomplete in Compose suggests contacts from every book and address', async ({ app, user }) => {
    const dav = new Dav(user)
    const a = await dav.mkaddressbook('a', 'A')
    const b = await dav.mkaddressbook('b', 'B')
    await dav.put(`${a}1.vcf`, card('ac-1', ['FN:Jane Doe', 'EMAIL:jane.work@example.test', 'EMAIL:jane.home@example.test']), 'text/vcard')
    await dav.put(`${b}2.vcf`, card('ac-2', ['FN:Bob Builder', 'EMAIL:bob@example.test']), 'text/vcard')
    await app.locator('.compose-btn').click()
    const to = app.locator('#compose-to')
    await to.fill('doe')
    const list = app.getByRole('listbox')
    await expect(list.getByText('jane.work@example.test')).toBeVisible()
    await expect(list.getByText('jane.home@example.test')).toBeVisible()
    await to.fill('bui')
    await expect(list.getByText('bob@example.test')).toBeVisible()
    await to.press('Enter')
    await expect(to).toHaveValue('bob@example.test')
  })

  test('Compose offers both addresses by name and preserves a quoted earlier recipient when choosing each one', async ({ app, user }) => {
    const dav = new Dav(user)
    const book = await dav.mkaddressbook('people', 'People')
    const { contact, first } = contract
    await dav.put(book + 'both.vcf', card('both', ['FN:' + contact.name, ...contact.addresses.map(email => 'EMAIL:' + email)]), 'text/vcard')
    const before = await dav.list(book)
    expect(Object.keys(before)).toHaveLength(1)
    const earlier = `"Example, First" <${first}>`
    await app.locator('.compose-btn').click()
    const to = app.locator('#compose-to')
    const list = app.getByRole('listbox')
    await to.fill(earlier + '; ' + contact.query)
    await expect(list.locator('.sug-name')).toHaveText([contact.name, contact.name])
    for (const address of contact.addresses) await expect(list.getByText(address, { exact: true })).toBeVisible()
    const [work, home] = contact.addresses
    await list.getByText(home, { exact: true }).click()
    await expect(to).toHaveValue([earlier, home].join(', '))
    await to.pressSequentially(', ' + contact.query)
    await expect(list.locator('.sug-email')).toHaveText([work])
    await to.press('Enter')
    await expect(to).toHaveValue([earlier, home, work].join(', '))
    await expect(app.locator('.modal.compose')).toBeVisible()
    expect(smtpLog().filter(entry => entry.from === user)).toHaveLength(0)
    expect(await dav.list(book)).toEqual(before)
  })

  test('Compose offers the ninth matching address after eight earlier recipients and keeps all nine', async ({ app, user }) => {
    const dav = new Dav(user)
    const book = await dav.mkaddressbook('people', 'People')
    const { crowd, limit } = contract
    for (const [i, address] of crowd.addresses.entries()) {
      const uid = 'round-' + i
      await dav.put(book + uid + '.vcf', card(uid, ['FN:' + crowd.name, 'EMAIL:' + address]), 'text/vcard')
    }
    const before = await dav.list(book)
    expect(Object.keys(before)).toHaveLength(crowd.addresses.length)
    await app.locator('.compose-btn').click()
    const to = app.locator('#compose-to')
    const choices = app.getByRole('listbox').locator('.sug-email')
    await to.fill(crowd.query)
    await expect(choices).toHaveCount(limit)
    const first = (await choices.allTextContents()).map(text => text.trim())
    expect(new Set(first).size).toBe(limit)
    const remaining = crowd.addresses.filter(address => !first.includes(address))
    expect(remaining).toHaveLength(1)
    await to.fill([...first, crowd.query].join(', '))
    await expect(choices).toHaveText(remaining)
    await choices.click()
    await expect(to).toHaveValue([...first, ...remaining].join(', '))
    await expect(app.locator('.modal.compose')).toBeVisible()
    expect(smtpLog().filter(entry => entry.from === user)).toHaveLength(0)
    expect(await dav.list(book)).toEqual(before)
  })

  test('Compose offers no replacement inside an unfinished quoted name when Enter is pressed', async ({ app, user }) => {
    const dav = new Dav(user)
    const book = await dav.mkaddressbook('people', 'People')
    const { crowd, limit } = contract
    await dav.put(book + 'crowd.vcf', card('crowd', ['FN:' + crowd.name, ...crowd.addresses.map(email => 'EMAIL:' + email)]), 'text/vcard')
    const before = await dav.list(book)
    await app.locator('.compose-btn').click()
    const to = app.locator('#compose-to')
    await to.fill(crowd.query)
    const choices = app.getByRole('listbox').locator('.sug-email')
    await expect(choices).toHaveCount(limit)
    const first = (await choices.allTextContents()).map(text => text.trim())
    const unfinished = [...first, '"Unfinished <' + crowd.query].join('; ')
    await to.fill(unfinished)
    await to.press('Enter')
    await expect(to).toHaveValue(unfinished)
    await expect(app.getByRole('listbox')).toHaveCount(0)
    await expect(app.locator('.modal.compose')).toBeVisible()
    expect(smtpLog().filter(entry => entry.from === user)).toHaveLength(0)
    expect(await dav.list(book)).toEqual(before)
  })

  test('Compose offers no stale recipient when the input changes just before a mouse selection', async ({ app, user }) => {
    const dav = new Dav(user)
    const book = await dav.mkaddressbook('people', 'People')
    const { contact, first } = contract
    await dav.put(book + 'both.vcf', card('both', ['FN:' + contact.name, ...contact.addresses.map(email => 'EMAIL:' + email)]), 'text/vcard')
    const before = await dav.list(book)
    await app.locator('.compose-btn').click()
    const to = app.locator('#compose-to')
    await to.fill(contact.query)
    await expect(app.getByRole('listbox').getByRole('option')).toHaveCount(2)
    await to.evaluate((element, manual) => {
      const input = element as HTMLInputElement
      const row = input.closest('.ra')?.querySelector('[role=option]')
      if (!row) throw Error('Missing contact row')
      input.value = manual
      input.dispatchEvent(new InputEvent('input', { bubbles: true }))
      row.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    }, first)
    await expect(app.getByRole('listbox')).toHaveCount(0)
    await expect(to).toHaveValue(first)
    await expect(app.locator('.modal.compose')).toBeVisible()
    expect(smtpLog().filter(entry => entry.from === user)).toHaveLength(0)
    expect(await dav.list(book)).toEqual(before)
  })

  test('an account without CardDAV shows "not set up" instead of errors', async ({ page, request, baseURL, user, mailbox }) => {
    void mailbox
    const existing = await (await request.get(`${baseURL}/api/accounts`, { headers: H })).json()
    for (const x of existing) await request.delete(`${baseURL}/api/accounts/${encodeURIComponent(x.email)}`, { headers: H })
    expect((await request.post(`${baseURL}/api/accounts`, { headers: H, data: accountBody(user, { davUrl: '' }) })).status()).toBe(200)
    await page.goto('/')
    await openContacts(page)
    await expect(page.getByTestId('dav-not-configured')).toContainText('Contacts are not set up')
    await page.locator('.compose-btn').click()
    await page.locator('#compose-to').fill('someone')
  })

  test.describe('unreachable server', () => {
    test.use({ allowApiErrors: [['/api/contacts/calendars -> 502', /status of 502/], { scope: 'test' }] })
    test('shows a clear message, no crash, and Retry recovers once the URL is fixed', async ({ page, request, baseURL, user, mailbox }) => {
      void mailbox
      const existing = await (await request.get(`${baseURL}/api/accounts`, { headers: H })).json()
      for (const x of existing) await request.delete(`${baseURL}/api/accounts/${encodeURIComponent(x.email)}`, { headers: H })
      expect((await request.post(`${baseURL}/api/accounts`, { headers: H, data: accountBody(user, { davUrl: 'http://127.0.0.1:9/' }) })).status()).toBe(200)
      const dav = new Dav(user)
      await dav.mkaddressbook('people', 'People')

      await page.goto('/')
      await openContacts(page)
      const err = page.locator('.c-err')
      await expect(err).toContainText('Cannot reach the CardDAV server 127.0.0.1:9')
      const good = accountBody(user).davUrl
      expect((await request.put(`${baseURL}/api/accounts/${encodeURIComponent(user)}`, { headers: H, data: { davUrl: good } })).status()).toBe(200)
      await err.getByRole('button', { name: 'Retry' }).click()
      await expect(err).toHaveCount(0)
      await expect(page.locator('.c-item', { hasText: 'People' })).toBeVisible()
    })
  })
})

test('Contacts and Calendar use the same symbolic icons as the mail views, never emoji; the trash icon deletes on the server', async ({ app, user }) => {
  const dav = new Dav(user)
  const book = await dav.mkaddressbook('people', 'People')
  await dav.mkcalendar('personal', 'Personal')
  await dav.put(`${book}icon.vcf`, card('icon-1', ['FN:Icon Person', 'N:Person;Icon;;;', 'EMAIL:icon@example.test']), 'text/vcard')
  await openContacts(app)
  const contacts = app.locator('.contacts')
  await expect(contacts.getByText('Icon Person')).toBeVisible()
  await expect(contacts).not.toContainText(/\p{Extended_Pictographic}/u)
  await expect(contacts.locator('.c-item [data-icon="contacts"]')).toHaveCount(1)
  const del = contacts.getByRole('button', { name: 'Delete contact Icon Person' })
  await expect(del.locator('[data-icon="trash"]')).toHaveCount(1)
  await expect(del).toHaveText('')
  app.once('dialog', (d) => d.accept())
  await del.click()
  await expect(del).toHaveCount(0)
  await expect.poll(async () => Object.keys(await dav.list(book)).length).toBe(0)

  await app.locator('.sidebar').getByRole('button', { name: /Calendar/ }).click()
  const calendar = app.locator('.calendar')
  await expect(calendar).toBeVisible()
  await expect(calendar).not.toContainText(/\p{Extended_Pictographic}|[‹›]/u)
  await expect(calendar.getByRole('button', { name: 'Previous month' }).locator('[data-icon="back"]')).toHaveCount(1)
  await expect(calendar.getByRole('button', { name: 'Next month' }).locator('[data-icon="next"]')).toHaveCount(1)
})
