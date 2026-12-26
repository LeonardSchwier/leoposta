import { serverValueMs } from './icsPatch'
import { utcToIcs } from './tz'

export interface TaskNode<T> { task: T, steps: T[] }

interface Sortable { uid: string, parent: string, done: boolean, due: string, summary: string, created: string, completed: string }

const dueMs = (t: { due: string }) => (t.due ? serverValueMs(t.due) ?? Infinity : Infinity)
const byDue = (a: Sortable, b: Sortable) => (dueMs(a) - dueMs(b) || 0) || a.summary.localeCompare(b.summary)
const byCreated = (a: Sortable, b: Sortable) => a.created.localeCompare(b.created) || a.summary.localeCompare(b.summary)

export function taskTree<T extends Sortable>(tasks: T[]): { open: TaskNode<T>[], done: TaskNode<T>[] } {
  const byUid = new Map(tasks.map((t) => [t.uid, t]))
  const parentOf = (t: T) => (t.parent && t.parent !== t.uid ? byUid.get(t.parent) : undefined)
  const nested = (t: T) => {
    const parent = parentOf(t)
    return !!parent && !parentOf(parent) && (t.done || !parent.done)
  }
  const steps = new Map<string, T[]>()
  for (const t of tasks) if (nested(t)) steps.set(t.parent, [...(steps.get(t.parent) ?? []), t])
  const nodes = tasks.filter((t) => !nested(t)).map((task) => ({ task, steps: (steps.get(task.uid) ?? []).sort(byCreated) }))
  return {
    open: nodes.filter((n) => !n.task.done).sort((a, b) => byDue(a.task, b.task)),
    done: nodes.filter((n) => n.task.done).sort((a, b) => b.task.completed.localeCompare(a.task.completed))
  }
}

const pad = (n: number) => String(n).padStart(2, '0')

export function dueFields(due: string): { date: string, time: string } {
  const ms = due ? serverValueMs(due) : null
  if (ms === null) return { date: '', time: '' }
  const d = new Date(ms)
  return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: due.length === 8 ? '' : `${pad(d.getHours())}:${pad(d.getMinutes())}` }
}

export function dueValue(date: string, time: string): string {
  if (!date) return ''
  if (!time) return date.replace(/-/g, '')
  return utcToIcs(new Date(`${date}T${time}`).getTime())
}

export function dueLabel(due: string): string {
  const ms = due ? serverValueMs(due) : null
  if (ms === null) return ''
  const day = new Date(ms).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
  return due.length === 8 ? day : `${day}, ${new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`
}

export function overdue(due: string, now: number): boolean {
  const ms = due ? serverValueMs(due) : null
  if (ms === null) return false
  return due.length === 8 ? now >= new Date(ms).setHours(24, 0, 0, 0) : now > ms
}

export type RepeatChoice = '' | 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY' | 'custom'

export function repeatFields(rrule: string): { freq: RepeatChoice, interval: number } {
  if (!rrule) return { freq: '', interval: 1 }
  const m = /^FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)(?:;INTERVAL=(\d{1,3}))?$/i.exec(rrule)
  return m ? { freq: m[1].toUpperCase() as RepeatChoice, interval: Number(m[2] ?? 1) || 1 } : { freq: 'custom', interval: 1 }
}

export function repeatRule(freq: RepeatChoice, interval: number): string {
  if (!freq || freq === 'custom') return ''
  return interval > 1 ? `FREQ=${freq};INTERVAL=${Math.floor(interval)}` : `FREQ=${freq}`
}
