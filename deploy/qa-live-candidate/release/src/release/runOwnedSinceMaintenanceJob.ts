import {mkdtemp,readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {pathToFileURL} from 'node:url'
import {recurringJobConfiguration} from './runRecurringJob.js'
import {runOwnedSinceMaintenance} from './runOwnedSinceMaintenance.js'
import {validateMaintenanceConfiguration} from './ownedSinceMaintenance.js'
import pg from 'pg'
import {acquireCohortJobFence} from './cohortJobFence.js'

/** Explicit entry point for the wider date-only job; the live five-lead job stays unchanged. */
export async function runOwnedSinceMaintenanceJob(env:NodeJS.ProcessEnv=process.env){
 const {source,mode}=recurringJobConfiguration({
  RECURRING_PILOT_CONFIG:env.OWNED_SINCE_MAINTENANCE_CONFIG,
  RECURRING_PILOT_CONFIG_SHA256:env.OWNED_SINCE_MAINTENANCE_CONFIG_SHA256,
  RECURRING_PILOT_MODE:env.OWNED_SINCE_MAINTENANCE_MODE,
 })
 process.umask(0o077)
 const root=await mkdtemp(join(tmpdir(),'all-closer-maintenance-')),config=join(root,'config.json'),output=join(root,'evidence')
 await writeFile(config,source,{flag:'wx',mode:0o600})
 const c=JSON.parse(source)
 validateMaintenanceConfiguration(c,mode)
 const policy=c.policy.release
 const ca=env.LAKEBASE_SSLROOTCERT?await readFile(env.LAKEBASE_SSLROOTCERT,'utf8'):undefined
 const pool=new pg.Pool({host:env.LAKEBASE_HOST,database:env.LAKEBASE_DATABASE,user:env.LAKEBASE_USER,
  password:env.LAKEBASE_PASSWORD,ssl:{rejectUnauthorized:true,...(ca?{ca}:{})},max:1,connectionTimeoutMillis:20000})
 let releaseFence:null|(()=>Promise<void>)=null
 try{
 releaseFence=await acquireCohortJobFence(pool,policy.companyId,policy.eligibility.organizationId)
 if(!releaseFence){
  console.log(JSON.stringify({event:'owned_since_maintenance_waiting_for_cohort_job',mode,at:new Date().toISOString(),
   dateWrites:0,dateWriteAttempts:0,releaseWrites:0}));return
 }
 await runOwnedSinceMaintenance(['--mode',mode,'--config',config,'--output',output])
 const result=JSON.parse(await readFile(join(output,'result.json'),'utf8'))
 if(result.event==='owned_since_maintenance_waiting_for_owner_history'){
  console.log(JSON.stringify(result));return
 }
 const held=(result.results??[]).filter((row:{state:string})=>row.state==='held')
 const heldByReason=Object.fromEntries([...held.reduce((counts:Map<string,number>,row:{reason?:string})=>{
  const reason=row.reason??'unknown';counts.set(reason,(counts.get(reason)??0)+1);return counts
 },new Map<string,number>())].sort(([a],[b])=>String(a).localeCompare(String(b))))
 const degraded=result.stopped||Object.keys(heldByReason).some(reason=>/dependency|unavailable|storage|schema|field_contract/.test(reason))
 console.log(JSON.stringify({event:degraded?'owned_since_maintenance_degraded':held.length?'owned_since_maintenance_completed_with_holds':'owned_since_maintenance_completed',
  mode,at:new Date().toISOString(),held:held.length,heldByReason,
  summary:result.summary??result.preview?.summary,dateWrites:result.dateWrites??0,
  dateWriteAttempts:result.dateWriteAttempts??0,releaseWrites:0,stopped:result.stopped??false}))
 }finally{try{await releaseFence?.()}finally{await pool.end()}}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
 runOwnedSinceMaintenanceJob().catch(error=>{
  console.error(JSON.stringify({event:'owned_since_maintenance_stopped',code:error instanceof Error&&/^[a-z_]+$/.test(error.message)?error.message:'maintenance_dependency_failure'}))
  process.exitCode=1
 })
