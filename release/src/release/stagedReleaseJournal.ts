import { AsyncLocalStorage } from 'node:async_hooks'
import type { Pool, PoolClient } from 'pg'
import type { StagedReleasePlan, StagedReleasePorts } from './stagedRelease.js'

/** Read-only deployment check; a missing table or grant never installs anything. */
export async function stagedReleaseStoragePreflight(pool: Pool, companyId: string, organizationId: string) {
  const client = await pool.connect()
  try {
    await client.query('begin isolation level repeatable read read only')
    await client.query("select set_config('app.company_id',$1,true),set_config('app.close_organization_id',$2,true)",[companyId,organizationId])
    const identity = (await client.query(`select current_database() as database,current_user as role,
      current_setting('transaction_read_only') as read_only,
      coalesce((select ssl from pg_stat_ssl where pid=pg_backend_pid()),false) as tls`)).rows[0]
    const gates: string[] = []
    const localFixture = pool.options.host?.startsWith('/private/tmp/lane1-qa-pg-') === true
    if (identity.read_only !== 'on' || (!identity.tls && !localFixture)) gates.push('staging_storage_identity_unverified')
    const security = (await client.query(`select relrowsecurity,relforcerowsecurity from pg_class
      where oid=to_regclass('crm_release.staged_release_action')`)).rows[0]
    if (!security) gates.push('staging_journal_not_installed')
    else {
      if (!security.relrowsecurity || !security.relforcerowsecurity) gates.push('staging_journal_forced_rls_required')
      for (const privilege of ['SELECT','INSERT']) {
        const result = await client.query("select has_table_privilege(current_user,'crm_release.staged_release_action',$1) as allowed",[privilege])
        if (!result.rows[0]?.allowed) gates.push('staging_journal_grant_missing')
      }
      for (const column of ['state','verified_at']) {
        const result = await client.query("select has_column_privilege(current_user,'crm_release.staged_release_action',$1,'UPDATE') as allowed",[column])
        if (!result.rows[0]?.allowed) gates.push('staging_journal_update_grant_missing')
      }
    }
    const role = (await client.query('select rolsuper,rolbypassrls from pg_roles where rolname=current_user')).rows[0]
    if (!localFixture && (role?.rolsuper !== false || role?.rolbypassrls !== false)) gates.push('limited_staging_runtime_role_required')
    return {ready:!gates.length,gates,identity,dataWrites:0}
  } finally {try{await client.query('rollback')}finally{client.release()}}
}

/** Persistent recurring staging journal. No schema creation or shared hold mutations. */
export class PgStagedReleaseJournal {
  private readonly context = new AsyncLocalStorage<PoolClient>()
  constructor(private readonly pool: Pool, private readonly configuration: {
    companyId: string; organizationId: string; automationId: string; approvalReference: string; maximumReleases: number | null
  }) {
    if (!/^[a-f\d-]{36}$/i.test(configuration.companyId) || !/^orga_\w+$/.test(configuration.organizationId) ||
        !configuration.automationId.trim() || !configuration.approvalReference.trim() ||
        (configuration.maximumReleases !== null && (!Number.isInteger(configuration.maximumReleases) ||
          configuration.maximumReleases < 1 || configuration.maximumReleases > 5)))
      throw new Error('bounded_staging_journal_configuration_required')
  }
  private client() {
    const client = this.context.getStore()
    if (!client) throw new Error('staging_fence_required')
    return client
  }
  private scope(plan: StagedReleasePlan) { return [this.configuration.companyId,plan.organizationId,plan.leadId] }
  private async sharedProtection(client: PoolClient, plan: StagedReleasePlan) {
    const schema = await client.query("select to_regnamespace('crm_workflow_control')::text as schema")
    if (!schema.rows[0]?.schema) return
    const tenant = await client.query("select value from crm_workflow_control.workflow_meta where key='tenant'")
    if (tenant.rows[0]?.value !== `${this.configuration.companyId}/${plan.organizationId}`) throw new Error('shared_staging_tenant_mismatch')
    const holds = await client.query('select 1 from crm_workflow_control.sales_hold where lead_id=$1 limit 1',[plan.leadId])
    const uncertain = await client.query("select 1 from crm_workflow_control.workflow_write where lead_id=$1 and state='uncertain' limit 1",[plan.leadId])
    if (holds.rowCount || uncertain.rowCount) throw new Error('existing_shared_hold_or_uncertain_write')
  }
  async withFence<T>(plan: StagedReleasePlan, action: () => Promise<T>) {
    if (plan.organizationId !== this.configuration.organizationId) throw new Error('staging_tenant_mismatch')
    const client = await this.pool.connect(), acquired: string[] = []
    try {
      await client.query("select set_config('app.company_id',$1,false),set_config('app.close_organization_id',$2,false)",
        [this.configuration.companyId,plan.organizationId])
      for (const key of [`${this.configuration.companyId}/${plan.organizationId}`,`owner-since|${this.configuration.companyId}|${plan.leadId}`]) {
        const locked = await client.query('select pg_try_advisory_lock(hashtextextended($1,0)) as locked',[key])
        if (locked.rows[0]?.locked !== true) throw new Error('staging_writer_busy')
        acquired.push(key)
      }
      const security = await client.query(`select relrowsecurity,relforcerowsecurity from pg_class
        where oid=to_regclass('crm_release.staged_release_action')`)
      if (security.rows[0]?.relrowsecurity !== true || security.rows[0]?.relforcerowsecurity !== true)
        throw new Error('staging_journal_forced_rls_required')
      if (!this.pool.options.host?.startsWith('/private/tmp/lane1-qa-pg-')) {
        const role = await client.query('select rolsuper,rolbypassrls from pg_roles where rolname=current_user')
        if (role.rows[0]?.rolsuper !== false || role.rows[0]?.rolbypassrls !== false)
          throw new Error('limited_staging_runtime_role_required')
      }
      await this.sharedProtection(client,plan)
      return await this.context.run(client,action)
    } finally {
      try {
        for (const key of acquired.reverse()) await client.query('select pg_advisory_unlock(hashtextextended($1,0))',[key])
        await client.query('reset app.company_id; reset app.close_organization_id')
        client.release()
      } catch (error) {client.release(true);throw error}
    }
  }
  async find(plan: StagedReleasePlan): Promise<'intent'|'verified'|'recovery'|null> {
    const result = await this.client().query(`select plan_digest,state from crm_release.staged_release_action
      where company_id=$1 and organization_id=$2 and lead_id=$3`,this.scope(plan))
    const row = result.rows[0]
    if (row && row.plan_digest !== plan.digest) throw new Error('prior_staging_plan_requires_reconciliation')
    return row?.state ?? null
  }
  async begin(plan: StagedReleasePlan) {
    const client = this.client()
    await this.sharedProtection(client,plan)
    if (this.configuration.maximumReleases !== null) {
      const count = await client.query(`select count(*)::int as total from crm_release.staged_release_action
        where company_id=$1 and organization_id=$2 and automation_id=$3`,
        [this.configuration.companyId,plan.organizationId,this.configuration.automationId])
      if (count.rows[0].total >= this.configuration.maximumReleases) throw new Error('staging_pilot_budget_exhausted')
    }
    // Autocommit under session locks makes the original closer durable before PUT.
    await client.query(`insert into crm_release.staged_release_action
      (company_id,organization_id,lead_id,plan_digest,automation_id,original_closer_id,plan,approval_reference,state)
      values($1,$2,$3,$4,$5,$6,$7,$8,'intent')`,[...this.scope(plan),plan.digest,this.configuration.automationId,
      plan.originalCloserId,JSON.stringify(plan),this.configuration.approvalReference])
  }
  async verified(plan: StagedReleasePlan) {
    await this.sharedProtection(this.client(),plan)
    const result = await this.client().query(`update crm_release.staged_release_action set state='verified',verified_at=clock_timestamp()
      where company_id=$1 and organization_id=$2 and lead_id=$3 and plan_digest=$4`,[...this.scope(plan),plan.digest])
    if (result.rowCount !== 1) throw new Error('staging_intent_missing')
  }
  async recovery(plan: StagedReleasePlan) {
    const result = await this.client().query(`update crm_release.staged_release_action set state='recovery'
      where company_id=$1 and organization_id=$2 and lead_id=$3 and plan_digest=$4 and state='intent'`,[...this.scope(plan),plan.digest])
    if (result.rowCount !== 1) throw new Error('staging_intent_missing_or_not_pending')
  }
  ports(readFresh: StagedReleasePorts['readFresh'], write: StagedReleasePorts['write']): StagedReleasePorts {
    return {withFence:(plan,run) => this.withFence(plan,run),readFresh,write,journal:this}
  }
}
