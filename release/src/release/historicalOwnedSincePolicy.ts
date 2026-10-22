import { createHash } from 'node:crypto'
import { fieldValue, utcTimestamp } from '../ownership/ownerSincePolicy.js'
import type { FirstCallEvidence } from './firstCallPreview.js'
import type { DateActivation, OwnedSincePlan } from './ownedSinceProjection.js'

export const HISTORICAL_OWNER_WORKER = {
  deploymentId: '0f48aa2a-5720-4384-9b5f-451f04ece144',
  imageDigest: 'sha256:1d9c704f77b391786bd9a698289b724cceceba8de411da516fea3e282deac21c',
  startAt: '2026-10-20T16:25:44.539116Z',
  classifierSha256: 'fb5e80b1b9ea344159f8326c295ec6806127234ae9c799fbc7ce450d6b55229f',
  companyId: '88a28173-2a61-4cbb-92ea-f6b8be4592f3',
  organizationId: 'orga_Qwbx9tyUrl7Jdjurg9xJ8N6w1MN4PD2NQOgIhd8r7rC',
  ownerFieldId: 'cf_gOfS9pFwext58oberEegLyix8hZzeHrxhCZOVh3P3rd',
  sinceFieldId: 'cf_2tuoNM0K9ND9na49hMsj02KI7732MuKSiFX2thJuIgU',
} as const
export interface HistoricalWorkerProof {
  deploymentId: string; imageDigest: string; startAt: string; classifierSha256: string
  companyId: string; organizationId: string; ownerFieldId: string; sinceFieldId: string
  capturedAt: string; enabled: boolean; apply: boolean
}
export const workerFingerprint = (proof: HistoricalWorkerProof) => createHash('sha256').update(JSON.stringify({
  ...Object.fromEntries(Object.keys(HISTORICAL_OWNER_WORKER).map(key=>[key,proof[key as keyof typeof HISTORICAL_OWNER_WORKER]])),
  enabled: proof.enabled, apply: proof.apply,
})).digest('hex')
const instant = (value: string | null | undefined) => {
  try { return value ? Date.parse(utcTimestamp(value)) : null } catch { return null }
}

/** Narrow historical strategy; never manufactures a delegated-worker receipt. */
export function historicalDateGates(plan: OwnedSincePlan, activation: DateActivation): string[] {
  const worker = activation.ownershipWorker, proof = worker.historicalProof
  const validProof = proof && Object.entries(HISTORICAL_OWNER_WORKER).every(([key,value])=>
    key==='startAt' ? instant(proof.startAt)===instant(value) : proof[key as keyof typeof HISTORICAL_OWNER_WORKER]===value) &&
    proof.enabled===true && proof.apply===true && instant(proof.capturedAt)!==null
  const gates: string[] = []
  if (!validProof || worker.revision!==proof?.deploymentId || !proof || worker.coordinationReceipt!==workerFingerprint(proof))
    gates.push('historical_worker_proof_unverified')
  if (worker.delegatedLeadIds.length || worker.delegatedCloserIds.length) gates.push('historical_mode_is_not_delegation')
  const assigned=instant(plan.assignedAt), before=instant(plan.before), after=instant(plan.after)
  if (plan.companyId!==HISTORICAL_OWNER_WORKER.companyId || plan.organizationId!==HISTORICAL_OWNER_WORKER.organizationId ||
    plan.fieldId!==HISTORICAL_OWNER_WORKER.sinceFieldId || assigned===null || assigned>=instant(HISTORICAL_OWNER_WORKER.startAt)! ||
    (plan.before!==null && before!==assigned) || after===null || after<assigned ||
    plan.clockState!=='verified' || !/^acti_\w+$/.test(plan.firstCallActivityId??'')) gates.push('not_a_settled_historical_date_correction')
  return gates
}

export function assertHistoricalDateSource(plan: OwnedSincePlan, raw: FirstCallEvidence,
  activation: DateActivation, at: string): void {
  const actual=(raw as FirstCallEvidence & { historicalWorkerProof?: HistoricalWorkerProof }).historicalWorkerProof
  const approved=activation.ownershipWorker.historicalProof
  const captured=instant(actual?.capturedAt), age=captured===null?NaN:Date.parse(at)-captured
  if (!actual || !approved || workerFingerprint(actual)!==workerFingerprint(approved) ||
    !Number.isFinite(age) || age<0 || age>activation.maximumSourceAgeMs ||
    raw.fields.owner!==actual.ownerFieldId || raw.fields.since!==actual.sinceFieldId)
    throw new Error('historical_worker_changed_or_stale')
  if(historicalRecordNeedsReview(plan,raw))throw new Error('historical_date_record_requires_review')
}

export function historicalRecordNeedsReview(plan:OwnedSincePlan,raw:FirstCallEvidence):boolean {
  const row=raw.rows.find(row=>row.lead.id===plan.leadId)!
  const override=fieldValue(row.lead,raw.fields.override)
  const batch=fieldValue(row.lead,raw.fields.batch)
  const types=new Map(raw.statuses.opportunity.map(status=>[status.id,status.type]))
  return ![undefined,null,'','No'].includes(override as string) || String(batch??'').includes('STL1') ||
    row.deals.some(deal=>!['active','lost','won'].includes(String(types.get(deal.status_id))) || types.get(deal.status_id)!==deal.status_type)
}
