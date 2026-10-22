import { AsyncLocalStorage } from 'node:async_hooks'
import type { Pool, PoolClient } from 'pg'
import type { DateActivation, DateJournal, DateSharedControlMode, OwnedSincePlan } from './ownedSinceProjection.js'

export class PgOwnedSinceJournal implements DateJournal {
  private readonly context = new AsyncLocalStorage<{ client: PoolClient; sharedControlMode: DateSharedControlMode }>()
  constructor(private readonly pool: Pool) {}
  private client() {
    const context = this.context.getStore()
    if (!context) throw new Error('date_projection_fence_required')
    return context.client
  }
  private scope(plan: OwnedSincePlan) { return [plan.companyId, plan.organizationId, plan.leadId, plan.ownerEventId] }
  async withFence<T>(plan: OwnedSincePlan, run: () => Promise<T>, sharedControlMode: DateSharedControlMode = 'required'): Promise<T> {
    const client = await this.pool.connect()
    const acquired: string[] = []
    try {
      await client.query("select set_config('app.company_id',$1,false),set_config('app.close_organization_id',$2,false)",
        [plan.companyId, plan.organizationId])
      // The same tenant fence as SMS/QA, then the genuine ownership worker's lead lock.
      for (const key of [`${plan.companyId}/${plan.organizationId}`, `owner-since|${plan.companyId}|${plan.leadId}`]) {
        const locked = await client.query('select pg_try_advisory_lock(hashtextextended($1,0)) as locked', [key])
        if (locked.rows[0]?.locked !== true) throw new Error('date_projection_writer_busy')
        acquired.push(key)
      }
      await this.verifySharedControl(client, plan, sharedControlMode)
      return await this.context.run({ client, sharedControlMode }, run)
    } finally {
      try {
        for (const key of acquired.reverse()) await client.query('select pg_advisory_unlock(hashtextextended($1,0))', [key])
        await client.query('reset app.company_id; reset app.close_organization_id')
        client.release()
      } catch (error) { client.release(true); throw error }
    }
  }
  private async verifySharedControl(client: PoolClient, plan: OwnedSincePlan, mode: DateSharedControlMode) {
    if (mode === 'absent_date_pilot') {
      // Date-only rollout before shared workflows are installed. Never ignore an
      // installed schema, partial store, hold or uncertain shared write.
      const shared = await client.query("select to_regnamespace('crm_workflow_control')::text as schema")
      if (shared.rows[0]?.schema !== null) throw new Error('shared_control_installed_requires_integration')
      return
    }
    if (mode !== 'required') throw new Error('date_shared_control_mode_invalid')
    const tenant = await client.query("select value from crm_workflow_control.workflow_meta where key='tenant'")
    if (tenant.rows.length !== 1 || tenant.rows[0].value !== `${plan.companyId}/${plan.organizationId}`)
      throw new Error('shared_control_tenant_mismatch')
    const held = await client.query('select 1 from crm_workflow_control.sales_hold where lead_id=$1 limit 1', [plan.leadId])
    const uncertain = await client.query("select 1 from crm_workflow_control.workflow_write where lead_id=$1 and state='uncertain' limit 1", [plan.leadId])
    if (held.rowCount || uncertain.rowCount) throw new Error('shared_hold_or_uncertain_write_blocks_date_projection')
  }
  async pin(plan: OwnedSincePlan) {
    const result = await this.client().query(`select first_call_activity_id from crm_release.owned_since_pin
      where company_id=$1 and organization_id=$2 and lead_id=$3 and owner_event_id=$4`, this.scope(plan))
    const id = result.rows[0]?.first_call_activity_id
    return id ? { ownershipEventId: plan.ownerEventId, activityId: String(id) } : undefined
  }
  async find(plan: OwnedSincePlan) {
    const result = await this.client().query(`select state from crm_release.owned_since_action
      where company_id=$1 and organization_id=$2 and plan_digest=$3`, [plan.companyId, plan.organizationId, plan.digest])
    return (result.rows[0]?.state ?? null) as 'intent' | 'verified' | 'recovery' | null
  }
  async begin(plan: OwnedSincePlan, activation: Pick<DateActivation,'maximumWrites'|'approvalReference'>) {
    const client = this.client()
    await this.verifySharedControl(client,plan,this.context.getStore()!.sharedControlMode)
    await client.query('begin')
    try {
      const uncertain = await client.query(`select 1 from crm_release.owned_since_action where company_id=$1
        and organization_id=$2 and lead_id=$3 and state in ('intent','recovery') limit 1`, this.scope(plan).slice(0,3))
      if (uncertain.rowCount) throw new Error('prior_date_write_requires_reconciliation')
      const count = await client.query(`select count(*)::integer as writes from crm_release.owned_since_action
        where company_id=$1 and organization_id=$2 and pilot_id=$3`, [plan.companyId, plan.organizationId, plan.pilotId])
      if (count.rows[0].writes >= activation.maximumWrites) throw new Error('date_pilot_write_budget_exhausted')
      const pin = await client.query(`insert into crm_release.owned_since_pin
        (company_id,organization_id,lead_id,owner_event_id,owner_id,assigned_at,first_call_activity_id)
        values ($1,$2,$3,$4,$5,$6,$7) on conflict (company_id,organization_id,lead_id,owner_event_id)
        do update set first_call_activity_id=coalesce(crm_release.owned_since_pin.first_call_activity_id,excluded.first_call_activity_id)
        where crm_release.owned_since_pin.owner_id=excluded.owner_id and crm_release.owned_since_pin.assigned_at=excluded.assigned_at
        and (crm_release.owned_since_pin.first_call_activity_id is null or
          crm_release.owned_since_pin.first_call_activity_id=excluded.first_call_activity_id)`,
      [...this.scope(plan), plan.ownerId, plan.assignedAt, plan.firstCallActivityId])
      if (pin.rowCount !== 1) throw new Error('first_call_pin_conflict')
      await client.query(`insert into crm_release.owned_since_action
        (company_id,organization_id,plan_digest,pilot_id,lead_id,owner_event_id,plan,approval_reference,state)
        values ($1,$2,$3,$4,$5,$6,$7,$8,'intent')`, [plan.companyId, plan.organizationId, plan.digest, plan.pilotId,
        plan.leadId, plan.ownerEventId, JSON.stringify(plan), activation.approvalReference])
      await client.query('commit')
    } catch (error) { await client.query('rollback'); throw error }
  }
  async verified(plan: OwnedSincePlan) {
    await this.verifySharedControl(this.client(),plan,this.context.getStore()!.sharedControlMode)
    const result = await this.client().query(`update crm_release.owned_since_action set state='verified',
      verified_at=clock_timestamp(),recovery_reason=null where company_id=$1 and organization_id=$2 and plan_digest=$3`,
    [plan.companyId, plan.organizationId, plan.digest])
    if (result.rowCount !== 1) throw new Error('date_intent_missing')
  }
  async recovery(plan: OwnedSincePlan, reason: string) {
    const result = await this.client().query(`update crm_release.owned_since_action set state='recovery',recovery_reason=$4
      where company_id=$1 and organization_id=$2 and plan_digest=$3 and state='intent'`,
    [plan.companyId, plan.organizationId, plan.digest, reason])
    if (result.rowCount !== 1) throw new Error('date_intent_missing_or_not_pending')
  }
}

/** Read existing exact-stint pins in a separate forced read-only transaction. */
export async function readOwnedSincePins(pool: Pool, input: { companyId: string; organizationId: string; leadIds: string[] }) {
  if (!input.leadIds.length || input.leadIds.length > 5 || new Set(input.leadIds).size !== input.leadIds.length ||
      input.leadIds.some(id => !/^lead_\w+$/.test(id)) || !/^[a-f\d-]{36}$/i.test(input.companyId) || !/^orga_\w+$/.test(input.organizationId))
    throw new Error('bounded_pin_scope_required')
  const client = await pool.connect()
  try {
    await client.query('begin isolation level repeatable read read only')
    await client.query("select set_config('app.company_id',$1,true),set_config('app.close_organization_id',$2,true)",
      [input.companyId, input.organizationId])
    const rows = await client.query(`select p.lead_id,p.owner_event_id,p.first_call_activity_id from crm_release.owned_since_pin p
      join app.close_owner_since_current o on o.company_id=p.company_id and o.lead_id=p.lead_id and o.event_id=p.owner_event_id
      where p.company_id=$1 and p.organization_id=$2 and p.lead_id=any($3::text[]) and p.first_call_activity_id is not null`,
    [input.companyId, input.organizationId, input.leadIds])
    return Object.fromEntries(rows.rows.map(row => [row.lead_id, { ownershipEventId: row.owner_event_id, activityId: row.first_call_activity_id }]))
  } finally { try { await client.query('rollback') } finally { client.release() } }
}
