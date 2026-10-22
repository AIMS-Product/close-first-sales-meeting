import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { fieldValue } from '../src/ownership/ownerSincePolicy.js'
import { planOwnedSinceUpdates } from '../src/release/ownedSinceProjection.js'
import { assertHistoricalBatchApproved, assertHistoricalPlanMatches, type HistoricalDateBatch } from '../src/release/historicalOwnedSinceBatch.js'
import { HISTORICAL_OWNER_WORKER } from '../src/release/historicalOwnedSincePolicy.js'
import type { FirstCallEvidence } from '../src/release/firstCallPreview.js'

const [reviewPath,capturePath]=process.argv.slice(2)
if(!reviewPath||!capturePath)throw new Error('review_and_capture_required')
const root=resolve(reviewPath),source=resolve(capturePath)
const json=async<T>(path:string):Promise<T>=>JSON.parse(await readFile(path,'utf8')) as T
const batch=await json<HistoricalDateBatch>(join(root,'batch.json'))
const raw=await json<FirstCallEvidence>(join(source,'raw.json'))
const native=await json<FirstCallEvidence>(join(root,'native-current/raw.json'))
const capture=await json<{requestedLeadIds:string[]}>(join(source,'capture.json'))
const approval=await json<{enabled:boolean;approvalReference:string|null}>(join(root,'approval.example.json'))
assert.equal(approval.enabled,false);assert.equal(approval.approvalReference,null)
// In-memory technical validation only; this object is never saved as authorization
// and neither the executor nor a provider port is invoked.
assertHistoricalBatchApproved(batch,{enabled:true,approvalReference:'offline_validation_only_not_production_authorization',
  approvedBatchDigest:batch.digest,maximumWrites:batch.corrections.length})
const ids=[...batch.corrections.map(row=>row.plan.leadId),...batch.excluded.map(row=>row.leadId)].sort()
assert.deepEqual(ids,[...capture.requestedLeadIds].sort());assert.equal(new Set(ids).size,ids.length)
const protectedStatuses=new Set(['stat_0oW3iRpVp9z5DJq0cuwI1HgR0XhHAhykEPPIq4TFsxd','stat_U9MI7pqsvIjceTv3pCU7b1EghO8Q83h1HUcL6fGVyi6'])
const statusTypes=new Map(raw.statuses.opportunity.map(row=>[row.id,row.type]))
for(const correction of batch.corrections){
  const plan=correction.plan,row=raw.rows.find(row=>row.lead.id===plan.leadId)!
  assert.deepEqual(row.lead,row.fresh)
  assert.equal(plan.fieldId,HISTORICAL_OWNER_WORKER.sinceFieldId)
  assert.equal(fieldValue(row.lead,raw.fields.owner),plan.ownerId)
  assert.equal(fieldValue(row.lead,raw.fields.since)??null,plan.before)
  assert.equal(row.proof.owner_id,plan.ownerId);assert.equal(row.proof.event_id,plan.ownerEventId)
  assert.equal(Date.parse(String(row.proof.since_at)),Date.parse(plan.assignedAt))
  assert.equal(row.proof.ownership_unfinished,false)
  assert(Date.parse(plan.assignedAt)<Date.parse(HISTORICAL_OWNER_WORKER.startAt))
  assert(Date.parse(plan.assignedAt)>=Date.parse(String(row.lead.date_created)))
  assert(Date.parse(String(row.proof.verified_at))>=Date.parse(plan.assignedAt))
  assert(Date.parse(String(row.proof.verified_at))<=Date.parse(row.capturedAt))
  assert(plan.before===null||Date.parse(plan.before)===Date.parse(plan.assignedAt))
  assert(plan.after!==null&&Date.parse(plan.after)>=Date.parse(plan.assignedAt))
  assert(!protectedStatuses.has(String(row.lead.status_id)))
  assert(!String(fieldValue(row.lead,raw.fields.batch)??'').includes('STH1'))
  assert(!String(fieldValue(row.lead,raw.fields.batch)??'').includes('STL1'))
  assert([undefined,null,'','No'].includes(fieldValue(row.lead,raw.fields.override) as string))
  assert(row.deals.every(deal=>statusTypes.get(deal.status_id)!=='won'&&deal.status_id!=='stat_ZA4DFlp3JeGCpqLVoQxIEGfd3WNxAqdM5RrHQrzrpm6'))
  const first=row.meetings.find(meeting=>meeting.id===plan.firstCallActivityId)!
  assert(first&&['upcoming','in-progress','completed'].includes(String(first.status)))
  assert.equal(Date.parse(String(first.starts_at)),Date.parse(plan.after))
  const attendees=Array.isArray(first.attendees)?first.attendees as {user_id?:unknown}[]:[]
  const users=Array.isArray(first.users)?first.users:[]
  const closers=new Set([...users,...attendees.map(row=>row.user_id)].filter(id=>typeof id==='string'&&raw.closerIds.includes(id)))
  assert.deepEqual([...closers],[plan.ownerId])
}
let nativeMatches=0
for(const row of native.rows){
  const reviewed=batch.corrections.find(item=>item.plan.leadId===row.lead.id)!.plan
  const plan=planOwnedSinceUpdates({...native,rows:[row]},{pilotId:reviewed.pilotId,
    pins:{[reviewed.leadId]:{ownershipEventId:reviewed.ownerEventId,activityId:reviewed.firstCallActivityId!}}})[0]
  assert(plan);assertHistoricalPlanMatches(reviewed,plan);nativeMatches++
}
assert.equal(nativeMatches,5)
const result={scopeValidated:capture.requestedLeadIds.length,proposedCorrections:batch.corrections.length,
  excluded:batch.excluded.length,scopeExpanded:false,nativeExactLeadMatches:nativeMatches,
  allRowChecks:['stable native before values','current genuine owner/event and verified assignment',
    'settled pre-activation ownership','verified first scheduled call and current closer participation',
    'no won/protected leads or hold/override markers','only the existing datetime field; no clears'],
  batchDigest:batch.digest,approvalEnabled:false,executorInvoked:false,productionWrites:0,ledgerMutations:0}
await writeFile(join(root,'validation.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o600})
console.log(JSON.stringify(result))
