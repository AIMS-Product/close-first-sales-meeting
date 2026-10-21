import { utcTimestamp } from '../ownership/ownerSincePolicy.js'

export const OWNER_WINDOW_MS = 30 * 24 * 60 * 60 * 1000
export type Decision = 'eligible' | 'blocked' | 'unknown'
export interface OwnershipProof {
  ownerId: string | null
  sinceAt: string | null
  eventId: string
  verifiedAt: string | null
}
export interface Deal {
  id: string
  statusId?: string
  leadId: string
  ownerId: string | null
  pipelineId: string
  statusType: 'active' | 'lost' | 'won' | 'unknown'
}
export interface CalendarMeeting {
  id: string
  leadId: string
  startsAt: string | null
  endsAt: string | null
  status: string
  source: string | null
}
export interface ManualLost {
  state: 'none' | 'verified' | 'unverified'
  at?: string
  eventId?: string
  ownerId?: string
}
export interface ReleaseSnapshot {
  leadId: string
  ownerId: string | null
  sinceAt: string | null
  createdAt: string
  statusId: string
  ownershipProof: OwnershipProof | null
  deals: Deal[]
  meetings: CalendarMeeting[]
  dealsComplete: boolean
  meetingsComplete: boolean
  stable: boolean
  manualLost: ManualLost
  exception: { state: 'none' | 'approved' | 'unknown'; until?: string }
  existingOverride: boolean
  readErrors: string[]
}
export interface ReleasePolicy {
  organizationId: string
  closerIds: string[]
  pipelineId: string
  lostStatusId: string
  protectedStatusIds: string[]
  exceptionPolicyConfirmed: boolean
  pilotCutoff: string | null
}
export interface ReleaseResult {
  leadId: string
  ownerId: string | null
  decision: Decision
  blockedReasons: string[]
  unknownReasons: string[]
  targetDealId: string | null
  ownershipEventId: string | null
  ownerSince: string | null
  ageDays: number | null
  trigger: 'ownership_30_days' | 'manual_lost' | null
  triggerAt: string | null
  wouldPassWithoutExceptionPolicy: boolean
  pilot: 'cutoff_unset' | 'backlog_excluded' | 'new_release' | 'not_due'
  backlogAtObservation: boolean
  /** Observe-only policy result, never permission to execute a release. */
  pilotCandidate: boolean
}

function time(value: string | null | undefined): number | null {
  if (!value) return null
  try {
    return Date.parse(utcTimestamp(value))
  } catch {
    return null
  }
}

/** Genuine assignment evidence, independent of the displayed first-call date. */
export function hasVerifiedAssignment(
  snapshot: Pick<ReleaseSnapshot, 'ownerId' | 'createdAt' | 'ownershipProof'>, asOf: string
): boolean {
  const now = time(asOf), created = time(snapshot.createdAt)
  const proof = snapshot.ownershipProof, assigned = time(proof?.sinceAt), verified = time(proof?.verifiedAt)
  return snapshot.ownerId !== null && now !== null && created !== null && assigned !== null &&
    assigned >= created && assigned <= now && proof !== null && /^ev_\w+$/.test(proof.eventId) &&
    proof.ownerId === snapshot.ownerId && verified !== null && verified >= assigned && verified <= now
}

export function evaluateRelease(
  snapshot: ReleaseSnapshot,
  policy: ReleasePolicy,
  asOf: string
): ReleaseResult {
  const now = time(asOf)
  if (now === null) throw new Error('invalid_as_of')
  const blocked = new Set<string>()
  const unknown = new Set(snapshot.readErrors)
  if (!snapshot.stable) unknown.add('lead_changed_during_read')
  if (!snapshot.ownerId || !policy.closerIds.includes(snapshot.ownerId))
    blocked.add('not_currently_owned_by_lane1_closer')
  if (policy.protectedStatusIds.includes(snapshot.statusId)) blocked.add('protected_lead_status')

  const since = time(snapshot.sinceAt)
  const proof = snapshot.ownershipProof
  const ownershipValid = hasVerifiedAssignment(snapshot, asOf) && since !== null && time(proof?.sinceAt) === since
  if (!ownershipValid) unknown.add('ownership_provenance_missing_or_mismatched')

  if (!snapshot.dealsComplete) unknown.add('incomplete_deal_read')
  if (!snapshot.meetingsComplete) unknown.add('incomplete_meeting_read')
  for (const [kind, rows] of [['deal', snapshot.deals], ['meeting', snapshot.meetings]] as const) {
    if (rows.some(row => !row.id) || new Set(rows.map(row => row.id)).size !== rows.length)
      unknown.add(`duplicate_or_missing_${kind}_identity`)
  }
  if (snapshot.deals.some(deal => deal.leadId !== snapshot.leadId))
    unknown.add('deal_scope_mismatch')
  if (snapshot.meetings.some(meeting => meeting.leadId !== snapshot.leadId))
    unknown.add('meeting_scope_mismatch')
  if (snapshot.deals.some(deal => deal.statusType === 'won')) blocked.add('won_deal')
  if (snapshot.deals.some(deal => deal.statusType === 'unknown')) unknown.add('unknown_deal_status')
  const owned = snapshot.deals.filter(deal =>
    deal.leadId === snapshot.leadId && deal.ownerId === snapshot.ownerId &&
    deal.pipelineId === policy.pipelineId && ['active', 'lost'].includes(deal.statusType)
  )
  const activeOwned = owned.filter(deal => deal.statusType === 'active')
  const targets = activeOwned.length ? activeOwned : owned.filter(deal => deal.statusType === 'lost')
  const target = targets.length === 1 ? targets[0] : undefined
  if (!target) unknown.add(targets.length ? 'ambiguous_target_deal' : 'missing_target_deal')
  // Even without a unique target, two active deals guarantee that one is "other".
  if (snapshot.deals.filter(deal => deal.statusType === 'active').length > 1 ||
      (target && snapshot.deals.some(deal => deal.id !== target.id && deal.statusType === 'active')))
    blocked.add('other_active_deal')

  for (const meeting of snapshot.meetings) {
    if (meeting.status === 'canceled') continue
    const starts = time(meeting.startsAt)
    const ends = time(meeting.endsAt)
    if ((meeting.endsAt !== null && ends === null) || (starts !== null && ends !== null && ends < starts))
      unknown.add('meeting_end_invalid')
    if (starts === null) {
      unknown.add('meeting_start_missing_or_invalid')
      continue
    }
    // A future start remains protected even if the provider's status is stale.
    if (starts >= now || (ends !== null && starts < now && ends > now))
      blocked.add('future_or_in_progress_meeting')
    if (!['upcoming', 'completed', 'canceled'].includes(meeting.status))
      unknown.add('unknown_meeting_status')
  }

  let trigger: ReleaseResult['trigger'] = null
  let triggerAt: string | null = null
  if (ownershipValid && since !== null && since + OWNER_WINDOW_MS <= now) {
    trigger = 'ownership_30_days'
    triggerAt = new Date(since + OWNER_WINDOW_MS).toISOString()
  }
  const lost = snapshot.manualLost
  const lostAt = time(lost.at)
  if (snapshot.statusId === policy.lostStatusId && lost.state === 'verified' &&
      lostAt !== null && since !== null && lostAt >= since && lostAt <= now &&
      lost.ownerId === snapshot.ownerId && /^ev_\w+$/.test(lost.eventId ?? '')) {
    if (!triggerAt || lostAt < Date.parse(triggerAt)) {
      trigger = 'manual_lost'
      triggerAt = new Date(lostAt).toISOString()
    }
  } else if (snapshot.statusId === policy.lostStatusId && !trigger) {
    unknown.add('manual_lost_provenance_unverified')
  } else if (!trigger && ownershipValid) {
    blocked.add('ownership_under_30_days')
  }

  if (snapshot.existingOverride) unknown.add('existing_reassignment_override_requires_review')
  if (!policy.exceptionPolicyConfirmed || snapshot.exception.state === 'unknown')
    unknown.add('exception_policy_or_evidence_unconfirmed')
  if (snapshot.exception.state === 'approved') {
    const until = time(snapshot.exception.until)
    if (until === null) unknown.add('invalid_exception_expiry')
    else if (until > now) blocked.add('approved_exception_active')
  }
  const exceptionReason = 'exception_policy_or_evidence_unconfirmed'
  const otherwiseClear = blocked.size === 0 && trigger !== null &&
    [...unknown].every(reason => reason === exceptionReason)
  const decision: Decision = blocked.size ? 'blocked' : unknown.size ? 'unknown' : trigger ? 'eligible' : 'unknown'
  const cutoff = time(policy.pilotCutoff)
  if (policy.pilotCutoff !== null && cutoff === null) throw new Error('invalid_pilot_cutoff')
  const pilot: ReleaseResult['pilot'] = !triggerAt ? 'not_due' : cutoff === null ? 'cutoff_unset' :
    Date.parse(triggerAt) < cutoff ? 'backlog_excluded' : 'new_release'
  return {
    leadId: snapshot.leadId, ownerId: snapshot.ownerId, decision,
    blockedReasons: [...blocked].sort(), unknownReasons: [...unknown].sort(),
    targetDealId: target?.id ?? null, ownershipEventId: proof?.eventId ?? null,
    ownerSince: snapshot.sinceAt, ageDays: since === null ? null : (now - since) / 86400000,
    trigger, triggerAt, wouldPassWithoutExceptionPolicy: otherwiseClear,
    pilot, pilotCandidate: decision === 'eligible' && pilot === 'new_release',
    backlogAtObservation: triggerAt !== null && Date.parse(triggerAt) < now,
  }
}
