import { createHash } from 'node:crypto'
import { utcTimestamp } from '../ownership/ownerSincePolicy.js'
import { OWNER_WINDOW_MS } from './releasePolicy.js'
import type { FirstCallInput as ClockInput, FirstCallClock as LegacyClock } from './firstCallClockV1.js'

export const FIRST_CALL_CLOCK_VERSION = 'first_scheduled_closer_meeting.v2'
export type FirstCallInput = ClockInput
/** V1 remains a historical receipt format; current proposals use V2. */
export interface FirstCallClock extends Omit<LegacyClock, 'version'> {
  version: typeof FIRST_CALL_CLOCK_VERSION | LegacyClock['version']
}
type Row = Record<string, unknown>
const KNOWN_STATUSES = new Set(['upcoming', 'in-progress', 'completed', 'canceled', 'declined-by-lead', 'declined-by-org'])
export const firstMeetingStatusKnown = (status: unknown) => KNOWN_STATUSES.has(String(status))
const instant = (value: unknown): number | null => {
  try { return typeof value === 'string' ? Date.parse(utcTimestamp(value)) : null }
  catch { return null }
}

/** Earliest scheduled meeting with the current closer in this stint; cancellations count. */
export function resolveFirstCallClock(input: FirstCallInput): FirstCallClock {
  const now = instant(input.asOf), assigned = instant(input.assignedAt)
  const evidenceSha256 = createHash('sha256').update(JSON.stringify({
    version: FIRST_CALL_CLOCK_VERSION, organizationId: input.organizationId, leadId: input.leadId,
    ownerId: input.ownerId, ownershipEventId: input.ownershipEventId, assignedAt: input.assignedAt,
    closerIds: [...input.closerIds].sort(), complete: input.complete, pinned: input.pinned ?? null,
    meetings: [...input.meetings].sort((a, b) => String(a.id).localeCompare(String(b.id))),
  })).digest('hex')
  const result = (state: FirstCallClock['state'], reasons: string[], meeting?: Row): FirstCallClock => {
    const start = state === 'verified' ? instant(meeting?.starts_at) : null
    const due = start === null ? null : start + OWNER_WINDOW_MS
    return { version: FIRST_CALL_CLOCK_VERSION, state, ownershipEventId: input.ownershipEventId,
      activityId: typeof meeting?.id === 'string' ? meeting.id : null,
      scheduledAt: start === null ? null : new Date(start).toISOString(),
      releaseAt: due === null ? null : new Date(due).toISOString(),
      thirtyDaysReached: now !== null && due !== null && due <= now, reasons, evidenceSha256 }
  }
  if (now === null || assigned === null || assigned > now || !/^ev_\w+$/.test(input.ownershipEventId) ||
      !/^orga_\w+$/.test(input.organizationId) || !/^lead_\w+$/.test(input.leadId) || !input.closerIds.includes(input.ownerId))
    return result('unknown', ['current_ownership_stint_unverified'])
  if (!input.complete) return result('unknown', ['incomplete_first_call_read'])
  if (input.pinned && input.pinned.ownershipEventId !== input.ownershipEventId)
    return result('unknown', ['first_call_pin_belongs_to_another_ownership_stint'])
  const candidates: Row[] = [], ids = new Set<string>()
  for (const meeting of input.meetings) {
    if (typeof meeting.id !== 'string' || !/^acti_\w+$/.test(meeting.id) || ids.has(meeting.id) ||
        meeting.lead_id !== input.leadId || meeting.organization_id !== input.organizationId)
      return result('unknown', ['meeting_scope_or_identity_mismatch'])
    ids.add(meeting.id)
    const users = Array.isArray(meeting.users) ? meeting.users : []
    const attendees = Array.isArray(meeting.attendees) ? meeting.attendees as Row[] : []
    const participants = new Set([...users, ...attendees.map(attendee => attendee?.user_id)])
    if (!participants.has(input.ownerId)) {
      if (meeting.user_id === input.ownerId) return result('unknown', ['closer_calendar_participation_unverified'])
      continue
    }
    const start = instant(meeting.starts_at)
    if (start === null) return result('unknown', ['scheduled_call_date_invalid'])
    if (start < assigned) continue
    const created = instant(meeting.date_created), revised = instant(meeting.date_updated)
    if (created === null || revised === null || created > revised || revised > now ||
        !['calendar', 'manual'].includes(String(meeting.source)))
      return result('unknown', ['calendar_source_revision_unverified'])
    if (!KNOWN_STATUSES.has(String(meeting.status))) return result('unknown', ['meeting_status_unverified'])
    candidates.push(meeting)
  }
  candidates.sort((a, b) => instant(a.starts_at)! - instant(b.starts_at)! || String(a.id).localeCompare(String(b.id)))
  let first = candidates[0]
  if (!first) return input.pinned ? result('unknown', ['pinned_first_call_missing_from_current_stint']) :
    result('awaiting_first_booking', ['no_first_call_booked_in_current_stint'])
  if (input.pinned) {
    const pinned = candidates.find(meeting => meeting.id === input.pinned!.activityId)
    // Existing durable pins are preserved; a policy amendment is not permission to repin them.
    if (!pinned) return result('unknown', ['pinned_first_call_missing_from_current_stint'])
    if (instant(pinned.starts_at) !== instant(first.starts_at))
      return result('unknown', ['first_meeting_policy_pin_reconciliation_required'])
    first = pinned
  }
  return result('verified', [], first)
}
