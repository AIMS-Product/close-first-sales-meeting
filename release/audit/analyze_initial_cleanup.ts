/** Offline preview: current Close capture plus mutable SteelTrap ownership proof. */
import { readFile, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { createHash } from 'node:crypto'
import { fieldValue, utcTimestamp } from '../src/ownership/ownerSincePolicy.js'
import { resolveFirstCallClock } from '../src/release/firstCallClock.js'
import { evaluateRelease, hasVerifiedAssignment, type OwnershipProof, type ReleasePolicy } from '../src/release/releasePolicy.js'
import { planAdmission, type AdmissionPolicy, type AdmissionSnapshot } from '../src/release/qaAdmission.js'
import { readQaSources, representedPerson } from '../src/release/qaSource.js'
import { initialCleanupClock, futureTaskProtection } from './initial_cleanup_policy.js'

type Row = Record<string, unknown>
type Lead = Row & { id: string; organization_id: string; date_created: string; status_id: string; opportunities: Row[] }
interface Roster { provider_user_id: string; display_name: string; status: string; sales_team_lane: number }
interface Ownership { identity: { read_only: string; captured_at: string }; proofs: Row[]; pending: Row[]; pins: Row[];
  scan: { scanned_through: string }[]; roster: Roster[]; shared_control_schema_present: boolean }
interface TaskCapture { rows: Row[]; complete: boolean; date_on_or_after: string; finished_at: string }
const OWNER='cf_gOfS9pFwext58oberEegLyix8hZzeHrxhCZOVh3P3rd'
const SINCE='cf_2tuoNM0K9ND9na49hMsj02KI7732MuKSiFX2thJuIgU'
const BATCH='cf_IruzyS5PO4dZsOKGQSYb4r7PhOEpw1C82FN17ZlmkQy'
const OVERRIDE='cf_6PnYz6aaAkLzHMU3Faxz7kFurBEfadqlfGiBgfhjaVC'
const text=(value:unknown):string|null=>typeof value==='string'?value:null
const iso=(value:unknown):string|null=>{try{return typeof value==='string'?utcTimestamp(value.replace(' ','T')):null}catch{return null}}
const json=async<T>(path:string):Promise<T>=>JSON.parse(await readFile(path,'utf8')) as T
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const counts=(values:string[])=>Object.fromEntries([...new Set(values)].sort().map(key=>[key,values.filter(value=>value===key).length]))
const group=(rows:Row[])=>{const result=new Map<string,Row[]>();for(const row of rows){const key=String(row.lead_id);result.set(key,[...(result.get(key)??[]),row])}return result}
const directory=resolve(process.argv[2]??'')
if(!process.argv[2])throw new Error('saved_initial_cleanup_capture_required')
const capture=await json<{companyId:string;organizationId:string;closerIds:string[];calendar_closer_roster_verified:boolean;prior_audit:string}>(join(directory,'capture.json'))
const before=await json<{rows:Lead[]}>(join(directory,'leads-start.json'))
const after=await json<{rows:Lead[];finished_at:string;native_count_before:number;native_count_after:number}>(join(directory,'leads-final.json'))
const ownershipStart=await json<Ownership>(join(directory,'ownership-start.json'))
const ownership=await json<Ownership>(join(directory,'ownership-final.json'))
const coverage=await json<{lead_ids:string[];complete:boolean}>(join(directory,'calendar-coverage.json'))
const tasksStart=await json<TaskCapture>(join(directory,'tasks-start.json'))
const tasks=await json<TaskCapture>(join(directory,'tasks-final.json'))
const statuses=await json<{lead:{data:Row[]};opportunity:{data:Row[]}}>(join(directory,'statuses.json'))
const configured=await json<AdmissionPolicy>(resolve(directory,'../../milestone2/policy.example.json'))
if(ownership.identity.read_only!=='on'||!tasks.complete||!tasksStart.complete||!coverage.complete||!capture.calendar_closer_roster_verified)
  throw new Error('complete_read_only_current_sources_required')
if(after.rows.length!==after.native_count_before||after.rows.length!==after.native_count_after||
  new Set(after.rows.map(row=>row.id)).size!==after.rows.length)throw new Error('closer_census_not_reconciled')
const rosterClosers=ownership.roster.filter(rep=>rep.status==='active'&&rep.sales_team_lane===1).map(rep=>rep.provider_user_id).sort()
if(JSON.stringify(rosterClosers)!==JSON.stringify([...capture.closerIds].sort()))throw new Error('closer_roster_changed')
const qa=ownership.roster.filter(rep=>rep.provider_user_id===configured.qaRepId&&rep.status==='active')
if(qa.length!==1)throw new Error('designated_qa_account_not_verified')
const asOf=[after.finished_at,iso(ownership.identity.captured_at)!,tasks.finished_at].sort().at(-1)!
const now=Date.parse(asOf)
const policy:ReleasePolicy={...configured.eligibility,closerIds:capture.closerIds}
const admissionPolicy={...configured,eligibility:policy}
const proofs=new Map(ownership.proofs.map(row=>[String(row.lead_id),row]))
const oldProofs=new Map(ownershipStart.proofs.map(row=>[String(row.lead_id),row]))
const pending=new Set(ownership.pending.map(row=>String(row.lead_id)))
const pins=new Map(ownership.pins.map(row=>[String(row.lead_id),row]))
const original=new Map(before.rows.map(row=>[row.id,row]))
const covered=new Set(coverage.lead_ids)
const nativeMeetings=group((await readFile(join(directory,'meetings.jsonl'),'utf8')).split('\n').filter(Boolean).map(line=>JSON.parse(line) as Row))
const nativeTasks=group(tasks.rows)
const typeByStatus=new Map(statuses.opportunity.data.map(row=>[String(row.id),String(row.type)]))
const nameByOwner=new Map(ownership.roster.map(row=>[row.provider_user_id,row.display_name]))
const taskChanges=new Set<string>()
const oldTasks=new Map(tasksStart.rows.map(row=>[String(row.id),row]))
const newTasks=new Map(tasks.rows.map(row=>[String(row.id),row]))
for(const id of new Set([...oldTasks.keys(),...newTasks.keys()])){
  const old=oldTasks.get(id),fresh=newTasks.get(id)
  if(hash(old??null)!==hash(fresh??null)){
    if(old?.lead_id)taskChanges.add(String(old.lead_id))
    if(fresh?.lead_id)taskChanges.add(String(fresh.lead_id))
  }
}
const comparable=(lead:Lead)=>Object.fromEntries(Object.entries(lead)
  .filter(([key])=>!key.startsWith('_cleanup')&&key!=='custom.'+OVERRIDE).sort(([a],[b])=>a.localeCompare(b)))
const rows=after.rows.sort((a,b)=>a.id.localeCompare(b.id)).map(lead=>{
  if(lead.organization_id!==capture.organizationId)throw new Error('foreign_lead')
  const ownerId=text(fieldValue(lead,OWNER)),rawProof=proofs.get(lead.id)
  const proof:OwnershipProof|null=rawProof?{ownerId:text(rawProof.owner_id),eventId:String(rawProof.event_id),
    sinceAt:iso(rawProof.since_at),verifiedAt:iso(rawProof.verified_at)}:null
  const assignmentVerified=hasVerifiedAssignment({ownerId,createdAt:lead.date_created,ownershipProof:proof},asOf)&&!pending.has(lead.id)
  const meetings=nativeMeetings.get(lead.id)??[]
  const pin=pins.get(lead.id)
  const clock=resolveFirstCallClock({organizationId:capture.organizationId,leadId:lead.id,ownerId:ownerId??'',
    ownershipEventId:proof?.eventId??'',assignedAt:proof?.sinceAt??'',closerIds:capture.closerIds,
    meetings,complete:covered.has(lead.id),asOf,
    pinned:pin?.owner_event_id===proof?.eventId&&typeof pin?.first_call_activity_id==='string'?
      {ownershipEventId:proof!.eventId,activityId:pin.first_call_activity_id}:undefined})
  const effective=initialCleanupClock(clock,assignmentVerified?proof!.sinceAt:null)
  const nativeDeals=lead.opportunities
  const deals=nativeDeals.map(deal=>{
    const type=typeByStatus.get(String(deal.status_id))
    return {id:String(deal.id),leadId:String(deal.lead_id),ownerId:text(deal.user_id),pipelineId:String(deal.pipeline_id),
      statusId:String(deal.status_id),statusType:(deal.status_id==='stat_ZA4DFlp3JeGCpqLVoQxIEGfd3WNxAqdM5RrHQrzrpm6'?'won':
        type===deal.status_type&&['active','lost','won'].includes(type??'')?type:'unknown') as 'active'|'lost'|'won'|'unknown'}
  })
  const initial=original.get(lead.id),oldProof=oldProofs.get(lead.id)
  const stable=!!initial&&hash(comparable(initial))===hash(comparable(lead))&&
    ['owner_id','event_id','since_at'].every(key=>oldProof?.[key]===rawProof?.[key])
  // Evaluate the unchanged shared deal/calendar protections against genuine assignment
  // evidence. The agreed hybrid clock is applied separately below; no forged proof.
  const snapshot={leadId:lead.id,ownerId,sinceAt:proof?.sinceAt??null,createdAt:lead.date_created,statusId:lead.status_id,
    ownershipProof:proof,deals,meetings:meetings.map(meeting=>({id:String(meeting.id),leadId:String(meeting.lead_id),
      startsAt:text(meeting.starts_at),endsAt:text(meeting.ends_at),status:String(meeting.status),source:text(meeting.source)})),
    dealsComplete:true,meetingsComplete:covered.has(lead.id),stable,manualLost:{state:'none' as const},
    exception:{state:'unknown' as const},existingOverride:![undefined,null,'','No'].includes(fieldValue(lead,OVERRIDE) as string),readErrors:[]}
  const protection=evaluateRelease(snapshot,policy,asOf)
  const blocked=protection.blockedReasons.filter(reason=>reason!=='ownership_under_30_days')
  const held=protection.unknownReasons.filter(reason=>!['exception_policy_or_evidence_unconfirmed','manual_lost_provenance_unverified'].includes(reason))
  if(!assignmentVerified)held.push('current_ownership_stint_not_verified')
  if(clock.state==='unknown')held.push(...clock.reasons)
  if(clock.state==='awaiting_replacement')held.push('first_call_canceled_waiting_for_replacement')
  if(!effective.anchor)held.push('initial_cleanup_clock_unverified')
  else if(Date.parse(effective.releaseAt!)>now)blocked.push('effective_clock_under_30_days')
  const leadTasks=nativeTasks.get(lead.id)??[]
  for(const task of leadTasks){const reason=futureTaskProtection(task,asOf);if(reason)blocked.push(reason)}
  if(taskChanges.has(lead.id))held.push('tasks_changed_during_capture')
  const batch=text(fieldValue(lead,BATCH))
  if(batch?.includes('STH1'))held.push('existing_workflow_hold_marker')
  if(batch?.includes('STL1'))held.push('already_released_requires_reconciliation')
  const source=readQaSources(lead,configured.sourceFieldId!,configured.originFieldId!)
  const represented=representedPerson(source.originValue)
  const disposition=blocked.length?'blocked':held.length?'held_for_review':'screened_candidate'
  const target=nativeDeals.find(deal=>deal.id===protection.targetDealId)
  const admission:AdmissionSnapshot={release:snapshot,organizationId:capture.organizationId,
    leadRevision:String(lead.date_updated),capturedAt:asOf,sourceValue:source.sourceValue,originValue:source.originValue,
    sourceEvidenceIssues:source.sourceEvidenceIssues,ownershipScanAt:iso(ownership.scan[0]?.scanned_through),
    releaseTag:null,batchValue:batch,holds:null,targetStatusId:text(target?.status_id)}
  const proposed=disposition==='screened_candidate'?planAdmission(admission,admissionPolicy,asOf):null
  return {leadId:lead.id,leadName:String(lead.display_name),ownerId,ownerName:nameByOwner.get(ownerId??'')??ownerId,
    statusId:lead.status_id,statusLabel:lead.status_label,currentOwnedSince:fieldValue(lead,SINCE)??null,
    genuineAssignedAt:proof?.sinceAt??null,ownershipEventId:proof?.eventId??null,assignmentVerified,
    firstCallClock:clock,cleanupClock:effective,ageDays:effective.anchor?(now-Date.parse(effective.anchor))/86400000:null,
    disposition,blockedReasons:[...new Set(blocked)].sort(),heldReasons:[...new Set(held)].sort(),
    targetDealId:protection.targetDealId,sourceValue:source.sourceValue,originValue:source.originValue,
    representedPerson:represented,sourceIssues:source.sourceEvidenceIssues,
    futureTasks:leadTasks.filter(task=>futureTaskProtection(task,asOf)),taskCountInDateWindow:leadTasks.length,
    nativeDeals,meetings:meetings.map(meeting=>({id:meeting.id,title:meeting.title,status:meeting.status,
      startsAt:meeting.starts_at,endsAt:meeting.ends_at,users:meeting.users,salesCallTier:meeting.salesCallTier})),
    currentBatch:batch,proposedChanges:proposed?.changes??[],originalCloserCapture:proposed?{
      storage:'QA admission journal; before any ownership write',originalCloserId:ownerId,
      genuineAssignedAt:proof?.sinceAt,effectiveClock:effective,ownershipEventId:proof?.eventId,
      bookingExcludedCloserIds:ownerId?[ownerId]:[]}:null,
    persistentReleaseMarker:proposed?.persistentReleaseMarker??null,
    hold:proposed?.hold??null,qaDeadline:proposed?.deadline??null,
    activationGates:proposed?.gates??[],executable:false}
})
const candidates=rows.filter(row=>row.disposition==='screened_candidate')
const pilot=[...candidates].sort((a,b)=>Number(!a.representedPerson)-Number(!b.representedPerson)||
  a.cleanupClock.releaseAt!.localeCompare(b.cleanupClock.releaseAt!)||a.leadId.localeCompare(b.leadId)).slice(0,5)
const summary={mode:'read_only_initial_cleanup_preview',version:'first_call_else_verified_continuous_ownership.initial_cleanup.v1',
  authority:'Direct user 2026-10-21: Use first-call date when verified; use continuous ownership age when no first-call booking exists.',
  asOf,companyId:capture.companyId,organizationId:capture.organizationId,evaluated:rows.length,
  dispositions:counts(rows.map(row=>row.disposition)),clockBases:counts(rows.map(row=>row.cleanupClock.basis)),
  candidateClockBases:counts(candidates.map(row=>row.cleanupClock.basis)),
  blockedReasonCounts:counts(rows.flatMap(row=>row.blockedReasons)),heldReasonCounts:counts(rows.flatMap(row=>row.heldReasons)),
  candidateSourceIssues:counts(candidates.flatMap(row=>[...row.sourceIssues,...(!row.representedPerson?['entry_source_missing_or_unmapped']:[])])),
  qaRep:{id:configured.qaRepId,name:qa[0].display_name,active:true},
  tasksRead:tasks.rows.length,taskDateWindowStartsAt:tasks.date_on_or_after,
  taskScope:'All incomplete task types from Chicago day start; dated future tasks block, date-only today also held conservatively. Undated and overdue tasks are outside Joe’s future-task rule.',
  sharedControlSchemaPresent:ownership.shared_control_schema_present,
  sourceInterval:{startedAt:before.rows.map(row=>String(row._cleanup_observed_at)).sort()[0],finishedAt:asOf,atomic:false},
  boundedPilotLeadIds:pilot.map(row=>row.leadId),boundedPilotCount:pilot.length,
  globalGates:['production QA admission disabled; no bulk or pilot release approval',
    'finish deployed date-worker pilot and adapt production admission to this initial-cleanup clock',
    'approve an explicit initial-backlog batch and cutoff; ordinary new-release policy remains unchanged',
    'shared hold storage and competing assigner integration not certified; never clear SMS-rest holds',
    'confirm five-business-day Chicago calendar details and QA absence coverage',
    'resolve per-lead overrides/exceptions with Joe; proposed exception fields/caps remain unapproved',
    'approve exact Lead Batch markers and fresh pre-write task/calendar/deal checks'],
  perCloser:rosterClosers.map(id=>({ownerId:id,name:nameByOwner.get(id),leads:rows.filter(row=>row.ownerId===id).length,
    dispositions:counts(rows.filter(row=>row.ownerId===id).map(row=>row.disposition))})),
  productionWrites:0,ledgerQueries:0,ledgerMutations:0,productionActivation:false,executableChanges:[]}
const write=async(name:string,value:unknown)=>writeFile(join(directory,name),JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600})
await write('preview-summary.json',summary)
await write('screening.json',rows)
await write('bounded-preview.json',{summary,scope:'Five proposed handoffs for review only; not an approved release batch',
  rows:pilot,productionActivation:false,executableChanges:[]})
const columns=['leadId','leadName','ownerName','disposition','currentOwnedSince','genuineAssignedAt','clockBasis','clockAnchor',
  'releaseAt','ageDays','targetDealId','blockedReasons','heldReasons','representedPerson','executable']
const csvRows=rows.map(row=>({...row,clockBasis:row.cleanupClock.basis,clockAnchor:row.cleanupClock.anchor,releaseAt:row.cleanupClock.releaseAt}))
const cell=(value:unknown)=>{let result=typeof value==='object'&&value!==null?JSON.stringify(value):String(value??'');
  if(/^[=+@-]/.test(result))result="'"+result;return '"'+result.replaceAll('"','""')+'"'}
await writeFile(join(directory,'screening.csv'),[columns,...csvRows.map(row=>columns.map(key=>(row as Row)[key]))]
  .map(row=>row.map(cell).join(',')).join('\n')+'\n',{flag:'wx',mode:0o600})
console.log(JSON.stringify({evaluated:rows.length,dispositions:summary.dispositions,candidateClockBases:summary.candidateClockBases,
  boundedPilot:pilot.length,productionWrites:0}))
