/** Offline initial-cleanup screening only. Never imported by production writers. */
import type { FirstCallClock } from '../src/release/firstCallClock.js'
import { OWNER_WINDOW_MS } from '../src/release/releasePolicy.js'
import { utcTimestamp } from '../src/ownership/ownerSincePolicy.js'

export function initialCleanupClock(clock: FirstCallClock, verifiedAssignment: string | null) {
  if (!verifiedAssignment) return { basis: 'unverified' as const, anchor: null, releaseAt: null }
  const basis = clock.state === 'verified' ? 'verified_first_call' as const :
    clock.state === 'awaiting_first_booking' ? 'continuous_ownership_no_first_booking' as const : 'unverified' as const
  const anchor = basis === 'verified_first_call' ? clock.scheduledAt :
    basis === 'continuous_ownership_no_first_booking' ? verifiedAssignment : null
  return { basis, anchor, releaseAt: anchor === null ? null :
    new Date(Date.parse(utcTimestamp(anchor)) + OWNER_WINDOW_MS).toISOString() }
}

export function futureTaskProtection(task: Record<string, unknown>, asOf: string): string | null {
  if (task.is_complete === true) return null
  if (task.is_complete !== false) return 'task_completion_unverified'
  // Undated work is not a task scheduled in the future. Do not silently treat a
  // malformed populated due date as an undated task.
  if (task.date === null || task.date === undefined || task.date === '') return null
  if (typeof task.date !== 'string') return 'task_due_date_unverified'
  if (/^\d{4}-\d{2}-\d{2}$/.test(task.date)) {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago',
      year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(asOf))
    const part = (type: string) => parts.find(item => item.type === type)!.value
    const today = `${part('year')}-${part('month')}-${part('day')}`
    const valid = new Date(task.date+'T00:00:00Z')
    if (!Number.isFinite(valid.getTime()) || valid.toISOString().slice(0, 10) !== task.date)
      return 'task_due_date_unverified'
    return task.date >= today ? 'future_or_today_date_only_task' : null
  }
  try {
    return Date.parse(utcTimestamp(task.date)) >= Date.parse(utcTimestamp(asOf)) ? 'future_task' : null
  } catch { return 'task_due_date_unverified' }
}
