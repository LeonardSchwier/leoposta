import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { attachTitlebar, isDragTarget, type TitlebarDeps } from '../lib/windowDrag'

let bar: HTMLElement
let deps: TitlebarDeps
let run: ReturnType<typeof vi.fn<TitlebarDeps['run']>>
let stop: () => void

beforeEach(() => {
  document.body.innerHTML = `
    <header id="bar">
      <span id="title">Inbox</span>
      <button id="btn"><span id="btn-icon"></span></button>
      <input id="search" />
      <div data-no-drag><span id="nodrag">x</span></div>
    </header>
    <main id="outside"></main>`
  bar = document.getElementById('bar')!
  deps = {
    actions: { double: 'toggle-maximize', middle: 'lower', right: 'menu' },
    run: (run = vi.fn<TitlebarDeps['run']>().mockResolvedValue(true)),
    showMenu: vi.fn(),
  }
  stop = attachTitlebar(bar, () => deps)
})
afterEach(() => stop())

const el = (id: string) => document.getElementById(id)!
function press(target: Element, init: MouseEventInit) {
  target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: 10, clientY: 10, ...init }))
}
function move(x: number, y: number, buttons = 1) {
  window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: y, buttons }))
}

describe('isDragTarget', () => {
  it('is never a popover or dialog that is opened from inside the header bar', () => {
    bar.insertAdjacentHTML('beforeend', '<div role="menu"><div id="sep"></div></div><div class="lp-backdrop" id="back"><div role="dialog"><p id="text">Snooze</p></div></div>')
    for (const id of ['sep', 'back', 'text']) expect(isDragTarget(el(id), bar), id).toBe(false)
  })

  it('is empty header space, never a control', () => {
    expect(isDragTarget(el('bar'), bar)).toBe(true)
    expect(isDragTarget(el('title'), bar)).toBe(true)
    expect(isDragTarget(el('btn'), bar)).toBe(false)
    expect(isDragTarget(el('btn-icon'), bar)).toBe(false)
    expect(isDragTarget(el('search'), bar)).toBe(false)
    expect(isDragTarget(el('nodrag'), bar)).toBe(false)
    expect(isDragTarget(el('outside'), bar)).toBe(false)
    expect(isDragTarget(null, bar)).toBe(false)
  })
})

describe('attachTitlebar (§5.3)', () => {
  it('starts a move only once the pointer really moves with the button held', () => {
    press(el('title'), { button: 0, detail: 1 })
    move(12, 11)
    expect(deps.run).not.toHaveBeenCalled()
    move(16, 10)
    expect(deps.run).toHaveBeenCalledExactlyOnceWith('drag')
    move(40, 40)
    expect(deps.run).toHaveBeenCalledOnce()
  })

  it('does not drag after the button was released', () => {
    press(el('title'), { button: 0, detail: 1 })
    window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    move(50, 50)
    expect(deps.run).not.toHaveBeenCalled()
  })

  it('a move with no button held (released outside) ends it too', () => {
    press(el('title'), { button: 0, detail: 1 })
    move(50, 50, 0)
    move(60, 60, 1)
    expect(deps.run).not.toHaveBeenCalled()
  })

  it('never drags from a button or an entry', () => {
    press(el('btn'), { button: 0, detail: 1 })
    move(50, 50)
    press(el('search'), { button: 0, detail: 1 })
    move(80, 80)
    expect(deps.run).not.toHaveBeenCalled()
  })

  it('runs the double-click action from the settings', () => {
    press(el('title'), { button: 0, detail: 1 })
    press(el('title'), { button: 0, detail: 2 })
    expect(deps.run).toHaveBeenCalledExactlyOnceWith('toggle-maximize')
    deps.actions = { ...deps.actions, double: 'minimize' }
    press(el('title'), { button: 0, detail: 2 })
    expect(deps.run).toHaveBeenLastCalledWith('minimize')
    deps.actions = { ...deps.actions, double: 'none' }
    press(el('title'), { button: 0, detail: 2 })
    expect(deps.run).toHaveBeenCalledTimes(2)
  })

  it('runs the middle-click action', () => {
    press(el('title'), { button: 1, detail: 1 })
    expect(deps.run).toHaveBeenCalledExactlyOnceWith('lower')
  })

  it('right click opens the window menu and falls back to our own menu', async () => {
    const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 30, clientY: 20 })
    el('title').dispatchEvent(e)
    expect(e.defaultPrevented).toBe(true)
    expect(deps.run).toHaveBeenCalledExactlyOnceWith('menu')
    expect(deps.showMenu).not.toHaveBeenCalled()
    ;run.mockResolvedValueOnce(false)
    el('title').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 31, clientY: 21 }))
    await vi.waitFor(() => expect(deps.showMenu).toHaveBeenCalledWith(31, 21))
    ;run.mockRejectedValueOnce(new Error('no ipc'))
    el('title').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 32, clientY: 22 }))
    await vi.waitFor(() => expect(deps.showMenu).toHaveBeenCalledWith(32, 22))
  })

  it('leaves the context menu of controls and entries alone', () => {
    const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    el('search').dispatchEvent(e)
    expect(e.defaultPrevented).toBe(false)
    expect(deps.run).not.toHaveBeenCalled()
  })

  it('stops listening when detached', () => {
    stop()
    press(el('title'), { button: 0, detail: 2 })
    press(el('title'), { button: 0, detail: 1 })
    move(80, 80)
    expect(deps.run).not.toHaveBeenCalled()
  })
})
