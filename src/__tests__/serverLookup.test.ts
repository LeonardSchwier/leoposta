import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { flushSync, unmount } from 'svelte'
import ServerLookup from '../components/ServerLookup.svelte'
import { setFetch, mountWith, jsonResponse } from './helpers'

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => queueMicrotask(() => r(null))); flushSync() }
const settings = { imap: { host: 'in.example.test', port: 993, tls: true }, smtp: { host: 'out.example.test', port: 465, tls: true }, username: 'erika@own.test', source: 'mx', elsewhere: ['in.example.test', 'out.example.test'] }

let target: HTMLDivElement
let component: Record<string, unknown> | undefined
let reply: { status: number, body: unknown }
let found: unknown[]
let calls: number

beforeEach(() => {
  reply = { status: 200, body: { settings } }
  found = []
  calls = 0
  setFetch(async () => { calls++; return jsonResponse(reply.status, reply.body) })
  target = document.createElement('div')
  document.body.appendChild(target)
})
afterEach(() => {
  if (component) unmount(component)
  component = undefined
  target.remove()
})

const open = (email: string) => { component = mountWith(ServerLookup, target, { email, onFound: (s: unknown) => { found.push(s) } }); flushSync() }
const press = async () => { target.querySelector('button')!.click(); target.querySelector('button')!.click(); await settle() }

describe('ServerLookup', () => {
  it('looks nothing up on its own and needs an address', async () => {
    open('erika')
    await press()
    expect(calls).toBe(0)
  })

  it('hands the settings over once and warns about servers outside the domain', async () => {
    open('erika@own.test')
    await settle()
    expect(calls).toBe(0)
    await press()
    expect(calls).toBe(1)
    expect(found).toEqual([settings])
    expect(target.textContent).toContain('in.example.test and out.example.test are outside your mail domain')
  })

  it('says when nothing was found', async () => {
    reply = { status: 200, body: { settings: null } }
    open('erika@own.test')
    await press()
    expect(found).toEqual([])
    expect(target.textContent).toContain('No settings were found')
  })

  it('shows why a lookup failed', async () => {
    reply = { status: 502, body: { error: 'could not be looked up' } }
    open('erika@own.test')
    await press()
    expect(target.querySelector('[role="alert"]')?.textContent).toContain('could not be looked up')
  })
})

it('unmounting during lookup prevents late updates and releases the form', async () => {
  const busy: boolean[] = []
  component = mountWith(ServerLookup, target, { email: 'erika@own.test', onFound: (s: unknown) => found.push(s), onBusy: (b: boolean) => busy.push(b) })
  flushSync()
  target.querySelector('button')!.click()
  await unmount(component)
  component = undefined
  await settle()
  expect(found).toEqual([])
  expect(busy).toEqual([true, false])
})
