import 'dotenv/config'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {parseArgs} from 'node:util'
import {mkdir,readFile,writeFile,appendFile} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {pathToFileURL,fileURLToPath} from 'node:url'
import {randomUUID} from 'node:crypto'
import pg from 'pg'
import {createFirstMeetingSourceReader,createOwnedSinceRuntime} from './ownedSinceRuntime.js'
import {readOwnedSincePins} from './ownedSinceJournal.js'
import {assertSettledPilotDateJournal} from './runRecurringPilot.js'
import {stagedReleaseStoragePreflight} from './stagedReleaseJournal.js'
import {maintainOwnedSinceCohort,validateMaintenanceConfiguration,type OwnedSinceMaintenanceConfiguration} from './ownedSinceMaintenance.js'
import {writeCloserCohortPreview} from './closerCohortPreview.js'
import type {CloserCohortEvidence} from './closerCohort.js'
import {ownerHistoryReadiness} from './ownerHistoryReadiness.js'

const exec=promisify(execFile)
export async function runOwnedSinceMaintenance(args:string[]){
  const {values}=parseArgs({args,strict:true,options:{config:{type:'string'},output:{type:'string'},mode:{type:'string',default:'observe'}}})
  if(!values.config||!values.output)throw new Error('maintenance_arguments_required')
  const c=JSON.parse(await readFile(resolve(values.config),'utf8')) as OwnedSinceMaintenanceConfiguration
  validateMaintenanceConfiguration(c,values.mode!) // Before outputs, credentials, provider requests or journal access.
  if(!process.env.CLOSE_API_KEY)throw new Error('existing_close_credentials_required')
  const out=resolve(values.output);process.umask(0o077);await mkdir(out,{recursive:false,mode:0o700})
  if(values.mode==='apply'){
    const ca=process.env.LAKEBASE_SSLROOTCERT?await readFile(process.env.LAKEBASE_SSLROOTCERT,'utf8'):undefined
    const readinessPool=new pg.Pool({host:process.env.LAKEBASE_HOST,database:process.env.LAKEBASE_DATABASE,user:process.env.LAKEBASE_USER,
      password:process.env.LAKEBASE_PASSWORD,ssl:{rejectUnauthorized:true,...(ca?{ca}:{})},max:1,connectionTimeoutMillis:20000})
    try{
      const readiness=await ownerHistoryReadiness(readinessPool,{companyId:c.policy.release.companyId,
        organizationId:c.policy.release.eligibility.organizationId,maximumScanAgeMs:c.date.maximumOwnershipScanAgeMs})
      if(!readiness.ready){
        const result={event:'owned_since_maintenance_waiting_for_owner_history',mode:'apply',at:new Date().toISOString(),
          reason:readiness.reason,scannedThrough:readiness.scannedThrough,pendingOwnerReconciliation:readiness.pending,
          unverifiedOwnerHistory:readiness.unverified,dateWrites:0,dateWriteAttempts:0,releaseWrites:0,stopped:false}
        await writeFile(join(out,'result.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o600})
        console.log(JSON.stringify(result));return
      }
    }finally{await readinessPool.end()}
  }
  const capture=join(out,'capture')
  await exec(c.python,[fileURLToPath(new URL('../../audit/collect_closer_cohort.py',import.meta.url)),'--output',capture],
    {timeout:300000,maxBuffer:64000,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}})
  const raw=JSON.parse(await readFile(join(capture,'raw.json'),'utf8')) as CloserCohortEvidence
  const preview=await writeCloserCohortPreview(join(out,'preview'),raw,c.policy)
  if(values.mode==='observe'){
    await writeFile(join(out,'result.json'),JSON.stringify({mode:'observe',summary:preview.summary,productionWrites:0,releaseWrites:0},null,2)+'\n',{flag:'wx',mode:0o600})
    console.log(JSON.stringify(preview.summary));return
  }
  const ca=process.env.LAKEBASE_SSLROOTCERT?await readFile(process.env.LAKEBASE_SSLROOTCERT,'utf8'):undefined
  const pool=new pg.Pool({host:process.env.LAKEBASE_HOST,database:process.env.LAKEBASE_DATABASE,user:process.env.LAKEBASE_USER,
    password:process.env.LAKEBASE_PASSWORD,ssl:{rejectUnauthorized:true,...(ca?{ca}:{})},max:3,connectionTimeoutMillis:20000})
  try{
    // Uses already installed, limited-role/RLS storage; never installs a schema from the runtime.
    const storage=await stagedReleaseStoragePreflight(pool,c.policy.release.companyId,c.policy.release.eligibility.organizationId)
    if(!storage.ready)throw new Error('maintenance_storage_not_ready')
    const read=createFirstMeetingSourceReader({python:c.python,evidenceDirectory:out})
    const result=await maintainOwnedSinceCohort({raw,configuration:c,mode:'apply',runId:'maintenance-'+randomUUID(),ports:{
      date:createOwnedSinceRuntime({pool,apiKey:process.env.CLOSE_API_KEY!,python:c.python,evidenceDirectory:out}),
      readFresh:leadId=>read({leadId,organizationId:c.policy.release.eligibility.organizationId}),
      readPins:r=>readOwnedSincePins(pool,{companyId:r.companyId,organizationId:r.organizationId,leadIds:r.rows.map(x=>String(x.lead.id))}),
      assertSettled:async leadId=>{
        const client=await pool.connect()
        try{
          await client.query('begin isolation level repeatable read read only')
          await client.query("select set_config('app.company_id',$1,true),set_config('app.close_organization_id',$2,true)",[c.policy.release.companyId,c.policy.release.eligibility.organizationId])
          await assertSettledPilotDateJournal(client,{companyId:c.policy.release.companyId,organizationId:c.policy.release.eligibility.organizationId,leadId})
        }finally{try{await client.query('rollback')}finally{client.release()}}
      }},record:row=>appendFile(join(out,'execution.jsonl'),JSON.stringify(row)+'\n',{mode:0o600})})
    await writeFile(join(out,'result.json'),JSON.stringify({mode:'apply',...result},null,2)+'\n',{flag:'wx',mode:0o600})
    const heldByReason=Object.fromEntries([...result.results.reduce((counts,row)=>{
      if(row.state==='held')counts.set(row.reason??'unknown', (counts.get(row.reason??'unknown')??0)+1)
      return counts
    },new Map<string,number>())].sort(([a],[b])=>a.localeCompare(b)))
    console.log(JSON.stringify({mode:'apply',dateWrites:result.dateWrites,dateWriteAttempts:result.dateWriteAttempts,
      held:result.results.filter(row=>row.state==='held').length,heldByReason,releaseWrites:0,stopped:result.stopped}))
    if(result.stopped)throw new Error('maintenance_stopped_for_review')
  }finally{await pool.end()}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  runOwnedSinceMaintenance(process.argv.slice(2)).catch(error=>{
    console.error(error instanceof Error&&/^[a-z_]+$/.test(error.message)?error.message:'maintenance_runtime_failure');process.exitCode=1
  })
