import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mount, unmount, flushSync } from 'svelte'
import MovePicker from '../components/MovePicker.svelte'

const folders = ['INBOX', 'Alpha', 'Beta', 'Gamma'].map((id) => ({ id, name: id }))

let target: HTMLDivElement
let opener: HTMLButtonElement
let picked: string[]
let closed: number
let c: ReturnType<typeof mount>

beforeEach(() => {
  picked = []
  closed = 0
  opener = document.createElement('button')
  document.body.appendChild(opener)
  opener.focus()
  target = document.createElement('div')
  document.body.appendChild(target)
  c = mount(MovePicker, { target, props: { folders, current: 'INBOX', onPick: (p: string) => { picked.push(p) }, onClose: () => { closed++ } } })
  flushSync()
})
afterEach(async () => {
  await unmount(c)
  document.body.innerHTML = ''
})

function press(key: string, init: KeyboardEventInit = {}) {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  document.activeElement!.dispatchEvent(e)
  flushSync()
  return e
}
const input = () => target.querySelector('input') as HTMLInputElement
const button = (name: string) => [...target.querySelectorAll('button')].find((b) => b.textContent!.trim() === name)!

describe('Move to folder picker keyboard', () => {
  it('Enter in the filter picks the first match', () => {
    expect(document.activeElement).toBe(input())
    press('Enter')
    expect(picked).toEqual(['Alpha'])
  })

  it('Enter on another folder button or on Cancel is left to that button', () => {
    button('Gamma').focus()
    expect(press('Enter').defaultPrevented).toBe(false)
    button('Cancel').focus()
    expect(press('Enter').defaultPrevented).toBe(false)
    expect(picked).toEqual([])
  })

  it('the arrow keys walk from the filter through the folders and back', () => {
    press('ArrowDown')
    expect(document.activeElement).toBe(button('Alpha'))
    press('ArrowDown')
    expect(document.activeElement).toBe(button('Beta'))
    press('ArrowUp')
    press('ArrowUp')
    expect(document.activeElement).toBe(input())
  })

  it('Tab stays inside the dialog', () => {
    button('Cancel').focus()
    expect(press('Tab').defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(input())
    press('Tab', { shiftKey: true })
    expect(document.activeElement).toBe(button('Cancel'))
  })

  it('gives the focus back to where it came from on close', async () => {
    await unmount(c)
    expect(document.activeElement).toBe(opener)
    c = mount(MovePicker, { target, props: { folders, current: 'INBOX', onPick: () => {}, onClose: () => {} } })
  })
})
