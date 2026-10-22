/** Saved-capture analysis only. Imports no provider writer and exposes no apply flag. */
import { readFile, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { createHash } from 'node:crypto'
import { initialWaveDecision } from './initial_wave_policy.js'
import { representedPerson } from '../src/release/qaSource.js'
import { fieldValue } from '../src/ownership/ownerSincePolicy.js'

type Row = Record<string, unknown>
type Lead = Row & { id: string; organization_id: string }
const ROOT = resolve(import.meta.dirname, '..')
const OWNER='cf_gOfS9pFwext58oberEegLyix8hZzeHrxhCZOVh3P3rd', SINCE='cf_2tuoNM0K9ND9na49hMsj02KI7732MuKSiFX2thJuIgU'
const BATCH='cf_IruzyS5PO4dZsOKGQSYb4r7PhOEpw1C82FN17ZlmkQy', ORIGIN='cf_FI1V2Zw8M0aoSg7yJKJo0wb8NbRU8LafnkgHrpLcfYA'
const SOURCE='cf_HyxM8Psr8ZjrabqeR8hqAf4XtTArArHaAyHRvsrCwm1'
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const read=async<T>(file:string):Promise<T>=>JSON.parse(await readFile(file,'utf8')) as T
const text=(value:unknown):string|null=>typeof value==='string'?value:null
const write=async(name:string,value:unknown)=>writeFile(join(directory,name),JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600})
const directory=resolve(process.argv[2]??'')
if(!process.argv[2] || process.argv.length!==3) throw new Error('usage: analyze_initial_wave.ts <saved-capture-directory>; no activation/apply options')
const manifest=await read<{files:Record<string,string>}>(join(directory,'capture-manifest.json'))
for(const [name,expected] of Object.entries(manifest.files)) {
  if(!/^[\w.-]+\.json$/.test(name) || createHash('sha256').update(await readFile(join(directory,name))).digest('hex')!==expected)
    throw new Error('capture_integrity_mismatch')
}
const capture=await read<{asOf:string;companyId:string;organizationId:string;closerIds:string[];exclusionFieldId:string;productionWrites:number;activation:boolean}>(join(directory,'capture.json'))
if(capture.productionWrites!==0 || capture.activation!==false) throw new Error('read_only_capture_required')
const start=await read<{rows:Lead[]}>(join(directory,'leads-start.json'))
const end=await read<{rows:Lead[];count_before:number;count_after:number}>(join(directory,'leads-end.json'))
if(end.rows.length!==end.count_before||end.rows.length!==end.count_after||new Set(end.rows.map(l=>l.id)).size!==end.rows.length)
  throw new Error('complete_closer_census_required')
const roster=await read<{closerIds:string[];rows:{display_name:string;provider_user_id:string;status:string;sales_team_lane:number}[]}>(join(directory,'roster-end.json'))
const rosterStart=await read<typeof roster>(join(directory,'roster-start.json'))
if(hash(roster.closerIds)!==hash(capture.closerIds)||hash(rosterStart.closerIds)!==hash(capture.closerIds)) throw new Error('roster_mismatch')
const qa=await read<{close_user_id:string;display_name:string}>(join(ROOT,'milestone2/qa-assignee.json'))
if(roster.rows.filter(r=>r.provider_user_id===qa.close_user_id&&r.status==='active').length!==1) throw new Error('active_qa_identity_required')
const meetings=await read<{lead_ids:string[];rows:Row[];complete:boolean}>(join(directory,'meetings.json'))
const tasks=await read<{rows:Row[];complete:boolean;date_on_or_after:string}>(join(directory,'tasks-wave.json'))
const definition=await read<{id:string;type:string;choices:string[];name:string;organization_id:string}>(join(directory,'exclusion-definition.json'))
if(definition.id!==capture.exclusionFieldId||definition.type!=='choices'||hash(definition.choices)!==hash(['Yes'])||definition.name!=='Approved_Release_Exclusion'||definition.organization_id!==capture.organizationId)
  throw new Error('exclusion_definition_mismatch')
const coverage=new Set(meetings.lead_ids), old=new Map(start.rows.map(l=>[l.id,l]))
const group=(items:Row[])=>{
  const result=new Map<string,Row[]>(), seen=new Set<string>()
  for(const item of items){
    if(typeof item.id!=='string'||seen.has(item.id)||item.organization_id!==capture.organizationId) throw new Error('foreign_or_duplicate_protection_record')
    seen.add(item.id)
    const key=String(item.lead_id);result.set(key,[...(result.get(key)??[]),item])
  }
  return result
}
if(meetings.rows.some(m=>!coverage.has(String(m.lead_id)))) throw new Error('foreign_calendar_record')
const byMeeting=group(meetings.rows), byTask=group(tasks.rows)
const names=new Map(roster.rows.map(r=>[r.provider_user_id,r.display_name]))
const relevant=(lead:Lead)=>[fieldValue(lead,OWNER)??null,fieldValue(lead,SINCE)??null,
  fieldValue(lead,BATCH)??null,fieldValue(lead,capture.exclusionFieldId)??null,lead.status_id??null]
const rows=end.rows.sort((a,b)=>a.id.localeCompare(b.id)).map(lead=>{
  const ownerId=text(fieldValue(lead,OWNER))
  if(lead.organization_id!==capture.organizationId||!ownerId||!capture.closerIds.includes(ownerId)) throw new Error('foreign_lead_or_owner')
  const since=fieldValue(lead,SINCE), flag=fieldValue(lead,capture.exclusionFieldId)
  const previous=old.get(lead.id)
  const result=initialWaveDecision({since,manualExclusion:flag,meetings:byMeeting.get(lead.id)??[],tasks:byTask.get(lead.id)??[],
    meetingsComplete:meetings.complete&&coverage.has(lead.id),tasksComplete:tasks.complete,
    stable:!!previous&&hash(relevant(previous))===hash(relevant(lead)),asOf:capture.asOf})
  const batch=fieldValue(lead,BATCH)??null
  const releaseId=hash([capture.companyId,capture.organizationId,'initial-wave-20261022',lead.id,ownerId,since]).slice(0,40)
  const releaseMarker=`[STL1 lane1_release ${releaseId}]`, holdMarker=`[STH1 qa ${releaseId}]`
  const gates=['release_wave_approval_required','shared_qa_hold_and_competing_assigners_not_certified','initial_wave_admission_adapter_not_enabled',
    'qa_calendar_holidays_entry_day_cutoff_unapproved']
  if(typeof batch!=='string'&&batch!==null) gates.push('batch_field_shape_requires_review')
  if(typeof batch==='string'&&/STH1|STL1/.test(batch)) gates.push('existing_release_or_hold_marker_requires_reconciliation_preserve_all_holds')
  const origin=text(fieldValue(lead,ORIGIN)), person=representedPerson(origin)
  if(!person) gates.push('qa_call_representation_source_unresolved')
  return {leadId:lead.id,name:text(lead.display_name),ownerId,ownerName:names.get(ownerId)??ownerId,
    ownedSince:since??null,manualExclusion:flag??null,...result,releaseId,
    acquisitionSource:fieldValue(lead,SOURCE)??null,entrySource:origin,representedPerson:person,
    proposed:result.decision==='candidate'?{
      lead:{id:lead.id,before:{['custom.'+OWNER]:ownerId,['custom.'+BATCH]:batch},
        after:{['custom.'+OWNER]:qa.close_user_id,['custom.'+BATCH]:[batch,releaseMarker,holdMarker].filter(Boolean).join(' ')}},
      durableEpisode:{releaseId,originalCloserId:ownerId,originalOwnedSince:since,bookingExcludedCloserIds:[ownerId],
        qaRepId:qa.close_user_id,releaseTag:'Lane 1 Released',persistentReleaseMarker:releaseMarker,
        qaHold:{owner:'qa',reason:'qa',releaseId},qaDeadline:null,deadlineRule:'Five business days in America/Chicago; final calendar pending'},
      statusWrites:[],opportunityWrites:[],ownedSinceWrites:[],activationGates:gates,executable:false,
    }:null}
})
const candidates=rows.filter(r=>r.decision==='candidate'), excluded=rows.filter(r=>r.decision==='excluded'), unresolved=rows.filter(r=>r.decision==='unresolved')
const count=(values:string[])=>Object.fromEntries([...new Set(values)].sort().map(key=>[key,values.filter(v=>v===key).length]))
const summary={asOf:capture.asOf,policy:'initial-wave-current-owned-since-v1',currentCloserLeads:rows.length,candidates:candidates.length,
  excluded:excluded.length,unresolved:unresolved.length,exclusionCountsOverlapping:count(excluded.flatMap(r=>r.reasons)),
  unresolvedEvidence:count(unresolved.flatMap(r=>r.issues)),candidatesByCloser:count(candidates.map(r=>r.ownerName)),
  sourceReviewCandidates:candidates.filter(r=>!r.representedPerson).length,
  existingMarkerReviewCandidates:candidates.filter(r=>r.proposed?.activationGates.includes('existing_release_or_hold_marker_requires_reconciliation_preserve_all_holds')).length,
  manualExclusions:rows.filter(r=>r.manualExclusion==='Yes').map(r=>({leadId:r.leadId,name:r.name,owner:r.ownerName})),
  qaRep:qa.display_name,qaRepId:qa.close_user_id,boundedExamples:Math.min(5,candidates.length),productionWrites:0,activation:false,
  scope:'Initial wave only. Uses current recorded Owned Since, >=30 elapsed days, any upcoming/in-progress non-canceled meeting, any future incomplete task (date-only today protected in Chicago), and Approved_Release_Exclusion=Yes.',
  noAdditionalBusinessExclusions:['lead status','won/other active deal','legacy reassignment override','entry/acquisition source','SMS/HOT active-closer policy'],
  evidenceLimits:['Close reads are not an atomic snapshot; refresh before any approved execution.','Missing/invalid dates and changed/incomplete evidence remain unresolved, never invented as eligible.','Current dates reused; no first-call/ownership-history reaudit.','Potential lead owner/tag changes shown; no deal or status changes proposed by this V1 script.','All shared holds must be preserved. Candidate status does not authorize assignment through a hold.','Deadline/source/integration issues tracked separately from initial-wave business criteria.']}
await write('screening.json',rows);await write('summary.json',summary);await write('bounded-preview.json',candidates.slice(0,5))
const csv=(v:unknown)=>`"${String(v??'').replaceAll('"','""')}"`
const columns=['leadId','name','ownerName','ownedSince','ageDays','decision','reasons','issues','meetingIds','taskIds','manualExclusion','entrySource','representedPerson'] as const
await writeFile(join(directory,'screening.csv'),[columns.join(','),...rows.map(r=>columns.map(k=>csv(Array.isArray(r[k])?(r[k] as string[]).join(';'):r[k])).join(','))].join('\n')+'\n',{flag:'wx',mode:0o600})
const escape=(v:unknown)=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
await writeFile(join(directory,'preview.html'),`<!doctype html><html lang="en"><meta charset="utf-8"><title>Initial release wave — dry run</title><style>body{font:16px system-ui;margin:40px;max-width:1200px;color:#172033}h1{font-size:28px}table{border-collapse:collapse;width:100%;font-size:14px}td,th{text-align:left;padding:10px;border-bottom:1px solid #ddd}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f4f6f8;padding:18px} .counts{font-size:22px}</style><h1>Initial release wave — dry run</h1><p>As of ${escape(capture.asOf)}. No release writes. QA: ${escape(qa.display_name)}.</p><p class="counts">${candidates.length} candidates · ${excluded.length} excluded · ${unresolved.length} unresolved</p><p>${escape(summary.scope)}</p><h2>Candidates by closer</h2><pre>${escape(JSON.stringify(summary.candidatesByCloser,null,2))}</pre><h2>Exclusions (overlap possible)</h2><pre>${escape(JSON.stringify(summary.exclusionCountsOverlapping,null,2))}</pre><h2>Manual exclusions</h2><pre>${escape(JSON.stringify(summary.manualExclusions,null,2))}</pre><h2>Five exact proposed handoffs</h2>${candidates.slice(0,5).map(r=>`<h3>${escape(r.name)} — ${escape(r.ownerName)}</h3><pre>${escape(JSON.stringify(r.proposed,null,2))}</pre>`).join('')}<h2>Evidence and activation limits</h2><ul>${summary.evidenceLimits.map(s=>`<li>${escape(s)}</li>`).join('')}</ul><h2>Full screening list</h2><p>Exact values and all reasons are in screening.json / screening.csv.</p><table><tr>${['Lead','Closer','Owned Since','Days','Decision','Reasons / evidence'].map(s=>`<th>${s}</th>`).join('')}</tr>${rows.map(r=>`<tr><td><a href="https://app.close.com/lead/${escape(r.leadId)}/">${escape(r.name)}</a></td><td>${escape(r.ownerName)}</td><td>${escape(r.ownedSince)}</td><td>${r.ageDays?.toFixed(1)??''}</td><td>${escape(r.decision)}</td><td>${escape([...r.reasons,...r.issues].join(', '))}</td></tr>`).join('')}</table></html>`,{flag:'wx',mode:0o600})
await write('preview-manifest.json',{policy:summary.policy,productionWrites:0,activation:false,
  captureManifestSha256:createHash('sha256').update(await readFile(join(directory,'capture-manifest.json'))).digest('hex'),
  files:Object.fromEntries(await Promise.all(['screening.json','screening.csv','summary.json','bounded-preview.json','preview.html'].map(async n=>[n,createHash('sha256').update(await readFile(join(directory,n))).digest('hex')]))),
  sourceFiles:Object.fromEntries(await Promise.all(['audit/analyze_initial_wave.ts','audit/initial_wave_policy.ts','audit/collect_initial_wave.py','audit/initial_cleanup_policy.ts'].map(async n=>[n,createHash('sha256').update(await readFile(join(ROOT,n))).digest('hex')]))),
})
console.log(JSON.stringify(summary,null,2))
