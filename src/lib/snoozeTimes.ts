const MORNING = 8
const MONDAY = 1

const morning = (now: Date, days: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, MORNING)

export function snoozePresets(now: Date): { label: string, until: Date }[] {
  const later = new Date(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours() + 3, now.getMinutes())
  const toMonday = (MONDAY - now.getDay() + 7) % 7 || 7
  return [
    { label: 'In 3 hours', until: later },
    { label: 'Tomorrow morning', until: morning(now, 1) },
    { label: 'Next Monday', until: morning(now, toMonday) },
  ]
}

export function isSnoozedFolder(path: string): boolean {
  return /(^|[./])snoozed$/i.test(path)
}

export interface SnoozeDraft {
  key: string
  value: string
}
