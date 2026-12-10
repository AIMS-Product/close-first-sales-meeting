import { fieldValue, utcTimestamp } from '../ownership/ownerSincePolicy.js'
import { resolveFirstCallClock, firstMeetingStatusKnown, type FirstCallInput } from './firstCallClock.js'
import type { FirstCallEvidence } from './firstCallPreview.js'
import { evaluateRelease, type ReleasePolicy, type ReleaseSnapshot, type ManualLost } from './releasePolicy.js'
import { planOwnedSinceUpdates, applyOwnedSince, type DateActivation, type DateProjectionPorts,
  type OwnedSincePlan } from './ownedSinceProjection.js'
import { planStagedRelease, applyStagedRelease, releaseDigest, RELEASE_STAGING_OWNER,
  type StagedReleasePlan, type StagedReleasePorts } from './stagedRelease.js'

type Row = Record<string, unknown>
export interface RecurringReleasePolicy {
  companyId: string
  automationId: string
  eligibility: ReleasePolicy
  manualExclusionFieldId: string
  /** Boolean Approved_Release_Exclusion is supported; no invented expiry/extension rules. */
  manualExclusionPolicyReference: string | null
  maximumOwnershipScanAgeMs: number
  stagingOwnerId: typeof RELEASE_STAGING_OWNER
  /** Coordinated cutover: explicit Lost belongs to the 48-hour QA lifecycle. */
  closedLostHandledByQaLifecycle?: boolean
}
export interface RecurringReleaseCandidate {
  leadId: string
  capturedAt: string
  clock: ReturnType<typeof resolveFirstCallClock>
  datePlan: OwnedSincePlan | null
  release: ReturnType<typeof evaluateRelease>
  releasePlan: StagedReleasePlan | null
  gates: string[]
}
const timestamp = (value: unknown) => {
  try { return typeof value === 'string' ? utcTimestamp(value.replace(' ', 'T')) : null }
  catch { return null }
}
const text = (value: unknown) => typeof value === 'string' ? value : null
const LEGACY_WON = 'stat_ZA4DFlp3JeGCpqLVoQxIEGfd3WNxAqdM5RrHQrzrpm6'

/** Reuse the existing first-meeting resolver and full recurring protections; initial-wave fallbacks never enter. */
export function planRecurringRelease(raw: FirstCallEvidence, policy: RecurringReleasePolicy,
  options: { pins?: Record<string, FirstCallInput['pinned']>;
    trustedManualLost?: Record<string, { evidenceReference: string; event: ManualLost }> } = {}): RecurringReleaseCandidate[] {
  if (raw.companyId !== policy.companyId || raw.organizationId !== policy.eligibility.organizationId ||
      policy.stagingOwnerId !== RELEASE_STAGING_OWNER || !policy.automationId.trim() ||
      !/^cf_\w+$/.test(policy.manualExclusionFieldId) ||
      !Number.isSafeInteger(policy.maximumOwnershipScanAgeMs) || policy.maximumOwnershipScanAgeMs < 1 ||
      releaseDigest([...raw.closerIds].sort()) !== releaseDigest([...policy.eligibility.closerIds].sort()))
    throw new Error('recurring_release_scope_mismatch')
  const datePlans = planOwnedSinceUpdates(raw, {pilotId:policy.automationId,pins:options.pins})
  const statusTypes = new Map(raw.statuses.opportunity.map(status => [String(status.id),String(status.type)]))
  return raw.rows.map(row => {
    const leadId = String(row.lead.id), owner = text(fieldValue(row.lead,raw.fields.owner))
    const assignedAt = timestamp(row.proof.since_at), capturedAt = row.capturedAt
    const clock = resolveFirstCallClock({organizationId:raw.organizationId,leadId,ownerId:owner ?? '',
      ownershipEventId:String(row.proof.event_id),assignedAt:assignedAt ?? '',closerIds:raw.closerIds,
      meetings:row.meetings,complete:row.meetingsComplete === true,
      asOf:capturedAt,pinned:options.pins?.[leadId]})
    const lostEvidence = options.trustedManualLost?.[leadId]
    const manualLost: ManualLost = lostEvidence?.evidenceReference ? lostEvidence.event :
      {state:row.lead.status_id === policy.eligibility.lostStatusId ? 'unverified' : 'none'}
    const snapshot: ReleaseSnapshot = {
      leadId,ownerId:owner,sinceAt:assignedAt,createdAt:String(row.lead.date_created),statusId:String(row.lead.status_id),
      ownershipProof:{ownerId:text(row.proof.owner_id),sinceAt:assignedAt,eventId:String(row.proof.event_id),
        verifiedAt:timestamp(row.proof.verified_at)},
      deals:row.deals.map(deal => ({id:String(deal.id),leadId:String(deal.lead_id),ownerId:text(deal.user_id),
        pipelineId:String(deal.pipeline_id),statusId:String(deal.status_id),
        statusType:deal.status_id === LEGACY_WON ? 'won' :
          statusTypes.get(String(deal.status_id)) === deal.status_type && ['active','lost','won'].includes(String(deal.status_type)) ?
            deal.status_type as 'active'|'lost'|'won' : 'unknown'})),
      meetings:row.meetings.map(meeting => ({id:String(meeting.id),leadId:String(meeting.lead_id),
        startsAt:text(meeting.starts_at),endsAt:text(meeting.ends_at),status:String(meeting.status),source:text(meeting.source)})),
      dealsComplete:row.dealsComplete === true,meetingsComplete:row.meetingsComplete === true,
      stable:releaseDigest(row.lead) === releaseDigest(row.fresh),manualLost,
      exception:{state:policy.manualExclusionPolicyReference ? 'none' : 'unknown'},
      existingOverride:![undefined,null,'','No'].includes(fieldValue(row.lead,raw.fields.override) as string),
      readErrors:row.proof.ownership_unfinished === false ? [] : ['ownership_worker_pending_or_unknown'],
    }
    // Base policy verifies genuine ownership, explicit target, other active/won deals,
    // future meetings and manual Lost evidence. Replace only its assignment-age trigger.
    const base = evaluateRelease(snapshot,{...policy.eligibility,
      exceptionPolicyConfirmed:!!policy.manualExclusionPolicyReference},capturedAt)
    const blocked = new Set(base.blockedReasons.filter(reason => reason !== 'ownership_under_30_days'))
    if (policy.closedLostHandledByQaLifecycle && row.lead.status_id === policy.eligibility.lostStatusId)
      blocked.add('closer_lost_uses_48_hour_qa_handoff')
    const unknown = new Set(base.unknownReasons)
    const scanAt = timestamp((raw as FirstCallEvidence & {ownershipScanAt?:string}).ownershipScanAt)
    const scanAge = scanAt === null ? NaN : Date.parse(capturedAt)-Date.parse(scanAt)
    if (!Number.isFinite(scanAge) || scanAge < 0 || scanAge > policy.maximumOwnershipScanAgeMs)
      unknown.add('ownership_scan_stale_or_unverified')
    // V2 recognizes native declined/in-progress states. Future-date protection above
    // still applies independently of status; unfamiliar states remain unresolved.
    if (row.meetings.every(meeting => firstMeetingStatusKnown(meeting.status))) unknown.delete('unknown_meeting_status')
    const exclusion = fieldValue(row.lead,policy.manualExclusionFieldId)
    if (exclusion === 'Yes') blocked.add('approved_release_exclusion')
    else if (![undefined,null,''].includes(exclusion as string)) unknown.add('manual_exclusion_value_unverified')
    if (clock.state === 'unknown') clock.reasons.forEach(reason => unknown.add(reason))
    const lostAt = timestamp(manualLost.at), now = Date.parse(capturedAt)
    const verifiedLost = manualLost.state === 'verified' && snapshot.statusId === policy.eligibility.lostStatusId &&
      lostAt !== null && assignedAt !== null && Date.parse(lostAt) >= Date.parse(assignedAt) && Date.parse(lostAt) <= now &&
      manualLost.ownerId === owner && /^ev_\w+$/.test(manualLost.eventId ?? '')
    let trigger: typeof base.trigger = null, triggerAt: string | null = null
    if (clock.state === 'verified' && clock.thirtyDaysReached) {trigger='ownership_30_days';triggerAt=clock.releaseAt}
    if (verifiedLost && (!triggerAt || Date.parse(lostAt!) < Date.parse(triggerAt))) {trigger='manual_lost';triggerAt=lostAt}
    if (!trigger) blocked.add(clock.state === 'awaiting_first_booking' ? 'no_first_meeting_clock' : 'first_meeting_under_30_days')
    const cutoff = timestamp(policy.eligibility.pilotCutoff)
    const pilot = !triggerAt ? 'not_due' as const : cutoff === null ? 'cutoff_unset' as const :
      Date.parse(triggerAt) < Date.parse(cutoff) ? 'backlog_excluded' as const : 'new_release' as const
    const decision = blocked.size ? 'blocked' as const : unknown.size ? 'unknown' as const : trigger ? 'eligible' as const : 'unknown' as const
    const release = {...base,decision,blockedReasons:[...blocked].sort(),unknownReasons:[...unknown].sort(),trigger,triggerAt,
      ownerSince:clock.scheduledAt,ageDays:clock.scheduledAt === null ? null : (now-Date.parse(clock.scheduledAt))/86_400_000,
      pilot,pilotCandidate:decision === 'eligible' && pilot === 'new_release',
      backlogAtObservation:triggerAt !== null && Date.parse(triggerAt) < now,
      wouldPassWithoutExceptionPolicy:!blocked.size && trigger !== null &&
        [...unknown].every(reason => reason === 'exception_policy_or_evidence_unconfirmed')}
    const gates = [...release.blockedReasons,...release.unknownReasons]
    if (pilot !== 'new_release') gates.push(`recurring_${pilot}`)
    let releasePlan: StagedReleasePlan | null = null
    if (!gates.length && owner) {
      const closer = raw.closerRoster.find(rep => rep.provider_user_id === owner)
      try {
        releasePlan = planStagedRelease({leadId,organizationId:raw.organizationId,originalCloserId:owner,
          originalCloserName:closer?.display_name ?? '',currentBatch:fieldValue(row.lead,raw.fields.batch),capturedAt,
          ageEvidenceDigest:releaseDigest({clock,proof:row.proof}),
          protectionDigest:releaseDigest({snapshot,release,lostEvidence:lostEvidence ?? null}),purpose:'recurring'})
      } catch (error) {gates.push(error instanceof Error ? error.message : 'recurring_plan_invalid')}
    }
    return {leadId,capturedAt,clock,datePlan:datePlans.find(p => p.leadId === leadId) ?? null,release,releasePlan,gates}
  })
}

/** Bounded recurring composition: existing date coordinator first, fresh replan, then the two-field staging coordinator. */
export async function applyRecurringRelease(input: {
  leadId: string; policy: RecurringReleasePolicy; activation: {
    enabled: boolean; approvalReference: string | null; policyDigest: string; leadIds: string[];
    ownershipWorkerReceipt: string | null; stagingStorageReceipt: string | null
  }
  readFresh(): Promise<FirstCallEvidence>
  readClockOptions(raw: FirstCallEvidence): Promise<Parameters<typeof planRecurringRelease>[2]>
  dateActivation(plan: OwnedSincePlan): DateActivation
  datePorts: DateProjectionPorts
  stagePorts(candidate: RecurringReleaseCandidate): StagedReleasePorts
}) {
  const a = input.activation
  if (!a.enabled || !a.approvalReference || a.policyDigest !== releaseDigest(input.policy) || !a.ownershipWorkerReceipt || !a.stagingStorageReceipt ||
      a.leadIds.length > 5 || !a.leadIds.includes(input.leadId) || new Set(a.leadIds).size !== a.leadIds.length)
    throw new Error('recurring_cutover_not_approved')
  const current = async () => {
    const raw = await input.readFresh()
    return planRecurringRelease(raw,input.policy,await input.readClockOptions(raw)).find(r => r.leadId === input.leadId)
  }
  let candidate = await current()
  if (!candidate) throw new Error('recurring_lead_not_in_fresh_scope')
  let dateWrites = 0
  if (candidate.datePlan) {
    const result = await applyOwnedSince(candidate.datePlan,input.dateActivation(candidate.datePlan),input.datePorts)
    dateWrites = result.writes
    candidate = await current()
  }
  if (!candidate?.releasePlan || candidate.gates.length) return {dateWrites,releaseWrites:0,gates:candidate?.gates ?? ['source_changed']}
  const result = await applyStagedRelease(candidate.releasePlan,candidate.releasePlan.digest,input.stagePorts(candidate))
  return {dateWrites,releaseWrites:result.writes,gates:[]}
}
