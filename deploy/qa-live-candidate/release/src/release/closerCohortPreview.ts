import {readFile,writeFile,mkdir} from 'node:fs/promises'
import {parseArgs} from 'node:util'
import {resolve,join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {createHash} from 'node:crypto'
import {planCloserCohort,type CloserCohortEvidence,type CloserMaintenancePolicy} from './closerCohort.js'

const escape=(v:unknown)=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]!)
export async function writeCloserCohortPreview(output:string,raw:CloserCohortEvidence,policy:CloserMaintenancePolicy){
  const preview=planCloserCohort(raw,policy)
  await mkdir(output,{recursive:false,mode:0o700})
  await writeFile(join(output,'preview.json'),JSON.stringify(preview,null,2)+'\n',{flag:'wx',mode:0o600})
  const proposals=preview.candidates.flatMap(row=>row.datePlan?[{state:row.dateState,...row.datePlan}]:[])
  await writeFile(join(output,'date-proposals.json'),JSON.stringify({productionActivation:false,proposals},null,2)+'\n',{flag:'wx',mode:0o600})
  const html=`<!doctype html><html lang="en"><meta charset="utf-8"><title>Eight-closer maintenance preview</title>
  <style>body{font:15px system-ui;max-width:1400px;margin:32px auto;padding:0 20px;color:#222}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ddd;padding:10px;text-align:left}input{font:inherit;padding:10px;width:95%;margin:15px 0}code{overflow-wrap:anywhere}</style>
  <h1>Eight-closer maintenance preview</h1><p>Read-only. No new fields, owners, tags or schedules have changed.</p>
  <p>${escape(JSON.stringify(preview.summary))}</p><p>Current Owner Since follows the verified first scheduled meeting in the current ownership stint. Date updates are bounded and independently verified. Won records remain protected. Any release proposal is for Dom staging and is not executable by the date maintainer.</p>
  <input id="search" aria-label="Filter leads" placeholder="Filter lead, date, state or hold reason"><table><thead><tr><th>Lead</th><th>Current → proposed date (UTC)</th><th>Date state</th><th>30-day date (UTC)</th><th>Release / holds</th></tr></thead><tbody>${preview.candidates.map(row=>`<tr><td><code>${escape(row.leadId)}</code></td><td>${escape(row.datePlan?(row.datePlan.before??'Unset'):'Unchanged')} → ${escape(row.datePlan?row.datePlan.after??'Unset':'No change')}</td><td>${escape(row.dateState)}<br>${escape(row.maintenanceGates.join(', '))}</td><td>${escape(row.clock.releaseAt??'No clock')}</td><td>${row.releasePlan?'Proposed owner → Dom; '+escape(row.releasePlan.tag):escape(row.gates.join(', '))}</td></tr>`).join('')}</tbody></table><script>document.getElementById('search').addEventListener('input',e=>{let q=e.target.value.toLowerCase();document.querySelectorAll('tbody tr').forEach(r=>r.hidden=!r.textContent.toLowerCase().includes(q))})</script></html>`
  await writeFile(join(output,'preview.html'),html,{flag:'wx',mode:0o600})
  await writeFile(join(output,'manifest.json'),JSON.stringify({mode:'read_only',policyDigest:preview.policyDigest,
    sourceSha256:createHash('sha256').update(JSON.stringify(raw)).digest('hex'),productionWrites:0},null,2)+'\n',{flag:'wx',mode:0o600})
  return preview
}
export async function runCloserCohortPreview(args:string[]){
  const {values}=parseArgs({args,strict:true,options:{input:{type:'string'},policy:{type:'string'},output:{type:'string'}}})
  if(!values.input||!values.policy||!values.output)throw new Error('cohort_preview_arguments_required')
  const raw=JSON.parse(await readFile(resolve(values.input),'utf8')) as CloserCohortEvidence
  const policy=JSON.parse(await readFile(resolve(values.policy),'utf8')) as CloserMaintenancePolicy
  const preview=await writeCloserCohortPreview(resolve(values.output),raw,policy)
  console.log(JSON.stringify(preview.summary))
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  runCloserCohortPreview(process.argv.slice(2)).catch(error=>{console.error(error instanceof Error?error.message:'cohort_preview_failed');process.exitCode=1})
