import { CalendarAPI } from '../api'
import type { ReminderSource } from './reminders'

async function loadAccount(email: string, from: string, to: string): Promise<ReminderSource[]> {
  let calendars
  try {
    const answer = await CalendarAPI.calendars(email, true)
    if (answer.failed) return [{ email, calendar: '', events: null }]
    if (!answer.configured) return []
    calendars = answer.calendars
  } catch (e) {
    console.warn('[leoposta] reminders of one account could not be loaded:', e)
    return [{ email, calendar: '', events: null }]
  }
  return Promise.all(calendars.map(async ({ uri }) => {
    try {
      const answer = await CalendarAPI.events(uri, from, to, email, true)
      if (answer.failed) return { email, calendar: uri, events: null }
      return { email, calendar: uri, events: (answer.events ?? []).map((e) => ({ ...e, calendar: uri })) }
    } catch (e) {
      console.warn('[leoposta] reminders of one calendar could not be loaded:', e)
      return { email, calendar: uri, events: null }
    }
  }))
}

export async function loadReminderSources(emails: string[], from: string, to: string): Promise<ReminderSource[]> {
  return (await Promise.all(emails.map((email) => loadAccount(email, from, to)))).flat()
}
