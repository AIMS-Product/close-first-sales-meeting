/** Full V2 business screening from a saved capture. No actuator or apply mode. */
import {readFile,writeFile} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {createHash} from 'node:crypto'
import {resolveFirstCallClock,FIRST_CALL_CLOCK_VERSION} from '../src/release/firstCallClock.js'
import {fieldValue,utcTimestamp} from '../src/ownership/ownerSincePolicy.js'
import {initialWaveDecision} from './initial_wave_policy.js'
type Row=Record<string,unknown>
interface Ownership {identity:{read_only:string};proofs:Row[];pins:Row[]}
interface Census {rows:Row[];count_before:number;count_after:number}
interface Roster {closerIds:string[];rows:{provider_user_id:string;display_name:string;status:string}[]}
const directory=resolve(process.argv[2]??'')
if(process.argv.length!==3)throw Error('saved_capture_directory_only_no_apply_mode')
const read=async<T>(name:string):Promise<T>=>JSON.parse(await readFile(join(directory,name),'utf8')) as T
const sha=(v:Buffer|string)=>createHash('sha256').update(v).digest('hex'),hash=(v:unknown)=>sha(JSON.stringify(v))
const stamp=(v:unknown):string|null=>{try{return typeof v==='string'?utcTimestamp(v.replace(' ','T')):null}catch{return null}}
const OWNER='cf_gOfS9pFwext58oberEegLyix8hZzeHrxhCZOVh3P3rd',SINCE='cf_2tuoNM0K9ND9na49hMsj02KI7732MuKSiFX2thJuIgU'
const manifest=await read<{files:Record<string,string>}>('capture-manifest.json')
for(const [name,expected] of Object.entries(manifest.files))if(!/^[\w.-]+\.json$/.test(name)||sha(await readFile(join(directory,name)))!==expected)throw Error('capture_integrity_mismatch')
const capture=await read<{organizationId:string;asOf:string;closerIds:string[];exclusionFieldId:string;productionWrites:number;releaseActivation:boolean}>('capture.json')
const start=await read<Census>('leads-start.json'),end=await read<Census>('leads-end.json')
const roster=await read<Roster>('roster-end.json'),oldRoster=await read<Roster>('roster-start.json')
const proof=await read<Ownership>('ownership-end.json'),oldProof=await read<Ownership>('ownership-start.json')
const meetings=await read<{lead_ids:string[];rows:Row[];complete:boolean}>('meetings.json'),tasks=await read<{rows:Row[];complete:boolean}>('tasks-v2.json')
if(capture.productionWrites!==0||capture.releaseActivation!==false||proof.identity.read_only!=='on'||oldProof.identity.read_only!=='on'||hash(roster.closerIds)!==hash(capture.closerIds)||hash(oldRoster.closerIds)!==hash(capture.closerIds))throw Error('read_only_stable_roster_required')
if(end.rows.length!==end.count_before||end.rows.length!==end.count_after||new Set(end.rows.map(r=>r.id)).size!==end.rows.length)throw Error('complete_census_required')
const previous=new Map(start.rows.map(r=>[String(r.id),r])),owners=new Map(proof.proofs.map(r=>[String(r.lead_id),r])),older=new Map(oldProof.proofs.map(r=>[String(r.lead_id),r]))
const names=new Map(roster.rows.map(r=>[r.provider_user_id,r.display_name])),coverage=new Set(meetings.lead_ids)
const group=(items:Row[])=>{const map=new Map<string,Row[]>(),seen=new Set<string>();for(const r of items){if(r.organization_id!==capture.organizationId||typeof r.id!=='string'||seen.has(r.id))throw Error('foreign_or_duplicate_protection_record');seen.add(r.id);const id=String(r.lead_id);map.set(id,[...(map.get(id)??[]),r])}return map}
const calendars=group(meetings.rows),taskMap=group(tasks.rows)
if(meetings.rows.some(m=>!coverage.has(String(m.lead_id))))throw Error('foreign_meeting_scope')
const qa=JSON.parse(await readFile(resolve(directory,'../../milestone2/qa-assignee.json'),'utf8')) as {close_user_id:string;display_name:string}
if(roster.rows.filter(r=>r.provider_user_id===qa.close_user_id&&r.status==='active').length!==1)throw Error('active_qa_identity_required')
const value=(lead:Row,key:string)=>fieldValue(lead,key)??null
const relevant=(lead:Row)=>[value(lead,OWNER),value(lead,SINCE),value(lead,capture.exclusionFieldId)]
const rows=end.rows.sort((a,b)=>String(a.id).localeCompare(String(b.id))).map(lead=>{
 const id=String(lead.id),owner=value(lead,OWNER),p=owners.get(id),old=older.get(id),prior=previous.get(id)
 if(lead.organization_id!==capture.organizationId||typeof owner!=='string'||!capture.closerIds.includes(owner))throw Error('foreign_lead_or_owner')
 const leadStable=!!prior&&hash(relevant(prior))===hash(relevant(lead))
 const ownershipStable=!!p&&!!old&&p.owner_id===owner&&['owner_id','event_id','since_at'].every(k=>p[k]===old[k])
 const stable=leadStable&&ownershipStable
 const ownMeetings=calendars.get(id)??[]
 const clock=resolveFirstCallClock({organizationId:capture.organizationId,leadId:id,ownerId:owner,ownershipEventId:String(p?.event_id??''),assignedAt:stamp(p?.since_at)??'',closerIds:capture.closerIds,meetings:ownMeetings,complete:stable&&meetings.complete&&coverage.has(id),asOf:capture.asOf})
 const basis=clock.state==='verified'?'first_scheduled_meeting_including_canceled':clock.state==='awaiting_first_booking'&&stable?'continuous_ownership_no_first_booking':'unresolved'
 const anchor=basis==='first_scheduled_meeting_including_canceled'?clock.scheduledAt:basis==='continuous_ownership_no_first_booking'?stamp(p?.since_at):null
 const decision=initialWaveDecision({since:anchor,manualExclusion:value(lead,capture.exclusionFieldId),meetings:ownMeetings,tasks:taskMap.get(id)??[],meetingsComplete:meetings.complete&&coverage.has(id),tasksComplete:tasks.complete,stable:leadStable,asOf:capture.asOf})
 const pin=proof.pins.find(r=>r.lead_id===id&&r.owner_event_id===p?.event_id&&typeof r.first_call_activity_id==='string')
 const current=value(lead,SINCE),needsDateCorrection=clock.state==='verified'&&stamp(current)!==anchor
 return {leadId:id,name:lead.display_name,ownerId:owner,ownerName:names.get(owner)??owner,currentOwnedSince:current,
  clockBasis:basis,clockAnchor:anchor,clockState:clock.state,clockVersion:FIRST_CALL_CLOCK_VERSION,firstMeetingId:clock.activityId,
  firstMeetingStatus:ownMeetings.find(m=>m.id===clock.activityId)?.status??null,genuineAssignedAt:stamp(p?.since_at),ownershipEventId:p?.event_id??null,
  ...decision,issues:[...new Set([...decision.issues.map(s=>s==='owned_since_missing_or_invalid'?'clock_anchor_unresolved':s),...(basis==='unresolved'?clock.reasons:[]),...(!ownershipStable&&p&&old?['ownership_stint_changed_during_capture']:[])])],
  manualExclusion:value(lead,capture.exclusionFieldId),needsDateCorrection,
  storedPinConflict:!!pin&&clock.state==='verified'&&pin.first_call_activity_id!==clock.activityId,
  proposedDateCorrection:needsDateCorrection?{leadId:id,ownerId:owner,fieldId:SINCE,before:current,after:anchor,firstMeetingId:clock.activityId,approved:false}:null,
  qaRep:qa.display_name,releaseExecutable:false}
})
const candidates=rows.filter(r=>r.decision==='candidate'),excluded=rows.filter(r=>r.decision==='excluded'),unresolved=rows.filter(r=>r.decision==='unresolved')
const counts=(values:string[])=>Object.fromEntries([...new Set(values)].sort().map(k=>[k,values.filter(s=>s===k).length]))
const bucket=(days:number|null)=>days===null?'unresolved':days<30?'under30':days<60?'30-59':days<90?'60-89':days<180?'90-179':'180+'
const summary={asOf:capture.asOf,policy:FIRST_CALL_CLOCK_VERSION,currentCloserLeads:rows.length,candidates:candidates.length,excluded:excluded.length,unresolved:unresolved.length,
 candidateClockBasis:counts(candidates.map(r=>r.clockBasis)),candidateAgeBuckets:counts(candidates.map(r=>bucket(r.ageDays))),candidatesByCloser:counts(candidates.map(r=>r.ownerName)),
 exclusionCountsOverlapping:counts(excluded.flatMap(r=>r.reasons)),unresolvedEvidence:counts(unresolved.flatMap(r=>r.issues)),
 manualExclusions:rows.filter(r=>r.manualExclusion==='Yes').map(r=>({leadId:r.leadId,name:r.name,owner:r.ownerName,decision:r.decision})),
 recordedDateCorrectionsAcrossCohort:rows.filter(r=>r.needsDateCorrection).length,candidateRecordedDateCorrections:candidates.filter(r=>r.needsDateCorrection).length,
 storedPinConflictsAcrossCohort:rows.filter(r=>r.storedPinConflict).length,candidateStoredPinConflicts:candidates.filter(r=>r.storedPinConflict).length,
 meetingObjectsRead:meetings.rows.length,futureTaskObjectsRead:tasks.rows.length,qaRep:qa.display_name,productionWrites:0,releaseActivation:false,
 scope:'Read-only full-list refresh and protection recheck. The pending 466-date packet was not applied.',
 rules:'Current-stint first scheduled meeting including canceled bookings; verified continuous-ownership fallback if no booking. Exclude under30, upcoming/in-progress non-canceled meeting, future incomplete task, manual Yes.',
 evidenceLimits:['Close reads are not atomic; refresh before approved execution.','Stored pin conflicts are integration gates, not extra business exclusions.','No status, deal, source or legacy override exclusions added.','No immutable ledger or event-history query/mutation.']}
const write=(name:string,v:unknown)=>writeFile(join(directory,name),JSON.stringify(v,null,2)+'\n',{flag:'wx',mode:0o600})
await write('screening.json',rows);await write('candidates.json',candidates);await write('summary.json',summary)
await write('date-corrections-proposed.json',rows.flatMap(r=>r.proposedDateCorrection?[r.proposedDateCorrection]:[]))
const cell=(v:unknown)=>{let s=String(v??'');if(/^[=+@-]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"'}
const columns=['leadId','name','ownerName','decision','clockBasis','clockAnchor','ageDays','currentOwnedSince','firstMeetingStatus','manualExclusion','meetingIds','taskIds','reasons','issues','needsDateCorrection','storedPinConflict'] as const
await writeFile(join(directory,'screening.csv'),[columns.join(','),...rows.map(r=>columns.map(k=>cell(Array.isArray(r[k])?(r[k] as string[]).join(';'):r[k])).join(','))].join('\n')+'\n',{flag:'wx',mode:0o600})
const esc=(v:unknown)=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
await writeFile(join(directory,'preview.html'),`<!doctype html><html lang="en"><meta charset="utf-8"><title>Initial release — full V2 refresh</title><style>body{font:15px system-ui;margin:36px}pre{white-space:pre-wrap;background:#f4f6f8;padding:16px}table{border-collapse:collapse;width:100%}td,th{text-align:left;padding:9px;border-bottom:1px solid #ddd}</style><h1>Full V2 release-list refresh</h1><p>No dates or releases changed. QA: ${esc(qa.display_name)}. ${esc(capture.asOf)}.</p><h2>${candidates.length} candidates · ${excluded.length} excluded · ${unresolved.length} unresolved</h2><pre>${esc(JSON.stringify(summary,null,2))}</pre><table><tr><th>Lead</th><th>Closer</th><th>Decision</th><th>Clock basis/date</th><th>Days</th><th>Reasons / evidence</th></tr>${rows.map(r=>`<tr><td>${esc(r.name)}</td><td>${esc(r.ownerName)}</td><td>${esc(r.decision)}</td><td>${esc(r.clockBasis)}<br>${esc(r.clockAnchor)}</td><td>${r.ageDays?.toFixed(1)??''}</td><td>${esc([...r.reasons,...r.issues].join(', '))}</td></tr>`).join('')}</table>`,{flag:'wx',mode:0o600})
const files=['screening.json','candidates.json','summary.json','date-corrections-proposed.json','screening.csv','preview.html']
await write('preview-manifest.json',{productionWrites:0,policy:FIRST_CALL_CLOCK_VERSION,captureManifestSha256:sha(await readFile(join(directory,'capture-manifest.json'))),files:Object.fromEntries(await Promise.all(files.map(async name=>[name,sha(await readFile(join(directory,name)))]))),sourceFiles:Object.fromEntries(await Promise.all(['src/release/firstCallClock.ts','audit/initial_wave_policy.ts','audit/analyze_initial_wave_v2.ts'].map(async name=>[name,sha(await readFile(resolve(directory,'../..',name)))])))})
console.log(JSON.stringify(summary,null,2))
