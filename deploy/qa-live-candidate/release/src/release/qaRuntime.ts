import type { Pool } from 'pg'
import { CloseReleaseReader } from './closeReleaseReader.js'
import { QaSnapshotReader } from './qaSnapshotReader.js'
import { readQaControl } from './qaControlReader.js'
import { planAdmission, type AdmissionPolicy, type AdmissionSnapshot, type AdmissionPlan, type AdmissionAuthorization } from './qaAdmission.js'
import { PgAdmissionJournal } from './qaJournal.js'
import { SharedHoldBridge, type SharedHoldConfiguration } from './sharedHoldBridge.js'
import { qaStoragePreflight } from './qaStoragePreflight.js'
import { admitQaCoordinated } from './qaCoordinator.js'
import type { QaActivationManifest } from './qaActivation.js'

export interface QaReadConfiguration {
  policy: AdmissionPolicy
  sinceFieldId: string
  overrideFieldId: string
}
/** Compose exact-lead evidence reads with existing control state; no inventory/history reads or writes. */
export function qaFreshReader(pool: Pool, close: CloseReleaseReader, configuration: QaReadConfiguration,
  exception: (lead: Record<string, unknown>) => Promise<AdmissionSnapshot['release']['exception']> = async () => ({ state: 'unknown' })) {
  return async (leadId: string, explicitTargetId?: string): Promise<AdmissionSnapshot> => {
    const { policy } = configuration
    if (!policy.sourceFieldId || !policy.originFieldId || !policy.releaseTagFieldId ||
        close.organizationId !== policy.eligibility.organizationId) throw new Error('runtime_field_or_organization_scope_mismatch')
    const control = await readQaControl(pool, policy.companyId, leadId,policy.qaRepId)
    const definitions = await close.read('/api/v1/status/opportunity/')
    if (!Array.isArray(definitions.data) || definitions.data.some(row => row.organization_id !== close.organizationId))
      throw new Error('runtime_status_definitions_unknown')
    const statusTypes = new Map<string,string>(definitions.data.map(row => [String(row.id),String(row.type)]))
    const reader = new QaSnapshotReader(close, { ownerFieldId: policy.ownerFieldId, sinceFieldId: configuration.sinceFieldId,
      sourceFieldId: policy.sourceFieldId, originFieldId: policy.originFieldId, batchFieldId: policy.releaseTagFieldId,
      overrideFieldId: configuration.overrideFieldId, eligibility: policy.eligibility }, statusTypes,
      async () => control.proof, exception, async () => control.ownershipScanAt)
    const snapshot = await reader.read(leadId, explicitTargetId)
    if (JSON.stringify(control.closerIds) !== JSON.stringify([...policy.eligibility.closerIds].sort()))
      snapshot.release.readErrors.push('closer_roster_changed_refresh_preview')
    if (policy.qaRepId && !control.qaRepVerified) snapshot.release.readErrors.push('qa_assignee_not_verified_active')
    if (control.ownershipUnsettled) snapshot.release.readErrors.push('ownership_worker_pending_or_error')
    return snapshot
  }
}
export async function previewQaLead(readFresh: ReturnType<typeof qaFreshReader>, policy: AdmissionPolicy, leadId: string) {
  const snapshot = await readFresh(leadId)
  // Production planning must supply the shared store's read under the common fence.
  // An ordinary read cannot certify absence of holds, so it intentionally remains nonexecutable.
  return planAdmission(snapshot, policy, snapshot.capturedAt)
}

export async function previewQaLeadCoordinated(readFresh: ReturnType<typeof qaFreshReader>, policy: AdmissionPolicy,
  holds: SharedHoldConfiguration, leadId: string) {
  const seed = await previewQaLead(readFresh,policy,leadId)
  return SharedHoldBridge.locked(holds,seed,async bridge => {
    const snapshot = await readFresh(leadId)
    const state = await bridge.command({ operation: 'read' })
    snapshot.holds = state.holds.map(hold => ({ owner: hold.workflow, reason: hold.token }))
    return planAdmission(snapshot,policy,snapshot.capturedAt)
  })
}

/** Production composition remains explicit and disabled unless its exact preview and deployment are approved. */
export async function applyQaWithRuntime(input: {
  pool: Pool; configuration: QaReadConfiguration; holds: SharedHoldConfiguration; apiKey: string;
  plan: AdmissionPlan; authorization: AdmissionAuthorization; activation: QaActivationManifest;
  exception: (lead: Record<string, unknown>) => Promise<AdmissionSnapshot['release']['exception']>
}) {
  if (!input.authorization.enabled) throw new Error('qa_admission_disabled_or_unapproved')
  const approved = planAdmission(input.plan.initialSnapshot,input.configuration.policy,input.plan.enteredAt)
  if (approved.digest !== input.plan.digest) throw new Error('approved_runtime_policy_changed')
  const storage = await qaStoragePreflight(input.pool,{ database: input.holds.databaseName,
    companyId: input.plan.companyId, organizationId: input.plan.organizationId })
  if (!storage.ready) throw new Error('qa_storage_not_ready')
  const close = new CloseReleaseReader(input.apiKey,input.plan.organizationId)
  const read = qaFreshReader(input.pool,close,input.configuration,input.exception)
  return admitQaCoordinated({ ...input, eligibility: input.configuration.policy.eligibility,
    journal: new PgAdmissionJournal(input.pool), readFresh: () => read(input.plan.leadId,input.plan.targetDealId) })
}
