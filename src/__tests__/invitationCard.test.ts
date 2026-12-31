import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { unmount } from 'svelte'
import InvitationCard from '../components/InvitationCard.svelte'
import { setFetch, mountWith, jsonResponse } from './helpers'
import type { Invitation, StoredCopy } from '../lib/invitation'

const tick = () => vi.advanceTimersByTimeAsync(50)
const invitation: Invitation = {
  method: 'REQUEST', uid: 'u1', sequence: 0, dtstamp: '20261208T090000Z', summary: 'Planning', location: '', start: '20261215T090000Z', end: '20261215T100000Z',
  allDay: false, recurring: false, recurrenceId: '', organizer: { address: 'max@example.test', name: 'Max' }, attendees: [], own: { address: 'erika@example.test', partstat: 'NEEDS-ACTION' }
}
const copy: StoredCopy = { href: '/cal/u1.ics', etag: 'r1', preview: 'a'.repeat(64), sequence: 0, dtstamp: '20261208T090000Z', partstat: 'NEEDS-ACTION' }

let target: HTMLDivElement
let component: Record<string, never>
let replies: string[]
let replyBodies: Record<string, unknown>[]
let replyAnswers: (() => unknown)[]
let changes: string[]
let changeBodies: Record<string, unknown>[]

function stub(opts: { listFails?: boolean, stored?: StoredCopy | null }): void {
  setFetch(async (input: string, init) => {
    const url = String(input)
    if (url.includes('/calendar/calendars')) {
      return opts.listFails ? jsonResponse(502, { error: 'CalDAV unreachable' }) : jsonResponse(200, { calendars: [{ href: '/cal/', displayname: 'Work' }] })
    }
    if (url.includes('/defaults')) return jsonResponse(200, { calendar: '', addressBook: '' })
    if (url.includes('/invitation/reply')) {
      replies.push(url)
      replyBodies.push(JSON.parse(init?.body ?? '{}'))
      const scripted = replyAnswers.shift()
      if (scripted) return scripted()
      return jsonResponse(200, { success: true, sent: true, stored: null })
    }
    if (/invitation\/(add|remove)/.test(url)) {
      changes.push(url)
      changeBodies.push(JSON.parse(init?.body ?? '{}'))
      return jsonResponse(200, { success: true, stored: null })
    }
    return jsonResponse(200, { invitation, stored: opts.stored ?? null, calendar: url.includes('calendar=') })
  })
}

async function start(sender = 'max@example.test', inv: Invitation = invitation, mail = { messageId: '1', folder: 'INBOX', originalId: '' }): Promise<void> {
  component = mountWith(InvitationCard, target, { ...mail, invitation: inv, sender })
  await vi.waitFor(() => expect(target.textContent).not.toContain('Checking your calendar…'))
  await tick()
}
const click = async (text: string) => {
  ;[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)!.click()
  await tick()
}
const status = () => target.querySelector('[data-testid="invitation-status"]')?.textContent?.trim()

beforeEach(() => {
  localStorage.clear()
  vi.useFakeTimers()
  replies = []
  replyBodies = []
  replyAnswers = []
  changes = []
  changeBodies = []
  target = document.createElement('div')
  document.body.appendChild(target)
})
afterEach(() => {
  unmount(component)
  target.remove()
  vi.useRealTimers()
})

describe('InvitationCard', () => {
  it('a failed calendar check is not shown as "no calendar", and an answer does not claim a calendar entry', async () => {
    stub({ listFails: true })
    await start()
    expect(target.textContent).toContain('The calendar could not be checked: CalDAV unreachable')
    expect(target.textContent).not.toContain('Set up a calendar')
    await click('Accept')
    expect(replies).toHaveLength(1)
    expect(target.textContent).toContain('Accepted — the organizer was told. Your calendar was not updated.')
    expect(status()).toBe('You accepted')
  })
  it('an answer whose outcome is unknown keeps its request and is sent again only after a question', async () => {
    stub({ stored: copy })
    replyAnswers = [
      () => { throw new TypeError('Failed to fetch') },
      () => jsonResponse(409, { error: 'It may already have been sent.', code: 'send_unknown' })
    ]
    await start()
    await click('Accept')
    expect(document.querySelector('[aria-label="Send this answer again?"]')).toBeNull()
    await click('Accept')
    expect(document.querySelector('[aria-label="Send this answer again?"]')?.textContent).toContain('may already have been sent')
    expect(replies).toHaveLength(2)
    await click('Send again')
    expect(target.textContent).toContain('Accepted — the organizer was told.')
    expect(new Set(replyBodies.map((b) => b.sendId)).size).toBe(1)
    expect(replyBodies.map((b) => b.resend)).toEqual([undefined, undefined, true])
    await click('Decline')
    expect(replyBodies[3].sendId).not.toBe(replyBodies[0].sendId)
  })
  it('after Decline the status says it was declined', async () => {
    stub({ stored: copy })
    await start()
    await click('Decline')
    expect(status()).toBe('You declined')
  })

  it('shows the address an answer goes to, also when the organizer has a name', async () => {
    stub({ stored: copy })
    await start()
    expect(target.querySelector('[data-testid="invitation-organizer"]')!.textContent).toBe('Organizer: Max <max@example.test>')
    expect(target.querySelector('[data-testid="invitation-sender-warning"]')).toBeNull()
  })
  it('the address alone when there is no name, and no warning for a difference in case', async () => {
    stub({ stored: copy })
    await start('MAX@example.test', { ...invitation, organizer: { address: 'max@example.test', name: '' } })
    expect(target.querySelector('[data-testid="invitation-organizer"]')!.textContent).toBe('Organizer: max@example.test')
    expect(target.querySelector('[data-testid="invitation-sender-warning"]')).toBeNull()
  })
  it('warns when the organizer is not the sender of the mail', async () => {
    stub({ stored: copy })
    await start('eve@example.test')
    expect(target.querySelector('[data-testid="invitation-sender-warning"]')!.textContent).toBe('This mail came from eve@example.test, but an answer goes to max@example.test.')
  })

  const event = { summary: 'Board meeting', start: '20261216T090000Z', end: '20261216T100000Z', allDay: false, organizer: { address: 'olga@example.test', name: '' } }
  const dialog = () => document.querySelector('[role="dialog"]')

  it('removes the portaled backdrop when its owner goes away', async () => {
    stub({ stored: { ...copy, conflict: 'organizer', event } })
    await start()
    await click('Accept')
    const wrapper = dialog()!.closest('.dialog-back')!.parentElement!
    expect(wrapper.parentElement).toBe(document.body)
    await unmount(component)
    expect(wrapper.isConnected).toBe(false)
    expect(replies).toHaveLength(0)
  })

  it('asks before an answer replaces an event of another organizer, and sends nothing on Cancel', async () => {
    stub({ stored: { ...copy, conflict: 'organizer', event } })
    await start()
    await click('Accept')
    expect(replies).toHaveLength(0)
    expect(dialog()!.getAttribute('aria-label')).toBe('Replace this event in your calendar?')
    expect(dialog()!.textContent).toContain('Board meeting')
    expect(dialog()!.textContent).toContain('organized by olga@example.test. This mail names max@example.test.')
    await click('Cancel')
    expect(dialog()).toBeNull()
    expect(replies).toHaveLength(0)
    await click('Accept')
    await click('Answer and Replace')
    expect(dialog()).toBeNull()
    expect(replies).toHaveLength(1)
    expect(replies[0]).toContain('confirm=1')
    expect(replyBodies[0]).toMatchObject({ preview: 'a'.repeat(64) })
  })
  it('asks before a cancellation from someone else removes the event', async () => {
    stub({ stored: { ...copy, conflict: 'sender', event } })
    await start('eve@example.test', { ...invitation, method: 'CANCEL' })
    await click('Remove from Calendar')
    expect(changes).toHaveLength(0)
    expect(dialog()!.textContent).toContain('This mail came from eve@example.test, not from max@example.test')
    await click('Remove Event')
    expect(changes).toHaveLength(1)
    expect(changeBodies[0]).toEqual({ preview: 'a'.repeat(64) })
    expect(changes[0]).toMatch(/\/remove\?.*confirm=1/)
  })
  it('without a conflict nothing is asked and the request is not marked as confirmed', async () => {
    stub({ stored: { ...copy, conflict: '', event } })
    await start()
    await click('Accept')
    expect(dialog()).toBeNull()
    expect(replies).toHaveLength(1)
    expect(replies[0]).not.toContain('confirm')
  })
})

it('lets the message link handler process invitation joins', async () => {
  stub({})
  const url = 'https://cloud.example.test/call/planning'
  await start('max@example.test', { ...invitation, meeting: { url, host: 'cloud.example.test', service: 'Nextcloud Talk' } })
  const link = target.querySelector<HTMLAnchorElement>('.join a')!
  const received = vi.fn((e: Event) => e.preventDefault())
  for (const type of ['click', 'auxclick']) {
    target.addEventListener(type, received)
    link.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: type === 'click' ? 0 : 1 }))
    target.removeEventListener(type, received)
  }
  expect(received).toHaveBeenCalledTimes(2)
})

it('an invitation opened from the offline copy shows its details and has no calendar or answer actions', async () => {
  setFetch(async (input: string) => {
    if (String(input).includes('/invitation')) return jsonResponse(200, { offline: true, calendar: false, stored: null, invitation })
    if (String(input).includes('/defaults')) return jsonResponse(200, { calendar: '', addressBook: '' })
    return jsonResponse(200, { configured: true, calendars: [{ uri: '/cal/', name: 'Work' }] })
  })
  await start()
  expect(target.textContent).toContain(invitation.summary)
  expect(target.textContent).toContain('Reconnect to the mail server and reopen this invitation to respond.')
  expect(target.querySelectorAll('button')).toHaveLength(0)
  expect(target.textContent).not.toContain('Set up a calendar')
})

it('loss of the live source in an open invitation immediately retires every mutating action', async () => {
  stub({})
  replyAnswers.push(() => jsonResponse(503, { code: 'invitation_offline', error: 'Offline' }))
  await start()
  await click('Accept')
  expect(replies).toHaveLength(1)
  expect(target.textContent).toContain('Reconnect to the mail server and reopen this invitation to respond.')
  expect(target.querySelectorAll('button')).toHaveLength(0)
  expect(target.textContent).not.toContain('Accepted')
})

it('keeps the approved revision through an unknown result and stops on a calendar conflict before retrying', async () => {
  stub({ stored: { ...copy, preview: 'c'.repeat(64) } })
  replyAnswers.push(() => jsonResponse(409, { code: 'send_unknown', error: 'Maybe delivered' }))
  replyAnswers.push(() => jsonResponse(409, { code: 'calendar_conflict', error: 'Reopen this invitation.' }))
  await start()
  await click('Accept')
  await click('Send again')
  expect(replyBodies.map((r) => r.preview)).toEqual(['c'.repeat(64), 'c'.repeat(64)])
  expect(replyBodies[0].sendId).toBe(replyBodies[1].sendId)
  expect(target.textContent).toContain('Reopen this invitation.')
  expect(target.querySelectorAll('button')).toHaveLength(0)
})

it('a confirmed email with a lost calendar race stays sent and never offers to send the answer twice', async () => {
  stub({ stored: copy })
  replyAnswers.push(() => jsonResponse(200, { success: true, sent: true, stored: copy, calendarError: 'The calendar changed meanwhile.' }))
  await start()
  await click('Accept')
  expect(replies).toHaveLength(1)
  expect(target.textContent).toContain('The reply was sent')
  expect(target.textContent).toContain('The calendar changed meanwhile.')
  expect(target.querySelectorAll('button')).toHaveLength(0)
  expect(document.querySelector("[role=dialog]")).toBeNull()
})

it('reopening after an unknown reply and a calendar conflict checks the same answer and ID without another automatic send', async () => {
  stub({ stored: copy })
  replyAnswers.push(() => jsonResponse(409, { code: 'send_unknown', error: 'Maybe delivered' }))
  replyAnswers.push(() => jsonResponse(409, { code: 'calendar_conflict', error: 'Open it again' }))
  await start()
  await click('Accept')
  await click('Send again')
  const id = replyBodies[0].sendId
  await unmount(component)
  stub({ stored: { ...copy, preview: 'e'.repeat(64) } })
  await start()
  expect(replyBodies).toHaveLength(2)
  expect(target.textContent).toContain('The delivery of your acceptance is not confirmed.')
  expect(target.textContent).not.toContain('Decline')
  expect(target.textContent).not.toContain('Maybe')
  expect(JSON.stringify(localStorage)).not.toContain(invitation.summary)
  expect(JSON.stringify(localStorage)).not.toContain('@example.test')
  expect(JSON.stringify(localStorage)).not.toContain('u1.ics')
  expect(JSON.stringify(localStorage)).not.toContain('ACCEPTED')
  await click('Accept')
  expect(replyBodies.map((r) => r.sendId)).toEqual([id, id, id])
  expect(replyBodies[2]).toMatchObject({ preview: 'e'.repeat(64), partstat: 'ACCEPTED' })
  expect(replyBodies[2].resend).toBeUndefined()
  expect(replyBodies[2].attemptedAt).toBe('1970-01-01T00:00:00.000Z')
  await unmount(component)
  await start()
  expect(target.textContent).not.toContain('not confirmed')
  expect(target.textContent).toContain('Decline')
})

it('a lost HTTP response survives reopening but a different invitation sequence uses a separate request', async () => {
  stub({ stored: copy })
  replyAnswers.push(() => { throw new TypeError('Failed to fetch') })
  await start()
  await click('Maybe')
  await unmount(component)
  await start('max@example.test', { ...invitation, sequence: invitation.sequence + 1 })
  expect(target.textContent).not.toContain('not confirmed')
  await click('Accept')
  await unmount(component)
  await start()
  expect(replyBodies).toHaveLength(2)
  expect(target.textContent).toContain('The delivery of your tentative answer is not confirmed.')
  await click('Maybe')
  expect(replyBodies[0].sendId).not.toBe(replyBodies[1].sendId)
  expect(replyBodies[0].sendId).toBe(replyBodies[2].sendId)
  expect(replyBodies[2].resend).toBeUndefined()
})

it('the offline message marker disables actions before calendar discovery can fail', async () => {
  stub({ listFails: true })
  await start('max@example.test', { ...invitation, offline: true })
  expect(target.textContent).toContain('Reconnect to the mail server')
  expect(target.querySelectorAll('button')).toHaveLength(0)
  expect(target.textContent).not.toContain('CalDAV unreachable')
})

it('the preview of an unverifiable calendar entry explains the restriction before any action', async () => {
  setFetch(async (input: string) => {
    if (String(input).includes('/invitation')) return jsonResponse(200, { unverified: true, calendar: true, stored: null, invitation })
    if (String(input).includes('/defaults')) return jsonResponse(200, { calendar: '', addressBook: '' })
    return jsonResponse(200, { configured: true, calendars: [{ href: '/cal/', displayname: 'Work' }] })
  })
  await start()
  expect(target.textContent).toContain('The calendar server did not provide a strong version for this event.')
  expect(target.textContent).not.toContain('Open the invitation again')
  expect(target.querySelectorAll('button')).toHaveLength(0)
  expect(target.textContent).not.toContain('Not in your calendar')
})

it('blocked browser storage cannot turn an unknown answer into a new submission', async () => {
  stub({ stored: copy })
  const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('Storage disabled') })
  try {
    await start()
    expect(target.textContent).toContain('delivery history')
    expect(target.textContent).not.toContain('Accept')
    expect(replyBodies).toHaveLength(0)
  } finally {
    read.mockRestore()
  }
})

it('an invalid reply marker cannot be silently replaced with a fresh request', async () => {
  stub({ stored: copy })
  replyAnswers.push(() => { throw new TypeError('Failed to fetch') })
  await start()
  await click('Accept')
  await unmount(component)
  const [key] = Object.keys(localStorage)
  expect(key).toMatch(/^invitation-attempt-v1:[0-9a-f]{64}$/)
  localStorage.setItem(key, 'damaged')
  await start()
  expect(target.textContent).toContain('delivery history')
  expect(target.textContent).not.toContain('Accept')
  expect(replyBodies).toHaveLength(1)
  expect(localStorage.getItem(key)).toBe('damaged')
})

it('moving to Archive keeps an uncertain invitation answer only for the same account, Message-ID and version', async () => {
  stub({ stored: copy })
  const originalId = '<plan-archive@example.test>'
  const inbox = { originalId, messageId: '15~alice@example.test', folder: 'INBOX' }
  const archive = { originalId, messageId: '24~alice@example.test', folder: 'Archive' }
  replyAnswers.push(() => jsonResponse(409, { code: 'send_unknown', error: 'Maybe delivered' }))
  await start('', { ...invitation, sourceDigest: '91'.repeat(32) }, inbox)
  await click('Accept')
  await click('Cancel')
  await unmount(component)
  for (const [mail, event] of [
    [{ ...archive, messageId: '24~someone@example.test' }, invitation],
    [{ ...archive, originalId: '<separate@example.test>' }, invitation],
    [archive, { ...invitation, sequence: invitation.sequence + 1 }],
    [archive, { ...invitation, recurrenceId: '20271201T120000Z' }],
  ] as const) {
    await start('', event, mail)
    expect(target.textContent).not.toContain('not confirmed')
    expect(target.textContent).toContain('Decline')
    await unmount(component)
  }
  await start('', { ...invitation, sourceDigest: '92'.repeat(32) }, archive)
  expect(target.textContent).toContain('The delivery of your acceptance is not confirmed.')
  expect(replyBodies).toHaveLength(1)
  await click('Accept')
  expect(replyBodies[1].sendId).toBe(replyBodies[0].sendId)
  expect(replyBodies[1].resend).toBeUndefined()
})

it('with neither a Message-ID nor a source digest the same UID in another folder does not inherit a different mail’s reply', async () => {
  stub({ stored: copy })
  replyAnswers.push(() => { throw new TypeError('Response lost') })
  await start()
  await click('Accept')
  await unmount(component)
  await start('', invitation, { folder: 'Archive', messageId: '1', originalId: '' })
  expect(target.textContent).not.toContain('not confirmed')
  expect(target.textContent).toContain('Maybe')
  await unmount(component)
  await start()
  expect(target.textContent).toContain('The delivery of your acceptance is not confirmed.')
  expect(replyBodies).toHaveLength(1)
})

it('a mail with no Message-ID carries its unanswered reply across folders by its exact MIME revision', async () => {
  stub({ stored: copy })
  const raw = 'ab'.repeat(32)
  const event = { ...invitation, sourceDigest: raw }
  const received = { messageId: '4~alice@example.test', folder: 'INBOX', originalId: '' }
  const archived = { ...received, messageId: '19~alice@example.test', folder: 'Archive' }
  replyAnswers.push(() => jsonResponse(409, { code: 'send_unknown', error: 'Maybe delivered' }))
  replyAnswers.push(() => jsonResponse(409, { code: 'send_unknown', error: 'Maybe delivered' }))
  await start('', event, received)
  await click('Accept')
  await click('Cancel')
  await unmount(component)
  expect(replyBodies).toHaveLength(1)
  expect(JSON.stringify(localStorage)).not.toContain(raw)
  for (const [mail, other] of [
    [archived, { ...event, sourceDigest: 'cd'.repeat(32) }],
    [archived, { ...event, sourceDigest: 'malformed' }],
    [archived, { ...event, sequence: event.sequence + 1 }],
    [archived, { ...event, recurrenceId: '20271201T120000Z' }],
    [{ ...archived, messageId: '19~other@example.test' }, event],
    [{ ...archived, originalId: '<different@example.test>' }, event],
  ] as const) {
    await start('', other, mail)
    expect(target.textContent).not.toContain('not confirmed')
    expect(target.textContent).toContain('Decline')
    await unmount(component)
  }
  await start('', event, archived)
  expect(target.textContent).toContain('The delivery of your acceptance is not confirmed.')
  expect(target.textContent).not.toContain('Decline')
  expect(replyBodies).toHaveLength(1)
  await click('Accept')
  expect(replyBodies[1].sendId).toBe(replyBodies[0].sendId)
  expect(replyBodies[1].resend).toBeUndefined()
  expect(document.querySelector('[aria-label="Send this answer again?"]')).not.toBeNull()
  await click('Send again')
  expect(replyBodies[2]).toMatchObject({ sendId: replyBodies[0].sendId, resend: true })
})
