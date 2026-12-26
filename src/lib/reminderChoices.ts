import type { Reminder } from './icsPatch'

const TIMED: [number, string][] = [[0, 'At the start'], [-300, '5 minutes before'], [-600, '10 minutes before'], [-900, '15 minutes before'], [-1800, '30 minutes before'], [-3600, '1 hour before'], [-7200, '2 hours before'], [-86400, '1 day before'], [-172800, '2 days before'], [-604800, '1 week before']]
const ALL_DAY: [number, string][] = [[32400, 'On the day at 09:00'], [-54000, '1 day before at 09:00'], [-140400, '2 days before at 09:00'], [-572400, '1 week before at 09:00']]

export function reminderChoices(allDay: boolean, current: Reminder): { value: Reminder, label: string }[] {
  const listed = allDay ? ALL_DAY : TIMED
  const choices: { value: Reminder, label: string }[] = [{ value: '', label: 'None' }, ...listed.map(([value, label]) => ({ value, label }))]
  if (current === 'keep') choices.push({ value: 'keep', label: 'Keep as set elsewhere' })
  else if (current !== '' && !listed.some(([value]) => value === current)) choices.push({ value: current, label: 'As set elsewhere' })
  return choices
}

export function reminderFor(allDay: boolean, current: Reminder): Reminder {
  if (current === '' || current === 'keep' || (allDay ? ALL_DAY : TIMED).some(([value]) => value === current)) return current
  return allDay ? ALL_DAY[0][0] : -900
}
