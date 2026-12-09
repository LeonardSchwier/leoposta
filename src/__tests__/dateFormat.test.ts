import { describe, it, expect } from 'vitest'
import { formatDateTime, DATE_LOCALES, localeFor } from '../lib/dateFormat'
import { formatListDate } from '../lib/listDate'

const when = new Date(Date.UTC(2026, 2, 5, 14, 7, 9))

describe('formatDateTime', () => {
  it('follows the chosen locale: day.month.year and 24 h for Germany, month first and 12 h for the US', () => {
    expect(formatDateTime(when, 'de-DE', 'Europe/Berlin')).toBe('05.03.2026, 15:07')
    expect(formatDateTime(when, 'en-GB', 'Europe/Berlin')).toBe('5 Mar 2026, 15:07')
    expect(formatDateTime(when, 'en-US', 'Europe/Berlin').replace(/\s/g, ' ')).toBe('Mar 5, 2026, 3:07 PM')
  })
  it('without a locale it uses the system, and a bad date gives an empty string', () => {
    expect(formatDateTime(when, undefined, 'UTC')).toBe(new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(when))
    expect(formatDateTime(new Date('nope'), 'de-DE')).toBe('')
  })
})

describe('localeFor', () => {
  it('auto means the system; a listed tag is kept; anything else falls back to the system', () => {
    expect(localeFor('auto')).toBeUndefined()
    expect(localeFor('de-DE')).toBe('de-DE')
    expect(localeFor('klingon')).toBeUndefined()
    expect(DATE_LOCALES.map((l) => l.tag)).toContain('de-DE')
  })
})

describe('the message list date follows the locale too', () => {
  it('the time today and the day of an older mail', () => {
    const now = new Date(2026, 2, 5, 18, 0)
    expect(formatListDate(new Date(2026, 2, 5, 15, 7).toISOString(), now, 'de-DE')).toBe('15:07')
    expect(formatListDate(new Date(2024, 0, 9, 15, 7).toISOString(), now, 'de-DE')).toMatch(/2024/)
  })
})
