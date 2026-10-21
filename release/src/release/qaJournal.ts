import { AsyncLocalStorage } from 'node:async_hooks'
import type { Pool, PoolClient } from 'pg'
import type { AdmissionJournal, AdmissionPlan, Episode, EpisodeState } from './qaAdmission.js'

/** Session locks survive transaction commits; provider intents commit before network I/O. */
export class PgAdmissionJournal implements AdmissionJournal {
  private readonly context = new AsyncLocalStorage<PoolClient>()
  constructor(private readonly pool: Pool) {}
  private client(): PoolClient {
    const client = this.context.getStore()
    if (!client) throw new Error('release_lock_required')
    return client
  }
  async withLeadLock<T>(plan: AdmissionPlan, action: () => Promise<T>): Promise<T> {
    const client = await this.pool.connect()
    const keys = [`crm_release:pilot:${plan.companyId}:${plan.policyVersion}`,
      `crm_release:lead:${plan.companyId}:${plan.organizationId}:${plan.leadId}`]
    try {
      for (const key of keys) {
        const result = await client.query('select pg_try_advisory_lock(hashtextextended($1,0)) as acquired', [key])
        if (result.rows[0].acquired !== true) throw new Error('release_writer_busy')
      }
      return await this.context.run(client, action)
    } finally {
      try {
        for (const key of [...keys].reverse())
          await client.query('select pg_advisory_unlock(hashtextextended($1,0))', [key])
        client.release()
      } catch (error) { client.release(true); throw error }
    }
  }
  private identity(plan: AdmissionPlan) { return [plan.companyId, plan.organizationId, plan.releaseId] }
  async find(plan: AdmissionPlan): Promise<Episode | null> {
    const result = await this.client().query(`select plan,state,completed from crm_release.episode
      where company_id=$1 and organization_id=$2 and release_id=$3`, this.identity(plan))
    return result.rows[0] ?? null
  }
  async begin(plan: AdmissionPlan): Promise<void> {
    await this.client().query(`insert into crm_release.episode
      (company_id,organization_id,release_id,lead_id,owner_event_id,policy_version,plan,plan_digest,
       original_closer_id,owner_since,qa_entered_at,qa_deadline,state)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'pending')`,
    [...this.identity(plan), plan.leadId, plan.ownerEventId, plan.policyVersion, JSON.stringify(plan), plan.digest,
      plan.originalCloserId, plan.originalOwnerSince, plan.enteredAt, plan.deadline])
  }
  async intent(plan: AdmissionPlan, index: number): Promise<void> {
    const result = await this.client().query(`insert into crm_release.action
      (company_id,organization_id,release_id,action_index,expected_change,status)
      select $1,$2,$3,$4,$5,'intent' from crm_release.episode
      where company_id=$1 and organization_id=$2 and release_id=$3 and state='pending' and completed=$4`,
    [...this.identity(plan), index, JSON.stringify(plan.changes[index])])
    if (result.rowCount !== 1) throw new Error('action_intent_conflict')
  }
  async acknowledge(plan: AdmissionPlan, index: number): Promise<void> {
    const client = this.client()
    await client.query('begin')
    try {
      const action = await client.query(`update crm_release.action set status='verified',verified_at=clock_timestamp()
        where company_id=$1 and organization_id=$2 and release_id=$3 and action_index=$4 and status='intent'`,
      [...this.identity(plan), index])
      const episode = await client.query(`update crm_release.episode set completed=completed+1
        where company_id=$1 and organization_id=$2 and release_id=$3 and completed=$4 and state='pending'`,
      [...this.identity(plan), index])
      if (action.rowCount !== 1 || episode.rowCount !== 1) throw new Error('action_acknowledgement_conflict')
      await client.query('commit')
    } catch (error) { await client.query('rollback'); throw error }
  }
  async state(plan: AdmissionPlan, state: EpisodeState, reason?: string): Promise<void> {
    const result = await this.client().query(`update crm_release.episode set state=$4,recovery_reason=$5
      where company_id=$1 and organization_id=$2 and release_id=$3 and state='pending'
      and ($4='recovery' or completed=$6)`, [...this.identity(plan), state, reason ?? null, plan.changes.length])
    if (result.rowCount !== 1) throw new Error('episode_transition_conflict')
  }
  async admittedCount(plan: AdmissionPlan): Promise<number> {
    const result = await this.client().query(`select count(*)::integer as total from crm_release.episode
      where company_id=$1 and policy_version=$2`, [plan.companyId, plan.policyVersion])
    return result.rows[0].total
  }
}
