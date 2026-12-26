import { writable } from 'svelte/store'
import { MailAPI } from '../api'

export interface Preferences {
  undoSendSeconds: number
  trackingProtection: boolean
  linkProtection: boolean
  authWarnings: boolean
  safeView: boolean
  conversationView: boolean
  downloadAsk: boolean
  downloadDir: string
  dateLocale: string
  spellcheck: boolean
  spellLang: 'auto' | 'de' | 'en'
  grammarCheck: boolean
  keyLookup: boolean
  grammarPort: number
}

const DEFAULTS: Preferences = { undoSendSeconds: 30, trackingProtection: true, linkProtection: true, authWarnings: true, safeView: true, conversationView: false, downloadAsk: true, downloadDir: '', dateLocale: 'auto', spellcheck: true, spellLang: 'auto', grammarCheck: false, grammarPort: 8081, keyLookup: false }

function fromServer(p: Partial<Preferences>): Preferences {
  return {
    undoSendSeconds: typeof p.undoSendSeconds === 'number' ? p.undoSendSeconds : DEFAULTS.undoSendSeconds,
    trackingProtection: typeof p.trackingProtection === 'boolean' ? p.trackingProtection : DEFAULTS.trackingProtection,
    linkProtection: typeof p.linkProtection === 'boolean' ? p.linkProtection : DEFAULTS.linkProtection,
    authWarnings: typeof p.authWarnings === 'boolean' ? p.authWarnings : DEFAULTS.authWarnings,
    safeView: typeof p.safeView === 'boolean' ? p.safeView : DEFAULTS.safeView,
    conversationView: typeof p.conversationView === 'boolean' ? p.conversationView : DEFAULTS.conversationView,
    downloadAsk: typeof p.downloadAsk === 'boolean' ? p.downloadAsk : DEFAULTS.downloadAsk,
    downloadDir: typeof p.downloadDir === 'string' ? p.downloadDir : DEFAULTS.downloadDir,
    dateLocale: typeof p.dateLocale === 'string' ? p.dateLocale : DEFAULTS.dateLocale,
    spellcheck: typeof p.spellcheck === 'boolean' ? p.spellcheck : DEFAULTS.spellcheck,
    spellLang: p.spellLang === 'de' || p.spellLang === 'en' ? p.spellLang : DEFAULTS.spellLang,
    grammarCheck: typeof p.grammarCheck === 'boolean' ? p.grammarCheck : DEFAULTS.grammarCheck,
    keyLookup: typeof p.keyLookup === 'boolean' ? p.keyLookup : DEFAULTS.keyLookup,
    grammarPort: typeof p.grammarPort === 'number' ? p.grammarPort : DEFAULTS.grammarPort,
  }
}

export const UNDO_SEND_CHOICES = [0, 5, 10, 20, 30, 60] as const

export const preferences = writable<Preferences>({ ...DEFAULTS })

export async function loadPreferences(): Promise<void> {
  preferences.set(fromServer(await MailAPI.preferences()))
}

export async function savePreferences(patch: Partial<Preferences>): Promise<void> {
  preferences.set(fromServer(await MailAPI.setPreferences(patch)))
}

export function undoDelayFor(p: Pick<Preferences, 'undoSendSeconds'>, send: { pgp: boolean, scheduled: boolean }): number | null {
  if (send.pgp || send.scheduled || !(p.undoSendSeconds > 0)) return null
  return p.undoSendSeconds
}
