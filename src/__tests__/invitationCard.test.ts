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
const copy: StoredCopy = { href: '/cal/u1.ics', etag: '', sequence: 0, dtstamp: '20261208T090000Z', partstat: 'NEEDS-ACTION' }

let target: HTMLDivElement
let component: Record<string, never>
let replies: string[]
let replyBodies: Record<string, unknown>[]
let replyAnswers: (() => unknown)[]
let changes: string[]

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
      return jsonResponse(200, { success: true, stored: null })
    }
    return jsonResponse(200, { invitation, stored: opts.stored ?? null, calendar: url.includes('calendar=') })
  })
}

async function start(sender = 'max@example.test', inv: Invitation = invitation): Promise<void> {
  component = mountWith(InvitationCard, target, { messageId: '1', folder: 'INBOX', invitation: inv, sender })
  await tick()
}
const click = async (text: string) => {
  ;[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)!.click()
  await tick()
}
const status = () => target.querySelector('[data-testid="invitation-status"]')?.textContent?.trim()

beforeEach(() => {
  vi.useFakeTimers()
  replies = []
  replyBodies = []
  replyAnswers = []
  changes = []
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
  })
  it('asks before a cancellation from someone else removes the event', async () => {
    stub({ stored: { ...copy, conflict: 'sender', event } })
    await start('eve@example.test', { ...invitation, method: 'CANCEL' })
    await click('Remove from Calendar')
    expect(changes).toHaveLength(0)
    expect(dialog()!.textContent).toContain('This mail came from eve@example.test, not from max@example.test')
    await click('Remove Event')
    expect(changes).toHaveLength(1)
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
