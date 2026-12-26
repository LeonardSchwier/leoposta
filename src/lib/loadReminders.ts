import { CalendarAPI, TasksAPI, type ApiTask } from '../api'
import { TASK_SOURCE, type ReminderEvent, type ReminderSource } from './reminders'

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

export function taskReminders(tasks: ApiTask[], calendar: string): ReminderEvent[] {
  return tasks.filter((t) => !t.done && t.alarms.length).map((t) => {
    const due = t.due || t.start
    const start = t.start || due || t.alarms.find((a) => a.at)?.at || ''
    return { calendar, uid: t.uid, summary: t.summary, start, end: due || start, allDay: (due || start).length === 8, alarms: t.alarms, dueValue: due || start }
  })
}

async function loadTaskAccount(email: string): Promise<ReminderSource[]> {
  const unknown = [{ email, calendar: TASK_SOURCE, events: null }]
  let lists
  try {
    const answer = await TasksAPI.lists(email, true)
    if (answer.failed) return unknown
    lists = answer.lists ?? []
  } catch (e) {
    console.warn('[leoposta] task reminders of one account could not be loaded:', e)
    return unknown
  }
  return Promise.all(lists.map(async ({ href }) => {
    const calendar = TASK_SOURCE + href
    try {
      const answer = await TasksAPI.tasks(href, email, true)
      return { email, calendar, events: answer.failed ? null : taskReminders(answer.tasks ?? [], calendar) }
    } catch (e) {
      console.warn('[leoposta] reminders of one task list could not be loaded:', e)
      return { email, calendar, events: null }
    }
  }))
}

export async function loadReminderSources(emails: string[], from: string, to: string): Promise<ReminderSource[]> {
  return (await Promise.all(emails.flatMap((email) => [loadAccount(email, from, to), loadTaskAccount(email)]))).flat()
}
