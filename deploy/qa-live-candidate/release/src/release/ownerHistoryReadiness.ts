import type {Pool} from 'pg'

/** Cheap read-only admission before collecting the complete Close cohort. */
export async function ownerHistoryReadiness(pool:Pool,scope:{companyId:string;organizationId:string;maximumScanAgeMs:number}) {
  const client=await pool.connect()
  try{
    await client.query('begin isolation level repeatable read read only')
    await client.query("select set_config('app.company_id',$1,true),set_config('app.close_organization_id',$2,true)",[scope.companyId,scope.organizationId])
    const scan=(await client.query('select scanned_through from app.close_owner_since_scan where company_id=$1',[scope.companyId])).rows[0]
    const pending=(await client.query(`select count(*)::int as count from app.close_owner_since_queue
      where company_id=$1 and status='pending' and error_code is distinct from 'close_http_404_quarantined'`,[scope.companyId])).rows[0]
    const unverified=(await client.query(`select count(*)::int as count from app.close_owner_since_current
      where company_id=$1 and verified_at is null`,[scope.companyId])).rows[0]
    const scannedThrough=scan?.scanned_through?new Date(scan.scanned_through).toISOString():null
    const age=scannedThrough?Date.now()-Date.parse(scannedThrough):Infinity
    const pendingCount=Number(pending?.count??0),unverifiedCount=Number(unverified?.count??0)
    const reason=!scannedThrough||!Number.isFinite(age)||age<0||age>scope.maximumScanAgeMs?'ownership_scan_stale_or_unverified':
      unverifiedCount?'owner_history_unverified':pendingCount?'owner_history_queue_pending':undefined
    return {ready:!reason,...(reason?{reason}:{}),scannedThrough,pending:pendingCount,unverified:unverifiedCount}
  }finally{try{await client.query('rollback')}finally{client.release()}}
}
