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
    const keys = [`crm_release:pilot:${plan.companyId}:${plan.organizationId}:${plan.pilotId}`,
      `crm_release:lead:${plan.companyId}:${plan.organizationId}:${plan.leadId}`]
    const acquired: string[] = []
    try {
      await client.query("select set_config('app.company_id',$1,false),set_config('app.close_organization_id',$2,false)",
        [plan.companyId, plan.organizationId])
      for (const key of keys) {
        const result = await client.query('select pg_try_advisory_lock(hashtextextended($1,0)) as acquired', [key])
        if (result.rows[0].acquired !== true) throw new Error('release_writer_busy')
        acquired.push(key)
      }
      return await this.context.run(client, action)
    } finally {
      try {
        for (const key of acquired.reverse())
          await client.query('select pg_advisory_unlock(hashtextextended($1,0))', [key])
        await client.query('reset app.company_id; reset app.close_organization_id')
        client.release()
      } catch (error) { client.release(true); throw error }
    }
  }
  private identity(plan: AdmissionPlan) { return [plan.companyId, plan.organizationId, plan.releaseId] }
  async find(plan: AdmissionPlan): Promise<Episode | null> {
    const result = await this.client().query(`select plan,state,completed,qa_entered_at,qa_deadline from crm_release.episode
      where company_id=$1 and organization_id=$2 and release_id=$3`, this.identity(plan))
    const row = result.rows[0]
    return row ? { plan: row.plan, state: row.state, completed: row.completed,
      qaEnteredAt: row.qa_entered_at.toISOString(), qaDeadline: row.qa_deadline.toISOString() } : null
  }
  async begin(plan: AdmissionPlan, enteredAt: string, approvalReference: string): Promise<void> {
    const client = this.client()
    await client.query('begin')
    try {
      await client.query(`insert into crm_release.pilot values($1,$2,$3,$4,$5) on conflict do nothing`,
        [plan.companyId,plan.organizationId,plan.pilotId,plan.maximumAdmissions,plan.maximumCloseWrites])
      const pilot = await client.query(`select maximum_admissions,maximum_close_writes from crm_release.pilot
        where company_id=$1 and organization_id=$2 and pilot_id=$3`, [plan.companyId,plan.organizationId,plan.pilotId])
      if (pilot.rows[0]?.maximum_admissions !== plan.maximumAdmissions || pilot.rows[0]?.maximum_close_writes !== plan.maximumCloseWrites)
        throw new Error('pilot_budget_configuration_changed')
      await client.query(`insert into crm_release.episode
      (company_id,organization_id,release_id,lead_id,owner_event_id,policy_version,plan,plan_digest,
       original_closer_id,owner_since,qa_entered_at,qa_deadline,pilot_id,approval_reference,state)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'pending')`,
    [...this.identity(plan), plan.leadId, plan.ownerEventId, plan.policyVersion, JSON.stringify(plan), plan.digest,
      plan.originalCloserId, plan.originalOwnerSince, enteredAt, plan.deadline, plan.pilotId, approvalReference])
      await client.query('commit')
    } catch (error) { await client.query('rollback'); throw error }
  }
  async intent(plan: AdmissionPlan, index: number): Promise<void> {
    if (await this.intendedWriteCount(plan) >= plan.maximumCloseWrites) throw new Error('pilot_close_write_budget_exhausted')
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
    const result = await this.client().query(`update crm_release.episode set state=$4,recovery_reason=$5,
      qa_confirmed_at=case when $4='qa' then clock_timestamp() else null end
      where company_id=$1 and organization_id=$2 and release_id=$3 and state='pending'
      and ($4='recovery' or completed=$6)`, [...this.identity(plan), state, reason ?? null, plan.changes.length])
    if (result.rowCount !== 1) throw new Error('episode_transition_conflict')
  }
  async admittedCount(plan: AdmissionPlan): Promise<number> {
    const result = await this.client().query(`select count(*)::integer as total from crm_release.episode
      where company_id=$1 and organization_id=$2 and pilot_id=$3`, [plan.companyId,plan.organizationId,plan.pilotId])
    return result.rows[0].total
  }
  async intendedWriteCount(plan: AdmissionPlan): Promise<number> {
    const result = await this.client().query(`select count(*)::integer as total from crm_release.action a
      join crm_release.episode e using(company_id,organization_id,release_id)
      where e.company_id=$1 and e.organization_id=$2 and e.pilot_id=$3`, [plan.companyId,plan.organizationId,plan.pilotId])
    return result.rows[0].total
  }
}
