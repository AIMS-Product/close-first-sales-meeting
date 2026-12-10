import type { AdmissionPlan } from './qaAdmission.js'

export const REQUIRED_WRITERS = ['sync_lead_owner_to_opp','sync_opp_lead_status','lane2_state','assign_lane2_leads',
  'assign_setter_leads','assign_tlg_leads','update_lane2_reassignment','update_lost_deals','update_sales_lane',
  'no_show_recovery','outcome_sync','create_lane2_views','vp_end_release','hourly_hot_maintenance','external_sales_dispatch'] as const
export interface WriterAcknowledgement {
  writer: typeof REQUIRED_WRITERS[number]
  mode: 'guarded' | 'quiesced' | 'unresolved'
  backend: 'postgres' | null
  runtimeRevision: string | null
  sharedModuleSha256: string | null
  tenantFence: string | null
  receipt: string | null
  verifiedAt: string | null
  quiescedUntil: string | null
}
export interface QaActivationManifest {
  companyId: string
  organizationId: string
  approvalReference: string | null
  sharedModuleSha256: string | null
  journalSchemaVersion: string | null
  storageReadinessReceipt: string | null
  maximumEvidenceAgeMs: number | null
  ownershipTrackingPreservedReceipt: string | null
  hotSchedulePreservedReceipt: string | null
  writers: WriterAcknowledgement[]
}
/** Deployment receipts are reviewed evidence, never inferred from local hooks or test success. */
export function qaActivationGates(plan: AdmissionPlan, manifest: QaActivationManifest, at: string): string[] {
  const gates: string[] = []
  if (manifest.companyId !== plan.companyId || manifest.organizationId !== plan.organizationId) gates.push('activation_tenant_mismatch')
  if (!manifest.approvalReference) gates.push('deployment_manifest_unapproved')
  if (manifest.sharedModuleSha256 !== plan.sharedHoldRevision) gates.push('deployment_module_pin_mismatch')
  if (manifest.journalSchemaVersion !== '2' || !manifest.storageReadinessReceipt) gates.push('storage_readiness_unverified')
  if (!manifest.ownershipTrackingPreservedReceipt || !manifest.hotSchedulePreservedReceipt) gates.push('existing_maintenance_preservation_unverified')
  const maximumAge = manifest.maximumEvidenceAgeMs
  if (!Number.isSafeInteger(maximumAge) || (maximumAge ?? 0) < 1) gates.push('deployment_evidence_freshness_unapproved')
  for (const writer of REQUIRED_WRITERS) {
    const rows = manifest.writers.filter(row => row.writer === writer)
    const row = rows[0]
    const verifiedAt = Date.parse(row?.verifiedAt ?? '')
    const age = Date.parse(at) - verifiedAt
    if (rows.length !== 1 || !row.receipt || !row.runtimeRevision || !Number.isFinite(age) || age < 0 || age > (maximumAge ?? 0)) {
      gates.push(`writer_${writer}_unverified`); continue
    }
    if (row.mode === 'guarded' && row.backend === 'postgres' && row.sharedModuleSha256 === plan.sharedHoldRevision &&
        row.tenantFence === `${plan.companyId}/${plan.organizationId}`) continue
    if (row.mode === 'quiesced' && Date.parse(row.quiescedUntil ?? '') >= Date.parse(plan.expiresAt ?? '')) continue
    gates.push(`writer_${writer}_not_coordinated`)
  }
  return gates.sort()
}
