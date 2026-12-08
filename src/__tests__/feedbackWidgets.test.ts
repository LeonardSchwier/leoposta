import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mount, unmount, flushSync, createRawSnippet } from 'svelte'
import StatusPage from '../components/StatusPage.svelte'
import Banner from '../components/Banner.svelte'

let target: HTMLDivElement
beforeEach(() => { target = document.createElement('div'); document.body.appendChild(target) })
afterEach(() => { document.body.innerHTML = '' })

describe('StatusPage (AdwStatusPage)', () => {
  it('shows a symbolic icon, a title heading and the description', () => {
    const c = mount(StatusPage, { target, props: { icon: 'inbox', title: 'No Messages', description: 'New mail shows up here.' } })
    flushSync()
    const page = target.querySelector('.status-page')!
    expect(page.querySelector('[data-icon="inbox"]')).not.toBeNull()
    expect(page.querySelector('h2')!.textContent).toBe('No Messages')
    expect(page.querySelector('.status-description')!.textContent).toBe('New mail shows up here.')
    expect(page.classList.contains('compact')).toBe(false)
    unmount(c)
  })

  it('compact variant, extra class and child content', () => {
    const child = createRawSnippet(() => ({ render: () => '<button type="button">Set up an account</button>' }))
    const c = mount(StatusPage, { target, props: { icon: 'unread', title: 'No Message Selected', compact: true, class: 'empty-state', children: child } })
    flushSync()
    const page = target.querySelector('.status-page')!
    expect(page.classList.contains('compact')).toBe(true)
    expect(page.classList.contains('empty-state')).toBe(true)
    expect(page.querySelector('.status-description')).toBeNull()
    expect(page.querySelector('button')!.textContent).toBe('Set up an account')
    unmount(c)
  })
})

describe('Banner (AdwBanner)', () => {
  it('is a status line with its title', () => {
    const c = mount(Banner, { target, props: { title: 'Offline — showing 2 cached messages' } })
    flushSync()
    const b = target.querySelector('.banner')!
    expect(b.getAttribute('role')).toBe('status')
    expect(b.textContent!.trim()).toBe('Offline — showing 2 cached messages')
    unmount(c)
  })
})
