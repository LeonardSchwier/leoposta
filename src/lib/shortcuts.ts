export interface Shortcut {
  label: string
  keys: string[][]
}

export interface ShortcutGroup {
  title: string
  shortcuts: Shortcut[]
}

export const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: 'General',
    shortcuts: [
      { label: 'Command palette', keys: [['Ctrl', 'K']] },
      { label: 'Main menu', keys: [['F10']] },
      { label: 'Preferences', keys: [['Ctrl', ',']] },
      { label: 'Keyboard shortcuts', keys: [['?'], ['Ctrl', '?']] },
      { label: 'Search', keys: [['/']] },
      { label: 'Close dialog or deselect', keys: [['Esc']] },
    ],
  },
  {
    title: 'Mail',
    shortcuts: [
      { label: 'New message', keys: [['N'], ['C'], ['Ctrl', 'N']] },
      { label: 'Next message', keys: [['J'], ['↓']] },
      { label: 'Previous message', keys: [['K'], ['↑']] },
      { label: 'Add next or previous to the selection', keys: [['Shift', '↓'], ['Shift', '↑']] },
      { label: 'Reply', keys: [['R']] },
      { label: 'Archive', keys: [['A']] },
      { label: 'Delete', keys: [['D'], ['Delete']] },
      { label: 'Star or unstar', keys: [['S']] },
      { label: 'Mark read or unread', keys: [['U']] },
      { label: 'Move to folder', keys: [['V']] },
    ],
  },
  {
    title: 'Compose',
    shortcuts: [
      { label: 'Send', keys: [['Ctrl', 'Enter']] },
    ],
  },
]

export type GlobalShortcut = 'palette' | 'help' | 'preferences' | 'menu' | null

type KeyInfo = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey'> & Partial<Pick<KeyboardEvent, 'shiftKey'>>

export function globalShortcut(e: KeyInfo, typing: boolean): GlobalShortcut {
  const command = e.ctrlKey || e.metaKey
  if (command && e.key.toLowerCase() === 'k') return 'palette'
  if (command && !e.altKey && e.key === ',') return 'preferences'
  if (command && !e.altKey && e.key === '?') return 'help'
  if (e.key === 'F10' && !command && !e.altKey && !e.shiftKey) return 'menu'
  if (e.key === '?' && !command && !e.altKey && !typing) return 'help'
  return null
}

export function isKeyRepeat(e: Pick<KeyboardEvent, 'repeat'>): boolean {
  return e.repeat === true
}

export function modalOpen(doc: Pick<Document, 'querySelector'> = document): boolean {
  return doc.querySelector('[aria-modal="true"]') !== null
}
