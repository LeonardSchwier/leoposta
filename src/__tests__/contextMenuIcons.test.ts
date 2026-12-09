import { describe, it, expect, afterEach } from 'vitest'
import { mount, unmount } from 'svelte'
import ContextMenu from '../components/ContextMenu.svelte'
import { ICONS } from '../lib/icons'

let target: HTMLElement
let component: ReturnType<typeof mount> | null = null
afterEach(() => { if (component) unmount(component); component = null; target?.remove() })

describe('ContextMenu icons', () => {
  it('draws an item icon with the same symbolic icon element as the toolbar, never as text', () => {
    target = document.createElement('div')
    document.body.appendChild(target)
    component = mount(ContextMenu, { target, props: { x: 10, y: 10, items: [
      { label: 'Reply', icon: 'reply', action: () => {} },
      { label: 'Delete', icon: 'trash', danger: true, action: () => {} },
      { label: 'No icon', action: () => {} },
    ] } })
    const items = Array.from(target.querySelectorAll('.context-menu-item'))
    expect(items).toHaveLength(3)
    expect(items[0].querySelector('.icon')?.getAttribute('data-icon')).toBe('reply')
    expect(items[1].querySelector('.icon')?.getAttribute('data-icon')).toBe('trash')
    expect(items[2].querySelector('.icon')).toBeNull()
    expect(target.querySelector('.item-icon')?.textContent?.trim()).toBe('')
  })

  it('every icon the app asks for exists', () => {
    for (const name of ['reply', 'reply-all', 'forward', 'read', 'unread', 'starred', 'unstarred', 'folder', 'archive', 'inbox', 'junk', 'trash', 'add', 'edit']) {
      expect(Object.keys(ICONS)).toContain(name)
    }
  })
})
