import type { Pool } from 'pg'
import type { OwnershipProof } from './releasePolicy.js'
import { ROSTER_SQL } from './runReleasePreview.js'

export async function readQaControl(pool: Pool, companyId: string, leadId: string, qaRepId?: string | null) {
  if (!/^[a-f\d-]{36}$/i.test(companyId) || !/^lead_\w+$/.test(leadId)) throw new Error('invalid_control_read_scope')
  const client = await pool.connect()
  try {
    await client.query('begin isolation level repeatable read read only')
    await client.query("select set_config('app.company_id',$1,true)", [companyId])
    const identity = (await client.query(`select current_database() as database,current_user as reader_role,
      current_setting('transaction_read_only') as read_only,current_setting('transaction_isolation') as isolation,
      transaction_timestamp() as captured_at,txid_current_snapshot()::text as source_snapshot`)).rows[0]
    if (identity.read_only !== 'on' || identity.isolation !== 'repeatable read') throw new Error('readonly_control_snapshot_required')
    const rows = (await client.query(`select owner_id,event_id,since_at,verified_at from app.close_owner_since_current
      where company_id=$1 and lead_id=$2`, [companyId,leadId])).rows
    if (rows.length > 1) throw new Error('ambiguous_owner_control_evidence')
    const row = rows[0]
    const unsettled = (await client.query(`select event_id from app.close_owner_since_queue
      where company_id=$1 and lead_id=$2 and (completed_at is null or error_code is not null) limit 1`, [companyId,leadId])).rowCount !== 0
    const proof: OwnershipProof | null = row ? { ownerId: row.owner_id, eventId: row.event_id,
      sinceAt: row.since_at?.toISOString() ?? null, verifiedAt: row.verified_at?.toISOString() ?? null } : null
    const scan = (await client.query('select scanned_through from app.close_owner_since_scan where company_id=$1', [companyId])).rows
    const roster = (await client.query(ROSTER_SQL, [companyId])).rows
    const closerIds = roster.map(row => String(row.provider_user_id)).sort()
    if (!closerIds.length || new Set(closerIds).size !== closerIds.length || closerIds.some(id => !/^user_\w+$/.test(id)))
      throw new Error('invalid_current_closer_roster')
    const qa = qaRepId ? (await client.query(`select a.provider_user_id from app.company_users u
      join app.company_user_provider_accounts a on a.company_id=u.company_id and a.company_user_id=u.id
      where u.company_id=$1 and u.status='active' and a.provider='close' and a.source_domain='crm'
      and a.provider_user_id=$2`,[companyId,qaRepId])).rows : []
    return { proof, ownershipScanAt: scan.length === 1 ? scan[0].scanned_through?.toISOString() ?? null : null,
      closerIds, qaRepVerified: qa.length === 1, ownershipUnsettled: unsettled, identity }
  } finally {
    try { await client.query('rollback') } finally { client.release() }
  }
}
