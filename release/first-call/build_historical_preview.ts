import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { createHash } from 'node:crypto'
import { planOwnedSinceUpdates } from '../src/release/ownedSinceProjection.js'
import { buildFirstCallPreview, type FirstCallEvidence } from '../src/release/firstCallPreview.js'
import { historicalDateGates, historicalRecordNeedsReview, type HistoricalWorkerProof } from '../src/release/historicalOwnedSincePolicy.js'
import { historicalActivation, historicalBatchDigest, historicalPilotId, type HistoricalDateBatch,
  type HistoricalCorrection } from '../src/release/historicalOwnedSinceBatch.js'
import { utcTimestamp } from '../src/ownership/ownerSincePolicy.js'

const [captureDirectory,outputDirectory]=process.argv.slice(2)
if(!captureDirectory||!outputDirectory)throw new Error('capture_and_output_required')
const source=resolve(captureDirectory),output=resolve(outputDirectory)
const capture=JSON.parse(await readFile(join(source,'capture.json'),'utf8')) as {
  sourceProposal:string;sourceProposalSha256:string;finishedAt:string;requestedLeadIds:string[] }
const priorBytes=await readFile(capture.sourceProposal)
const hash=(bytes:string|Buffer)=>createHash('sha256').update(bytes).digest('hex')
if(hash(priorBytes)!==capture.sourceProposalSha256)throw new Error('prior_proposal_changed')
const prior=JSON.parse(priorBytes.toString()) as {proposals:{leadId:string;leadName:string;ownerName:string;ownerId:string;
  ownershipEventId:string;genuineAssignedAt:string;firstCallActivityId:string;before:string|null;after:string}[]}
const raw=JSON.parse(await readFile(join(source,'raw.json'),'utf8')) as FirstCallEvidence & {historicalWorkerProof:HistoricalWorkerProof}
const corrections:HistoricalCorrection[]=[],excluded:{leadId:string;reasons:string[]}[]=[]
const stamp=(value:string|null)=>value===null?null:utcTimestamp(value)
for(const reviewed of prior.proposals){
  const sourceRow=raw.rows.find(row=>row.lead.id===reviewed.leadId)
  if(!sourceRow){excluded.push({leadId:reviewed.leadId,reasons:['current_source_unavailable']});continue}
  const bounded={...raw,rows:[sourceRow]}
  const diagnostic=buildFirstCallPreview(bounded).rows[0]
  const plan=planOwnedSinceUpdates(bounded,{pilotId:historicalPilotId(capture.sourceProposalSha256,reviewed.leadId)})[0]
  if(!plan){excluded.push({leadId:reviewed.leadId,reasons:diagnostic.dateIssues.length?diagnostic.dateIssues:
    ['date_no_longer_requires_supported_correction']});continue}
  const gates=historicalDateGates(plan,historicalActivation(plan,raw.historicalWorkerProof,null))
  if(historicalRecordNeedsReview(plan,bounded))gates.push('historical_date_record_requires_review')
  if(plan.ownerId!==reviewed.ownerId||plan.ownerEventId!==reviewed.ownershipEventId||
    plan.assignedAt!==stamp(reviewed.genuineAssignedAt)||plan.firstCallActivityId!==reviewed.firstCallActivityId||
    stamp(plan.before)!==stamp(reviewed.before)||plan.after!==stamp(reviewed.after))gates.push('proposal_changed_since_previous_review')
  if(gates.length){excluded.push({leadId:reviewed.leadId,reasons:[...new Set(gates)].sort()});continue}
  corrections.push({leadName:reviewed.leadName,ownerName:reviewed.ownerName,plan})
}
const body:Omit<HistoricalDateBatch,'digest'>={version:'settled_historical_date_corrections.v1',companyId:raw.companyId,
  organizationId:raw.organizationId,sourceProposalSha256:capture.sourceProposalSha256,sourceAsOf:capture.finishedAt,
  workerProof:raw.historicalWorkerProof,corrections,excluded}
const batch={...body,digest:historicalBatchDigest(body)}
if(corrections.length+excluded.length!==prior.proposals.length||
  new Set([...corrections.map(row=>row.plan.leadId),...excluded.map(row=>row.leadId)]).size!==prior.proposals.length)
  throw new Error('original_scope_not_reconciled')
await mkdir(output,{mode:0o700})
const write=(name:string,value:unknown)=>writeFile(join(output,name),JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600})
await write('batch.json',batch)
await write('approval.example.json',{enabled:false,approvedBatchDigest:batch.digest,approvalReference:null,maximumWrites:corrections.length})
const perCloser=Object.fromEntries([...new Set(corrections.map(row=>row.ownerName))].sort().map(name=>
  [name,corrections.filter(row=>row.ownerName===name).length]))
const summary={sourceAsOf:batch.sourceAsOf,previousProposals:prior.proposals.length,proposedCorrections:corrections.length,
  excludedSincePreviousPreview:excluded.length,perCloser,batchDigest:batch.digest,productionWrites:0,activation:false,
  clockClears:0,ownerChanges:0,statusChanges:0,tagChanges:0,qaAdmissions:0,
  workerStrategy:'Pinned owner-change-only worker plus settled pre-activation assignment; no delegated lead receipt',
  execution:'Local exact-batch CLI exists; disabled approval example only; no apply/replay invoked',
  freshSourceLimitSeconds:60,ownershipScanLimitSeconds:120,maximumPutAttemptsPerLead:1}
await write('summary.json',summary)
const cell=(value:unknown)=>{let s=String(value??'');if(/^[=+@-]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"'}
await writeFile(join(output,'corrections.csv'),[['Lead ID','Lead','Closer','Current Owned Since','Proposed Owned Since','First call ID','Ownership event'],
  ...corrections.map(row=>[row.plan.leadId,row.leadName,row.ownerName,row.plan.before,row.plan.after,row.plan.firstCallActivityId,row.plan.ownerEventId])]
  .map(row=>row.map(cell).join(',')).join('\n')+'\n',{flag:'wx',mode:0o600})
const esc=(value:unknown)=>String(value??'Unset').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!))
const table=corrections.map(row=>'<tr>'+[row.leadName,row.ownerName,row.plan.before,row.plan.after].map(value=>`<td>${esc(value)}</td>`).join('')+'</tr>').join('')
const html=`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Owned Since — refreshed date-only batch</title>
<style>body{font:15px/1.5 system-ui;max-width:1300px;margin:32px auto;padding:0 20px;color:#17212b;background:#f5f7fa}table{width:100%;border-collapse:collapse;background:white}td,th{padding:11px;border-bottom:1px solid #dce2e8;text-align:left}th{position:sticky;top:0;background:#eaf0f5}.banner{padding:16px;background:#e8f0fe;border-left:4px solid #2b5ca8}code{overflow-wrap:anywhere}</style>
<h1>Owned Since — refreshed date-only batch</h1><p>Captured through ${esc(batch.sourceAsOf)}. Dates below are UTC.</p>
<div class="banner"><strong>${corrections.length.toLocaleString()} exact corrections proposed; ${excluded.length} excluded from the original ${prior.proposals.length.toLocaleString()}.</strong> Nothing has been changed. No new lead IDs were added. Approval is disabled.</div>
<p>Change only Current Owner Since to the verified scheduled first closer call for the same ownership stint. No date clears, ownership/status/tag changes, QA transfers or ledger changes. Leads without a first booking keep their ownership date.</p>
<p>The local writer rechecks owner/event, first appointment, expected before value, pending ownership work, worker deployment/configuration and holds. It takes the existing tenant and owner-worker locks, commits intent before one PUT, independently reads back and supports zero-write replay. Any uncertain outcome stops the batch without retrying the PUT. The shared schema must remain absent for this date-only mode; an installed schema blocks it.</p>
<p>Deployment proof: ${esc(batch.workerProof.deploymentId)}. Current-field source must be within 60 seconds and ownership scan within 120 seconds at execution. Every approved row must still match; the writer stops on a changed row.</p>
<p><a href="corrections.csv">Exact CSV</a> · <a href="batch.json">Exact batch, evidence IDs, exclusions and digest</a> · <a href="summary.json">Summary</a></p>
<p>Batch digest: <code>${batch.digest}</code>. Earlier three-lead approval does not authorize this larger batch. Automated reschedule maintenance and QA admission remain pending.</p>
<table><thead><tr><th>Lead</th><th>Current closer</th><th>Current Owned Since</th><th>Proposed scheduled first call</th></tr></thead><tbody>${table}</tbody></table></html>`
await writeFile(join(output,'preview.html'),html,{flag:'wx',mode:0o600})
console.log(JSON.stringify(summary))
