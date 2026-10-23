import {buildFirstCallPreview,type FirstCallEvidence} from './firstCallPreview.js'
import {planRecurringRelease,type RecurringReleasePolicy} from './recurringRelease.js'
import {releaseDigest,RELEASE_ORG} from './stagedRelease.js'
import {utcTimestamp} from '../ownership/ownerSincePolicy.js'

export interface CloserCohortEvidence extends FirstCallEvidence {
  ownershipPins:{lead_id:string;owner_event_id:string;first_call_activity_id:string}[]
  dateUnresolvedLeadIds:string[]
  httpAttempts:{method:string;path:string;status:number;request_sha256:string}[]
  population:{startedAt:string;capturedAt:string;startCount:number;endCount:number;evaluatedCount:number;
    maximumLeads:number;complete:boolean;enteredDuringCapture:string[];leftDuringCapture:string[]}
}
export interface CloserMaintenancePolicy {
  release:RecurringReleasePolicy
  /** Source revisions before this boundary are a separate baseline packet. */
  maintenanceStartAt:string
  maximumDateWrites:number
}
export const MAX_COHORT_LEADS=8000
export const MAX_MAINTENANCE_WRITES=5
const instant=(value:unknown)=>{
  try{return typeof value==='string'?Date.parse(utcTimestamp(value.replace(' ','T'))):NaN}catch{return NaN}
}
export function assertCloserMaintenancePolicy(policy:CloserMaintenancePolicy) {
  const ids=policy.release?.eligibility?.closerIds
  if(!ids||ids.length!==8||new Set(ids).size!==8||ids.some(id=>!/^user_\w+$/.test(id))||
    policy.release.eligibility.organizationId!==RELEASE_ORG||!Number.isFinite(instant(policy.maintenanceStartAt))||
    !Number.isInteger(policy.maximumDateWrites)||policy.maximumDateWrites<1||policy.maximumDateWrites>MAX_MAINTENANCE_WRITES)
    throw new Error('eight_closer_maintenance_policy_required')
}
export function validateCloserCohort(raw:CloserCohortEvidence,policy:CloserMaintenancePolicy) {
  assertCloserMaintenancePolicy(policy)
  const p=raw.population
  if(raw.companyId!==policy.release.companyId||raw.organizationId!==RELEASE_ORG||
    !p||p.maximumLeads!==MAX_COHORT_LEADS||!Array.isArray(raw.rows)||raw.rows.length>MAX_COHORT_LEADS||
    new Set(raw.rows.map(row=>row.lead.id)).size!==raw.rows.length||
    ![p.startCount,p.endCount,p.evaluatedCount].every(n=>Number.isInteger(n)&&n>=0&&n<=MAX_COHORT_LEADS)||
    p.evaluatedCount!==raw.rows.length||!Array.isArray(p.enteredDuringCapture)||!Array.isArray(p.leftDuringCapture)||
    !Number.isFinite(instant(p.startedAt))||!Number.isFinite(instant(p.capturedAt))||instant(p.startedAt)>instant(p.capturedAt)||
    releaseDigest([...raw.closerIds].sort())!==releaseDigest([...policy.release.eligibility.closerIds].sort())||
    raw.databaseIdentity?.read_only!=='on'||raw.databaseIdentity?.isolation!=='repeatable read'||
    raw.closeMutationRequests!==0||raw.databaseDataWrites!==0||raw.historyRequests!==0)
    throw new Error('complete_native_closer_cohort_required')
  if(p.complete&&(p.startCount!==p.endCount||p.endCount!==raw.rows.length||p.enteredDuringCapture.length||p.leftDuringCapture.length))
    throw new Error('cohort_completeness_claim_mismatched')
  if(!Array.isArray(raw.ownershipPins)||new Set(raw.ownershipPins.map(pin=>pin.lead_id)).size!==raw.ownershipPins.length)
    throw new Error('current_stint_pin_scope_unverified')
  const discovered=new Set([...raw.rows.map(r=>String(r.lead.id)),...p.enteredDuringCapture])
  if(!Array.isArray(raw.dateUnresolvedLeadIds)||new Set(raw.dateUnresolvedLeadIds).size!==raw.dateUnresolvedLeadIds.length||
    raw.dateUnresolvedLeadIds.some(id=>!discovered.has(id)))throw new Error('date_outcome_scope_unverified')
  if(!Array.isArray(raw.httpAttempts))throw new Error('logical_read_receipts_required')
  let next=0
  for(const read of raw.httpTrace as (FirstCallEvidence['httpTrace'][number]&{requestSha256:string;attemptStart:number;attemptCount:number})[]){
    const attempts=raw.httpAttempts.slice(read.attemptStart,read.attemptStart+read.attemptCount)
    if(read.attemptStart!==next||!Number.isInteger(read.attemptCount)||read.attemptCount<1||
      attempts.length!==read.attemptCount||read.http_status!==200||!/^[a-f0-9]{64}$/.test(read.requestSha256)||
      attempts.at(-1)?.status!==200||attempts.some((a,i)=>a.path!==read.path||
        (a.method==='POST_SEARCH'?'POST':a.method)!==read.method||a.request_sha256!==read.requestSha256||
        (i<attempts.length-1&&a.status!==429&&!(a.status>=500&&a.status<=599))))throw new Error('logical_read_receipts_unverified')
    next+=read.attemptCount
  }
  if(next!==raw.httpAttempts.length)throw new Error('logical_read_receipts_unverified')
  for(const pin of raw.ownershipPins){
    const row=raw.rows.find(row=>row.lead.id===pin.lead_id)
    if(!row||row.proof.event_id!==pin.owner_event_id||!/^acti_\w+$/.test(pin.first_call_activity_id))
      throw new Error('current_stint_pin_scope_unverified')
  }
}

/** Full coverage, with each lead evaluated through the unchanged five-record planner. */
export function planCloserCohort(raw:CloserCohortEvidence,policy:CloserMaintenancePolicy) {
  validateCloserCohort(raw,policy)
  const pins=Object.fromEntries(raw.ownershipPins.map(pin=>[pin.lead_id,{ownershipEventId:pin.owner_event_id,activityId:pin.first_call_activity_id}]))
  const candidates=raw.rows.map(source=>{
    const candidate=planRecurringRelease({...raw,rows:[source]},policy.release,{pins})[0]
    const datePlan=candidate.datePlan
    const first=source.meetings.find(meeting=>meeting.id===datePlan?.firstCallActivityId)
    const cutoff=instant(policy.maintenanceStartAt)
    const newStint=instant(source.proof.since_at)>=cutoff
    const newFirstRevision=!!first&&(instant(first.date_created)>=cutoff||instant(first.date_updated)>=cutoff)
    let dateState:'unchanged'|'held'|'baseline_review'|'ready_for_maintenance'='unchanged'
    const maintenanceGates:string[]=[]
    const datePending=raw.dateUnresolvedLeadIds.includes(candidate.leadId)
    if(datePending)maintenanceGates.push('prior_date_write_requires_reconciliation')
    if(!raw.population.complete)maintenanceGates.push('cohort_population_changed_during_capture')
    const dateIssues=buildFirstCallPreview({...raw,rows:[source]},pins).rows[0].dateIssues
    maintenanceGates.push(...dateIssues)
    if(datePlan){
      dateState=newStint||newFirstRevision?'ready_for_maintenance':'baseline_review'
      if(dateState==='baseline_review')maintenanceGates.push('historical_date_baseline_review_required')
    }else if(dateIssues.length)dateState='held'
    if(maintenanceGates.some(g=>g!=='historical_date_baseline_review_required'))dateState='held'
    return {...candidate,releasePlan:raw.population.complete&&!datePending?candidate.releasePlan:null,
      gates:[...candidate.gates,...(raw.population.complete?[]:['cohort_population_changed_during_capture']),...(datePending?['prior_date_write_requires_reconciliation']:[])],
      dateState,maintenanceGates:[...new Set(maintenanceGates)].sort(),maintenanceBasis:newStint?'new_ownership_stint':newFirstRevision?'first_meeting_revision':'pre_cutover_source'}
  })
  return {mode:'all_closer_read_only_preview',productionActivation:false,policyDigest:releaseDigest(policy),
    population:raw.population,summary:{closers:raw.closerIds.length,evaluated:candidates.length,
      maintenanceReady:candidates.filter(c=>c.dateState==='ready_for_maintenance').length,
      baselineDateDifferences:candidates.filter(c=>c.dateState==='baseline_review').length,
      maintenanceHeld:candidates.filter(c=>c.dateState==='held').length,
      allDateProposals:candidates.filter(c=>c.datePlan).length,
      recurringReleaseProposals:candidates.filter(c=>c.releasePlan&&raw.population.complete).length,
      maximumDateWritesPerPass:policy.maximumDateWrites,executableReleaseWrites:0,productionWrites:0},candidates}
}

/** Refresh selection within one genuinely current lead; never reuse a population snapshot for a PUT. */
export function currentMaintenanceCandidate(raw:FirstCallEvidence,policy:CloserMaintenancePolicy,
  pins:NonNullable<Parameters<typeof planRecurringRelease>[2]>['pins']) {
  assertCloserMaintenancePolicy(policy)
  if(raw.rows.length!==1)throw new Error('one_fresh_maintenance_lead_required')
  const source=raw.rows[0]
  const candidate=planRecurringRelease(raw,policy.release,{pins})[0]
  const plan=candidate.datePlan
  if(!plan)return null
  const cutoff=instant(policy.maintenanceStartAt),first=source.meetings.find(m=>m.id===plan.firstCallActivityId)
  if(instant(source.proof.since_at)<cutoff&&(!first||
    !(instant(first.date_created)>=cutoff||instant(first.date_updated)>=cutoff)))
    throw new Error('historical_date_baseline_review_required')
  return plan
}
