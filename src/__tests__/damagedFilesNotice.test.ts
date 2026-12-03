// @vitest-environment jsdom
// The server set a damaged state file aside at start (GET /api/status
// damagedFiles). The desktop app shows no server log, so the app says what
// happened and where the file was kept; Dismiss hides it for good (per
// set-aside file); nothing is shown on a clean start or when the status
// cannot be read.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mount, unmount, flushSync } from 'svelte'
import DamagedFilesNotice from '../components/DamagedFilesNotice.svelte'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const ACCOUNTS = { name: 'accounts.json', movedTo: '/data/leoposta/accounts.json.corrupt-20261202T101500Z', at: '2026-12-02T10:15:00Z' }
const RULES = { name: 'rules.json', movedTo: '/data/leoposta/rules.json.corrupt-20261202T101500Z', at: '2026-12-02T10:15:00Z' }

function stubStatus(damagedFiles: unknown[] | null) {
  globalThis.fetch = (async () => damagedFiles === null
    ? new Response('{}', { status: 500 })
    : new Response(JSON.stringify({ connected: false, accounts: [], damagedFiles }), { status: 200 })) as typeof fetch
}

let target: HTMLDivElement
beforeEach(() => { localStorage.clear(); target = document.createElement('div'); document.body.appendChild(target) })
afterEach(() => target.remove())

async function show() {
  const c = mount(DamagedFilesNotice, { target })
  await sleep(20)
  flushSync()
  return c
}

describe('DamagedFilesNotice', () => {
  it('names each damaged file in plain words and where it was kept', async () => {
    stubStatus([ACCOUNTS, RULES])
    const c = await show()
    const notes = target.querySelectorAll('[role="alert"]')
    expect(notes).toHaveLength(2)
    expect(notes[0].textContent).toContain('account settings could not be read')
    expect(notes[0].textContent).toContain(ACCOUNTS.movedTo)
    expect(notes[1].textContent).toContain('mail rules could not be read')
    unmount(c)
  })

  it('Dismiss hides it, also after a reload', async () => {
    stubStatus([ACCOUNTS])
    let c = await show()
    ;(target.querySelector('button') as HTMLButtonElement).click()
    flushSync()
    expect(target.querySelectorAll('[role="alert"]')).toHaveLength(0)
    unmount(c)
    c = await show()
    expect(target.querySelectorAll('[role="alert"]')).toHaveLength(0)
    unmount(c)
    // A file set aside later (another start) is shown again.
    stubStatus([ACCOUNTS, { ...ACCOUNTS, movedTo: ACCOUNTS.movedTo + '-2' }])
    c = await show()
    expect(target.querySelectorAll('[role="alert"]')).toHaveLength(1)
    unmount(c)
  })

  it('shows nothing on a clean start or when the status cannot be read', async () => {
    stubStatus([])
    let c = await show()
    expect(target.textContent?.trim()).toBe('')
    unmount(c)
    stubStatus(null)
    c = await show()
    expect(target.textContent?.trim()).toBe('')
    unmount(c)
  })
})
