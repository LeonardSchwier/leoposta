import { writable } from 'svelte/store'
import { serverValueMs } from './icsPatch'
import { every, stopEvery } from './debounce'
import type { ApiEvent, EventAlarm } from '../api'

export interface ReminderEvent extends ApiEvent { calendar: string, dueValue?: string }

export interface Reminder {
  key: string
  uid: string
  title: string
  startMs: number
  allDay: boolean
}

export const TASK_SOURCE = 'tasks:'

export interface ReminderSource { email: string, calendar: string, events: ReminderEvent[] | null }

const DAY = 86_400_000
const MISSED_MS = DAY
const GRACE_MS = 3_600_000
const TICK_MS = 5_000
const REFRESH_MS = 600_000
const FIRED_KEY = 'leoposta-fired-reminders'
const CARDS_KEY = 'leoposta-reminder-cards'
const MAX_NOTIFICATIONS = 3

function readCards(): Reminder[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(CARDS_KEY) ?? '[]')
    return Array.isArray(value) ? (value as Reminder[]).filter((r) => r && typeof r.key === 'string' && typeof r.title === 'string') : []
  } catch {
    return []
  }
}

export const remindersChanged = writable(0)
export const dueReminders = writable<Reminder[]>([])

export function keepReminderCards(): () => void {
  dueReminders.set(readCards())
  const fromOtherWindow = (e: StorageEvent) => { if (e.key === CARDS_KEY) dueReminders.set(readCards()) }
  window.addEventListener('storage', fromOtherWindow)
  const unsubscribe = dueReminders.subscribe((cards) => {
    const value = JSON.stringify(cards)
    if (value !== (localStorage.getItem(CARDS_KEY) ?? '[]')) localStorage.setItem(CARDS_KEY, value)
  })
  return () => {
    window.removeEventListener('storage', fromOtherWindow)
    unsubscribe()
  }
}

export function forgetReminders(uid: string) {
  dueReminders.update((cards) => cards.filter((r) => r.uid !== uid))
}

function triggerMs(alarm: EventAlarm, startMs: number, endMs: number, allDay: boolean): number | null {
  if (alarm.at) return serverValueMs(alarm.at)
  if (alarm.offset === undefined) return null
  const from = alarm.fromEnd ? endMs : startMs
  if (!allDay) return from + alarm.offset * 1000
  const days = Math.floor(alarm.offset / 86_400)
  const day = new Date(from)
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + days, 0, 0, alarm.offset - days * 86_400).getTime()
}

export function dueAt(sources: ReminderSource[], now: number): { reminder: Reminder, triggerMs: number }[] {
  const out: { reminder: Reminder, triggerMs: number }[] = []
  const seen = new Set<string>()
  for (const { events } of sources) {
    for (const event of events ?? []) {
      const startMs = serverValueMs(event.start)
      if (startMs === null) continue
      const endMs = (event.end ? serverValueMs(event.end) : null) ?? startMs
      const isTask = event.dueValue !== undefined
      const shownMs = (isTask ? serverValueMs(event.dueValue ?? '') : null) ?? startMs
      for (const alarm of event.alarms ?? []) {
        const at = triggerMs(alarm, startMs, endMs, !!event.allDay)
        if (at === null || at > now || now - at > MISSED_MS) continue
        if (!isTask && now > Math.max(endMs, startMs + GRACE_MS, at + GRACE_MS)) continue
        const key = [event.uid, alarm.at ? '' : event.start, at].join('|')
        if (seen.has(key)) continue
        seen.add(key)
        out.push({ reminder: { key, uid: event.uid, title: (event.summary || '(no title)').slice(0, 200), startMs: shownMs, allDay: !!event.allDay }, triggerMs: at })
      }
    }
  }
  return out
}

function readFired(storage: Storage): Record<string, number> {
  try {
    const value: unknown = JSON.parse(storage.getItem(FIRED_KEY) ?? '{}')
    return value && typeof value === 'object' ? value as Record<string, number> : {}
  } catch {
    return {}
  }
}

export function takeNew(sources: ReminderSource[], now: number, storage: Storage): Reminder[] {
  const fired = readFired(storage)
  const fresh = dueAt(sources, now).filter(({ reminder }) => !(reminder.key in fired))
  if (!fresh.length) return []
  const kept = Object.fromEntries(Object.entries(fired).filter(([, at]) => now - at <= 2 * DAY))
  for (const { reminder, triggerMs: at } of fresh) kept[reminder.key] = at
  storage.setItem(FIRED_KEY, JSON.stringify(kept))
  return fresh.map((f) => f.reminder)
}

export interface WatchDeps {
  load: (from: string, to: string) => Promise<ReminderSource[]>
  notify: (title: string, tag: string) => void
}

export function announce(fresh: Reminder[], notify: WatchDeps['notify']) {
  if (!fresh.length) return
  dueReminders.update((cards) => [...cards.filter((c) => !fresh.some((r) => r.key === c.key)), ...fresh])
  if (fresh.length > MAX_NOTIFICATIONS) notify(`${fresh.length} reminders`, fresh[0].key)
  else for (const r of fresh) notify(r.title, r.key)
}

export function mergeSources(before: ReminderSource[], next: ReminderSource[]): ReminderSource[] {
  return next.flatMap((source) => {
    if (source.events) return [source]
    return before.filter((old) => old.email === source.email && (!source.calendar || (source.calendar === TASK_SOURCE ? old.calendar.startsWith(TASK_SOURCE) : old.calendar === source.calendar)))
  })
}

const icsDay = (ms: number) => new Date(ms).toISOString().slice(0, 10).replace(/-/g, '')

export function watchReminders(deps: WatchDeps): () => void {
  let sources: ReminderSource[] = []
  let loadedAt = 0
  let loading = false
  let again = false
  let stopped = false

  const check = () => {
    announce(takeNew(sources, Date.now(), localStorage), deps.notify)
  }

  async function load() {
    if (loading) { again = true; return }
    loading = true
    loadedAt = Date.now()
    try {
      const next = await deps.load(icsDay(loadedAt - 2 * DAY), icsDay(loadedAt + 32 * DAY))
      if (!stopped) { sources = mergeSources(sources, next); check() }
    } catch (e) {
      console.warn('[leoposta] reminders could not be loaded:', e)
    } finally {
      loading = false
      if (again && !stopped) { again = false; void load() }
    }
  }

  const timer = every(TICK_MS, () => {
    if (Date.now() - loadedAt >= REFRESH_MS) void load()
    else check()
  })
  let first = true
  const unsubscribe = remindersChanged.subscribe(() => {
    if (first) { first = false; return }
    void load()
  })
  void load()
  return () => {
    stopped = true
    stopEvery(timer)
    unsubscribe()
  }
}
