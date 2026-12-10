import 'dotenv/config'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdtemp,readFile,writeFile,appendFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {randomUUID} from 'node:crypto'
import pg from 'pg'
import {recurringJobConfiguration} from './runRecurringJob.js'
import {releaseCloserCohort,validateCloserReleaseConfiguration,type CloserReleaseConfiguration} from './closerRelease.js'
import {createFirstMeetingSourceReader} from './ownedSinceRuntime.js'
import {readOwnedSincePins} from './ownedSinceJournal.js'
import {assertSettledPilotDateJournal} from './runRecurringPilot.js'
import {PgStagedReleaseJournal,stagedReleaseStoragePreflight} from './stagedReleaseJournal.js'
import {CloseReleaseReader} from './closeReleaseReader.js'
import {planRecurringRelease} from './recurringRelease.js'
import {createStagedReleaseWriter,releaseDigest,RELEASE_OWNER_FIELD,RELEASE_BATCH_FIELD,RELEASE_STAGING_OWNER} from './stagedRelease.js'
import type {CloserCohortEvidence} from './closerCohort.js'
import type {FirstCallEvidence} from './firstCallPreview.js'
import {ownerHistoryReadiness} from './ownerHistoryReadiness.js'
import {acquireCohortJobFence} from './cohortJobFence.js'
import {captureConsistentCohort} from './consistentCohortCapture.js'

const exec=promisify(execFile)
export async function runCloserReleaseJob(env:NodeJS.ProcessEnv=process.env){
  const {source,mode}=recurringJobConfiguration({RECURRING_PILOT_CONFIG:env.CLOSER_RELEASE_CONFIG,
    RECURRING_PILOT_CONFIG_SHA256:env.CLOSER_RELEASE_CONFIG_SHA256,RECURRING_PILOT_MODE:env.CLOSER_RELEASE_MODE})
  const c=JSON.parse(source) as CloserReleaseConfiguration
  validateCloserReleaseConfiguration(c,mode)
  const apiKey=env.CLOSE_API_KEY
  if(!apiKey)throw new Error('existing_close_credentials_required')
  process.umask(0o077)
  const out=await mkdtemp(join(tmpdir(),'closer-release-'))
  const ca=env.LAKEBASE_SSLROOTCERT?await readFile(env.LAKEBASE_SSLROOTCERT,'utf8'):undefined
  const pool=new pg.Pool({host:env.LAKEBASE_HOST,database:env.LAKEBASE_DATABASE,user:env.LAKEBASE_USER,
    password:env.LAKEBASE_PASSWORD,ssl:{rejectUnauthorized:true,...(ca?{ca}:{})},max:4,connectionTimeoutMillis:20000})
  const policy=c.policy.release,organizationId=policy.eligibility.organizationId
  const read=createFirstMeetingSourceReader({python:c.python,evidenceDirectory:out})
  const pins=(r:FirstCallEvidence)=>readOwnedSincePins(pool,{companyId:policy.companyId,organizationId,
    leadIds:r.rows.map(row=>String(row.lead.id))})
  const close=new CloseReleaseReader(apiKey,organizationId)
  const assertSettled=async(leadId:string,checkPriorRelease=true)=>{
    const client=await pool.connect()
    try{
      await client.query('begin isolation level repeatable read read only')
      await client.query("select set_config('app.company_id',$1,true),set_config('app.close_organization_id',$2,true)",[policy.companyId,organizationId])
      await assertSettledPilotDateJournal(client,{companyId:policy.companyId,organizationId,leadId})
      if(checkPriorRelease){
        const prior=await client.query(`select 1 from crm_release.staged_release_action
          where company_id=$1 and organization_id=$2 and lead_id=$3 limit 1`,[policy.companyId,organizationId,leadId])
        if(prior.rowCount)throw new Error('prior_release_requires_review')
      }
    }finally{try{await client.query('rollback')}finally{client.release()}}
  }
  // Process all eligible leads; the journal's lead key still prevents any lifetime duplicate.
  const journal=new PgStagedReleaseJournal(pool,{companyId:policy.companyId,organizationId,
    automationId:policy.automationId+':'+randomUUID(),approvalReference:c.activation.approvalReference??'observe',
    maximumReleases:null})
  let releaseFence:null|(()=>Promise<void>)=null
  try{
    releaseFence=await acquireCohortJobFence(pool,policy.companyId,organizationId)
    if(!releaseFence){
      console.log(JSON.stringify({event:'closer_release_waiting_for_cohort_job',mode,at:new Date().toISOString(),
        releaseWrites:0,releaseWriteAttempts:0,dateWrites:0}));return
    }
    // A full-cohort release must wait for the owner-history backfill to settle.
    // Quarantined 404s are terminal and remain individually ineligible; any
    // retryable queue item or unverified current-owner row blocks the pass.
    const readiness=await ownerHistoryReadiness(pool,{companyId:policy.companyId,organizationId,
      maximumScanAgeMs:policy.maximumOwnershipScanAgeMs})
    if(!readiness.ready){
      const summary={event:'closer_release_waiting_for_owner_history',mode,at:new Date().toISOString(),releaseScope:c.releaseScope,
        reason:readiness.reason,scannedThrough:readiness.scannedThrough,pendingOwnerReconciliation:readiness.pending,
        unverifiedOwnerHistory:readiness.unverified,releaseWrites:0,releaseWriteAttempts:0,dateWrites:0}
      console.log(JSON.stringify(summary))
      return summary
    }
    const raw=await captureConsistentCohort(async attempt=>{
      const capture=join(out,`capture-${attempt}`)
      await exec(c.python,[fileURLToPath(new URL('../../audit/collect_closer_cohort.py',import.meta.url)),'--output',capture],
        {timeout:300000,maxBuffer:64000,env:{...env,PYTHONDONTWRITEBYTECODE:'1'}})
      const captured=JSON.parse(await readFile(join(capture,'raw.json'),'utf8')) as CloserCohortEvidence
      if(!captured.population.complete)console.log(JSON.stringify({event:'closer_release_capture_changed',
        captureAttempt:attempt+1,releaseWrites:0,releaseWriteAttempts:0,dateWrites:0}))
      return captured
    })
    if(mode==='apply'&&!(await stagedReleaseStoragePreflight(pool,policy.companyId,organizationId)).ready)
      throw new Error('closer_release_storage_not_ready')
    const result=await releaseCloserCohort({raw,configuration:c,mode:mode as 'observe'|'apply',ports:{
      readFresh:leadId=>read({leadId,organizationId}),readPins:pins,assertSettled,
      staging:()=>journal.ports(async plan=>{
        const lead=await close.lead(plan.leadId,['id','organization_id',`custom.${RELEASE_OWNER_FIELD}`,`custom.${RELEASE_BATCH_FIELD}`])
        let eligible=false
        if(lead[`custom.${RELEASE_OWNER_FIELD}`]===plan.originalCloserId){
          await assertSettled(plan.leadId,false)
          const fresh=await read({leadId:plan.leadId,organizationId})
          const candidate=planRecurringRelease(fresh,policy,{pins:await pins(fresh)})[0]
          eligible=!!candidate?.releasePlan&&!candidate.gates.length&&candidate.release.trigger==='ownership_30_days'&&
            releaseDigest(candidate.releasePlan.after)===releaseDigest(plan.after)&&
            candidate.release.ownershipEventId===raw.rows.find(row=>row.lead.id===plan.leadId)?.proof.event_id
        }
        const response=await fetch(`https://api.close.com/api/v1/organization/${organizationId}/`,{
          headers:{Authorization:`Basic ${Buffer.from(apiKey+':').toString('base64')}`},signal:AbortSignal.timeout(30000)})
        if(!response.ok)throw new Error('staging_membership_read_failed')
        const org=await response.json() as {id:string;memberships:{user_id?:string;user?:{id:string}}[]}
        const member=org.id===organizationId&&org.memberships.some(m=>(m.user_id??m.user?.id)===RELEASE_STAGING_OWNER)
        return {organizationId:String(lead.organization_id),leadId:String(lead.id),fields:{
          [`custom.${RELEASE_OWNER_FIELD}`]:lead[`custom.${RELEASE_OWNER_FIELD}`] as string??null,
          [`custom.${RELEASE_BATCH_FIELD}`]:lead[`custom.${RELEASE_BATCH_FIELD}`] as string??null},
          protectionsClear:eligible,ageStillEligible:eligible,targetMembershipVerified:member,
          assignersVerified:member&&!!c.activation.ownershipWorkerReceipt&&!!c.activation.stagingStorageReceipt}
      },createStagedReleaseWriter(apiKey)),
    },record:row=>appendFile(join(out,'execution.jsonl'),JSON.stringify(row)+'\n',{mode:0o600})})
    await writeFile(join(out,'result.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o600})
    const held=result.results.filter(row=>row.state==='held')
    const heldByReason=Object.fromEntries([...held.reduce((counts,row)=>{
      for(const reason of row.gates??['unknown'])counts.set(reason,(counts.get(reason)??0)+1)
      return counts
    },new Map<string,number>())].sort(([a],[b])=>a.localeCompare(b)))
    const degraded=result.stopped||Object.keys(heldByReason).some(reason=>/dependency|unavailable|storage|schema|field_contract/.test(reason))
    const summary={event:degraded?'closer_release_degraded':held.length?'closer_release_completed_with_holds':'closer_release_completed',
      mode,at:new Date().toISOString(),configurationDigest:c.activation.configurationDigest,releaseScope:c.releaseScope,
      summary:result.preview.summary,releaseWrites:result.releaseWrites,releaseWriteAttempts:result.releaseWriteAttempts,
      dateWrites:0,stopped:result.stopped,held:held.length,heldByReason,results:result.results}
    console.log(JSON.stringify(summary))
    if(result.stopped)throw new Error('closer_release_stopped_for_review')
    return summary
  }finally{try{await releaseFence?.()}finally{await pool.end()}}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  runCloserReleaseJob().catch(error=>{
    console.error(JSON.stringify({event:'closer_release_stopped',code:error instanceof Error&&/^[a-z_]+$/.test(error.message)?error.message:'closer_release_dependency_failure'}))
    process.exitCode=1
  })
