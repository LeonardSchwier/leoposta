import { describe, it, expect, afterEach, vi } from 'vitest'
import { unmount, flushSync } from 'svelte'
import Tasks from '../components/Tasks.svelte'
import { setAccounts, setActiveAccount, type MailAccount } from '../store'
import { setFetch, mountWith, jsonResponse, type TestInit } from './helpers'

const ics = ['BEGIN:VCALENDAR', 'BEGIN:VTODO', 'UID:r', 'SUMMARY:Water', 'DUE;VALUE=DATE:20300506', 'RRULE:FREQ=DAILY', 'END:VTODO', 'END:VCALENDAR'].join('\r\n')
const water = { uid: 'r', href: '/c/r.ics', etag: 'e1', ics, summary: 'Water', notes: '', due: '20300506', start: '', done: false, completed: '', created: '', parent: '', rrule: 'FREQ=DAILY', next: '20300507', alarms: [] }

const sent: { url: string, account: string, body: string }[] = []

function stub() {
  sent.length = 0
  setFetch(async (url: string, init?: TestInit) => {
    sent.push({ url, account: init?.headers?.['x-account'] ?? '', body: init?.body ?? '' })
    if (url.includes('/tasks/lists')) return jsonResponse(200, { configured: true, lists: [{ href: '/c/', name: 'Home' }] })
    if (url.includes('/tasks/item')) return jsonResponse(200, { success: true })
    return jsonResponse(200, { tasks: [water] })
  })
}

let target: HTMLDivElement
let view: Record<string, unknown> | null = null

afterEach(() => {
  if (view) void unmount(view)
  view = null
  target.remove()
})

function render() {
  setAccounts([{ id: '1', email: 'erika@example.test' }, { id: '2', email: 'max@example.test' }] as MailAccount[])
  setActiveAccount('1')
  stub()
  target = document.createElement('div')
  document.body.appendChild(target)
  view = mountWith(Tasks, target, { showToast: () => {} })
}

const box = () => target.querySelector<HTMLInputElement>('input[aria-label="Done: Water"]')

describe('the tasks view', () => {
  it('keeps every request on the account it was opened for, also after a switch', async () => {
    render()
    await vi.waitFor(() => expect(box()).not.toBeNull())
    setActiveAccount('2')
    box()!.click()
    await vi.waitFor(() => expect(sent.filter((r) => r.url.includes('/tasks?'))).toHaveLength(2))
    flushSync()
    expect([...new Set(sent.map((r) => r.account))]).toEqual(['erika@example.test'])
    const saved = JSON.parse(sent.find((r) => r.url.includes('/tasks/item'))!.body)
    expect(saved.etag).toBe('e1')
    expect(saved.ics).toContain('DUE;VALUE=DATE:20300507')
  })
})
