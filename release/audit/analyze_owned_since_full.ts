import { readFile, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { createHash } from 'node:crypto'
import { resolveFirstCallClock, type FirstCallClock } from '../src/release/firstCallClock.js'
import { hasVerifiedAssignment, evaluateRelease, type OwnershipProof, type ReleasePolicy } from '../src/release/releasePolicy.js'
import { fieldValue, utcTimestamp } from '../src/ownership/ownerSincePolicy.js'

type Row = Record<string, unknown>
interface Lead extends Row { id: string; organization_id: string; date_created: string; status_id: string; display_name: string }
interface Roster { provider_user_id: string; display_name: string; status: string; sales_team_lane: number }
interface Coverage { lead_ids: string[]; classification_sha256: string }
interface Baseline { companyId: string; organizationId: string; started_at: string; counts: Record<string, number>;
  closerIds: string[]; roster: Roster[]; prior_ownership_evidence: string; prior_ownership_evidence_sha256: string;
  statuses: { opportunity: { data: Row[] }; lead: { data: Row[] } } }
const OWNER='cf_gOfS9pFwext58oberEegLyix8hZzeHrxhCZOVh3P3rd'
const SINCE='cf_2tuoNM0K9ND9na49hMsj02KI7732MuKSiFX2thJuIgU'
const BATCH='cf_IruzyS5PO4dZsOKGQSYb4r7PhOEpw1C82FN17ZlmkQy'
const WINDOW=30*86400_000
const text=(value:unknown):string|null=>typeof value==='string'?value:null
const iso=(value:unknown):string|null=>{ try{return typeof value==='string'?utcTimestamp(value.replace(' ','T')):null}catch{return null} }
const json=async <T>(path:string):Promise<T>=>JSON.parse(await readFile(path,'utf8')) as T
const lines=async <T>(path:string):Promise<T[]> => (await readFile(path,'utf8')).split('\n').filter(Boolean).map(line=>JSON.parse(line) as T)
const hash=(bytes:string|Buffer)=>createHash('sha256').update(bytes).digest('hex')
const bump=(counts:Record<string,number>,key:string)=>{counts[key]=(counts[key]??0)+1}
const groups=(rows:Row[])=>{const map=new Map<string,Row[]>();for(const row of rows){const key=String(row.lead_id);map.set(key,[...(map.get(key)??[]),row])}return map}
const csv=(rows:Record<string,unknown>[],columns:string[])=>[columns,...rows.map(row=>columns.map(key=>row[key]))]
  .map(row=>row.map(value=>{let cell=typeof value==='object'&&value!==null?JSON.stringify(value):String(value??'');
    if(/^[=+@-]/.test(cell))cell="'"+cell;return '"'+cell.replaceAll('"','""')+'"'}).join(',')).join('\n')+'\n'

const directory=resolve(process.argv[2]??'')
if(!process.argv[2])throw new Error('saved_full_audit_directory_required')
const baseline=await json<Baseline>(join(directory,'baseline.json'))
const inventory=await json<{captured:number;started_at:string;count_mismatch_partitions:number}>(join(directory,'inventory.json'))
const initial=await lines<Lead>(join(directory,'leads.jsonl'))
const delta=await json<{rows:Lead[];finished_at:string;final_owner_or_since_count:number;final_closer_count:number;
  native_count_discrepancy:{count_gap:number;closer_scope_affected:boolean};all_leads_created_before_cutoff:number}>(join(directory,'close-reconciled.json'))
const controls=await json<{identity:Row;proofs:Row[];pins:Row[]}>(join(directory,'steeltrap-current-ownership.json'))
const supplement=await json<{captured_at:string;ownership_changes:Row[];unfinished_leads:Row[];serving_ownership:Row[];serving_error:string|null}>(join(directory,'steeltrap-final-supplement.json'))
const closingProof=await json<{captured_at:string;ownership_changes:Row[];unfinished_leads:Row[]}>(join(directory,'steeltrap-ownership-closing.json'))
const coverage=await json<Coverage>(join(directory,'details-coverage.json'))
const extra=await json<Coverage & {finished_at:string}>(join(directory,'closing-details-coverage.json'))
const opportunityCoverage=await json<{lead_ids:string[];complete:boolean}>(join(directory,'opportunity-coverage.json'))
if(coverage.classification_sha256!==extra.classification_sha256)throw new Error('classification_changed_during_audit')
const priorBytes=await readFile(baseline.prior_ownership_evidence)
if(hash(priorBytes)!==baseline.prior_ownership_evidence_sha256)throw new Error('prior_ownership_source_hash_changed')
const prior=new Map((JSON.parse(priorBytes.toString()) as Row[]).map(row=>[String(row.leadId),row]))
const leads=new Map(initial.map(lead=>[lead.id,lead]))
const original=new Map(initial.map(lead=>[lead.id,lead]))
for(const lead of delta.rows)leads.set(lead.id,lead)
for(const [id,lead] of leads)if(fieldValue(lead,OWNER)==null&&fieldValue(lead,SINCE)==null)leads.delete(id)
if(initial.length!==inventory.captured||new Set(initial.map(row=>row.id)).size!==initial.length)throw new Error('census_duplicate_or_count_mismatch')
const countGap=delta.final_owner_or_since_count-leads.size
if(countGap!==delta.native_count_discrepancy.count_gap||countGap!==1||delta.native_count_discrepancy.closer_scope_affected)
  throw new Error('final_census_has_unexplained_discrepancy')
const closerIds=new Set(baseline.closerIds)
const closerLeads=[...leads.values()].filter(row=>closerIds.has(String(fieldValue(row,OWNER))))
if(closerLeads.length!==delta.final_closer_count)throw new Error('final_closer_census_not_reconciled')
const replaced=new Set(extra.lead_ids)
const meetings=groups([...(await lines<Row>(join(directory,'meetings.jsonl'))).filter(row=>!replaced.has(String(row.lead_id))),
  ...await lines<Row>(join(directory,'closing-meetings.jsonl'))])
const deals=groups([...(await lines<Row>(join(directory,'native-opportunities.jsonl'))).filter(row=>!replaced.has(String(row.lead_id))),
  ...await lines<Row>(join(directory,'closing-opportunities.jsonl'))])
const covered=new Set([...coverage.lead_ids,...extra.lead_ids])
if(closerLeads.some(row=>!covered.has(row.id)))throw new Error('closer_calendar_or_deal_coverage_incomplete')
const dealCovered=new Set([...opportunityCoverage.lead_ids,...extra.lead_ids])
if(!opportunityCoverage.complete||closerLeads.some(row=>!dealCovered.has(row.id)))throw new Error('native_deal_coverage_incomplete')
const ownership=new Map(controls.proofs.map(row=>[String(row.lead_id),row]))
for(const row of supplement.ownership_changes)ownership.set(String(row.lead_id),row)
for(const row of closingProof.ownership_changes)ownership.set(String(row.lead_id),row)
const unfinished=new Set(closingProof.unfinished_leads.map(row=>String(row.lead_id)))
const pins=new Map(controls.pins.map(row=>[String(row.lead_id),row]))
const serving=new Map(supplement.serving_ownership.map(row=>[String(row.lead_id),row]))
const names=new Map(baseline.roster.map(row=>[row.provider_user_id,row.display_name]))
const statusTypes=new Map(baseline.statuses.opportunity.data.map(row=>[String(row.id),String(row.type)]))
const policyBase=await json<{eligibility:ReleasePolicy}>(resolve(directory,'../../milestone2/policy.example.json'))
const policy={...policyBase.eligibility,closerIds:baseline.closerIds}
const asOf=[delta.finished_at,closingProof.captured_at,extra.finished_at].sort().at(-1)!
const now=Date.parse(asOf)
const summary:Record<string,unknown>={asOf,scope:'Full date census; first-call comparison for active Lane 1 closer ownership only',
  nativeCountsAtStart:baseline.counts,censusAtFinish:leads.size,closerLeadsAtFinish:closerLeads.length,
  coveredCloserLeads:closerLeads.length,readOnly:true,productionWrites:0,releaseAdmissions:0,ledgerMutations:0,
  priorOwnershipEvidenceReused:true,historyScansRepeated:0,inventoryCountMismatchPartitions:inventory.count_mismatch_partitions,
  servingSupplementRows:supplement.serving_ownership.length,servingSupplementError:supplement.serving_error}
summary.nativeClosingDatePopulationCount=delta.final_owner_or_since_count
summary.nativeCountDiscrepancy=delta.native_count_discrepancy
summary.allLeadsCreatedBeforeCutoff=delta.all_leads_created_before_cutoff
summary.closerCensusReconciled=true
summary.fullDateCensusCountReconciled=false
const censusCounts:Record<string,number>={},clockStates:Record<string,number>={},actions:Record<string,number>={},reasons:Record<string,number>={}
const sourceCounts:Record<string,number>={},protectionCounts:Record<string,number>={},ownerCounts:Record<string,number>={}
const census:Record<string,unknown>[]=[]
const rows:Record<string,unknown>[]=[]
const proposals:Record<string,unknown>[]=[]
for(const lead of [...leads.values()].sort((a,b)=>a.id.localeCompare(b.id))){
  if(lead.organization_id!==baseline.organizationId)throw new Error('foreign_audit_lead')
  const owner=text(fieldValue(lead,OWNER)),value=fieldValue(lead,SINCE),current=iso(value)
  const proof=ownership.get(lead.id)
  const assigned=iso(proof?.since_at)
  const verified=iso(proof?.verified_at)
  const ownershipProof:OwnershipProof|null=proof?{ownerId:text(proof.owner_id),eventId:String(proof.event_id),sinceAt:assigned,verifiedAt:verified}:null
  const validAssignment=hasVerifiedAssignment({ownerId:owner,createdAt:lead.date_created,ownershipProof},asOf)&&!unfinished.has(lead.id)
  const isCloser=owner!==null&&closerIds.has(owner)
  const source=prior.get(lead.id)
  let provenance='not_in_prior_audit'
  const sourceEvent=source?.selectedSource==='close'?(source.closeEvidence as Row|undefined)?.eventId:
    (source?.steeltrapEvidence as Row|undefined)?.provider_event_id
  if(source)provenance=['close','steeltrap'].includes(String(source.selectedSource))&&assigned!==null&&
    source.ownerId===owner&&sourceEvent===proof?.event_id&&iso(source.proposedSince)===assigned?
    'reused_prior_'+String(source.selectedSource):source.selectedSource==='unresolved'?
      'prior_audit_already_unresolved':'changed_or_unresolved_since_prior_audit'
  bump(sourceCounts,provenance)
  bump(ownerCounts,owner??'unowned')
  const censusIssues:string[]=[]
  if(value!=null&&!current)censusIssues.push('invalid_date')
  if(!owner&&value!=null)censusIssues.push('unowned_with_date')
  if(owner&&value==null)censusIssues.push('owned_with_blank_date')
  if(current&&Date.parse(current)<Date.parse(lead.date_created))censusIssues.push('date_before_lead_creation')
  if(owner&&!validAssignment)censusIssues.push('current_assignment_not_verified')
  if(current&&assigned&&current===assigned)bump(censusCounts,'current_date_matches_genuine_assignment')
  if(current&&assigned&&current!==assigned)bump(censusCounts,'current_date_differs_from_genuine_assignment')
  for(const issue of censusIssues)bump(censusCounts,issue)
  const common={leadId:lead.id,leadName:lead.display_name,ownerId:owner,ownerName:owner?names.get(owner)??owner:'Unowned',
    statusId:lead.status_id,statusLabel:text(lead.status_label),isActiveCloser:isCloser,currentOwnedSince:text(value),
    genuineAssignedAt:assigned,ownershipEventId:text(proof?.event_id),assignmentVerified:validAssignment,
    currentDateMatchesAssignment:current!==null&&current===assigned,priorOwnershipProvenance:provenance,censusIssues}
  census.push(common)
  if(!isCloser)continue
  const nativeMeetings=meetings.get(lead.id)??[],nativeDeals=deals.get(lead.id)??[]
  const persistedPin=pins.get(lead.id)
  const clock:FirstCallClock=resolveFirstCallClock({organizationId:baseline.organizationId,leadId:lead.id,
    ownerId:owner!,ownershipEventId:String(proof?.event_id??''),assignedAt:assigned??'',
    closerIds:baseline.closerIds,meetings:nativeMeetings,complete:covered.has(lead.id),asOf,
    pinned:persistedPin?.owner_event_id===proof?.event_id&&typeof persistedPin?.first_call_activity_id==='string'?
      {ownershipEventId:String(proof!.event_id),activityId:persistedPin.first_call_activity_id}:undefined})
  bump(clockStates,clock.state)
  const typedDeals=nativeDeals.map(deal=>{
    const type=statusTypes.get(String(deal.status_id))
    const state=deal.status_id==='stat_ZA4DFlp3JeGCpqLVoQxIEGfd3WNxAqdM5RrHQrzrpm6'?'won':
      ['active','lost','won'].includes(type??'')&&deal.status_type===type?type!:'unknown'
    return {id:String(deal.id),leadId:String(deal.lead_id),ownerId:text(deal.user_id),pipelineId:String(deal.pipeline_id??''),
      statusId:String(deal.status_id),statusType:state as 'active'|'lost'|'won'|'unknown'}
  })
  const protections=evaluateRelease({leadId:lead.id,ownerId:owner,sinceAt:current,createdAt:lead.date_created,statusId:lead.status_id,
    ownershipProof,deals:typedDeals,meetings:nativeMeetings.map(meeting=>({id:String(meeting.id),leadId:lead.id,
      startsAt:text(meeting.starts_at),endsAt:text(meeting.ends_at),status:String(meeting.status),source:text(meeting.source)})),
    dealsComplete:true,meetingsComplete:true,stable:true,manualLost:{state:'unverified'},exception:{state:'unknown'},
    existingOverride:false,readErrors:[]},policy,asOf)
  const protectionReasons=protections.blockedReasons.filter(reason=>reason!=='ownership_under_30_days')
  for(const reason of protectionReasons)bump(protectionCounts,reason)
  const held:string[]=[]
  if(!validAssignment)held.push('current_ownership_stint_not_verified')
  if(clock.state==='unknown')held.push(...clock.reasons)
  if(String(fieldValue(lead,BATCH)??'').includes('STH1'))held.push('existing_workflow_hold_marker')
  if(value!=null&&!current)held.push('existing_date_invalid')
  if(typedDeals.some(deal=>deal.statusType==='unknown'))held.push('deal_protection_status_unverified')
  const first=original.get(lead.id)
  if(first&&(fieldValue(first,OWNER)!==owner||fieldValue(first,SINCE)!==value))held.push('ownership_or_date_changed_during_audit')
  const protectedRecord=protectionReasons.some(reason=>['won_deal','protected_lead_status'].includes(reason))
  const expected=clock.scheduledAt
  let action='already_correct'
  if(protectedRecord)action='preserve_protected'
  else if(held.length)action='hold_for_review'
  else if(current===expected)action=expected===null?'already_unset_waiting':'already_correct'
  else if(expected===null)action='unset_clock_until_first_call_or_replacement'
  else action=current===null?'populate_first_call_date':'replace_assignment_date_with_first_call_date'
  bump(actions,action)
  for(const reason of [...new Set([...held,...clock.reasons])])bump(reasons,reason)
  const oldDue=current!==null&&Date.parse(current)+WINDOW<=now
  const businessDue=validAssignment&&clock.state==='verified'&&clock.thirtyDaysReached
  const appointmentTypes:Record<string,number>={}
  for(const meeting of nativeMeetings)bump(appointmentTypes,String(meeting.salesCallTier??'unclassified_or_excluded'))
  const dashboard=serving.get(lead.id)
  const row={...common,clockState:clock.state,proposedOwnedSince:expected,firstCallActivityId:clock.activityId,
    releaseAt:clock.releaseAt,oldFieldClockThirtyDaysReached:oldDue,firstCallClockThirtyDaysReached:businessDue,
    dateAction:action,heldReasons:[...new Set(held)],clockReasons:clock.reasons,protectionReasons,
    targetDealId:protections.targetDealId,meetingCount:nativeMeetings.length,dealCount:nativeDeals.length,appointmentTypes,
    firstCallEvidenceDigest:clock.evidenceSha256,clockPolicyVersion:clock.version,
    leadWideFirstSalesCallDate:fieldValue(lead,'cf_LFdYEQ6bsgp49YjZzefypDmdVx8iwuakWDSLPLpVrBq')??null,
    steeltrapServingOwnership:dashboard?.ownership??null,steeltrapServingGeneratedAt:dashboard?.generated_at??null,
    meetings:nativeMeetings.map(meeting=>({id:meeting.id,title:meeting.title,status:meeting.status,startsAt:meeting.starts_at,
      sourceRevision:meeting.date_updated,users:meeting.users,tier:meeting.salesCallTier,providerEvent:meeting.provider_calendar_event_id})),
    executable:false}
  rows.push(row)
  if(['unset_clock_until_first_call_or_replacement','populate_first_call_date','replace_assignment_date_with_first_call_date'].includes(action))
    proposals.push({leadId:lead.id,leadName:lead.display_name,ownerId:owner,ownerName:common.ownerName,fieldId:SINCE,
      fieldName:'Current Owner Since',before:value??null,after:expected,action,genuineAssignedAt:assigned,
      ownershipEventId:proof?.event_id,firstCallActivityId:clock.activityId,clockState:clock.state,
      firstCallEvidenceDigest:clock.evidenceSha256,releaseAt:clock.releaseAt,executable:false})
}
summary.censusIssues=censusCounts;summary.clockStates=clockStates;summary.dateActions=actions
summary.heldReasonCounts=reasons;summary.protectionCounts=protectionCounts;summary.assignmentSourceCounts=sourceCounts
summary.ownerCounts=ownerCounts;summary.proposedDateCorrections=proposals.length
summary.clockOnlyDue={oldFieldBasis:rows.filter(row=>row.oldFieldClockThirtyDaysReached).length,
  verifiedFirstCallBasis:rows.filter(row=>row.firstCallClockThirtyDaysReached).length,
  oldDueButVerifiedFirstCallNotDue:rows.filter(row=>row.oldFieldClockThirtyDaysReached&&row.clockState==='verified'&&!row.firstCallClockThirtyDaysReached).length,
  oldDueButClockUnknownOrUnset:rows.filter(row=>row.oldFieldClockThirtyDaysReached&&row.clockState!=='verified').length}
const perCloser=baseline.roster.filter(rep=>closerIds.has(rep.provider_user_id)).map(rep=>{
  const owned=rows.filter(row=>row.ownerId===rep.provider_user_id),counts:Record<string,number>={}
  for(const row of owned)bump(counts,String(row.dateAction))
  return {name:rep.display_name,ownerId:rep.provider_user_id,leads:owned.length,dateActions:counts,
    firstCallDatesVerified:owned.filter(row=>row.assignmentVerified&&row.clockState==='verified').length,
    firstCallClockThirtyDaysReached:owned.filter(row=>row.firstCallClockThirtyDaysReached).length}
})
summary.perCloser=perCloser
const write=async(name:string,value:unknown)=>writeFile(join(directory,name),JSON.stringify(value,null,2)+'\n',{flag:'wx'})
await write('audit-summary.json',summary)
await write('closer-date-audit.json',rows)
await write('proposed-date-corrections.json',{scope:'read_only_audit_not_an_approved_write_cohort',fieldId:SINCE,
  sourceAsOf:asOf,proposals,executableChanges:[],backlogAdmissions:[],productionWrites:0})
await writeFile(join(directory,'all-owner-date-census.csv'),csv(census,Object.keys(census[0])),{flag:'wx'})
await writeFile(join(directory,'closer-date-audit.csv'),csv(rows,['leadId','leadName','ownerName','statusLabel','currentOwnedSince',
  'genuineAssignedAt','ownershipEventId','assignmentVerified','priorOwnershipProvenance','clockState','proposedOwnedSince',
  'firstCallActivityId','releaseAt','dateAction','heldReasons','clockReasons','protectionReasons','targetDealId',
  'oldFieldClockThirtyDaysReached','firstCallClockThirtyDaysReached','meetingCount','dealCount','executable']),{flag:'wx'})
console.log(JSON.stringify({census:leads.size,closerLeads:rows.length,actions,clockStates,proposedDateCorrections:proposals.length,
  productionWrites:0,executableReleases:0}))
