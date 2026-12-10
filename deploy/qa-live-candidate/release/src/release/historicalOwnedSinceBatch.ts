import { createHash } from 'node:crypto'
import { planOwnedSinceUpdates, applyOwnedSince, reconcileOwnedSince, type DateActivation,
  type DateProjectionPorts, type OwnedSincePlan } from './ownedSinceProjection.js'
import { HISTORICAL_OWNER_WORKER, workerFingerprint, historicalDateGates, type HistoricalWorkerProof } from './historicalOwnedSincePolicy.js'

export interface HistoricalCorrection { leadName: string; ownerName: string; plan: OwnedSincePlan }
export interface HistoricalDateBatch {
  version: 'settled_historical_date_corrections.v1'; companyId: string; organizationId: string
  sourceProposalSha256: string; sourceAsOf: string; workerProof: HistoricalWorkerProof
  corrections: HistoricalCorrection[]; excluded: { leadId: string; reasons: string[] }[]; digest: string
}
export interface HistoricalDateApproval { enabled: boolean; approvedBatchDigest: string; approvalReference: string | null; maximumWrites: number }
export const historicalBatchDigest=(value:Omit<HistoricalDateBatch,'digest'>)=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const historicalPilotId=(sourceHash:string,leadId:string)=>
  `historical-${sourceHash.slice(0,20)}-${createHash('sha256').update(leadId).digest('hex').slice(0,16)}`

export function historicalActivation(plan: OwnedSincePlan, proof: HistoricalWorkerProof, reference: string|null): DateActivation {
  return {companyId:plan.companyId,organizationId:plan.organizationId,pilotId:plan.pilotId,
    approvedPlanDigests:[plan.digest],leadIds:[plan.leadId],maximumWrites:1,
    maximumPlanAgeMs:86_400_000,maximumSourceAgeMs:60_000,maximumOwnershipScanAgeMs:120_000,
    approvalReference:reference,sharedAssignmentFenceReceipt:`historical:${workerFingerprint(proof)}`,
    sharedControlMode:'absent_date_pilot',ownershipWorker:{mode:'settled_historical',revision:proof.deploymentId,
      coordinationReceipt:workerFingerprint(proof),delegatedLeadIds:[],delegatedCloserIds:[],historicalProof:proof}}
}

export function assertHistoricalPlanMatches(reviewed: OwnedSincePlan, fresh: OwnedSincePlan): void {
  const keys=['companyId','organizationId','pilotId','leadId','ownerId','ownerEventId','assignedAt','fieldId','before','after',
    'firstCallActivityId','clockState','clockVersion','guardDigest'] as const
  if(keys.some(key=>reviewed[key]!==fresh[key]))throw new Error('historical_correction_changed_since_review')
}

export function restoreHistoricalPlanOrder(reviewed: OwnedSincePlan, stored: OwnedSincePlan): OwnedSincePlan {
  const keys=Object.keys(reviewed)
  if(Object.keys(stored).length!==keys.length || keys.some(key=>!Object.hasOwn(stored,key)))
    throw new Error('historical_stored_plan_shape_changed')
  // V1 hashes JSON text in the reviewed schema's property order. JSONB preserves
  // values but changes that order; restore it before verifying the original hash.
  return Object.fromEntries(keys.map(key=>[key,stored[key as keyof OwnedSincePlan]])) as unknown as OwnedSincePlan
}

export function assertHistoricalBatchApproved(batch: HistoricalDateBatch, approval: HistoricalDateApproval): void {
  const {digest,...body}=batch
  if(batch.version!=='settled_historical_date_corrections.v1'||historicalBatchDigest(body)!==digest||
    !approval.enabled||approval.approvedBatchDigest!==digest||!approval.approvalReference||
    batch.companyId!==HISTORICAL_OWNER_WORKER.companyId||batch.organizationId!==HISTORICAL_OWNER_WORKER.organizationId||
    !batch.corrections.length||batch.corrections.length>2000||approval.maximumWrites!==batch.corrections.length||
    new Set(batch.corrections.map(row=>row.plan.leadId)).size!==batch.corrections.length||!/^[a-f0-9]{64}$/.test(batch.sourceProposalSha256))
    throw new Error('historical_batch_disabled_or_unapproved')
  for(const row of batch.corrections){
    const {digest:planDigest,...planBody}=row.plan
    if(createHash('sha256').update(JSON.stringify(planBody)).digest('hex')!==planDigest||
      row.plan.pilotId!==historicalPilotId(batch.sourceProposalSha256,row.plan.leadId)||
      row.plan.companyId!==batch.companyId||row.plan.organizationId!==batch.organizationId||
      historicalDateGates(row.plan,historicalActivation(row.plan,batch.workerProof,approval.approvalReference)).length)
      throw new Error('historical_batch_contains_invalid_plan')
  }
}

export interface HistoricalOutcome { leadId: string; state: 'verified'|'stopped'; writes: number; providerWriteAttempted: boolean; reason?: string }
export async function runHistoricalDateBatch(batch: HistoricalDateBatch, approval: HistoricalDateApproval,
  input: {ports:DateProjectionPorts;mode:'apply'|'replay'|'reconcile';
    offset?:number;limit?:number;existingPlan:(plan:OwnedSincePlan)=>Promise<OwnedSincePlan|null>;record:(result:HistoricalOutcome)=>Promise<void>}) {
  assertHistoricalBatchApproved(batch,approval)
  const offset=input.offset??0,limit=input.limit??5
  if(!Number.isSafeInteger(offset)||offset<0||offset>=batch.corrections.length||!Number.isSafeInteger(limit)||limit<1||limit>5)
    throw new Error('historical_batch_range_invalid')
  const outcomes:HistoricalOutcome[]=[]
  // Replay and reconciliation are read-only at the provider boundary, even if an
  // unexpected journal state would otherwise request a write.
  let providerWriteAttempted=false
  const ports={...input.ports,writeDate:async(plan:OwnedSincePlan)=>{
    if(input.mode!=='apply')throw new Error('historical_read_only_mode_forbids_put')
    providerWriteAttempted=true
    await input.ports.writeDate(plan)
  }}
  for(const correction of batch.corrections.slice(offset,offset+limit)){
    providerWriteAttempted=false
    let result:HistoricalOutcome
    try{
      const persisted=await input.existingPlan(correction.plan)
      const stored=persisted?restoreHistoricalPlanOrder(correction.plan,persisted):null
      if(!stored&&input.mode!=='apply')throw new Error('historical_prior_intent_required')
      let plan=stored
      if(!plan){
        const raw=await ports.readFresh(correction.plan)
        const candidates=planOwnedSinceUpdates(raw,{pilotId:correction.plan.pilotId,pins:{[correction.plan.leadId]:{
          ownershipEventId:correction.plan.ownerEventId,activityId:correction.plan.firstCallActivityId!}}})
        plan=candidates.find(plan=>plan.leadId===correction.plan.leadId)??null
      }
      if(!plan)throw new Error('historical_date_source_changed_or_already_correct')
      assertHistoricalPlanMatches(correction.plan,plan)
      const activation=historicalActivation(plan,batch.workerProof,approval.approvalReference)
      const applied=input.mode==='reconcile'?await reconcileOwnedSince(plan,activation,ports):await applyOwnedSince(plan,activation,ports)
      result={leadId:plan.leadId,state:'verified',writes:applied.writes,providerWriteAttempted}
    }catch(error){
      result={leadId:correction.plan.leadId,state:'stopped',writes:0,providerWriteAttempted,
        reason:error instanceof Error&&/^[a-z_,]+$/.test(error.message)?error.message:'historical_date_operation_unverified'}
    }
    outcomes.push(result)
    await input.record(result)
    // Unknown provider results, changed sources or lost fences stop the batch.
    // Durable recovery remains explicit; restarting never repeats an uncertain PUT.
    if(result.state==='stopped')break
  }
  return outcomes
}
