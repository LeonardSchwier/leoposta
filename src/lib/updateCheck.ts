export interface Versions { running: string, installed: string }

export const CHECK_EVERY_MS = 10 * 60 * 1000

export function restartNeeded(v: Versions, putOff: string): string | null {
  if (!v.running || !v.installed || v.running === v.installed || v.installed === putOff) return null
  return v.installed
}

export function dueForCheck(now: number, last: number | null): boolean {
  return last === null || now < last || now - last >= CHECK_EVERY_MS
}
