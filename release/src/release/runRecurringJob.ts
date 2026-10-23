import { createHash } from 'node:crypto'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { runRecurringPilot } from './runRecurringPilot.js'

/** A single scheduler job. Scope and budgets remain enforced by the existing pilot. */
export function recurringJobConfiguration(env: NodeJS.ProcessEnv) {
  const source=env.RECURRING_PILOT_CONFIG
  const expected=env.RECURRING_PILOT_CONFIG_SHA256
  const mode=env.RECURRING_PILOT_MODE ?? 'observe'
  if (!source || !expected || !/^[a-f0-9]{64}$/.test(expected) ||
      createHash('sha256').update(source).digest('hex')!==expected || !['observe','apply'].includes(mode))
    throw new Error('recurring_job_configuration_invalid')
  return {source,mode}
}

export async function runRecurringJob(env: NodeJS.ProcessEnv=process.env) {
  const {source,mode}=recurringJobConfiguration(env)
  process.umask(0o077)
  const root=await mkdtemp(join(tmpdir(),'lane1-recurring-job-'))
  const config=join(root,'pilot.json'),output=join(root,'evidence')
  await writeFile(config,source,{flag:'wx',mode:0o600})
  await runRecurringPilot(['--mode',mode,'--config',config,'--output',output])
  const result=JSON.parse(await readFile(join(output,'result.json'),'utf8'))
  const summary={event:'recurring_pilot_completed',mode,at:new Date().toISOString(),
    policyDigest:result.policyDigest,configurationDigest:result.configurationDigest,
    results:result.results.map((row:Record<string,unknown>) => ({leadId:row.leadId,
      dateWrites:row.dateWrites??0,releaseWrites:row.releaseWrites??0,held:row.held??null,
      gates:row.gates??[],existingState:row.existingState??null,reconciled:row.reconciled??false}))}
  console.log(JSON.stringify(summary))
  return summary
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  runRecurringJob().catch(error=>{
    console.error(JSON.stringify({event:'recurring_pilot_stopped',code:error instanceof Error &&
      /^[a-z_]+$/.test(error.message)?error.message:'recurring_dependency_failure'}))
    process.exitCode=1
  })
