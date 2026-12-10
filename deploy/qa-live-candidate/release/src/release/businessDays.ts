import { utcTimestamp } from '../ownership/ownerSincePolicy.js'

export interface BusinessCalendar {
  timezone: 'America/Chicago'
  holidays: string[]
  countEntryDay: boolean
  cutoff: string
}

const parts = (date: Date) => Object.fromEntries(
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(date).map(part => [part.type, part.value])
)

/** Explicit calendar required: no holiday or entry-day policy is silently chosen. */
export function qaDeadline(enteredAt: string, calendar?: BusinessCalendar): string | null {
  if (!calendar) return null
  if (calendar.timezone !== 'America/Chicago' || !Array.isArray(calendar.holidays) ||
      typeof calendar.countEntryDay !== 'boolean' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(calendar.cutoff))
    throw new Error('invalid_business_calendar')
  for (const holiday of calendar.holidays) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(holiday) ||
        new Date(`${holiday}T00:00:00Z`).toISOString().slice(0, 10) !== holiday)
      throw new Error('invalid_business_holiday')
  }
  const entryDate = new Date(utcTimestamp(enteredAt))
  const entry = parts(entryDate)
  const localDay = `${entry['year']}-${entry['month']}-${entry['day']}`
  const day = new Date(`${localDay}T00:00:00Z`)
  const entryClock = `${entry['hour']}:${entry['minute']}:${entry['second']}`
  const cutoffClock = `${calendar.cutoff}:00`
  const beforeCutoff = entryClock < cutoffClock || (entryClock === cutoffClock && entryDate.getUTCMilliseconds() === 0)
  if (!calendar.countEntryDay || !beforeCutoff) day.setUTCDate(day.getUTCDate() + 1)
  let counted = 0
  for (;;) {
    const date = day.toISOString().slice(0, 10)
    if (![0, 6].includes(day.getUTCDay()) && !calendar.holidays.includes(date)) counted++
    if (counted === 5) break
    day.setUTCDate(day.getUTCDate() + 1)
  }
  const desired = Date.parse(`${day.toISOString().slice(0, 10)}T${calendar.cutoff}:00Z`)
  let utc = desired
  // Resolve a Central wall-clock cutoff to UTC, including DST offset changes.
  for (let iteration = 0; iteration < 4; iteration++) {
    const local = parts(new Date(utc))
    const observed = Date.parse(`${local['year']}-${local['month']}-${local['day']}T${local['hour']}:${local['minute']}:${local['second']}Z`)
    const adjustment = desired - observed
    utc += adjustment
    if (!adjustment) return new Date(utc).toISOString()
  }
  throw new Error('unresolvable_business_cutoff')
}
