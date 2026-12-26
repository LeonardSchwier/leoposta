import { writable } from 'svelte/store'
import { shellState } from './shell'

export type Layout = 'wide' | 'medium' | 'narrow'

export function layoutFor(widthPx: number, textScale = 1): Layout {
  const sp = widthPx / (textScale > 0 ? textScale : 1)
  if (sp > 860) return 'wide'
  return sp >= 500 ? 'medium' : 'narrow'
}

export const layout = writable<Layout>('wide')

export function startLayout(win: Window = window): () => void {
  let scale = 1
  const apply = () => layout.set(layoutFor(win.innerWidth, scale))
  const stopShell = shellState.subscribe((s) => {
    scale = s?.font.textScale ?? 1
    apply()
  })
  win.addEventListener('resize', apply)
  return () => {
    stopShell()
    win.removeEventListener('resize', apply)
  }
}
