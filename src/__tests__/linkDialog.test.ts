import { describe, it, expect, afterEach, vi } from 'vitest'
import { mount, unmount, flushSync } from 'svelte'
import LinkDialog from '../components/LinkDialog.svelte'
import { analyzeLink } from '../lib/cleanUrl'

afterEach(() => { document.body.innerHTML = '' })

function open(href: string, text: string) {
  const target = document.createElement('div')
  document.body.appendChild(target)
  const onOpen = vi.fn()
  const onCopy = vi.fn(async () => {})
  const onClose = vi.fn()
  const c = mount(LinkDialog, { target, props: { link: analyzeLink(href, text), onOpen, onCopy, onClose } })
  flushSync()
  return { c, target, onOpen, onCopy, onClose }
}
const button = (root: ParentNode, name: string) => [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === name) as HTMLButtonElement

describe('LinkDialog', () => {
  it('shows the site large and the cleaned address; Open opens the cleaned address', () => {
    const { c, target, onOpen } = open('https://www.shop.example.test/p?id=7&utm_source=nl', 'Shop now')
    expect(target.querySelector('[role="dialog"]')!.getAttribute('aria-label')).toBe('Open Link')
    expect(target.querySelector('.link-host')!.textContent).toBe('www.shop.example.test')
    expect(target.querySelector('.link-url')!.textContent).toBe('https://www.shop.example.test/p?id=7')
    expect(target.querySelectorAll('.link-warning')).toHaveLength(0)
    button(target, 'Open').click()
    expect(onOpen).toHaveBeenCalledWith('https://www.shop.example.test/p?id=7')
    unmount(c)
  })

  it('warns when the text shows another site, and about IDN hosts with both forms', () => {
    let d = open('https://evil.example.test/login', 'www.bank.example')
    expect(d.target.textContent).toMatch(/link text shows a different site/i)
    unmount(d.c)
    d = open('https://xn--pypal-4ve.example/', 'x')
    expect(d.target.textContent).toContain('pаypal.example')
    expect(d.target.textContent).toContain('xn--pypal-4ve.example')
    unmount(d.c)
  })

  it('a redirector: Open goes straight to the real destination', () => {
    const { c, target, onOpen } = open('https://www.google.com/url?q=https%3A%2F%2Fshop.example.test%2Fp%3Futm_source%3Dx', 'x')
    expect(target.textContent).toContain('https://shop.example.test/p')
    button(target, 'Open').click()
    expect(onOpen).toHaveBeenCalledWith('https://shop.example.test/p')
    unmount(c)
  })

  it('Copy Link copies the cleaned address; Cancel closes without opening', async () => {
    const { c, target, onOpen, onCopy, onClose } = open('https://shop.example.test/?fbclid=1&id=2', 'x')
    button(target, 'Copy Link').click()
    expect(onCopy).toHaveBeenCalledWith('https://shop.example.test/?id=2')
    await vi.waitFor(() => { flushSync(); expect(button(target, 'Copied')).toBeTruthy() })
    button(target, 'Cancel').click()
    expect(onClose).toHaveBeenCalled()
    expect(onOpen).not.toHaveBeenCalled()
    unmount(c)
  })
})

describe('LinkDialog: redirects', () => {
  it('names the target site and its warnings, not the redirector', () => {
    const { c, target } = open('https://www.google.com/url?q=http%3A%2F%2F192.0.2.7%2Fx', 'x')
    expect(target.querySelector('.link-host')!.textContent).toBe('192.0.2.7')
    expect(target.textContent).toContain('numeric IP address')
    expect(target.textContent).toContain('This is a redirect')
    unmount(c)
  })
  it('never offers to open a script address', () => {
    const { c, target, onOpen } = open('https://www.google.com/url?q=javascript:alert(1)', 'x')
    button(target, 'Open').click()
    expect(onOpen).toHaveBeenCalledWith('https://www.google.com/url?q=javascript:alert(1)')
    unmount(c)
  })
})
