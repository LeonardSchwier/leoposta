import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { test, expect, TOKEN } from './fixtures'
import { calendarDate, calendarZone } from './calendar-day'
import { Dav, ics, ymd } from './dav'
import { offlineStatus } from './helpers-offline'

test.use({ timezoneId: calendarZone })

const command = (action: string) => execFileSync('bash', ['tests/stack/stack.sh', action], { stdio: 'pipe' })
const headers = { 'x-leoposta-token': TOKEN }

for (const method of ['PUT', 'DELETE']) {
  const operation = method === 'PUT' ? 'edited' : 'deleted'
  test('a new offline calendar draft delivered while the editor is open can be ' + operation, async ({ app, user, request, baseURL }) => {
    test.setTimeout(150000)
    const dav = new Dav(user)
    const folder = await dav.mkcalendar('work', 'Work')
    const day = calendarDate()
    day.setDate(13)
    const date = ymd(day)
    const iso = date.slice(0, 4) + '-' + date.slice(4, 6) + '-' + date.slice(6)
    const bystander = folder + 'other.ics'
    await dav.put(bystander, ics('other', ['DTSTART;VALUE=DATE:' + date, 'SUMMARY:Other appointment']), 'text/calendar')
    const original = await dav.list(folder)
    expect(Object.keys(original)).toEqual([bystander])
    const changes = async () => (await offlineStatus(request, baseURL!, user)).changes
    const sync = async () => {
      const result = await request.post(baseURL + '/api/offline/sync', { headers, data: { email: user } })
      expect(result.ok()).toBe(true)
      await expect.poll(changes, { timeout: 30000 }).toMatchObject({ pending: 0, failed: 0 })
    }
    await sync()
    await expect.poll(async () => (await offlineStatus(request, baseURL!, user)).dav, { timeout: 30000 })
      .toMatchObject({ state: 'idle', events: 1, calendars: 1 })
    const chip = (title: string) => app.locator('.chip', { hasText: title })
    const editor = app.getByRole('dialog', { name: 'Edit event' })
    const write = (verb: string) => app.waitForResponse(r => r.request().method() === verb && new URL(r.url()).pathname === '/api/calendar/event')
    const draftTitle = 'Project session'
    const revised = 'Updated session'
    let href = ''
    let uid = ''
    let revision = ''
    command('stop-dav')
    try {
      await app.reload()
      await app.locator('.sidebar').getByRole('button', { name: /Calendar/ }).click()
      await expect(chip('Other appointment')).toBeVisible()
      await app.locator('.cell[data-date="' + iso + '"]').click({ position: { x: 8, y: 8 } })
      const create = app.getByRole('dialog', { name: 'New event' })
      await create.getByLabel('Target calendar').selectOption({ label: 'Work' })
      await create.getByLabel('Title').fill(draftTitle)
      await create.getByLabel('All-day').check()
      const submission = write('PUT')
      await create.getByRole('button', { name: 'Create', exact: true }).click()
      const submitted = await submission
      expect(submitted.ok()).toBe(true)
      expect(await submitted.json()).toMatchObject({ queued: true })
      await expect(create).toHaveCount(0)
      await expect(chip(draftTitle)).toBeVisible()
      await expect.poll(changes).toMatchObject({ pending: 1, failed: 0 })
      const read = app.waitForResponse(response => {
        const url = new URL(response.url())
        return url.pathname === '/api/calendar/events' && url.searchParams.get('calendar') === folder
      })
      await chip(draftTitle).click()
      await expect(editor.getByLabel('Title')).toHaveValue(draftTitle)
      const displayed = await read
      expect(displayed.ok()).toBe(true)
      const draft = (await displayed.json()).events.find((item: { summary: string }) => item.summary === draftTitle)
      href = draft.href
      uid = draft.uid
      revision = draft.draftRevision
      expect(href.startsWith(folder)).toBe(true)
      expect(uid).toBe(submitted.request().postDataJSON().uid)
      expect(draft.etag === '').toBe(true)
      expect(revision === createHash('sha256').update(draft.ics).digest('hex')).toBe(true)
      if (method === 'PUT') await editor.getByLabel('Title').fill(revised)
    } finally {
      command('start-dav')
    }
    await sync()
    const delivered = await dav.list(folder)
    expect(Object.keys(delivered).sort()).toEqual([bystander, href].sort())
    expect(delivered[bystander]).toBe(original[bystander])
    expect(delivered[href]).toContain('SUMMARY:' + draftTitle)
    expect(delivered[href]).toContain('UID:' + uid)
    expect(delivered[href]).toContain('DTSTART;VALUE=DATE:' + date)
    await expect(editor.getByLabel('Title')).toHaveValue(method === 'PUT' ? revised : draftTitle)
    const saved = write(method)
    if (method === 'DELETE') {
      app.once('dialog', dialog => dialog.accept())
      await editor.getByRole('button', { name: 'Delete', exact: true }).click()
    } else {
      await editor.getByRole('button', { name: 'Save changes' }).click()
    }
    const response = await saved
    const sent = response.request()
    const body = sent.postDataJSON()
    const fields = method === 'DELETE' ? Object.fromEntries(new URL(sent.url()).searchParams) : body
    expect(fields.calendar).toBe(folder)
    expect(fields.href).toBe(href)
    expect(fields.uid).toBe(uid)
    expect(fields.etag === '').toBe(true)
    expect(body.draftRevision === revision).toBe(true)
    expect(response.ok()).toBe(true)
    expect(await response.json()).toMatchObject({ queued: true })
    await expect(editor).toHaveCount(0)
    await expect(chip(draftTitle)).toHaveCount(0)
    await expect(chip('Other appointment')).toBeVisible()
    if (method === 'PUT') await expect(chip(revised)).toHaveCount(1)
    expect(await changes()).toMatchObject({ pending: 1, failed: 0 })
    expect(await dav.list(folder)).toEqual(delivered)
    await sync()
    const final = await dav.list(folder)
    expect(final[bystander]).toBe(original[bystander])
    if (method === 'DELETE') {
      expect(final).toEqual(original)
      expect((await dav.req('GET', href)).status).toBe(404)
    } else {
      expect(Object.keys(final).sort()).toEqual([bystander, href].sort())
      expect(final[href]).toContain('UID:' + uid)
      expect(final[href]).toContain('SUMMARY:' + revised)
      expect(final[href]).not.toContain('SUMMARY:' + draftTitle)
      expect(final[href]).toContain('DTSTART;VALUE=DATE:' + date)
    }
  })
}
