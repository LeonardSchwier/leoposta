import { test, expect } from './fixtures'
import { Dav, ics } from './dav'
import { openPreferences } from './helpers-actions'
import contract from '../../docs/contracts/dav-selection.json' with { type: 'json' }

const [originalBook, replacementBook] = contract.books
const [originalCalendar, replacementCalendar] = contract.calendars

async function checkWrite(dav: Dav, folder: string, component: 'VCARD' | 'VEVENT' | 'VTODO', title: string) {
  const objects = await dav.list(folder)
  const paths = Object.keys(objects)
  expect(paths).toHaveLength(1)
  expect(paths[0].startsWith(folder)).toBe(true)
  const lines = objects[paths[0]].replace(/\r?\n[ \t]/g, '').split(/\r?\n/)
  expect(lines).toContain('BEGIN:' + component)
  const field = component === 'VCARD' ? 'FN:' : 'SUMMARY:'
  expect(lines.filter(line => line.startsWith(field))).toEqual([field + title])
}

async function seedEvent(dav: Dav, calendar: string) {
  await dav.put(calendar + 'original.ics', ics('original-event', [
    'DTSTART:20270103T110000Z', 'DTEND:20270103T120000Z', 'SUMMARY:Original appointment',
  ]), 'text/calendar')
  return dav.list(calendar)
}

test('reopened preferences route new contacts and events to the selected address book and calendar on Radicale', async ({ app, user }) => {
  const dav = new Dav(user)
  const home = await dav.mkaddressbook(originalBook.slug, originalBook.name)
  const colleagues = await dav.mkaddressbook(replacementBook.slug, replacementBook.name)
  const personal = await dav.mkcalendar(originalCalendar.slug, originalCalendar.name)
  const work = await dav.mkcalendar(replacementCalendar.slug, replacementCalendar.name)
  await dav.put(home + 'original.vcf', [
    'BEGIN:VCARD', 'VERSION:3.0', 'UID:original-card', 'FN:Original Person', 'N:Person;Original;;;', 'END:VCARD', '',
  ].join('\r\n'), 'text/vcard')
  const oldBook = await dav.list(home)
  const oldCalendar = await seedEvent(dav, personal)
  const preferences = async () => {
    await openPreferences(app)
    await app.getByRole('button', { name: `Edit ${user}` }).click()
  }
  await preferences()
  for (const index of [0, 1]) {
    await app.getByLabel('Default calendar').selectOption({ label: contract.calendars[index].name })
    await expect(app.getByText('Default calendar saved.')).toBeVisible()
    await app.getByLabel('Default address book').selectOption({ label: contract.books[index].name })
    await expect(app.getByText('Default address book saved.')).toBeVisible()
  }
  await app.reload()
  await preferences()
  await expect(app.getByLabel('Default calendar')).toHaveValue(new RegExp('/' + replacementCalendar.slug + '/?$'))
  await expect(app.getByLabel('Default address book')).toHaveValue(new RegExp('/' + replacementBook.slug + '/?$'))
  await app.getByRole('button', { name: 'Close preferences' }).click()

  await app.locator('.sidebar').getByRole('button', { name: /Contacts/ }).click()
  await app.getByRole('button', { name: '+ New contact' }).click()
  const contact = app.getByRole('dialog', { name: 'New contact' })
  await expect(contact.getByLabel('Create in')).toHaveValue(new RegExp('/' + replacementBook.slug + '/?$'))
  await contact.getByLabel('Name', { exact: true }).fill(contract.contact)
  await contact.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(contact).toHaveCount(0)
  await checkWrite(dav, colleagues, 'VCARD', contract.contact)

  await app.locator('.sidebar').getByRole('button', { name: /Calendar/ }).click()
  await app.getByRole('button', { name: '+ New event', exact: true }).click()
  const event = app.getByRole('dialog', { name: 'New event' })
  await expect(event.getByLabel('Target calendar')).toHaveValue(new RegExp('/' + replacementCalendar.slug + '/?$'))
  await event.getByLabel('Title').fill(contract.event)
  await event.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(event).toHaveCount(0)
  await checkWrite(dav, work, 'VEVENT', contract.event)
  expect(await dav.list(home)).toEqual(oldBook)
  expect(await dav.list(personal)).toEqual(oldCalendar)
  expect((await dav.collections()).sort()).toEqual([home, colleagues, personal, work].sort())
})

test('switching VTODO lists and creating a named list writes each task to its own folder and preserves the event calendar', async ({ app, user }) => {
  const dav = new Dav(user)
  const calendar = await dav.mkcalendar(originalCalendar.slug, originalCalendar.name)
  const events = await seedEvent(dav, calendar)
  const [first, second] = contract.tasks
  const garden = await dav.mkcalendar(first.slug, first.name, 'VTODO')
  const household = await dav.mkcalendar(second.slug, second.name, 'VTODO')
  const openTasks = async () => {
    await app.locator('.sidebar').getByRole('button', { name: /Tasks/ }).click()
    await expect(app.getByRole('heading', { name: 'Task Lists' })).toBeVisible()
  }
  const lists = app.getByRole('navigation', { name: 'Task lists' })
  const list = (name: string) => lists.getByRole('button', { name, exact: true })
  const add = async (name: string, summary: string) => {
    await expect(list(name)).toHaveAttribute('aria-current', 'true')
    await app.getByLabel('New task', { exact: true }).fill(summary)
    await app.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(app.locator('.tasks .title')).toHaveText([summary])
  }
  await openTasks()
  await expect(lists.getByRole('button')).toHaveCount(2)
  await list(first.name).click()
  await add(first.name, contract.firstTask)
  await checkWrite(dav, garden, 'VTODO', contract.firstTask)
  expect(await dav.list(household)).toEqual({})
  await list(second.name).click()
  await add(second.name, contract.secondTask)
  await checkWrite(dav, household, 'VTODO', contract.secondTask)
  const before = await dav.collections()
  expect(before.sort()).toEqual([calendar, garden, household].sort())

  await app.getByLabel('New list name').fill(contract.name)
  await app.getByRole('button', { name: 'Create list' }).click()
  await add(contract.name, contract.newTask)
  const after = await dav.collections()
  expect(after).toHaveLength(4)
  const created = after.filter(href => !before.includes(href))
  expect(created).toHaveLength(1)
  const [folder] = created
  expect(folder.startsWith(dav.base)).toBe(true)
  expect(folder.slice(dav.base.length)).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\/$/)
  const properties = await dav.req('PROPFIND', folder,
    '<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:displayname/><c:supported-calendar-component-set/></d:prop></d:propfind>',
    { Depth: '0', 'Content-Type': 'application/xml' })
  expect(properties.status).toBe(207)
  const metadata = await app.evaluate(xml => {
    const doc = new DOMParser().parseFromString(xml, 'application/xml')
    return {
      names: Array.from(doc.getElementsByTagNameNS('DAV:', 'displayname'), node => node.textContent),
      components: Array.from(doc.getElementsByTagNameNS('urn:ietf:params:xml:ns:caldav', 'comp'), node => node.getAttribute('name')),
    }
  }, properties.text)
  expect(metadata).toEqual({ names: [contract.name], components: ['VTODO'] })
  await app.reload()
  await openTasks()
  await expect(lists.getByRole('button')).toHaveCount(3)
  for (const [name, path, title] of [
    [first.name, garden, contract.firstTask], [second.name, household, contract.secondTask], [contract.name, folder, contract.newTask],
  ]) {
    await list(name).click()
    await expect(app.locator('.tasks .title')).toHaveText([title])
    await checkWrite(dav, path, 'VTODO', title)
  }
  expect(await dav.list(calendar)).toEqual(events)
})
