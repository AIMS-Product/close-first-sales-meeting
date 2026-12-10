import { createHash } from 'node:crypto'
import { qaDeadline, type BusinessCalendar } from './businessDays.js'
import { evaluateRelease, type ReleasePolicy, type ReleaseSnapshot } from './releasePolicy.js'
import { utcTimestamp } from '../ownership/ownerSincePolicy.js'
import { representedPerson as personForOrigin } from './qaSource.js'

export const HOLD_OWNER = 'qa'
export const RELEASE_TAG = 'Lane 1 Released'
export type EpisodeState = 'pending' | 'qa' | 'recovery'
export interface AdmissionPolicy {
  companyId: string
  version: string
  pilotId: string | null
  eligibility: ReleasePolicy
  qaRepId: string | null
  qaStaffingApproval: string | null
  calendar?: BusinessCalendar
  calendarApproval: string | null
  exceptionApproval: string | null
  sourceFieldId: string | null
  originFieldId: string | null
  sourceApproval: string | null
  releaseTagFieldId: string | null
  releaseTagFieldApproval: string | null
  ownerFieldId: string
  targetLostStatusId: string | null
  sharedHoldRevision: string | null
  writerCoordinationReceipt: string | null
  pilotLeadIds: string[]
  maximumAdmissions: number
  maximumCloseWrites: number
  maximumPlanAgeMs: number | null
  maximumOwnershipScanAgeMs: number | null
}
export interface AdmissionSnapshot {
  release: ReleaseSnapshot
  organizationId: string
  leadRevision: string
  capturedAt: string
  sourceValue: string | null
  originValue: string | null
  sourceEvidenceIssues: string[]
  ownershipScanAt: string | null
  releaseTag: string | null
  batchValue: string | null
  holds: { owner: string; reason: string }[] | null
  targetStatusId: string | null
}
export interface Change {
  kind: 'lead' | 'opportunity'
  id: string
  before: Record<string, unknown>
  after: Record<string, unknown>
}
export interface AdmissionPlan {
  releaseId: string
  companyId: string
  organizationId: string
  leadId: string
  policyVersion: string
  eligibility: ReleasePolicy
  pilotId: string
  maximumAdmissions: number
  maximumCloseWrites: number
  maximumOwnershipScanAgeMs: number
  sharedHoldRevision: string
  ownerEventId: string
  originalCloserId: string
  bookingExcludedCloserIds: string[]
  originalOwnerSince: string
  targetDealId: string
  expectedLeadRevision: string
  initialSnapshot: AdmissionSnapshot
  sourceFieldId: string | null
  sourceValue: string | null
  originFieldId: string | null
  originValue: string | null
  representedPerson: 'Anthony' | 'Mike' | null
  qaRepId: string | null
  enteredAt: string
  expiresAt: string | null
  deadline: string | null
  calendar: BusinessCalendar | null
  hold: { owner: typeof HOLD_OWNER; reason: 'qa'; releaseId: string }
  changes: Change[]
  persistentReleaseMarker: string
  gates: string[]
  executable: boolean
  digest: string
}
export const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export function ownershipScanFresh(value: string | null, at: string, maximumAgeMs: number): boolean {
  if (!value || maximumAgeMs < 1) return false
  try {
    const age = Date.parse(utcTimestamp(at)) - Date.parse(utcTimestamp(value))
    return age >= 0 && age <= maximumAgeMs
  } catch { return false /* An invalid checkpoint is an explicit hold, never a guessed freshness. */ }
}

/** A preview never supplies approval, field IDs, an assignee, or a calendar. */
export function planAdmission(snapshot: AdmissionSnapshot, policy: AdmissionPolicy, at: string): AdmissionPlan {
  const enteredAt = utcTimestamp(at)
  const result = evaluateRelease(snapshot.release, policy.eligibility, enteredAt)
  const gates = [...result.blockedReasons, ...result.unknownReasons]
  if (result.decision !== 'eligible') gates.push('eligibility_not_accepted')
  if (result.pilot !== 'new_release') gates.push(`pilot_${result.pilot}`)
  if (!policy.pilotLeadIds.includes(result.leadId)) gates.push('not_in_approved_pilot_allowlist')
  if (!Number.isInteger(policy.maximumAdmissions) || policy.maximumAdmissions < 1 || policy.maximumAdmissions > 10)
    gates.push('invalid_admission_budget')
  if (!policy.pilotId || !/^[\w-]{1,80}$/.test(policy.pilotId)) gates.push('approved_pilot_identity_required')
  if (!Number.isInteger(policy.maximumCloseWrites) || policy.maximumCloseWrites < 3 || policy.maximumCloseWrites > 30)
    gates.push('invalid_close_write_budget')
  if (!Number.isSafeInteger(policy.maximumPlanAgeMs) || (policy.maximumPlanAgeMs ?? 0) < 1)
    gates.push('approved_plan_freshness_limit_required')
  if (!Number.isSafeInteger(policy.maximumOwnershipScanAgeMs) || (policy.maximumOwnershipScanAgeMs ?? 0) < 1)
    gates.push('approved_ownership_scan_freshness_required')
  if (!ownershipScanFresh(snapshot.ownershipScanAt, enteredAt, policy.maximumOwnershipScanAgeMs ?? 0))
    gates.push('ownership_scan_stale_or_unknown')
  if (snapshot.organizationId !== policy.eligibility.organizationId) gates.push('organization_mismatch')
  if (!/^[a-f\d-]{36}$/i.test(policy.companyId) || !policy.version) gates.push('invalid_policy_identity')
  if (!snapshot.leadRevision || Date.parse(enteredAt) !== Date.parse(utcTimestamp(snapshot.capturedAt)))
    gates.push('fresh_snapshot_required')
  if (!policy.qaRepId || !/^user_\w+$/.test(policy.qaRepId) || !policy.qaStaffingApproval) gates.push('qa_assignee_unconfirmed')
  if (policy.qaRepId === result.ownerId) gates.push('qa_assignee_is_original_closer')
  if (!policy.calendar || !policy.calendarApproval) gates.push('business_calendar_unconfirmed')
  if (!policy.exceptionApproval || !policy.eligibility.exceptionPolicyConfirmed) gates.push('joe_exception_policy_unconfirmed')
  if (!policy.sourceFieldId || !/^cf_\w+$/.test(policy.sourceFieldId) ||
      !policy.originFieldId || !/^cf_\w+$/.test(policy.originFieldId) || !policy.sourceApproval)
    gates.push('shared_acquisition_source_unconfirmed')
  const representedPerson = personForOrigin(snapshot.originValue)
  if (!representedPerson) gates.push('entry_source_missing_or_unmapped')
  gates.push(...snapshot.sourceEvidenceIssues)
  if (!policy.releaseTagFieldId || !/^cf_\w+$/.test(policy.releaseTagFieldId) || !policy.releaseTagFieldApproval)
    gates.push('persistent_release_tag_field_unconfirmed')
  if (snapshot.batchValue?.includes('STH1')) gates.push('existing_hold_marker_requires_review')
  if (snapshot.releaseTag === RELEASE_TAG) gates.push('existing_release_requires_reconciliation')
  if (!/^cf_\w+$/.test(policy.ownerFieldId) || !policy.targetLostStatusId || !/^stat_\w+$/.test(policy.targetLostStatusId))
    gates.push('owner_or_target_lost_mapping_unconfirmed')
  const fieldIds = [policy.releaseTagFieldId, policy.ownerFieldId, policy.sourceFieldId, policy.originFieldId].filter(Boolean)
  if (new Set(fieldIds).size !== fieldIds.length)
    gates.push('field_mapping_collision')
  if (!policy.sharedHoldRevision || !/^[a-f0-9]{64}$/.test(policy.sharedHoldRevision) || !policy.writerCoordinationReceipt)
    gates.push('competing_writers_not_coordinated')
  if (snapshot.holds === null) gates.push('shared_hold_read_unknown')
  else if (snapshot.holds.length) gates.push('existing_hold_requires_review')
  if (!snapshot.targetStatusId) gates.push('target_status_missing')
  const releaseId = digest([policy.companyId, snapshot.organizationId, result.leadId, result.ownershipEventId]).slice(0, 40)
  const persistentReleaseMarker = `[STL1 lane1_release ${releaseId}]`
  const qaMarker = `[STH1 qa ${releaseId}]`
  const projectedBatch = [snapshot.batchValue, persistentReleaseMarker, qaMarker].filter(Boolean).join(' ')
  const changes: Change[] = []
  if (result.decision !== 'blocked' && result.targetDealId) {
    if (policy.releaseTagFieldId) changes.push({ kind: 'lead', id: result.leadId,
      before: { [`custom.${policy.releaseTagFieldId}`]: snapshot.batchValue },
      after: { [`custom.${policy.releaseTagFieldId}`]: projectedBatch } })
    if (result.targetDealId && policy.targetLostStatusId)
      changes.push({ kind: 'opportunity', id: result.targetDealId,
        before: { status_id: snapshot.targetStatusId, user_id: result.ownerId },
        after: { status_id: policy.targetLostStatusId, ...(policy.qaRepId ? { user_id: policy.qaRepId } : {}) } })
    const leadAfter: Record<string, unknown> = { status_id: policy.eligibility.lostStatusId }
    const leadBefore: Record<string, unknown> = { status_id: snapshot.release.statusId }
    if (policy.qaRepId) {
      leadAfter[`custom.${policy.ownerFieldId}`] = policy.qaRepId
      leadBefore[`custom.${policy.ownerFieldId}`] = result.ownerId
    }
    changes.push({ kind: 'lead', id: result.leadId, before: leadBefore, after: leadAfter })
  }
  const proposal = {
    releaseId, companyId: policy.companyId, organizationId: snapshot.organizationId, leadId: result.leadId,
    policyVersion: policy.version, eligibility: policy.eligibility, pilotId: policy.pilotId ?? '', maximumAdmissions: policy.maximumAdmissions,
    maximumCloseWrites: policy.maximumCloseWrites, maximumOwnershipScanAgeMs: policy.maximumOwnershipScanAgeMs ?? 0,
    sharedHoldRevision: policy.sharedHoldRevision ?? '',
    ownerEventId: result.ownershipEventId ?? '', originalCloserId: result.ownerId ?? '',
    bookingExcludedCloserIds: result.ownerId ? [result.ownerId] : [],
    originalOwnerSince: result.ownerSince ?? '', targetDealId: result.targetDealId ?? '',
    expectedLeadRevision: snapshot.leadRevision, initialSnapshot: snapshot, sourceFieldId: policy.sourceFieldId,
    sourceValue: snapshot.sourceValue, originFieldId: policy.originFieldId, originValue: snapshot.originValue,
    representedPerson, qaRepId: policy.qaRepId, enteredAt, calendar: policy.calendar ?? null,
    expiresAt: policy.maximumPlanAgeMs ? new Date(Date.parse(enteredAt) + policy.maximumPlanAgeMs).toISOString() : null,
    deadline: qaDeadline(enteredAt, policy.calendar), hold: { owner: HOLD_OWNER as typeof HOLD_OWNER, reason: 'qa' as const, releaseId },
    changes, persistentReleaseMarker, gates: [...new Set(gates)].sort(), executable: gates.length === 0,
  }
  return { ...proposal, digest: digest(proposal) }
}

export interface Episode { plan: AdmissionPlan; state: EpisodeState; completed: number; qaEnteredAt: string; qaDeadline: string }
export interface AdmissionJournal {
  withLeadLock<T>(plan: AdmissionPlan, action: () => Promise<T>): Promise<T>
  find(plan: AdmissionPlan): Promise<Episode | null>
  begin(plan: AdmissionPlan, enteredAt: string, approvalReference: string): Promise<void>
  intent(plan: AdmissionPlan, index: number): Promise<void>
  acknowledge(plan: AdmissionPlan, index: number): Promise<void>
  state(plan: AdmissionPlan, state: EpisodeState, reason?: string): Promise<void>
  admittedCount(plan: AdmissionPlan): Promise<number>
  intendedWriteCount(plan: AdmissionPlan): Promise<number>
}
/** Integration owner must implement these operations under the shared serialization contract.
 * A calendar/owner/deal change returns false and leaves the durable QA hold for recovery.
 * No action may clear a hold, change a won record, or write derived lane fields.
 */
export interface AdmissionPort {
  acquireQaHold(plan: AdmissionPlan, enteredAt: string): Promise<void>
  revalidate(plan: AdmissionPlan, completed: number): Promise<boolean>
  write(change: Change): Promise<void>
  verify(plan: AdmissionPlan, completed: number): Promise<boolean>
}
export interface AdmissionAuthorization {
  enabled: boolean
  approvedPreviewDigest: string
  approvalReference: string
}

export async function admitQa(plan: AdmissionPlan, journal: AdmissionJournal, port: AdmissionPort,
  authorization: AdmissionAuthorization, clock: () => number = Date.now): Promise<EpisodeState> {
  const { digest: supplied, ...content } = plan
  if (!authorization.enabled || !authorization.approvalReference || authorization.approvedPreviewDigest !== supplied ||
      digest(content) !== supplied || !plan.executable || plan.gates.length || !plan.deadline || !plan.qaRepId || plan.changes.length !== 3)
    throw new Error('qa_admission_disabled_or_unapproved')
  return journal.withLeadLock<EpisodeState>(plan, async () => {
    const existing = await journal.find(plan)
    if (existing) {
      if (existing.plan.digest !== plan.digest) throw new Error('release_episode_conflict')
      // Never repeat an uncertain provider write. Recovery is a separate read-only operation.
      if (existing.state !== 'qa') throw new Error('release_requires_reconciliation')
      return 'qa'
    }
    if (!plan.expiresAt || clock() < Date.parse(plan.enteredAt) || clock() > Date.parse(plan.expiresAt))
      throw new Error('admission_preview_expired')
    if (await journal.admittedCount(plan) >= plan.maximumAdmissions) throw new Error('pilot_admission_budget_exhausted')
    if (await journal.intendedWriteCount(plan) + plan.changes.length > plan.maximumCloseWrites)
      throw new Error('pilot_close_write_budget_exhausted')
    if (!await port.revalidate(plan, 0)) throw new Error('fresh_release_protections_failed')
    const actualEntry = new Date(clock()).toISOString()
    if (!plan.calendar || qaDeadline(actualEntry, plan.calendar) !== plan.deadline)
      throw new Error('admission_deadline_changed_refresh_preview')
    if (clock() > Date.parse(plan.expiresAt!)) throw new Error('admission_preview_expired')
    await journal.begin(plan, actualEntry, authorization.approvalReference)
    try {
      await port.acquireQaHold(plan, actualEntry)
      for (let index = 0; index < plan.changes.length; index++) {
        if (clock() > Date.parse(plan.expiresAt!)) throw new Error('admission_preview_expired')
        if (!await port.revalidate(plan, index)) throw new Error('protections_changed_during_admission')
        await journal.intent(plan, index)
        await port.write(plan.changes[index])
        if (!await port.verify(plan, index + 1)) throw new Error('provider_readback_mismatch')
        await journal.acknowledge(plan, index)
      }
      if (!await port.revalidate(plan, plan.changes.length)) throw new Error('protections_changed_after_admission')
      await journal.state(plan, 'qa')
      return 'qa'
    } catch (error) {
      const reason = error instanceof Error && /^[a-z_0-9]+$/.test(error.message) ? error.message : 'provider_or_control_failure'
      await journal.state(plan, 'recovery', reason)
      throw error
    }
  })
}
