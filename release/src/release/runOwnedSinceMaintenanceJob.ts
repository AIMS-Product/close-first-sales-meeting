import {mkdtemp,readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {pathToFileURL} from 'node:url'
import {recurringJobConfiguration} from './runRecurringJob.js'
import {runOwnedSinceMaintenance} from './runOwnedSinceMaintenance.js'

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
 await runOwnedSinceMaintenance(['--mode',mode,'--config',config,'--output',output])
 const result=JSON.parse(await readFile(join(output,'result.json'),'utf8'))
 console.log(JSON.stringify({event:'owned_since_maintenance_completed',mode,at:new Date().toISOString(),
  summary:result.summary??result.preview?.summary,dateWrites:result.dateWrites??0,
  dateWriteAttempts:result.dateWriteAttempts??0,releaseWrites:0,stopped:result.stopped??false}))
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
 runOwnedSinceMaintenanceJob().catch(error=>{
  console.error(JSON.stringify({event:'owned_since_maintenance_stopped',code:error instanceof Error&&/^[a-z_]+$/.test(error.message)?error.message:'maintenance_dependency_failure'}))
  process.exitCode=1
 })
