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

describe('deleting a task with steps', () => {
  const parent = { ...water, uid: 'p', href: '/c/p.ics', summary: 'Parent', rrule: '', next: undefined }
  const child = { ...parent, uid: 's', href: '/c/s.ics', summary: 'Child', parent: 'p' }

  async function deleteWith(status: number) {
    vi.stubGlobal('confirm', () => true)
    setAccounts([{ id: '1', email: 'erika@example.test' }] as MailAccount[])
    setActiveAccount('1')
    const deletes: string[] = []
    let reads = 0
    setFetch(async (url: string, init?: TestInit) => {
      if (url.includes('/tasks/lists')) return jsonResponse(200, { configured: true, lists: [{ href: '/c/', name: 'Home' }] })
      if (init?.method === 'DELETE') {
        deletes.push(decodeURIComponent(url.slice(url.indexOf('?'))))
        return jsonResponse(status, status < 400 ? { success: true } : { error: 'changed' })
      }
      reads++
      return jsonResponse(200, { tasks: [parent, child] })
    })
    target = document.createElement('div')
    document.body.appendChild(target)
    view = mountWith(Tasks, target, { showToast: () => {} })
    const open = () => [...target.querySelectorAll<HTMLButtonElement>('button.open')].find((b) => b.textContent!.includes('Parent'))
    await vi.waitFor(() => expect(open()).toBeDefined())
    open()!.click()
    flushSync()
    target.querySelector<HTMLButtonElement>('.actions .danger')!.click()
    await vi.waitFor(() => expect(reads).toBe(2))
    vi.unstubAllGlobals()
    return deletes
  }

  it('deletes the task first and names it as what each step depends on', async () => {
    const deletes = await deleteWith(200)
    expect(deletes).toHaveLength(2)
    expect(deletes[0]).toContain('href=/c/p.ics')
    expect(deletes[0]).not.toContain('parent=')
    expect(deletes[1]).toContain('href=/c/s.ics')
    expect(deletes[1]).toContain('parent=/c/p.ics')
  })

  it('keeps the steps when the task cannot be deleted', async () => {
    expect(await deleteWith(409)).toHaveLength(1)
  })
})

it('a focus refresh cannot grant deletion of a newer version behind the open form', async () => {
  render()
  await vi.waitFor(() => expect(box()).not.toBeNull())
  target.querySelector<HTMLButtonElement>('button.open')!.click()
  flushSync()
  let deletion = ''
  setFetch(async (url: string, init?: TestInit) => {
    if (url.includes('/tasks/lists')) return jsonResponse(200, { configured: true, lists: [{ href: '/c/', name: 'Home' }] })
    if (init?.method === 'DELETE') {
      deletion = url
      return jsonResponse(409, { error: 'Changed' })
    }
    return jsonResponse(200, { tasks: [{ ...water, etag: 'e2', summary: 'Updated' }] })
  })
  window.dispatchEvent(new Event('focus'))
  await vi.waitFor(() => expect(target.querySelector('button.open')?.textContent).toContain('Updated'))
  vi.stubGlobal('confirm', () => true)
  try {
    target.querySelector<HTMLButtonElement>('.actions .danger')!.click()
    await vi.waitFor(() => expect(deletion).not.toBe(''))
    expect(deletion).toContain('etag=e1')
  } finally {
    vi.unstubAllGlobals()
  }
})

it('protects the task being written, retires the old row and keeps it retired when the refresh fails', async () => {
  render()
  await vi.waitFor(() => expect(box()).not.toBeNull())
  const row = () => target.querySelector<HTMLButtonElement>('button.open')
  let finishWrite!: () => void
  let finishRead!: () => void
  const writing = new Promise<void>(resolve => { finishWrite = resolve })
  const reading = new Promise<void>(resolve => { finishRead = resolve })
  let reads = 0
  let puts = 0
  setFetch(async (url, init) => {
    if (init?.method === 'PUT') {
      puts++
      await writing
      return jsonResponse(200, { success: true })
    }
    if (url.includes('/tasks/lists')) return jsonResponse(200, { configured: true, lists: [{ href: '/c/', name: 'Home' }] })
    if (++reads === 1) {
      await reading
      return jsonResponse(503, { error: 'Refresh failed' })
    }
    return jsonResponse(200, { tasks: [{ ...water, etag: 'e2', summary: 'Updated' }] })
  })
  box()!.click()
  flushSync()
  try {
    expect(row()!.disabled).toBe(true)
    row()!.click()
    flushSync()
    expect(target.querySelector('[role=dialog]')).toBeNull()
    finishWrite()
    await vi.waitFor(() => expect(reads).toBe(1))
    expect(row()).toBeNull()
  } finally {
    finishWrite()
    finishRead()
  }
  await vi.waitFor(() => expect(target.querySelector('[role=alert]')).not.toBeNull())
  expect(row()).toBeNull()
  target.querySelector<HTMLButtonElement>('[role=alert] button')!.click()
  await vi.waitFor(() => expect(row()?.textContent).toContain('Updated'))
  expect(row()?.disabled).toBe(false)
  expect(puts).toBe(1)
})

it('rejects Escape, Cancel and another submit during a task write but keeps the draft after refusal', async () => {
  render()
  await vi.waitFor(() => expect(box()).not.toBeNull())
  target.querySelector<HTMLButtonElement>('button.open')!.click()
  flushSync()
  const form = target.querySelector<HTMLFormElement>('form.editor')!
  const title = form.querySelector('input')!
  title.value = 'Edited water'
  title.dispatchEvent(new Event('input', { bubbles: true }))
  flushSync()
  let release!: () => void
  const waiting = new Promise<void>(resolve => { release = resolve })
  let puts = 0
  setFetch(async (_url, init) => {
    if (init?.method === 'PUT') {
      puts++
      await waiting
      return jsonResponse(409, { error: 'Changed' })
    }
    return jsonResponse(200, { tasks: [water] })
  })
  const cancel = form.querySelector<HTMLButtonElement>('.actions button:not(.danger):not(.primary)')!
  form.requestSubmit()
  flushSync()
  try {
    expect(cancel.disabled).toBe(true)
    cancel.click()
    title.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    form.requestSubmit()
    flushSync()
    expect(form.isConnected).toBe(true)
    expect(puts).toBe(1)
  } finally {
    release()
  }
  await vi.waitFor(() => expect(cancel.disabled).toBe(false))
  expect(title.value).toBe('Edited water')
  cancel.click()
  flushSync()
  expect(target.querySelector('[role=dialog]')).toBeNull()
})
