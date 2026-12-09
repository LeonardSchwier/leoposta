import { get } from 'svelte/store'
import { preferences } from './preferences'

export const DATE_LOCALES: { tag: string, label: string }[] = [
  { tag: 'auto', label: 'Automatic (this computer)' },
  { tag: 'de-DE', label: 'Deutsch (Deutschland)' },
  { tag: 'de-AT', label: 'Deutsch (Österreich)' },
  { tag: 'de-CH', label: 'Deutsch (Schweiz)' },
  { tag: 'en-GB', label: 'English (United Kingdom)' },
  { tag: 'en-US', label: 'English (United States)' },
  { tag: 'fr-FR', label: 'Français (France)' },
  { tag: 'es-ES', label: 'Español (España)' },
  { tag: 'it-IT', label: 'Italiano (Italia)' },
  { tag: 'nl-NL', label: 'Nederlands (Nederland)' },
  { tag: 'sv-SE', label: 'Svenska (Sverige)' },
]

export function localeFor(choice: string | undefined): string | undefined {
  return choice && choice !== 'auto' && DATE_LOCALES.some((l) => l.tag === choice) ? choice : undefined
}

export function activeLocale(): string | undefined {
  return localeFor(get(preferences).dateLocale)
}

export function formatDateTime(date: Date, locale: string | undefined = activeLocale(), timeZone?: string): string {
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(date)
}
