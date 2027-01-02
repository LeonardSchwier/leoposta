import { afterEach, describe, expect, it } from 'vitest'
import { fakeBackend, failure, FOLDERS, mail, startApp } from './appHarness'
import { getState } from '../store'

let app: Awaited<ReturnType<typeof startApp>>
afterEach(() => app.stop())

const unread = () => {
  const backend = fakeBackend()
  backend.lists.INBOX = [mail('1', { flags: ['\\Flagged'] })]
  backend.folders = FOLDERS.map(folder => folder.id === 'INBOX' ? { ...folder, unseen: 1 } : folder)
  return backend
}

function stillUnread() {
  expect(getState().messages[0].flags).toEqual(['\\Flagged'])
  expect(getState().folders.find(item => item.id === 'INBOX')?.unseen).toBe(1)
  expect(app.row('1').classList.contains('unread')).toBe(true)
}

describe('opening a message changes read state only after the backend confirms it', () => {
  it('keeps the selection, unread row, star and count when the body was not copied', async () => {
    const backend = unread()
    backend.answer = call => call.path === '/message/1' ? failure(503, 'Body not copied') : undefined
    app = await startApp()
    await app.click(app.row('1'))
    await app.until(() => expect(getState().messages[0].loadError).toContain('Body not copied'))
    expect(getState().selectedMessageId).toBe('1')
    stillUnread()
    expect(backend.calls.filter(c => c.method !== 'GET' && c.path.includes('flag'))).toHaveLength(0)
  })

  it('waits for the saved body and then uses the returned read state', async () => {
    const backend = unread()
    let finish!: (value: unknown) => void
    const response = new Promise(resolve => { finish = resolve })
    backend.answer = call => call.path === '/message/1' ? response : undefined
    app = await startApp()
    await app.click(app.row('1'))
    await app.until(() => expect(backend.calls.some(call => call.path === '/message/1')).toBe(true))
    try {
      stillUnread()
    } finally {
      backend.folders = FOLDERS.map(folder => folder.id === 'INBOX' ? { ...folder, unseen: 0 } : folder)
      finish({ body: 'Saved content', flags: ['\\Flagged', '\\Seen'], offline: true })
    }
    await app.until(() => expect(getState().messages[0].flags).toEqual(['\\Flagged', '\\Seen']))
    await app.until(() => expect(getState().folders.find(item => item.id === 'INBOX')?.unseen).toBe(0))
    expect(app.row('1').classList.contains('unread')).toBe(false)
  })
})

function deferred() {
  let finish!: (value: unknown) => void
  const result = new Promise(resolve => { finish = resolve })
  return { finish, result }
}

async function delayed(unified: boolean) {
  const backend = fakeBackend()
  const owner = unified ? 'max@example.test' : 'erika@example.test'
  const response = deferred()
  const change = deferred()
  const flags = () => backend.calls.filter(c => c.path.endsWith('/flags'))
  backend.answer = call => {
    if (call.path === '/messages') return { messages: [mail('1', { subject: 'Subject ' + call.account, flags: [] })], total: 1 }
    if (call.path === '/message/1') return response.result
    if (call.path === '/message/1/flags') return change.result
  }
  app = await startApp()
  if (unified) await app.click(app.sidebar('All Inboxes'))
  await app.click(app.row(owner))
  await app.until(() => expect(backend.calls.find(c => c.path === '/message/1')?.account).toBe(owner))
  const message = () => getState().messages.find(item => item.subject === 'Subject ' + owner)!
  const open = async () => {
    response.finish({ body: 'Saved content', flags: ['\\Seen', 'project'] })
    await app.until(() => expect(message().body).toBe('Saved content'))
  }
  const checkOther = () => {
    expect(flags().map(c => c.account)).toEqual([owner])
    if (unified) expect(getState().messages.find(item => item.subject === 'Subject erika@example.test')?.flags).toEqual([])
  }
  return { flags, response, change, message, open, checkOther }
}

for (const unified of [false, true]) {
  describe(unified ? 'All Inboxes with equal UIDs' : 'A single inbox', () => {
    it('keeps an acknowledged star when an older body response arrives', async () => {
      const t = await delayed(unified)
      await app.press('s', {}, document.body)
      expect(t.flags()[0]?.body.add).toEqual(['\\Flagged'])
      t.change.finish({ success: true })
      await app.settle()
      await t.open()
      expect(t.message().flags?.slice().sort()).toEqual(['\\Flagged', '\\Seen', 'project'])
      t.checkOther()
    })

    it('keeps confirmed read state and other keywords after a concurrent star fails', async () => {
      const t = await delayed(unified)
      await app.press('s', {}, document.body)
      await t.open()
      t.change.finish(failure(503, 'Star declined'))
      await app.until(() => expect(app.target.textContent).toContain('Star declined'))
      expect(t.message().flags).toEqual(['\\Seen', 'project'])
      t.checkOther()
    })

    it('applies U to the result of opening the message', async () => {
      const t = await delayed(unified)
      await app.press('u', {}, document.body)
      await t.open()
      t.change.finish({ success: true })
      await app.until(() => expect(t.flags()).toHaveLength(1))
      expect(t.flags()[0].body).toMatchObject({ remove: ['\\Seen'], add: [] })
      await app.until(() => expect(t.message().flags).toEqual(['project']))
      t.checkOther()
    })
  })
}

it('does not turn a pending U into a read acknowledgement if the body is missing', async () => {
  const t = await delayed(false)
  await app.press('u', {}, document.body)
  t.response.finish(failure(503, 'Body unavailable'))
  t.change.finish({ success: true })
  await app.until(() => expect(t.message().loadError).toContain('Body unavailable'))
  await app.settle()
  expect(t.flags()).toHaveLength(0)
  expect(t.message().flags).toEqual([])
})

it('preserves a star submitted before opening the row, while its response is pending', async () => {
  const backend = fakeBackend()
  backend.lists.INBOX = [mail('1', { flags: [] })]
  const write = deferred()
  backend.answer = call => call.path.endsWith('/flags') ? write.result : undefined
  app = await startApp()
  await app.click(app.row('1').querySelector('.star-btn')!)
  expect(backend.calls.filter(c => c.path.endsWith('/flags'))).toHaveLength(1)
  await app.click(app.row('1'))
  await app.until(() => expect(getState().messages[0].body).toBe('Body of 1'))
  write.finish({ success: true })
  await app.settle()
  expect(getState().messages[0].flags.slice().sort()).toEqual(['\\Flagged', '\\Seen'])
})

it('waits for the actual pending star when a second star shortcut is ignored', async () => {
  const t = await delayed(true)
  await app.press('s', {}, document.body)
  await app.press('u', {}, document.body)
  await app.press('s', {}, document.body)
  await t.open()
  expect(t.flags()).toHaveLength(1)
  t.change.finish({ success: true })
  await app.until(() => expect(t.flags()).toHaveLength(2))
  expect(t.flags()[1].body).toMatchObject({ remove: ['\\Seen'], add: [] })
  expect(t.message().flags.slice().sort()).toEqual(['\\Flagged', 'project'])
})

it('discards an old body and queued U after leaving and returning to the same folder', async () => {
  const t = await delayed(false)
  await app.press('u', {}, document.body)
  await app.click(app.sidebar('Archive'))
  await app.click(app.sidebar('Inbox'))
  t.response.finish({ body: 'Old request', flags: ['\\Seen'] })
  t.change.finish({ success: true })
  await app.settle()
  expect(t.flags()).toHaveLength(0)
  expect(t.message().body).not.toBe('Old request')
  expect(t.message().flags).toEqual([])
})
