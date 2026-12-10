import type {FirstCallEvidence} from './firstCallPreview.js'
import {planCloserCohort,currentMaintenanceCandidate,assertCloserMaintenancePolicy,type CloserCohortEvidence,type CloserMaintenancePolicy} from './closerCohort.js'
import {applyOwnedSince,type DateActivation,type DateProjectionPorts} from './ownedSinceProjection.js'
import {releaseDigest} from './stagedRelease.js'
import type {FirstCallPins} from './ownedSinceProjection.js'

export interface OwnedSinceMaintenanceConfiguration {
  policy:CloserMaintenancePolicy
  python:string
  activation:{enabled:boolean;approvalReference:string|null;configurationDigest:string}
  date:Omit<DateActivation,'companyId'|'organizationId'|'pilotId'|'approvedPlanDigests'|'leadIds'|'maximumWrites'>
}
export const maintenanceConfigurationDigest=(c:OwnedSinceMaintenanceConfiguration)=>releaseDigest({policy:c.policy,python:c.python,date:c.date})
export function validateMaintenanceConfiguration(c:OwnedSinceMaintenanceConfiguration,mode:string) {
  assertCloserMaintenancePolicy(c.policy)
  if(!['observe','apply'].includes(mode)||!c.python?.endsWith('/.local-automation-venv/bin/python')||
    c.activation?.configurationDigest!==maintenanceConfigurationDigest(c)||
    c.date.maximumPlanAgeMs!==60000||c.date.maximumSourceAgeMs!==60000||c.date.maximumOwnershipScanAgeMs!==120000)
    throw new Error('maintenance_configuration_invalid')
  if(mode==='apply'){
    const w=c.date.ownershipWorker,ids=c.policy.release.eligibility.closerIds
    if(c.activation.enabled!==true||!c.activation.approvalReference||c.date.approvalReference!==c.activation.approvalReference||
      !c.date.sharedAssignmentFenceReceipt||w.mode!=='deployed_closer_delegation'||
      !w.revision||!/^[a-f0-9]{40}$/.test(w.revision)||!w.coordinationReceipt||!/^[a-f0-9]{64}$/.test(w.coordinationReceipt)||
      w.delegatedLeadIds.length||releaseDigest([...w.delegatedCloserIds].sort())!==releaseDigest([...ids].sort())||
      w.closerScopeDigest!==releaseDigest([...ids].sort()))throw new Error('closer_wide_maintenance_not_approved')
  }
}
export interface MaintenancePorts {
  date:DateProjectionPorts
  readFresh(leadId:string):Promise<FirstCallEvidence>
  readPins(raw:FirstCallEvidence):Promise<FirstCallPins>
  assertSettled(leadId:string):Promise<void>
}
export interface MaintenanceResult {
  leadId:string;state:'unchanged'|'verified'|'held';dateWrites:number;dateWriteAttempts:number;reason?:string
}
/** Date-only composition. There is deliberately no owner, batch, status or release-write port. */
export async function maintainOwnedSinceCohort(input:{raw:CloserCohortEvidence;configuration:OwnedSinceMaintenanceConfiguration;
  mode:'observe'|'apply';runId:string;ports:MaintenancePorts;record?(result:MaintenanceResult):Promise<void>}) {
  const c=input.configuration
  validateMaintenanceConfiguration(c,input.mode)
  if(!/^maintenance-[a-f0-9-]{36}$/.test(input.runId))throw new Error('maintenance_run_id_required')
  const preview=planCloserCohort(input.raw,c.policy)
  const results:MaintenanceResult[]=[]
  if(input.mode==='observe')return {preview,results,dateWrites:0,dateWriteAttempts:0,releaseWrites:0,stopped:false}
  if(!input.raw.population.complete)throw new Error('cohort_population_changed_during_capture')
  let dateWrites=0,dateWriteAttempts=0,stopped=false
  for(const candidate of preview.candidates.filter(row=>row.dateState==='ready_for_maintenance')){
    if(dateWriteAttempts>=c.policy.maximumDateWrites)break
    let attempts=0
    try{
      await input.ports.assertSettled(candidate.leadId)
      const raw=await input.ports.readFresh(candidate.leadId)
      if(raw.rows.length!==1||raw.rows[0].lead.id!==candidate.leadId)throw new Error('maintenance_exact_lead_scope_changed')
      const pins=await input.ports.readPins(raw)
      const sourcePlan=currentMaintenanceCandidate(raw,c.policy,pins)
      if(!sourcePlan){
        const result:MaintenanceResult={leadId:candidate.leadId,state:'unchanged',dateWrites:0,dateWriteAttempts:0}
        results.push(result);await input.record?.(result);continue
      }
      const {digest:_old,...content}=sourcePlan
      const rebound={...content,pilotId:input.runId}
      const plan={...rebound,digest:releaseDigest(rebound)}
      const activation:DateActivation={...c.date,companyId:plan.companyId,organizationId:plan.organizationId,
        pilotId:input.runId,approvedPlanDigests:[plan.digest],leadIds:[plan.leadId],maximumWrites:c.policy.maximumDateWrites}
      const result=await applyOwnedSince(plan,activation,{...input.ports.date,writeDate:async p=>{
        attempts++;dateWriteAttempts++;await input.ports.date.writeDate(p)
      }})
      dateWrites+=result.writes
      const row:MaintenanceResult={leadId:plan.leadId,state:'verified',dateWrites:result.writes,dateWriteAttempts:attempts}
      results.push(row);await input.record?.(row)
    }catch(error){
      const reason=error instanceof Error&&/^[a-z_]+$/.test(error.message)?error.message:'maintenance_dependency_or_source_failure'
      const row:MaintenanceResult={leadId:candidate.leadId,state:'held',dateWrites:0,dateWriteAttempts:attempts,reason}
      results.push(row);await input.record?.(row)
      // Keep uncertain date journals held without blocking independent leads.
      if(reason==='prior_date_write_requires_reconciliation')continue
      stopped=true;break
    }
  }
  return {preview,results,dateWrites,dateWriteAttempts,releaseWrites:0,stopped}
}
