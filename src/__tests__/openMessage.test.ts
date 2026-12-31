import { describe, it, expect, vi } from 'vitest'
import { loadMessageBody, keepLoadedBodies, type OpenMessageDeps } from '../lib/openMessage'
import type { MailMessage } from '../store'

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function setup(fetchMessage: OpenMessageDeps['fetchMessage']) {
  const ctx = { activeFolder: 'INBOX', activeAccountId: 'a1' as string | null }
  const update = vi.fn()
  const onGone = vi.fn()
  const deps: OpenMessageDeps = { fetchMessage, context: () => ctx, update, onGone }
  return { ctx, update, onGone, deps }
}

const msg = (id: string, folder: string, extra: Partial<MailMessage> = {}): MailMessage =>
  ({ id, folder, from: 'a', to: [], subject: id, body: '', date: '', flags: [], headers: {}, ...extra })

describe('loadMessageBody', () => {
  it('applies the body and marks it loaded', async () => {
    const { update, deps } = setup(async () => ({ body: 'hi', bodyHtml: '', attachments: [], flags: ['\\Seen'] }))
    await loadMessageBody('1', deps)
    expect(update).toHaveBeenCalledWith('1', expect.objectContaining({ body: 'hi', bodyLoaded: true, flags: ['\\Seen'] }))
  })

  it('drops an answer that arrives after the user switched folder (same UID elsewhere)', async () => {
    const d = deferred<Record<string, unknown>>()
    const { ctx, update, deps } = setup(() => d.promise)
    const p = loadMessageBody('1', deps)
    ctx.activeFolder = 'Archive'
    d.resolve({ body: 'INBOX BODY' })
    await p
    expect(update).not.toHaveBeenCalled()
  })

  it('drops an answer that arrives after the user switched account', async () => {
    const d = deferred<Record<string, unknown>>()
    const { ctx, update, deps } = setup(() => d.promise)
    const p = loadMessageBody('1', deps)
    ctx.activeAccountId = 'a2'
    d.resolve({ body: 'other account' })
    await p
    expect(update).not.toHaveBeenCalled()
  })

  it('shows an error instead of an empty body when the server does not answer', async () => {
    const { update, deps } = setup(async () => { throw Object.assign(new Error('Command failed'), { status: 500 }) })
    await loadMessageBody('1', deps)
    expect(update).toHaveBeenCalledWith('1', expect.objectContaining({ loadError: expect.stringContaining('Command failed') }))
  })
})

describe('keepLoadedBodies', () => {
  it('a refreshed list keeps the body of an opened message', () => {
    const prev = [msg('1', 'INBOX', { body: 'opened', bodyLoaded: true, attachments: [{ id: '0', filename: 'a', contentType: '', size: 1 }] }), msg('2', 'INBOX')]
    const next = [msg('3', 'INBOX'), msg('1', 'INBOX', { flags: ['\\Seen'] }), msg('2', 'INBOX')]
    const out = keepLoadedBodies(prev, next)
    expect(out.map((m) => m.id)).toEqual(['3', '1', '2'])
    expect(out[1]).toMatchObject({ body: 'opened', bodyLoaded: true, flags: ['\\Seen'] })
    expect(out[1].attachments?.[0].id).toBe('0')
    expect(out[2].bodyLoaded).toBeUndefined()
  })

  it('does not carry a body to the same UID in another folder', () => {
    const out = keepLoadedBodies([msg('1', 'INBOX', { body: 'x', bodyLoaded: true })], [msg('1', 'Archive')])
    expect(out[0].body).toBe('')
  })
})

describe('loadMessageBody: a message deleted on the server (404)', () => {
  it('goes to onGone (the app drops the row + toast), never an in-pane notice', async () => {
    const update = vi.fn()
    const onGone = vi.fn()
    await loadMessageBody('7', {
      fetchMessage: async () => { throw Object.assign(new Error('message_not_found'), { status: 404 }) },
      context: () => ({ activeFolder: 'INBOX', activeAccountId: 'a' }),
      update,
      onGone
    })
    expect(onGone).toHaveBeenCalledWith('7')
    expect(update).not.toHaveBeenCalled()
  })

  it('a late 404 after the user moved to another folder does nothing', async () => {
    const d = deferred<Record<string, unknown>>()
    const { ctx, update, onGone, deps } = setup(() => d.promise)
    const p = loadMessageBody('1', deps)
    ctx.activeFolder = 'Archive'
    d.reject(Object.assign(new Error('message_not_found'), { status: 404 }))
    await p
    expect(onGone).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
  })
})

describe('every field of an opened message survives loading, list refreshes and merges', () => {
  const unsubscribe = { url: 'https://news.example.test/u', mailto: null, oneClick: false }
  const auth = { authservId: 'mx.mailhost.test', receivedBy: 'imap.mailhost.test', spf: 'pass', dkim: [], dmarc: 'fail' }
  const invitation = { method: 'REQUEST', uid: 'u1', sequence: 0, dtstamp: '', summary: 'Plan', location: '', start: '20261215T090000Z', end: '', allDay: false, recurring: false, recurrenceId: '', organizer: null, attendees: [], own: null }
  const full = { body: 'b', bodyHtml: '<p>b</p>', attachments: [], cc: [], bcc: [], unsubscribe, auth, invitation, replyTo: ['r@example.test'], messageId: '<m@example.test>', references: ['<x@example.test>'] }

  it('marks a copied invitation during body loading and keeps the read-only flag through a refresh', async () => {
    const { update, deps } = setup(async () => ({ ...full, offline: true }))
    await loadMessageBody('1', deps)
    const patch = update.mock.calls[0][1]
    expect(patch.invitation).toEqual({ ...invitation, offline: true })
    expect(invitation).not.toHaveProperty('offline')
    const visible = { ...msg('1', 'INBOX'), ...patch }
    expect(keepLoadedBodies([visible], [msg('1', 'INBOX')])[0].invitation?.offline).toBe(true)
  })

  it('loadMessageBody applies them all', async () => {
    const { update, deps } = setup(async () => full)
    await loadMessageBody('1', deps)
    expect(update).toHaveBeenCalledWith('1', expect.objectContaining({ unsubscribe, auth, invitation, replyTo: ['r@example.test'], messageId: '<m@example.test>', references: ['<x@example.test>'] }))
  })

  it('keepLoadedBodies and mergeRefreshed keep them on a refreshed list', async () => {
    const { mergeRefreshed } = await import('../lib/listSync')
    const opened = msg('1', 'INBOX', { ...full, bodyLoaded: true })
    expect(keepLoadedBodies([opened], [msg('1', 'INBOX')])[0]).toMatchObject({ unsubscribe, auth, invitation, replyTo: ['r@example.test'], messageId: '<m@example.test>' })
    expect(mergeRefreshed([opened], [msg('1', 'INBOX')])[0]).toMatchObject({ unsubscribe, auth, invitation, replyTo: ['r@example.test'], messageId: '<m@example.test>' })
  })
})
