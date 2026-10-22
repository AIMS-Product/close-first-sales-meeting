/** Saved-cohort V2 clock preview. No writer or apply mode. */
import {readFile,writeFile} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {createHash} from 'node:crypto'
import {resolveFirstCallClock,FIRST_CALL_CLOCK_VERSION} from '../src/release/firstCallClock.js'
import {fieldValue,utcTimestamp} from '../src/ownership/ownerSincePolicy.js'
type Row=Record<string,unknown>
interface Ownership {rows:Row[];pins:Row[];identity:{read_only:string};roster:{status:string;sales_team_lane:number;provider_user_id:string;display_name:string}[]}
const directory=resolve(process.argv[2]??'')
if(process.argv.length!==3)throw Error('saved_capture_directory_only_no_apply_mode')
const read=async<T>(name:string):Promise<T>=>JSON.parse(await readFile(join(directory,name),'utf8')) as T
const capture=await read<{organizationId:string;leadIds:string[];asOf:string;productionWrites:number}>('capture.json')
const before=await read<Row[]>('leads-start.json'),leads=await read<Row[]>('leads-end.json')
const oldProof=await read<Ownership>('ownership-start.json'),proof=await read<Ownership>('ownership-end.json')
const meetings=await read<{complete:boolean;rows:Row[];lead_ids:string[]}>('meetings.json')
const OWNER='cf_gOfS9pFwext58oberEegLyix8hZzeHrxhCZOVh3P3rd',SINCE='cf_2tuoNM0K9ND9na49hMsj02KI7732MuKSiFX2thJuIgU'
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex')
const original=new Map(before.map(r=>[String(r.id),r])),older=new Map(oldProof.rows.map(r=>[String(r.lead_id),r]))
const current=new Map(proof.rows.map(r=>[String(r.lead_id),r])),pins=new Map(proof.pins.map(r=>[String(r.lead_id),r]))
const grouped=new Map<string,Row[]>()
for(const m of meetings.rows){const id=String(m.lead_id);grouped.set(id,[...(grouped.get(id)??[]),m])}
const closers=(o:Ownership)=>o.roster.filter(r=>r.status==='active'&&r.sales_team_lane===1).map(r=>r.provider_user_id).sort()
const closerIds=closers(proof),names=new Map(proof.roster.map(r=>[r.provider_user_id,r.display_name]))
if(capture.productionWrites!==0||proof.identity.read_only!=='on'||oldProof.identity.read_only!=='on'||hash(closerIds)!==hash(closers(oldProof)))throw Error('read_only_current_roster_required')
if(capture.leadIds.length!==471||new Set(leads.map(r=>r.id)).size!==471||leads.some(r=>!capture.leadIds.includes(String(r.id))))throw Error('exact_cohort_required')
const rows=leads.map(lead=>{
 const id=String(lead.id),owner=fieldValue(lead,OWNER),p=current.get(id),previous=original.get(id),old=older.get(id)
 const stable=lead.organization_id===capture.organizationId&&typeof owner==='string'&&p?.owner_id===owner&&
  !!previous&&hash([fieldValue(previous,OWNER),fieldValue(previous,SINCE)])===hash([owner,fieldValue(lead,SINCE)])&&
  !!old&&['owner_id','event_id','since_at'].every(k=>old[k]===p?.[k])
 const pin=pins.get(id)
 const clock=resolveFirstCallClock({organizationId:capture.organizationId,leadId:id,ownerId:typeof owner==='string'?owner:'',
  ownershipEventId:String(p?.event_id??''),assignedAt:String(p?.since_at??'').replace(' ','T'),closerIds,
  meetings:grouped.get(id)??[],complete:stable&&meetings.complete&&meetings.lead_ids.includes(id),asOf:capture.asOf,
  pinned:pin?.owner_event_id===p?.event_id&&typeof pin?.first_call_activity_id==='string'?{ownershipEventId:String(p!.event_id),activityId:pin.first_call_activity_id}:undefined})
 const selected=(grouped.get(id)??[]).find(m=>m.id===clock.activityId),before=fieldValue(lead,SINCE)??null
 let existing:string|null=null
 try{existing=typeof before==='string'?utcTimestamp(before):null}catch{/* Invalid existing values remain visible in the preview. */}
 const change=stable&&clock.state==='verified'&&clock.scheduledAt!==existing?{leadId:id,ownerId:owner,
  ownerEventId:p!.event_id,assignedAt:p!.since_at,fieldId:SINCE,before,after:clock.scheduledAt,
  firstMeetingId:clock.activityId,clockVersion:FIRST_CALL_CLOCK_VERSION,approved:false}:null
 return {leadId:id,name:lead.display_name,ownerId:owner,ownerName:names.get(String(owner)),stable,clock,
  selectedMeetingStatus:selected?.status??null,selectedMeetingTitle:selected?.title??null,
  ageDays:clock.scheduledAt?(Date.parse(capture.asOf)-Date.parse(clock.scheduledAt))/86400000:null,
  proposedDateChange:change,productionWrites:0,releaseExecutable:false}
})
const counts=(values:string[])=>Object.fromEntries([...new Set(values)].sort().map(k=>[k,values.filter(v=>v===k).length]))
const summary={asOf:capture.asOf,policy:FIRST_CALL_CLOCK_VERSION,evaluated:rows.length,
 resolved:rows.filter(r=>r.clock.state==='verified').length,thirtyDaysReached:rows.filter(r=>r.clock.thirtyDaysReached).length,
 resolvedUnder30:rows.filter(r=>r.clock.state==='verified'&&!r.clock.thirtyDaysReached).length,
 noFirstBooking:rows.filter(r=>r.clock.state==='awaiting_first_booking').length,stillUnresolved:rows.filter(r=>r.clock.state==='unknown').length,
 unresolvedReasons:counts(rows.filter(r=>r.clock.state==='unknown').flatMap(r=>r.clock.reasons)),
 selectedMeetingStatuses:counts(rows.filter(r=>r.clock.state==='verified').map(r=>String(r.selectedMeetingStatus))),
 proposedDateCorrections:rows.filter(r=>r.proposedDateChange).length,productionWrites:0,releaseActivation:false,
 rule:'Earliest scheduled meeting with current closer in current ownership stint; titles/types ignored; canceled bookings count.',
 fallback:'No first meeting: retain approved continuous-ownership fallback for initial-wave screening; do not clear the date.'}
const write=(name:string,value:unknown)=>writeFile(join(directory,name),JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600})
await write('revised-clocks.json',rows);await write('summary.json',summary);await write('date-corrections-proposed.json',rows.flatMap(r=>r.proposedDateChange?[r.proposedDateChange]:[]))
const esc=(v:unknown)=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
await writeFile(join(directory,'preview.html'),`<!doctype html><html lang="en"><meta charset="utf-8"><title>First meeting clock — canceled bookings count</title><style>body{font:16px system-ui;margin:40px}pre{white-space:pre-wrap;background:#f4f6f8;padding:16px}td,th{text-align:left;padding:10px;border-bottom:1px solid #ddd}</style><h1>First meeting clock — canceled bookings count</h1><p>Read-only. No additional dates or QA assignments changed.</p><pre>${esc(JSON.stringify(summary,null,2))}</pre><table><tr><th>Lead</th><th>Closer</th><th>State</th><th>Meeting status</th><th>Proposed date</th><th>Age / evidence</th></tr>${rows.map(r=>`<tr><td>${esc(r.name)}</td><td>${esc(r.ownerName)}</td><td>${esc(r.clock.state)}</td><td>${esc(r.selectedMeetingStatus)}</td><td>${esc(r.clock.scheduledAt)}</td><td>${r.ageDays?.toFixed(1)??''} ${esc(r.clock.reasons.join(', '))}</td></tr>`).join('')}</table>`,{flag:'wx',mode:0o600})
const files=['capture.json','leads-start.json','leads-end.json','ownership-start.json','ownership-end.json','meetings.json','http-trace.json','summary.json','revised-clocks.json','date-corrections-proposed.json','preview.html']
await write('manifest.json',{productionWrites:0,policy:FIRST_CALL_CLOCK_VERSION,files:Object.fromEntries(await Promise.all(files.map(async name=>[name,createHash('sha256').update(await readFile(join(directory,name))).digest('hex')]))),sourceFiles:Object.fromEntries(await Promise.all(['src/release/firstCallClock.ts','audit/preview_revised_first_meetings.ts'].map(async name=>[name,createHash('sha256').update(await readFile(resolve(directory,'../..',name))).digest('hex')])) )})
console.log(JSON.stringify(summary,null,2))
