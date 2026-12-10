import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { planRecurringRelease, type RecurringReleasePolicy } from './recurringRelease.js'
import { releaseDigest, RELEASE_STAGING_OWNER } from './stagedRelease.js'
import type { FirstCallEvidence } from './firstCallPreview.js'
import { recurringConfigurationDigest, type RecurringPilotConfiguration } from './runRecurringPilot.js'

export async function previewRecurring(args: string[]) {
  const {values}=parseArgs({args,strict:true,options:{input:{type:'string'},output:{type:'string'}}})
  if (!values.input || !values.output) throw new Error('recurring_preview_arguments_required')
  const raw=JSON.parse(await readFile(resolve(values.input),'utf8')) as FirstCallEvidence
  if (!raw.fields.exclusion) throw new Error('native_manual_exclusion_field_required')
  const policy: RecurringReleasePolicy={companyId:raw.companyId,automationId:'lane1-recurring-new-release-pilot',
    eligibility:{organizationId:raw.organizationId,closerIds:raw.closerIds,pipelineId:'pipe_78hyBUVS7IKikGEmstObu1',
      lostStatusId:'stat_aR2jBa8YnTNZmHAnPsnlQuinBdaXpSBCkZGP3UvoBlV',
      protectedStatusIds:['stat_U9MI7pqsvIjceTv3pCU7b1EghO8Q83h1HUcL6fGVyi6','stat_0oW3iRpVp9z5DJq0cuwI1HgR0XhHAhykEPPIq4TFsxd'],
      exceptionPolicyConfirmed:true,pilotCutoff:null},
    manualExclusionFieldId:raw.fields.exclusion,maximumOwnershipScanAgeMs:120000,
    manualExclusionPolicyReference:'Direct user 2026-10-22: Approved_Release_Exclusion=Yes is a manual exclusion; no automatic expiry or extension rules.',
    stagingOwnerId:RELEASE_STAGING_OWNER}
  const candidates=planRecurringRelease(raw,policy)
  const ids=raw.rows.map(r => String(r.lead.id))
  const config: RecurringPilotConfiguration={policy,python:'/Users/dellis2/Desktop/Repos/Stephen Close/.local-automation-venv/bin/python',
    activation:{enabled:false,approvalReference:null,policyDigest:releaseDigest(policy),configurationDigest:'',leadIds:ids,
      ownershipEventIds:Object.fromEntries(raw.rows.map(row => [String(row.lead.id),String(row.proof.event_id)])),
      ownershipWorkerReceipt:null,stagingStorageReceipt:null},maximumReleases:5,
    date:{companyId:raw.companyId,organizationId:raw.organizationId,maximumWrites:5,maximumPlanAgeMs:60000,
      maximumSourceAgeMs:60000,maximumOwnershipScanAgeMs:120000,approvalReference:null,
      ownershipWorker:{revision:null,coordinationReceipt:null,delegatedLeadIds:ids,
        delegatedCloserIds:[...new Set(raw.rows.map(r => String(r.proof.owner_id)))]},
      sharedAssignmentFenceReceipt:null,sharedControlMode:'absent_date_pilot'}}
  config.activation.configurationDigest=recurringConfigurationDigest(config)
  const summary={sampled:candidates.length,proposedDateChanges:candidates.filter(r => r.datePlan).length,
    proposedReleases:candidates.filter(r => r.releasePlan).length,productionWrites:0,activation:false,
    newReleaseCutoff:null,leadIds:ids,policyDigest:releaseDigest(policy),
    gates:[...new Set(candidates.flatMap(r => r.gates))],
    unresolvedIntegration:['Separate paired worker/CRM deployment receipts','Reviewed mutable staging-journal migration and runtime-role/RLS readback',
      'Approved new-release cutoff','Approved bounded pilot scope and date/release budgets',
      'Trusted manual-Lost evidence adapter for releases before day30','Scheduler installation after bounded live proof; no existing schedule is changed here'],
    qaAdmission:false,qualifiedReadyLogic:false}
  const output=resolve(values.output);await mkdir(output,{recursive:false,mode:0o700})
  const save=(name:string,value:unknown) => writeFile(join(output,name),JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600})
  await save('summary.json',summary);await save('candidates.json',candidates);await save('pilot.example.json',config)
  const esc=(v:unknown) => String(v ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
  await writeFile(join(output,'preview.html'),`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Recurring date and release pilot</title><style>body{font:15px system-ui;color:#172338;margin:32px;max-width:1100px}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f3f5f7;padding:16px}section{border-top:1px solid #ddd;margin-top:24px}</style><h1>Recurring date and release pilot · five-lead diagnostic</h1><p><strong>Read-only. Activation off. No production changes.</strong> The 3,900-lead cleanup is complete and separate.</p><p>The ongoing clock uses the first scheduled meeting in each current ownership stint, including canceled bookings. No-booking ownership and historical-observation fallbacks are initial-cleanup rules and do not authorize recurring releases. Full future-meeting/other-active-deal/won protections remain.</p><p>Temporary staging owner: Dom Ellis. Label: Released - Original Closer. No QA deadline starts.</p><pre>${esc(JSON.stringify(summary,null,2))}</pre>${candidates.map(c => `<section><h2>${esc(raw.rows.find(r => r.lead.id===c.leadId)?.lead.display_name)}</h2><pre>${esc(JSON.stringify({leadId:c.leadId,clock:c.clock,datePlan:c.datePlan,release:c.release,releasePlan:c.releasePlan,gates:c.gates},null,2))}</pre></section>`).join('')}</html>`,{flag:'wx',mode:0o600})
  await save('manifest.json',{inputDigest:releaseDigest(raw),policyDigest:summary.policyDigest,
    files:Object.fromEntries(await Promise.all(['summary.json','candidates.json','pilot.example.json','preview.html'].map(async name => [name,createHash('sha256').update(await readFile(join(output,name))).digest('hex')])))})
  console.log(JSON.stringify(summary,null,2))
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  previewRecurring(process.argv.slice(2)).catch(error => {console.error(error instanceof Error?error.message:'recurring_preview_failure');process.exitCode=1})
