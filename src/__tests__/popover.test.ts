import { afterEach, describe, expect, it } from 'vitest'
import { mount, unmount, flushSync } from 'svelte'
import ContextMenu from '../components/ContextMenu.svelte'

let c: ReturnType<typeof mount>
let target: HTMLDivElement
afterEach(() => { unmount(c); target.remove() })

function show(props: Record<string, unknown>) {
  target = document.createElement('div')
  document.body.appendChild(target)
  c = mount(ContextMenu, { target, props: { items: [{ label: 'One' }], ...props } })
  flushSync()
}

describe('popover arrow', () => {
  it('points from a menu button to its popover', () => {
    show({ x: 0, y: 50, anchorX: 500, label: 'More' })
    const arrow = target.querySelector<HTMLElement>('.popover-arrow')!
    expect(arrow.getAttribute('aria-hidden')).toBe('true')
    const menu = target.querySelector<HTMLElement>('.context-menu')!
    const left = parseFloat(menu.style.left)
    expect(left).toBeLessThan(500)
    expect(parseFloat(arrow.style.left) + 7).toBe(500)
  })

  it('is absent on a context menu at the pointer', () => {
    show({ x: 100, y: 100 })
    expect(target.querySelector('.popover-arrow')).toBeNull()
  })
})
