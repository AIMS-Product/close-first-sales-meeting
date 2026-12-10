import { createHash } from 'node:crypto'
import {PRODUCTION_DATE_WRITES_PER_PASS} from './productionDateLimits.js'
import { utcTimestamp } from '../ownership/ownerSincePolicy.js'
import { buildFirstCallPreview, type FirstCallEvidence } from './firstCallPreview.js'
import type { FirstCallInput, FirstCallClock } from './firstCallClock.js'
import { historicalDateGates, assertHistoricalDateSource, type HistoricalWorkerProof } from './historicalOwnedSincePolicy.js'

export type FirstCallPins = Record<string, FirstCallInput['pinned']>
export type DateSharedControlMode = 'required' | 'absent_date_pilot'
export interface OwnedSincePlan {
  companyId: string; organizationId: string; pilotId: string; leadId: string
  ownerId: string; ownerEventId: string; assignedAt: string
  fieldId: string; before: string | null; after: string | null
  firstCallActivityId: string | null; clockState: FirstCallClock['state']; clockVersion: FirstCallClock['version']
  guardDigest: string; capturedAt: string; digest: string
}
export interface DateActivation {
  companyId: string; organizationId: string; pilotId: string
  approvedPlanDigests: string[]; leadIds: string[]; maximumWrites: number
  maximumPlanAgeMs: number; maximumSourceAgeMs: number; maximumOwnershipScanAgeMs: number
  approvalReference: string | null
  ownershipWorker: { revision: string | null; coordinationReceipt: string | null; delegatedLeadIds: string[]; delegatedCloserIds: string[]
    mode?: 'deployed_delegation' | 'deployed_closer_delegation' | 'settled_historical'; historicalProof?: HistoricalWorkerProof; closerScopeDigest?: string }
  sharedAssignmentFenceReceipt: string | null
  sharedControlMode?: DateSharedControlMode
}
export interface DateJournal {
  withFence<T>(plan: OwnedSincePlan, run: () => Promise<T>, sharedControlMode?: DateSharedControlMode): Promise<T>
  pin(plan: OwnedSincePlan): Promise<FirstCallInput['pinned']>
  find(plan: OwnedSincePlan): Promise<'intent' | 'verified' | 'recovery' | null>
  begin(plan: OwnedSincePlan, activation: Pick<DateActivation,'maximumWrites'|'approvalReference'>): Promise<void>
  verified(plan: OwnedSincePlan): Promise<void>
  recovery(plan: OwnedSincePlan, reason: string): Promise<void>
}
export interface DateProjectionPorts {
  journal: DateJournal
  readFresh(plan: OwnedSincePlan): Promise<FirstCallEvidence>
  writeDate(plan: OwnedSincePlan): Promise<void>
  now(): string
}
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const pinsFor = (plan: OwnedSincePlan): FirstCallPins => ({ [plan.leadId]: plan.firstCallActivityId ?
  { ownershipEventId: plan.ownerEventId, activityId: plan.firstCallActivityId } : undefined })
const instant = (value: string | null) => value === null ? null : utcTimestamp(value)
// Preserve the original receipt byte order when PostgreSQL JSONB returns reordered keys.
const DATE_PLAN_CONTENT_KEYS = ['companyId','organizationId','pilotId','leadId','ownerId','ownerEventId','assignedAt',
  'fieldId','before','after','firstCallActivityId','clockState','clockVersion','guardDigest','capturedAt'] as const
function storedDatePlanDigest(content: Omit<OwnedSincePlan,'digest'>) {
  if (Object.keys(content).length !== DATE_PLAN_CONTENT_KEYS.length ||
      DATE_PLAN_CONTENT_KEYS.some(key => !Object.hasOwn(content,key))) return null
  return digest(Object.fromEntries(DATE_PLAN_CONTENT_KEYS.map(key => [key,content[key]])))
}


function guardDigest(raw: FirstCallEvidence, row: ReturnType<typeof buildFirstCallPreview>['rows'][number]) {
  const source = raw.rows.find(source => source.lead.id === row.leadId)!
  const first = source.meetings.find(meeting => meeting.id === row.clock.activityId)
  // Freeze the first-call proof. An unrelated follow-up or ordinary HOT cleanup
  // must not invalidate an otherwise unchanged date correction. Protections are reread.
  return digest([raw.firstCallClassificationSha256, row.clock.version, row.clock.state, row.clock.scheduledAt,
    row.clock.activityId, row.originalCloserId, row.ownershipEventId, row.genuineAssignedAt,
    first ? [first.source, first.date_updated, first.provider_calendar_event_id, first.calendar_event_uids] : null])
}

/** A proposal contains one existing datetime field; no tags, owner/status changes or QA hold. */
export function planOwnedSinceUpdates(raw: FirstCallEvidence, options: { pilotId: string; pins?: FirstCallPins }) {
  if (!options.pilotId.trim()) throw new Error('date_pilot_id_required')
  const initial = buildFirstCallPreview(raw, options.pins)
  const pins = { ...options.pins }
  for (const row of initial.rows) if (!row.dateIssues.length && row.clock.activityId)
    pins[row.leadId] = { ownershipEventId: row.clock.ownershipEventId, activityId: row.clock.activityId }
  const bound = buildFirstCallPreview(raw, pins)
  return bound.rows.flatMap(row => {
    if (!row.proposedDateChange || !row.originalCloserId || !row.ownershipEventId || !row.genuineAssignedAt) return []
    const content = { companyId: raw.companyId, organizationId: raw.organizationId, pilotId: options.pilotId,
      leadId: row.leadId, ownerId: row.originalCloserId, ownerEventId: row.ownershipEventId, assignedAt: row.genuineAssignedAt,
      fieldId: row.proposedDateChange.fieldId, before: row.proposedDateChange.before, after: row.proposedDateChange.after,
      firstCallActivityId: row.clock.activityId, clockState: row.clock.state, clockVersion: row.clock.version,
      guardDigest: guardDigest(raw, row), capturedAt: row.observedAt }
    return [{ ...content, digest: digest(content) }]
  })
}

export function dateActivationGates(plan: OwnedSincePlan, activation: DateActivation, at: string): string[] {
  const gates: string[] = []
  const { digest: supplied, ...content } = plan
  if (storedDatePlanDigest(content) !== supplied || !activation.approvedPlanDigests.includes(supplied)) gates.push('date_plan_not_approved')
  if (!activation.approvalReference || !activation.sharedAssignmentFenceReceipt) gates.push('date_cutover_not_approved')
  if (activation.sharedControlMode !== undefined && !['required','absent_date_pilot'].includes(activation.sharedControlMode))
    gates.push('date_shared_control_mode_invalid')
  if (plan.companyId !== activation.companyId || plan.organizationId !== activation.organizationId ||
      plan.pilotId !== activation.pilotId) gates.push('date_activation_scope_mismatch')
  if (!activation.leadIds.includes(plan.leadId) || activation.leadIds.length > 5 || !activation.leadIds.length ||
      new Set(activation.leadIds).size !== activation.leadIds.length) gates.push('date_pilot_scope_invalid')
  const maximumWrites=activation.ownershipWorker.mode==='deployed_closer_delegation'?PRODUCTION_DATE_WRITES_PER_PASS:5
  if (!Number.isInteger(activation.maximumWrites) || activation.maximumWrites < 1 || activation.maximumWrites > maximumWrites)
    gates.push('date_write_budget_invalid')
  const workerMode=activation.ownershipWorker.mode??'deployed_delegation'
  if (workerMode==='settled_historical') gates.push(...historicalDateGates(plan,activation))
  else if(workerMode==='deployed_closer_delegation') {
    const w=activation.ownershipWorker,ids=w.delegatedCloserIds
    if(!w.revision||!/^[a-f0-9]{40}$/.test(w.revision)||!w.coordinationReceipt||!/^[a-f0-9]{64}$/.test(w.coordinationReceipt)||
      ids.length!==8||new Set(ids).size!==8||ids.some(id=>!/^user_\w+$/.test(id))||!ids.includes(plan.ownerId)||
      w.closerScopeDigest!==digest([...ids].sort())||w.delegatedLeadIds.length)
      gates.push('closer_wide_date_writer_not_delegated')
  }
  else if (workerMode!=='deployed_delegation') gates.push('date_worker_coordination_mode_invalid')
  else if (!activation.ownershipWorker.revision || !activation.ownershipWorker.coordinationReceipt ||
    !activation.leadIds.every(id => activation.ownershipWorker.delegatedLeadIds.includes(id)) ||
    !activation.ownershipWorker.delegatedCloserIds.includes(plan.ownerId)) gates.push('assignment_date_writer_not_delegated')
  const age = Date.parse(at) - Date.parse(plan.capturedAt)
  if (!Number.isSafeInteger(activation.maximumPlanAgeMs) || activation.maximumPlanAgeMs < 1 ||
      !Number.isFinite(age) || age < 0 || age > activation.maximumPlanAgeMs) gates.push('date_plan_stale')
  if (!Number.isSafeInteger(activation.maximumOwnershipScanAgeMs) || activation.maximumOwnershipScanAgeMs < 1)
    gates.push('ownership_freshness_unapproved')
  if (!Number.isSafeInteger(activation.maximumSourceAgeMs) || activation.maximumSourceAgeMs < 1)
    gates.push('source_freshness_unapproved')
  return gates.sort()
}

function assertFresh(plan: OwnedSincePlan, raw: FirstCallEvidence, expected: string | null,
  activation: DateActivation, at: string) {
  const row = buildFirstCallPreview(raw, pinsFor(plan)).rows.find(row => row.leadId === plan.leadId)
  const scan = Date.parse(String((raw as FirstCallEvidence & { ownershipScanAt?: string }).ownershipScanAt ?? ''))
  const scanAge = Date.parse(at) - scan
  const captureAge = row ? Date.parse(at) - Date.parse(row.observedAt) : NaN
  if (raw.companyId !== plan.companyId || raw.organizationId !== plan.organizationId || !row || row.dateIssues.length ||
      row.originalCloserId !== plan.ownerId || row.ownershipEventId !== plan.ownerEventId || row.genuineAssignedAt !== plan.assignedAt ||
      row.clock.scheduledAt !== plan.after || row.clock.activityId !== plan.firstCallActivityId ||
      instant(row.currentOwnedSince) !== instant(expected) || guardDigest(raw, row) !== plan.guardDigest ||
      !Number.isFinite(scanAge) || scanAge < 0 || scanAge > activation.maximumOwnershipScanAgeMs ||
      !Number.isFinite(captureAge) || captureAge < 0 || captureAge > activation.maximumSourceAgeMs)
    throw new Error('date_projection_source_changed_or_unverified')
  const definition = (raw as FirstCallEvidence & { definitions?: Record<string, Record<string, unknown>> }).definitions?.since
  const metadataAt=(raw as FirstCallEvidence & {metadataCapturedAt?:string}).metadataCapturedAt
  if(metadataAt!==undefined){
    const metadataAge=Date.parse(at)-Date.parse(metadataAt)
    if(!Number.isFinite(metadataAge)||metadataAge<0||metadataAge>activation.maximumSourceAgeMs)
      throw new Error('date_projection_metadata_changed_or_stale')
  }
  if (!definition || definition.id !== plan.fieldId || definition.organization_id !== plan.organizationId ||
      definition.name !== 'Current Owner Since' || definition.type !== 'datetime' || definition.accepts_multiple_values === true)
    throw new Error('date_projection_field_contract_unverified')
  if (activation.ownershipWorker.mode==='settled_historical') assertHistoricalDateSource(plan,raw,activation,at)
}

async function assertPin(journal: DateJournal, plan: OwnedSincePlan) {
  const pin = await journal.pin(plan)
  if (pin && (pin.ownershipEventId !== plan.ownerEventId || pin.activityId !== plan.firstCallActivityId))
    throw new Error('first_call_identity_changed_requires_review')
}

/** One PUT, committed intent first, fresh independent readback. Unknown outcomes never retry. */
export async function applyOwnedSince(plan: OwnedSincePlan, activation: DateActivation, ports: DateProjectionPorts) {
  const gates = dateActivationGates(plan, activation, ports.now())
  if (gates.length) throw new Error(gates.join(','))
  return ports.journal.withFence(plan, async () => {
    const currentGates = dateActivationGates(plan, activation, ports.now())
    if (currentGates.length) throw new Error(currentGates.join(','))
    await assertPin(ports.journal, plan)
    const state = await ports.journal.find(plan)
    if (state === 'verified') {
      assertFresh(plan, await ports.readFresh(plan), plan.after, activation, ports.now())
      return { state: 'verified', writes: 0 } as const
    }
    if (state) throw new Error('date_projection_recovery_required')
    assertFresh(plan, await ports.readFresh(plan), plan.before, activation, ports.now())
    await ports.journal.begin(plan, activation)
    try {
      if (dateActivationGates(plan, activation, ports.now()).length) throw new Error('date_plan_expired_before_write')
      await ports.writeDate(plan)
      assertFresh(plan, await ports.readFresh(plan), plan.after, activation, ports.now())
      await ports.journal.verified(plan)
      return { state: 'verified', writes: 1 } as const
    } catch (error) {
      await ports.journal.recovery(plan, error instanceof Error && /^[a-z_]+$/.test(error.message) ? error.message : 'date_write_outcome_unknown')
      throw error
    }
  }, activation.sharedControlMode)
}

/** Reconcile an uncertain prior date write using reads only; never PUT or roll back. */
export async function reconcileOwnedSince(plan: OwnedSincePlan, activation: DateActivation, ports: DateProjectionPorts) {
  if (dateActivationGates(plan, activation, ports.now()).length) throw new Error('date_reconciliation_approval_required')
  return ports.journal.withFence(plan, async () => {
    await assertPin(ports.journal, plan)
    if (!await ports.journal.find(plan)) throw new Error('date_intent_missing')
    assertFresh(plan, await ports.readFresh(plan), plan.after, activation, ports.now())
    await ports.journal.verified(plan)
    return { state: 'verified', writes: 0 } as const
  }, activation.sharedControlMode)
}
