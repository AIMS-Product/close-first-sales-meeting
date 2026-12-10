import type { Pool } from 'pg'

const TABLES = ['crm_release.schema_meta','crm_release.pilot','crm_release.episode','crm_release.action',
  'crm_workflow_control.workflow_meta','crm_workflow_control.sales_hold','crm_workflow_control.workflow_write']
/** Read-only checks only. A missing schema or grant never triggers installation or permission changes. */
export async function qaStoragePreflight(pool: Pool, expected: { database: string; companyId: string; organizationId: string; localFixture?: boolean }) {
  const client = await pool.connect()
  try {
    await client.query('begin isolation level repeatable read read only')
    const identity = (await client.query(`select current_database() as database,current_user as runtime_role,
      current_setting('transaction_read_only') as read_only,current_setting('transaction_isolation') as isolation,
      transaction_timestamp() as captured_at,txid_current_snapshot()::text as source_snapshot,
      coalesce((select ssl from pg_stat_ssl where pid=pg_backend_pid()),false) as tls`)).rows[0]
    const gates: string[] = []
    if (identity.database !== expected.database || identity.read_only !== 'on' || identity.isolation !== 'repeatable read')
      gates.push('storage_identity_mismatch')
    if (!identity.tls && !expected.localFixture) gates.push('storage_tls_unverified')
    for (const table of TABLES) {
      const result = await client.query('select to_regclass($1)::text as name', [table])
      if (!result.rows[0].name) gates.push(`missing_${table.replace('.','_')}`)
    }
    if (gates.some(gate => gate.startsWith('missing_'))) return { ready: false, identity, gates, dataWrites: 0 }
    const version = (await client.query("select value from crm_release.schema_meta where key='version'")).rows[0]?.value
    const tenant = (await client.query("select value from crm_workflow_control.workflow_meta where key='tenant'")).rows[0]?.value
    if (version !== '2') gates.push('journal_schema_version_mismatch')
    if (tenant !== `${expected.companyId}/${expected.organizationId}`) gates.push('shared_store_tenant_mismatch')
    for (const table of ['pilot','episode','action']) {
      const security = (await client.query(`select relrowsecurity,relforcerowsecurity from pg_class where oid=to_regclass($1)`, [`crm_release.${table}`])).rows[0]
      if (!security.relrowsecurity || !security.relforcerowsecurity) gates.push(`journal_${table}_rls_missing`)
    }
    for (const table of ['crm_release.pilot','crm_release.episode','crm_release.action','crm_workflow_control.sales_hold']) {
      for (const privilege of (table.startsWith('crm_release.') ? ['SELECT','INSERT'] : ['SELECT','INSERT','UPDATE'])) {
        const result = await client.query('select has_table_privilege(current_user,$1,$2) as allowed', [table,privilege])
        if (result.rows[0].allowed !== true) gates.push(`grant_${table.replace('.','_')}_${privilege.toLowerCase()}_missing`)
      }
    }
    for (const [table,columns] of [['episode',['state','completed','recovery_reason','qa_confirmed_at']],['action',['status','verified_at']]] as const) {
      for (const column of columns) {
        const result=await client.query('select has_column_privilege(current_user,$1,$2,$3) as allowed',[`crm_release.${table}`,column,'UPDATE'])
        if(result.rows[0].allowed!==true)gates.push(`grant_${table}_${column}_update_missing`)
      }
    }
    return { ready: gates.length === 0, identity, schemaVersion: version, gates, dataWrites: 0 }
  } finally {
    try { await client.query('rollback') } finally { client.release() }
  }
}
