export const KEYBOARD_HELP =
  'Ctrl+K palette · ? this help · n new · j/k or ↑/↓ navigate (Shift = multi-select) · Ctrl+Enter send · r reply · a archive · d delete · s star · u read/unread · v move · / search · Esc close'

export type GlobalShortcut = 'palette' | 'help' | null

export function globalShortcut(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey'>, typing: boolean): GlobalShortcut {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') return 'palette'
  if (e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey && !typing) return 'help'
  return null
}

export function isKeyRepeat(e: Pick<KeyboardEvent, 'repeat'>): boolean {
  return e.repeat === true
}
