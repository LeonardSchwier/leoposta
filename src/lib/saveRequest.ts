import { writable, get } from 'svelte/store'
import { preferences, savePreferences } from './preferences'
import type { SaveChoice, SaveDeps } from './attachmentDownload'

export interface SaveRequest {
  filename: string
  dir: string
  answer: (choice: SaveChoice | null) => void
}

export const saveRequest = writable<SaveRequest | null>(null)

export function askWhereToSave(filename: string, dir: string): Promise<SaveChoice | null> {
  return new Promise((resolve) => {
    get(saveRequest)?.answer(null)
    saveRequest.set({
      filename,
      dir,
      answer: (choice) => {
        saveRequest.set(null)
        resolve(choice)
      },
    })
  })
}

export const desktopSaveDeps: SaveDeps = {
  prefs: () => {
    const p = get(preferences)
    return { downloadAsk: p.downloadAsk, downloadDir: p.downloadDir }
  },
  ask: askWhereToSave,
  remember: (dir) => savePreferences({ downloadAsk: false, downloadDir: dir }),
}

export function folderLabel(dir: string): string {
  if (!dir) return 'Downloads'
  const parts = dir.split(/[\\/]+/).filter(Boolean)
  return parts[parts.length - 1] || dir
}
