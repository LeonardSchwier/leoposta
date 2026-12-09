import { writable } from 'svelte/store'
import { MailAPI } from '../api'

export interface Preferences {
  undoSendSeconds: number
}

export const UNDO_SEND_CHOICES = [0, 5, 10, 20, 30, 60] as const

export const preferences = writable<Preferences>({ undoSendSeconds: 30 })

export async function loadPreferences(): Promise<void> {
  const p = await MailAPI.preferences()
  preferences.set({ undoSendSeconds: p.undoSendSeconds })
}

export async function savePreferences(patch: Partial<Preferences>): Promise<void> {
  const p = await MailAPI.setPreferences(patch)
  preferences.set({ undoSendSeconds: p.undoSendSeconds })
}

export function undoDelayFor(p: Preferences, send: { pgp: boolean, scheduled: boolean }): number | null {
  if (send.pgp || send.scheduled || !(p.undoSendSeconds > 0)) return null
  return p.undoSendSeconds
}
