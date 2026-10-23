import {describe,it,expect} from 'vitest'
import {cohort,cohortPolicy} from './closerCohortFixtures.js'
import {planCloserCohort} from '../src/release/closerCohort.js'

describe('eight-closer current population planner',()=>{
 it('evaluates more than five records without weakening the original bounded planner',()=>{
  const raw=cohort(24),p=planCloserCohort(raw,cohortPolicy(raw))
  expect(p.summary).toMatchObject({closers:8,evaluated:24,maintenanceReady:24,allDateProposals:24,productionWrites:0,executableReleaseWrites:0})
  expect(new Set(p.candidates.map(c=>c.leadId)).size).toBe(24)
 })
 it('keeps older date differences in a separate baseline packet',()=>{
  const raw=cohort();raw.rows.forEach(r=>r.meetings[0].date_updated='2026-09-21T20:00:00Z')
  const p=planCloserCohort(raw,cohortPolicy(raw))
  expect(p.summary.maintenanceReady).toBe(0);expect(p.summary.baselineDateDifferences).toBe(12)
  expect(p.candidates[0].maintenanceGates).toContain('historical_date_baseline_review_required')
 })
 it('maintains newly assigned stints without importing ownership-age release fallback',()=>{
  const raw=cohort(1);Object.assign(raw.rows[0].proof,{since_at:'2026-10-21T17:00:00Z',verified_at:'2026-10-21T17:00:00Z'})
  raw.rows[0].meetings=[]
  const row=planCloserCohort(raw,cohortPolicy(raw)).candidates[0]
  expect(row.dateState).toBe('ready_for_maintenance');expect(row.datePlan?.after).toBeNull()
  expect(row.releasePlan).toBeNull();expect(row.gates).toContain('no_first_meeting_clock')
 })
 it('counts cancellations and accepts same-ID schedule edits',()=>{
  const raw=cohort(1);raw.rows[0].meetings[0].status='canceled';raw.rows[0].meetings[0].starts_at='2026-10-01T18:00:00Z'
  const row=planCloserCohort(raw,cohortPolicy(raw)).candidates[0]
  expect(row.datePlan?.after).toBe('2026-10-01T18:00:00.000Z');expect(row.releasePlan).toBeNull()
 })
 it.each(['future','won','other_active','manual_exclusion','pending_owner'])('retains %s release protections',kind=>{
  const raw=cohort(1),r=raw.rows[0]
  if(kind==='future')r.meetings.push({...r.meetings[0],id:'acti_future',starts_at:'2026-11-01T12:00:00Z'})
  if(kind==='won'){r.deals[0].status_type='won';raw.statuses.opportunity[0].type='won'}
  if(kind==='other_active')r.deals.push({...r.deals[0],id:'oppo_other'})
  if(kind==='manual_exclusion'){r.lead['custom.cf_exclusion']='Yes';r.fresh={...r.lead}}
  if(kind==='pending_owner')r.proof.ownership_unfinished=true
  expect(planCloserCohort(raw,cohortPolicy(raw)).candidates[0].releasePlan).toBeNull()
 })
 it('holds pinned earliest-meeting conflicts and never repins them',()=>{
  const raw=cohort(1);raw.ownershipPins=[{lead_id:'lead_cohort0',owner_event_id:'ev_cohort0',first_call_activity_id:'acti_missing'}]
  expect(planCloserCohort(raw,cohortPolicy(raw)).candidates[0].dateState).toBe('held')
 })
 it.each(['roster','duplicate','count','source_writes','history','false_receipt'])('rejects invalid %s',kind=>{
  const raw=cohort()
  if(kind==='roster')raw.closerIds=raw.closerIds.slice(1)
  if(kind==='duplicate')raw.rows[1].lead.id=raw.rows[0].lead.id
  if(kind==='count')raw.population.endCount++
  if(kind==='source_writes')raw.databaseDataWrites=1
  if(kind==='history')raw.historyRequests=1
  if(kind==='false_receipt')raw.httpAttempts[0].request_sha256='b'.repeat(64)
  expect(()=>planCloserCohort(raw,cohortPolicy())).toThrow()
 })
 it('shows population drift explicitly and makes no release proposal executable',()=>{
  const raw=cohort();raw.population.complete=false;raw.population.endCount++;raw.population.enteredDuringCapture=['lead_new']
  const p=planCloserCohort(raw,cohortPolicy(raw))
  expect(p.summary.maintenanceHeld).toBe(12);expect(p.summary.recurringReleaseProposals).toBe(0)
  expect(p.candidates.every(row=>row.releasePlan===null)).toBe(true)
 })
 it('holds an unresolved date even after its displayed value matches; no release is proposed',()=>{
  const raw=cohort(1);raw.rows[0].lead['custom.cf_since']=String(raw.rows[0].meetings[0].starts_at);raw.rows[0].fresh={...raw.rows[0].lead}
  raw.dateUnresolvedLeadIds=['lead_cohort0']
  const row=planCloserCohort(raw,cohortPolicy(raw)).candidates[0]
  expect(row.datePlan).toBeNull();expect(row.dateState).toBe('held');expect(row.releasePlan).toBeNull()
  expect(row.gates).toContain('prior_date_write_requires_reconciliation')
 })
 it('rejects a date-outcome status for an undiscovered lead',()=>{
  const raw=cohort(1);raw.dateUnresolvedLeadIds=['lead_foreign']
  expect(()=>planCloserCohort(raw,cohortPolicy(raw))).toThrow('date_outcome_scope_unverified')
 })
 it('retains explicit rate-limited read attempts behind a successful exact logical read',()=>{
  const raw=cohort();raw.httpAttempts.unshift({...raw.httpAttempts[0],status:429})
  Object.assign(raw.httpTrace[0],{attemptCount:2})
  expect(planCloserCohort(raw,cohortPolicy(raw)).summary.evaluated).toBe(12)
  raw.httpAttempts[0].status=403
  expect(()=>planCloserCohort(raw,cohortPolicy(raw))).toThrow('logical_read_receipts_unverified')
 })
})
