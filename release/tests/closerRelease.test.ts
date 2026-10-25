import {describe,it,expect,vi} from 'vitest'
import {cohort,cohortPolicy} from './closerCohortFixtures.js'
import {releaseCloserCohort,closerReleaseConfigurationDigest,validateCloserReleaseConfiguration,
  type CloserReleaseConfiguration,type CloserReleasePorts} from '../src/release/closerRelease.js'
import {RELEASE_OWNER_FIELD,RELEASE_BATCH_FIELD,RELEASE_STAGING_OWNER,type StagedReleasePlan} from '../src/release/stagedRelease.js'
import {runCloserReleaseJob} from '../src/release/runCloserReleaseJob.js'

function harness(count=12){
  const raw=cohort(count)
  for(const row of raw.rows){
    row.meetings[0].starts_at='2026-09-21T18:00:00Z'
    row.lead['custom.cf_since']='2026-09-21T18:00:00Z';row.fresh={...row.lead}
  }
  const c:CloserReleaseConfiguration={policy:cohortPolicy(raw),python:'/fixture/.local-automation-venv/bin/python',maximumReleasesPerRun:5,
    activation:{enabled:true,approvalReference:'fixture release approval',configurationDigest:'',ownershipWorkerReceipt:'fixture worker',stagingStorageReceipt:'fixture storage'}}
  c.activation.configurationDigest=closerReleaseConfigurationDigest(c)
  const states=new Map<string,'intent'|'verified'|'recovery'>(),plans=new Map<string,StagedReleasePlan>()
  const write=vi.fn(async(plan:StagedReleasePlan)=>{
    const row=raw.rows.find(row=>row.lead.id===plan.leadId)!
    row.lead['custom.cf_owner']=RELEASE_STAGING_OWNER
    row.lead['custom.cf_batch']=plan.after[`custom.${RELEASE_BATCH_FIELD}`];row.fresh={...row.lead}
  })
  const ports:CloserReleasePorts={assertSettled:vi.fn(async()=>{}),readPins:vi.fn(async()=>({})),
    readFresh:vi.fn(async id=>({...structuredClone(raw),rows:structuredClone(raw.rows.filter(row=>row.lead.id===id))})),
    staging:plan=>({withFence:async(_p,action)=>action(),readFresh:async()=>{
      const row=raw.rows.find(row=>row.lead.id===plan.leadId)!
      return {organizationId:plan.organizationId,leadId:plan.leadId,fields:{
        [`custom.${RELEASE_OWNER_FIELD}`]:String(row.lead['custom.cf_owner']),
        [`custom.${RELEASE_BATCH_FIELD}`]:row.lead['custom.cf_batch'] as string??null},
        protectionsClear:true,ageStillEligible:true,targetMembershipVerified:true,assignersVerified:true}
    },write,journal:{find:async p=>states.get(p.leadId)??null,
      begin:async p=>{plans.set(p.leadId,p);states.set(p.leadId,'intent')},
      verified:async p=>{states.set(p.leadId,'verified')},recovery:async p=>{states.set(p.leadId,'recovery')}}})}
  return {raw,c,ports,states,plans,write}
}
describe('recurring eight-closer Dom release',()=>{
  it('discovers the whole cohort in observe mode with no write dependencies',async()=>{
    const h=harness(24);h.c.activation.enabled=false
    const result=await releaseCloserCohort({...h,configuration:h.c,mode:'observe'})
    expect(result.preview.summary).toMatchObject({evaluated:24,recurringReleaseProposals:24})
    expect(h.ports.readFresh).not.toHaveBeenCalled();expect(h.write).not.toHaveBeenCalled()
  })
  it('writes only owner/tag for five leads per run, then progresses beyond the former lifetime limit',async()=>{
    const h=harness(12),before=structuredClone(h.raw.rows.map(row=>row.lead))
    for(let run=0;run<3;run++){
      const r=await releaseCloserCohort({...h,configuration:h.c,mode:'apply'})
      expect(r).toMatchObject({releaseWrites:run===2?2:5,releaseWriteAttempts:run===2?2:5,dateWrites:0,stopped:false})
    }
    expect(h.write).toHaveBeenCalledTimes(12)
    for(const [i,row] of h.raw.rows.entries()){
      expect(row.lead['custom.cf_owner']).toBe(RELEASE_STAGING_OWNER)
      expect(row.lead['custom.cf_batch']).toContain('Released - Closer ')
      const actual={...row.lead},old={...before[i]}
      for(const key of ['custom.cf_owner','custom.cf_batch']){delete actual[key];delete old[key]}
      expect(actual).toEqual(old)
    }
    const replay=await releaseCloserCohort({...h,configuration:h.c,mode:'apply'})
    expect(replay.releaseWriteAttempts).toBe(0)
  })
  it.each(['future','won','other_active','manual_exclusion','missing_clock','backlog','date_pending','shared_marker'])('preserves %s holds',async kind=>{
    const h=harness(1),row=h.raw.rows[0]
    if(kind==='future')row.meetings.push({...row.meetings[0],id:'acti_future',starts_at:'2026-11-01T12:00:00Z'})
    if(kind==='won'){row.deals[0].status_type='won';h.raw.statuses.opportunity[0].type='won'}
    if(kind==='other_active')row.deals.push({...row.deals[0],id:'oppo_other'})
    if(kind==='manual_exclusion')row.lead['custom.cf_exclusion']='Yes'
    if(kind==='missing_clock')row.meetings=[]
    if(kind==='backlog')row.meetings[0].starts_at='2026-09-20T18:00:00Z'
    if(kind==='date_pending')h.raw.dateUnresolvedLeadIds=[String(row.lead.id)]
    if(kind==='shared_marker')row.lead['custom.cf_batch']='[STH1 sms_rest keep]'
    row.fresh={...row.lead}
    const result=await releaseCloserCohort({...h,configuration:h.c,mode:'apply'})
    expect(result.releaseWriteAttempts).toBe(0);expect(h.write).not.toHaveBeenCalled()
  })
  it('rechecks protections and skips a newly scheduled meeting',async()=>{
    const h=harness(2),read=h.ports.readFresh
    h.ports.readFresh=vi.fn(async id=>{const r=await read(id);r.rows[0].meetings.push({...r.rows[0].meetings[0],id:'acti_new',starts_at:'2026-11-01T12:00:00Z'});return r})
    const result=await releaseCloserCohort({...h,configuration:h.c,mode:'apply'})
    expect(result.results.every(row=>row.state==='no_longer_eligible')).toBe(true);expect(h.write).not.toHaveBeenCalled()
  })
  it('stops on a changed ownership stint before journaling or writing',async()=>{
    const h=harness(),read=h.ports.readFresh
    h.ports.readFresh=vi.fn(async id=>{const r=await read(id);r.rows[0].proof.event_id='ev_new';return r})
    const result=await releaseCloserCohort({...h,configuration:h.c,mode:'apply'})
    expect(result.stopped).toBe(true);expect(h.plans.size).toBe(0);expect(h.write).not.toHaveBeenCalled()
  })
  it('reports stale ownership scans as a failed apply rather than a successful empty run',async()=>{
    const h=harness();h.raw.ownershipScanAt='2026-10-20T00:00:00Z'
    await expect(releaseCloserCohort({...h,configuration:h.c,mode:'apply'})).rejects.toThrow('ownership_scan_stale_or_unverified')
    expect(h.write).not.toHaveBeenCalled()
  })
  it('stops after an uncertain write and retains original-closer evidence without retry',async()=>{
    const h=harness();h.write.mockRejectedValueOnce(new Error('staged_release_write_outcome_unverified'))
    const result=await releaseCloserCohort({...h,configuration:h.c,mode:'apply'})
    expect(result).toMatchObject({stopped:true,releaseWriteAttempts:1,releaseWrites:0})
    expect([...h.states.values()]).toEqual(['recovery']);expect([...h.plans.values()][0].originalCloserName).toBeTruthy()
    expect(h.write).toHaveBeenCalledOnce()
  })
  it.each(['disabled','budget','digest','worker','storage','freshness'])('rejects %s before writes',async kind=>{
    const h=harness()
    if(kind==='disabled')h.c.activation.enabled=false
    if(kind==='budget')h.c.maximumReleasesPerRun=6
    if(kind==='worker')h.c.activation.ownershipWorkerReceipt=null
    if(kind==='storage')h.c.activation.stagingStorageReceipt=null
    if(kind==='freshness')h.c.policy.release.maximumOwnershipScanAgeMs=86400000
    h.c.activation.configurationDigest=closerReleaseConfigurationDigest(h.c)
    if(kind==='digest')h.c.activation.configurationDigest='0'.repeat(64)
    expect(()=>validateCloserReleaseConfiguration(h.c,'apply')).toThrow()
    expect(h.write).not.toHaveBeenCalled()
  })
  it('rejects missing job configuration before credentials or provider calls',async()=>{
    const fetch=vi.spyOn(globalThis,'fetch')
    try{await expect(runCloserReleaseJob({})).rejects.toThrow('recurring_job_configuration_invalid');expect(fetch).not.toHaveBeenCalled()}
    finally{fetch.mockRestore()}
  })
})
