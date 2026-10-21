import type { Pool } from 'pg'
import type { AdmissionPlan, AdmissionSnapshot } from './qaAdmission.js'
import type { ReleasePolicy } from './releasePolicy.js'
import { admissionProgressSafe } from './qaClosePort.js'

/** Inspect one journal episode without retrying, rolling back or removing any hold. */
export async function inspectQaEpisode(pool: Pool, input: {
  companyId: string; organizationId: string; releaseId: string;
  readFresh: (leadId: string, targetDealId: string) => Promise<AdmissionSnapshot>; eligibility: ReleasePolicy
}) {
  const client = await pool.connect()
  let record: { plan: AdmissionPlan; state: string; completed: number; recovery_reason: string | null; qa_entered_at: Date; qa_deadline: Date; qa_confirmed_at: Date | null } | undefined
  let actions: Record<string, unknown>[]
  try {
    await client.query('begin isolation level repeatable read read only')
    await client.query("select set_config('app.company_id',$1,true),set_config('app.close_organization_id',$2,true)", [input.companyId,input.organizationId])
    record = (await client.query(`select plan,state,completed,recovery_reason,qa_entered_at,qa_deadline,qa_confirmed_at
      from crm_release.episode where company_id=$1 and organization_id=$2 and release_id=$3`,
      [input.companyId,input.organizationId,input.releaseId])).rows[0]
    actions = (await client.query(`select action_index,status,intended_at,verified_at,expected_change from crm_release.action
      where company_id=$1 and organization_id=$2 and release_id=$3 order by action_index`,
      [input.companyId,input.organizationId,input.releaseId])).rows
  } finally {
    try { await client.query('rollback') } finally { client.release() }
  }
  if (!record) throw new Error('qa_episode_not_found')
  const plan = record.plan as AdmissionPlan
  const snapshot = await input.readFresh(plan.leadId,plan.targetDealId)
  const matchingProgress = [0,1,2,3].filter(completed => admissionProgressSafe(plan,snapshot,input.eligibility,completed))
  return { releaseId: input.releaseId, state: record.state, recordedCompleted: record.completed,
    originalCloserId: plan.originalCloserId, sourceValue: plan.sourceValue, originValue: plan.originValue,
    representedPerson: plan.representedPerson, qaEnteredAt: record.qa_entered_at, deadline: record.qa_deadline,
    qaConfirmedAt: record.qa_confirmed_at, recoveryReason: record.recovery_reason,
    actions, matchingObservedProgress: matchingProgress,
    observed: { capturedAt:snapshot.capturedAt,leadRevision:snapshot.leadRevision,ownerId:snapshot.release.ownerId,
      statusId:snapshot.release.statusId,targetStatusId:snapshot.targetStatusId,batchValue:snapshot.batchValue,
      sourceValue:snapshot.sourceValue,originValue:snapshot.originValue,holds:snapshot.holds,
      deals:snapshot.release.deals,meetings:snapshot.release.meetings,
      dealsComplete:snapshot.release.dealsComplete,meetingsComplete:snapshot.release.meetingsComplete,
      stable:snapshot.release.stable,readErrors:snapshot.release.readErrors },
    requiresOperatorReview: record.state !== 'qa' || !matchingProgress.includes(3),
    holdClearAuthorized: false, providerWrites: 0, databaseDataWrites: 0, proposedChanges: [] }
}

/** Includes pending/recovery episodes that are not yet visible in the owner-based Close queue. */
export async function readQaWorklist(pool: Pool, scope: { companyId: string; organizationId: string; qaRepId: string; limit: number }) {
  if (!/^user_\w+$/.test(scope.qaRepId) || !Number.isInteger(scope.limit) || scope.limit < 1 || scope.limit > 100)
    throw new Error('invalid_qa_worklist_scope')
  const client=await pool.connect()
  try {
    await client.query('begin isolation level repeatable read read only')
    await client.query("select set_config('app.company_id',$1,true),set_config('app.close_organization_id',$2,true)",[scope.companyId,scope.organizationId])
    return (await client.query(`select release_id,lead_id,original_closer_id,qa_entered_at,qa_deadline,qa_confirmed_at,
      state,completed,recovery_reason,plan->>'sourceValue' as acquisition_channel,plan->>'originValue' as entry_source,
      plan->>'representedPerson' as represented_person from crm_release.episode
      where company_id=$1 and organization_id=$2 and plan->>'qaRepId'=$3
      order by case when state='recovery' then 0 when state='pending' then 1 else 2 end,qa_deadline,release_id limit $4`,
      [scope.companyId,scope.organizationId,scope.qaRepId,scope.limit])).rows
  } finally { try { await client.query('rollback') } finally { client.release() } }
}
