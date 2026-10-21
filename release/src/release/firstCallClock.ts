import { createHash } from 'node:crypto'
import { utcTimestamp } from '../ownership/ownerSincePolicy.js'
import { OWNER_WINDOW_MS } from './releasePolicy.js'

export const FIRST_CALL_CLOCK_VERSION = 'first_scheduled_closer_call.v1'
const SALES_TIERS = new Set(['closer', 'post_webinar', 'scraper', 'vendhub_consultation',
  'vendhub_nextsteps', 'react_email', 'quick_discovery'])
type Row = Record<string, unknown>
export interface FirstCallInput {
  organizationId: string
  leadId: string
  ownerId: string
  ownershipEventId: string
  assignedAt: string
  closerIds: string[]
  meetings: Row[]
  complete: boolean
  asOf: string
  /** Retain this identity after the first verified selection; never repin to a follow-up. */
  pinned?: { ownershipEventId: string; activityId: string }
}
export interface FirstCallClock {
  version: typeof FIRST_CALL_CLOCK_VERSION
  state: 'verified' | 'awaiting_first_booking' | 'awaiting_replacement' | 'unknown'
  ownershipEventId: string
  activityId: string | null
  scheduledAt: string | null
  releaseAt: string | null
  thirtyDaysReached: boolean
  reasons: string[]
  evidenceSha256: string
}

function instant(value: unknown): number | null {
  if (typeof value !== 'string') return null
  try { return Date.parse(utcTimestamp(value)) } catch { return null }
}

/** Pure date proposal only. No owner/status/tag writes or admission permission. */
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
      !/^orga_\w+$/.test(input.organizationId) || !/^lead_\w+$/.test(input.leadId) ||
      !input.closerIds.includes(input.ownerId))
    return result('unknown', ['current_ownership_stint_unverified'])
  if (!input.complete) return result('unknown', ['incomplete_first_call_read'])
  if (input.pinned && input.pinned.ownershipEventId !== input.ownershipEventId)
    return result('unknown', ['first_call_pin_belongs_to_another_ownership_stint'])

  const ids = new Set<string>()
  const candidates: Row[] = []
  const rescheduled: Row[] = []
  const unclassified: Row[] = []
  const canceled = (meeting: Row) => meeting.status === 'canceled' ||
    (meeting.status === 'declined-by-org' && /^cancel(?:ed|led)\s*:/i.test(String(meeting.title)))
  for (const meeting of input.meetings) {
    if (typeof meeting.id !== 'string' || !/^acti_\w+$/.test(meeting.id) || ids.has(meeting.id) ||
        meeting.lead_id !== input.leadId || meeting.organization_id !== input.organizationId)
      return result('unknown', ['meeting_scope_or_identity_mismatch'])
    ids.add(meeting.id)
    const users = Array.isArray(meeting.users) ? meeting.users : []
    const attendees = Array.isArray(meeting.attendees) ? meeting.attendees as Row[] : []
    const closers = new Set([...users, ...attendees.map(attendee => attendee?.user_id)]
      .filter(id => typeof id === 'string' && input.closerIds.includes(id)))
    if (!closers.has(input.ownerId)) {
      if (meeting.user_id === input.ownerId)
        return result('unknown', ['closer_calendar_participation_unverified'])
      continue
    }
    if (closers.size !== 1) return result('unknown', ['multiple_closers_on_calendar_appointment'])
    const start = instant(meeting.starts_at)
    if (start === null) return result('unknown', ['scheduled_call_date_invalid'])
    // A call from a previous stint cannot restart merely because the same closer returns.
    if (start < assigned) continue
    const isPinned = meeting.id === input.pinned?.activityId
    const isReschedule = /reschedul/i.test(String(meeting.title))
    if (!isPinned && !isReschedule && !SALES_TIERS.has(String(meeting.salesCallTier))) {
      if (meeting.salesCallTier == null && !/follow[\s-]?up|f\/u\b/i.test(String(meeting.title)))
        unclassified.push(meeting)
      continue
    }
    const created = instant(meeting.date_created), revised = instant(meeting.date_updated)
    if (created === null || revised === null || created > revised || revised > now ||
        !['calendar', 'manual'].includes(String(meeting.source)))
      return result('unknown', ['calendar_source_revision_unverified'])
    if (!canceled(meeting) && (!['upcoming', 'in-progress', 'completed'].includes(String(meeting.status)) ||
        /^cancel(?:ed|led)\s*:/i.test(String(meeting.title))))
      return result('unknown', ['first_call_cancellation_or_status_unresolved'])
    if (isReschedule && !isPinned) rescheduled.push(meeting)
    else candidates.push(meeting)
  }

  // Same-ID moves are safe with a retained pin. A replacement ID needs a proved link;
  // current titles and neighboring dates alone cannot supply that relationship.
  if (rescheduled.length) return result('unknown', ['replacement_appointment_link_unverified'])
  const pinned = input.pinned && candidates.find(meeting => meeting.id === input.pinned?.activityId)
  if (input.pinned && !pinned) return result('unknown', ['pinned_first_call_missing_from_current_stint'])
  if (!pinned && candidates.length > 1) return result('unknown', ['multiple_first_call_candidates_require_review'])
  const first = pinned || candidates[0]
  if (unclassified.some(meeting => !first || instant(meeting.starts_at)! <= instant(first.starts_at)!))
    return result('unknown', ['first_call_meeting_type_unverified'])
  if (!first) return result('awaiting_first_booking', ['no_first_call_booked_in_current_stint'])
  if (canceled(first)) {
    if (candidates.some(meeting => meeting !== first && !canceled(meeting)))
      return result('unknown', ['replacement_appointment_link_unverified'], first)
    return result('awaiting_replacement', ['first_call_canceled_waiting_for_replacement'], first)
  }
  return result('verified', [], first)
}
