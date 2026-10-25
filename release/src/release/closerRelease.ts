import {planCloserCohort,assertCloserMaintenancePolicy,type CloserCohortEvidence,type CloserMaintenancePolicy} from './closerCohort.js'
import {planRecurringRelease} from './recurringRelease.js'
import {applyStagedRelease,releaseDigest,type StagedReleasePorts,type StagedReleasePlan} from './stagedRelease.js'
import type {FirstCallEvidence} from './firstCallPreview.js'
import type {FirstCallPins} from './ownedSinceProjection.js'

export interface CloserReleaseConfiguration {
  policy:CloserMaintenancePolicy
  python:string
  maximumReleasesPerRun:number
  activation:{enabled:boolean;approvalReference:string|null;configurationDigest:string;
    ownershipWorkerReceipt:string|null;stagingStorageReceipt:string|null}
}
export const closerReleaseConfigurationDigest=(c:CloserReleaseConfiguration)=>releaseDigest({
  policy:c.policy,python:c.python,maximumReleasesPerRun:c.maximumReleasesPerRun,
  ownershipWorkerReceipt:c.activation.ownershipWorkerReceipt,stagingStorageReceipt:c.activation.stagingStorageReceipt,
})
export function validateCloserReleaseConfiguration(c:CloserReleaseConfiguration,mode:string){
  assertCloserMaintenancePolicy(c.policy)
  if(!['observe','apply'].includes(mode)||!c.python?.endsWith('/.local-automation-venv/bin/python')||
    c.activation?.configurationDigest!==closerReleaseConfigurationDigest(c)||
    !Number.isInteger(c.maximumReleasesPerRun)||c.maximumReleasesPerRun<1||c.maximumReleasesPerRun>5||
    c.policy.release.maximumOwnershipScanAgeMs!==120000||!c.policy.release.eligibility.pilotCutoff||
    !c.policy.release.manualExclusionPolicyReference)
    throw new Error('closer_release_configuration_invalid')
  if(mode==='apply'&&(!c.activation.enabled||!c.activation.approvalReference||
    !c.activation.ownershipWorkerReceipt||!c.activation.stagingStorageReceipt))
    throw new Error('closer_release_activation_not_approved')
}
export interface CloserReleasePorts {
  readFresh(leadId:string):Promise<FirstCallEvidence>
  readPins(raw:FirstCallEvidence):Promise<FirstCallPins>
  assertSettled(leadId:string):Promise<void>
  staging(plan:StagedReleasePlan):StagedReleasePorts
}
export interface CloserReleaseResult {
  leadId:string;state:'verified'|'held'|'no_longer_eligible';releaseWrites:number;releaseWriteAttempts:number;gates?:string[]
}

/** Discover all eight closers; execute only fresh 30-day decisions through the existing fenced two-field writer. */
export async function releaseCloserCohort(input:{raw:CloserCohortEvidence;configuration:CloserReleaseConfiguration;
  mode:'observe'|'apply';ports:CloserReleasePorts;record?(row:CloserReleaseResult):Promise<void>}){
  const c=input.configuration
  validateCloserReleaseConfiguration(c,input.mode)
  const preview=planCloserCohort(input.raw,c.policy)
  const results:CloserReleaseResult[]=[]
  let releaseWrites=0,releaseWriteAttempts=0,stopped=false
  if(input.mode==='observe')return {preview,results,releaseWrites,releaseWriteAttempts,dateWrites:0,stopped}
  if(!input.raw.population.complete)throw new Error('cohort_population_changed_during_capture')
  if(preview.candidates.some(row=>row.gates.includes('ownership_scan_stale_or_unverified')))
    throw new Error('ownership_scan_stale_or_unverified')
  const candidates=preview.candidates.filter(row=>row.releasePlan&&row.release.trigger==='ownership_30_days')
    .sort((a,b)=>(a.release.triggerAt??'').localeCompare(b.release.triggerAt??'')||a.leadId.localeCompare(b.leadId))
  for(const selected of candidates){
    if(releaseWriteAttempts>=c.maximumReleasesPerRun)break
    let attempts=0
    try{
      await input.ports.assertSettled(selected.leadId)
      const raw=await input.ports.readFresh(selected.leadId)
      if(raw.rows.length!==1||raw.rows[0].lead.id!==selected.leadId||
        raw.rows[0].proof.event_id!==selected.release.ownershipEventId)
        throw new Error('closer_release_ownership_stint_changed')
      const current=planRecurringRelease(raw,c.policy.release,{pins:await input.ports.readPins(raw)})[0]
      if(!current.releasePlan||current.gates.length||current.release.trigger!=='ownership_30_days'){
        const row:CloserReleaseResult={leadId:selected.leadId,state:'no_longer_eligible',releaseWrites:0,releaseWriteAttempts:0,gates:current.gates}
        results.push(row);await input.record?.(row);continue
      }
      const ports=input.ports.staging(current.releasePlan)
      const applied=await applyStagedRelease(current.releasePlan,current.releasePlan.digest,{...ports,write:async plan=>{
        attempts++;releaseWriteAttempts++;await ports.write(plan)
      }})
      releaseWrites+=applied.writes
      const row:CloserReleaseResult={leadId:selected.leadId,state:'verified',releaseWrites:applied.writes,releaseWriteAttempts:attempts}
      results.push(row);await input.record?.(row)
    }catch(error){
      const reason=error instanceof Error&&/^[a-z_]+$/.test(error.message)?error.message:'closer_release_dependency_failure'
      const row:CloserReleaseResult={leadId:selected.leadId,state:'held',releaseWrites:0,releaseWriteAttempts:attempts,gates:[reason]}
      results.push(row);await input.record?.(row);stopped=true;break
    }
  }
  return {preview,results,releaseWrites,releaseWriteAttempts,dateWrites:0,stopped}
}
