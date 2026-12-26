import type { TitlebarAction, WindowAction } from './shell'

export interface TitlebarDeps {
  actions: { double: TitlebarAction; middle: TitlebarAction; right: TitlebarAction }
  run: (action: WindowAction) => Promise<boolean>
  showMenu: (x: number, y: number) => void
}

const INTERACTIVE = [
  'button', 'a[href]', 'input', 'select', 'textarea', 'label', 'summary',
  '[role="button"]', '[role="menuitem"]', '[role="tab"]', '[role="switch"]',
  '[role="checkbox"]', '[role="combobox"]', '[role="searchbox"]', '[role="textbox"]',
  '[contenteditable=""]', '[contenteditable="true"]', '[data-no-drag]',
  '[role="menu"]', '[role="dialog"]', '.lp-backdrop',
].join(',')

export function isDragTarget(target: EventTarget | null, region: Element): boolean {
  if (!(target instanceof Element) || !region.contains(target)) return false
  const control = target.closest(INTERACTIVE)
  return !control || !region.contains(control)
}

const DRAG_THRESHOLD = 4

function perform(action: TitlebarAction, deps: TitlebarDeps, x: number, y: number) {
  if (action === 'none') return
  if (action === 'menu') {
    deps.run('menu').then((ok) => { if (!ok) deps.showMenu(x, y) }, () => deps.showMenu(x, y))
    return
  }
  deps.run(action).catch(() => {})
}

export function attachTitlebar(region: HTMLElement, getDeps: () => TitlebarDeps): () => void {
  const win = region.ownerDocument.defaultView || window
  let armed: { x: number; y: number } | null = null

  function onDown(e: MouseEvent) {
    if (!isDragTarget(e.target, region)) return
    const deps = getDeps()
    if (e.button === 0) {
      if (e.detail === 2) {
        armed = null
        perform(deps.actions.double, deps, e.clientX, e.clientY)
      } else if (e.detail <= 1) {
        armed = { x: e.clientX, y: e.clientY }
      }
    } else if (e.button === 1) {
      e.preventDefault()
      perform(deps.actions.middle, deps, e.clientX, e.clientY)
    }
  }
  function onMove(e: MouseEvent) {
    if (!armed) return
    if ((e.buttons & 1) === 0) { armed = null; return }
    if (Math.hypot(e.clientX - armed.x, e.clientY - armed.y) < DRAG_THRESHOLD) return
    armed = null
    getDeps().run('drag').catch(() => {})
  }
  function onUp() { armed = null }
  function onContext(e: MouseEvent) {
    if (!isDragTarget(e.target, region)) return
    e.preventDefault()
    const deps = getDeps()
    perform(deps.actions.right, deps, e.clientX, e.clientY)
  }

  region.addEventListener('mousedown', onDown)
  region.addEventListener('contextmenu', onContext)
  win.addEventListener('mousemove', onMove)
  win.addEventListener('mouseup', onUp)
  win.addEventListener('blur', onUp)
  return () => {
    region.removeEventListener('mousedown', onDown)
    region.removeEventListener('contextmenu', onContext)
    win.removeEventListener('mousemove', onMove)
    win.removeEventListener('mouseup', onUp)
    win.removeEventListener('blur', onUp)
    armed = null
  }
}
