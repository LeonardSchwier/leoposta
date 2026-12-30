export const calendarZone = 'Europe/Berlin'

const calendarParts = new Intl.DateTimeFormat('en-GB', {
  timeZone: calendarZone, year: 'numeric', month: 'numeric', day: 'numeric',
})

export function calendarDate(instant = new Date()): Date {
  const { year, month, day } = Object.fromEntries(calendarParts.formatToParts(instant)
    .map(part => [part.type, part.value]))
  return new Date(Number(year), Number(month) - 1, Number(day), 12)
}
