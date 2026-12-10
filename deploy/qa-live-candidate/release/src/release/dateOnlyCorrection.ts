import { utcTimestamp } from '../ownership/ownerSincePolicy.js'
import {createHash} from 'node:crypto'
import {HISTORICAL_OWNER_WORKER as scope} from './historicalOwnedSincePolicy.js'
import type { OwnedSincePlan } from './ownedSinceProjection.js'

export interface DateOnlyLead {ownerId:string|null;sinceAt:string|null}
export interface DateOnlyProof {ownerId:string|null;eventId:string;sinceAt:string;unfinished:boolean}
export interface DateOnlySnapshot {leads:Record<string,DateOnlyLead>;proofs:Record<string,DateOnlyProof>}
export interface DateOnlyResult {leadId:string;state:'verified'|'already_correct'|'held'|'recovery';writes:number;reason?:string}
export interface DateOnlyPorts {
  read(plans:OwnedSincePlan[]):Promise<DateOnlySnapshot>
  state(plan:OwnedSincePlan):Promise<'intent'|'verified'|'recovery'|null>
  begin(plan:OwnedSincePlan):Promise<void>
  write(plan:OwnedSincePlan):Promise<void>
  verified(plan:OwnedSincePlan):Promise<void>
  recovery(plan:OwnedSincePlan,reason:string):Promise<void>
}
const instant=(at:string|null)=>at===null?null:utcTimestamp(at)
export function dateOnlyOwnerMatches(plan:OwnedSincePlan,snapshot:DateOnlySnapshot):boolean {
  const lead=snapshot.leads[plan.leadId],proof=snapshot.proofs[plan.leadId]
  return Boolean(lead&&proof&&lead.ownerId===plan.ownerId&&proof.ownerId===plan.ownerId&&
    proof.eventId===plan.ownerEventId&&instant(proof.sinceAt)===instant(plan.assignedAt)&&!proof.unfinished)
}

/** Explicit one-field correction policy. No calendar/deal/release/worker-scan reads. */
export async function correctDateOnlyChunk(plans:OwnedSincePlan[],ports:DateOnlyPorts,
  approval:{skipReleaseEligibilityChecks:boolean;approvalReference:string|null;approvedPlanDigests:string[]}):Promise<DateOnlyResult[]> {
  if(!approval.skipReleaseEligibilityChecks||!approval.approvalReference)throw new Error('date_only_policy_not_authorized')
  if(!plans.length||plans.length>5||new Set(plans.map(p=>p.leadId)).size!==plans.length)throw new Error('date_only_chunk_invalid')
  for(const plan of plans){
    const {digest,...body}=plan
    if(!approval.approvedPlanDigests.includes(digest)||createHash('sha256').update(JSON.stringify(body)).digest('hex')!==digest||
      plan.companyId!==scope.companyId||plan.organizationId!==scope.organizationId||plan.fieldId!==scope.sinceFieldId||plan.after===null)
      throw new Error('date_only_plan_not_approved')
  }
  const before=await ports.read(plans),results:DateOnlyResult[]=[],writes:OwnedSincePlan[]=[]
  for(const plan of plans){
    if(!dateOnlyOwnerMatches(plan,before)){
      results.push({leadId:plan.leadId,state:'held',writes:0,reason:'current_owner_or_stint_changed'});continue
    }
    const state=await ports.state(plan),value=instant(before.leads[plan.leadId].sinceAt)
    if(value===instant(plan.after)){
      if(state)await ports.verified(plan) // Read-only provider reconciliation.
      results.push({leadId:plan.leadId,state:state?'verified':'already_correct',writes:0});continue
    }
    if(state){
      results.push({leadId:plan.leadId,state:state==='verified'?'held':'recovery',writes:0,
        reason:'prior_date_action_requires_review'});continue
    }
    if(value!==instant(plan.before)){
      results.push({leadId:plan.leadId,state:'held',writes:0,reason:'current_date_changed'});continue
    }
    writes.push(plan)
  }
  if(results.some(r=>r.state==='recovery'))return results
  const intents:OwnedSincePlan[]=[]
  try{for(const plan of writes){await ports.begin(plan);intents.push(plan)}}
  catch(error){for(const plan of intents)await ports.recovery(plan,'date_only_setup_failed_before_put');throw error}
  // One attempt for each of at most five already-journaled writes. Complete
  // in-flight results, then stop future chunks if any outcome is uncertain.
  const outcomes=await Promise.allSettled(writes.map(plan=>ports.write(plan)))
  if(!writes.length)return results
  let after:DateOnlySnapshot
  try{after=await ports.read(writes)}catch(error){
    for(const plan of writes)await ports.recovery(plan,'date_only_readback_unavailable')
    throw error
  }
  for(const [index,plan] of writes.entries()){
    const matches=dateOnlyOwnerMatches(plan,after)&&instant(after.leads[plan.leadId]?.sinceAt??null)===instant(plan.after)
    if(outcomes[index].status==='fulfilled'&&matches){
      await ports.verified(plan);results.push({leadId:plan.leadId,state:'verified',writes:1})
    }else{
      const reason=outcomes[index].status==='rejected'?'date_only_put_unverified':'date_only_readback_changed'
      await ports.recovery(plan,reason);results.push({leadId:plan.leadId,state:'recovery',writes:1,reason})
    }
  }
  return results
}
