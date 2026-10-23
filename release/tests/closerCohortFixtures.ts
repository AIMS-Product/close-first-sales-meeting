import {vi} from 'vitest'
import {evidence} from './ownedSinceFixtures.js'
import {releaseDigest,RELEASE_STAGING_OWNER} from '../src/release/stagedRelease.js'
import type {CloserCohortEvidence,CloserMaintenancePolicy} from '../src/release/closerCohort.js'
import type {OwnedSinceMaintenanceConfiguration,MaintenancePorts} from '../src/release/ownedSinceMaintenance.js'
import {maintenanceConfigurationDigest} from '../src/release/ownedSinceMaintenance.js'
import type {OwnedSincePlan} from '../src/release/ownedSinceProjection.js'

export function cohort(count=12):CloserCohortEvidence {
 const raw=evidence()
 const closerIds=Array.from({length:8},(_,i)=>i?'user_closer'+i:'user_closer')
 const rows=Array.from({length:count},(_,i)=>{
  const row=structuredClone(raw.rows[0]),id='lead_cohort'+i,owner=closerIds[i%8]
  row.lead.id=id;row.lead['custom.cf_owner']=owner;row.fresh={...row.lead}
  Object.assign(row.proof,{lead_id:id,owner_id:owner,event_id:'ev_cohort'+i})
  row.meetings=row.meetings.map(m=>({...m,id:'acti_cohort'+i,lead_id:id,user_id:owner,users:[owner],date_updated:'2026-10-21T17:00:00Z'}))
  row.deals=row.deals.map(d=>({...d,id:'oppo_cohort'+i,lead_id:id,user_id:owner}))
  return row
 })
 return {...raw,closerIds,closerRoster:closerIds.map((id,i)=>({provider_user_id:id,display_name:'Closer '+i})),rows,
  ownershipPins:[],dateUnresolvedLeadIds:[],httpTrace:[{method:'GET',path:'/activity/meeting/',http_status:200,requestSha256:'a'.repeat(64),attemptStart:0,attemptCount:1} as never],
  httpAttempts:[{method:'GET',path:'/activity/meeting/',status:200,request_sha256:'a'.repeat(64)}],
  population:{startedAt:'2026-10-21T18:29:00Z',capturedAt:'2026-10-21T18:30:00Z',startCount:count,endCount:count,evaluatedCount:count,
   maximumLeads:8000,complete:true,enteredDuringCapture:[],leftDuringCapture:[]}}
}
export function cohortPolicy(raw=cohort()):CloserMaintenancePolicy {
 return {release:{companyId:raw.companyId,automationId:'all-closer-test',
  eligibility:{organizationId:raw.organizationId,closerIds:raw.closerIds,pipelineId:'pipe_78hyBUVS7IKikGEmstObu1',
   lostStatusId:'stat_lost',protectedStatusIds:['stat_dnc'],exceptionPolicyConfirmed:true,pilotCutoff:'2026-10-21T00:00:00Z'},
  manualExclusionFieldId:'cf_exclusion',manualExclusionPolicyReference:'fixture approved manual hold',maximumOwnershipScanAgeMs:120000,stagingOwnerId:RELEASE_STAGING_OWNER},
  maintenanceStartAt:'2026-10-21T00:00:00Z',maximumDateWrites:5}
}
export function maintenanceConfiguration(raw=cohort()):OwnedSinceMaintenanceConfiguration {
 const c:OwnedSinceMaintenanceConfiguration={policy:cohortPolicy(raw),python:'/fixture/.local-automation-venv/bin/python',
  activation:{enabled:true,approvalReference:'fixture approval',configurationDigest:''},
  date:{approvalReference:'fixture approval',maximumPlanAgeMs:60000,maximumSourceAgeMs:60000,maximumOwnershipScanAgeMs:120000,
   sharedAssignmentFenceReceipt:'fixture tenant/worker fences',sharedControlMode:'absent_date_pilot',
   ownershipWorker:{mode:'deployed_closer_delegation',revision:'a'.repeat(40),coordinationReceipt:'b'.repeat(64),
    delegatedLeadIds:[],delegatedCloserIds:raw.closerIds,closerScopeDigest:releaseDigest([...raw.closerIds].sort())}}}
 c.activation.configurationDigest=maintenanceConfigurationDigest(c);return c
}
export function maintenanceHarness(count=12){
 const raw=cohort(count),c=maintenanceConfiguration(raw)
 const states=new Map<string,'intent'|'verified'|'recovery'>(),stored=new Map<string,OwnedSincePlan>()
 const pins=new Map<string,{ownershipEventId:string;activityId:string}>()
 const one=(id:string)=>({...structuredClone(raw),rows:structuredClone(raw.rows.filter(row=>row.lead.id===id))})
 const writeDate=vi.fn(async(plan:OwnedSincePlan)=>{
  const row=raw.rows.find(row=>row.lead.id===plan.leadId)!
  row.lead['custom.cf_since']=plan.after;row.fresh={...row.lead}
 })
 const ports:MaintenancePorts={assertSettled:vi.fn(async()=>{}),readFresh:vi.fn(async id=>one(id)),readPins:vi.fn(async()=>Object.fromEntries(pins)),
  date:{now:()=>raw.population.capturedAt,readFresh:vi.fn(async plan=>one(plan.leadId)),writeDate,journal:{
   withFence:async(_plan,run)=>run(),pin:async plan=>pins.get(plan.leadId),find:async plan=>states.get(plan.digest)??null,
   begin:async(plan,activation)=>{
    if([...stored.values()].filter(p=>p.pilotId===plan.pilotId).length>=activation.maximumWrites)throw new Error('date_pilot_write_budget_exhausted')
    stored.set(plan.digest,plan);states.set(plan.digest,'intent')
    if(plan.firstCallActivityId)pins.set(plan.leadId,{ownershipEventId:plan.ownerEventId,activityId:plan.firstCallActivityId})
   },verified:async plan=>{states.set(plan.digest,'verified')},recovery:async plan=>{states.set(plan.digest,'recovery')}
  }}}
 return {raw,c,ports,writeDate,states,stored,one}
}
export const runId='maintenance-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
