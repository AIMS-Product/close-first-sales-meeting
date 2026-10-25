import { beforeAll, beforeEach, afterAll, describe, expect, it, vi } from 'vitest'
import { readFile } from 'node:fs/promises'
import type pg from 'pg'
import { localPool, sharedFixture, resetHolds } from './qaPgFixture.js'
import { PgStagedReleaseJournal, stagedReleaseStoragePreflight } from '../src/release/stagedReleaseJournal.js'
import { planStagedRelease, applyStagedRelease, reconcileStagedRelease, RELEASE_ORG, type StagedReleasePlan } from '../src/release/stagedRelease.js'

describe('durable PostgreSQL temporary staging journal', () => {
  let pool: pg.Pool
  const companyId='88a28173-2a61-4cbb-92ea-f6b8be4592f3'
  const configuration={companyId,organizationId:RELEASE_ORG,automationId:'recurring-local',approvalReference:'fixture-only',maximumReleases:1}
  const plan=(leadId='lead_one') => planStagedRelease({leadId,organizationId:RELEASE_ORG,
    originalCloserId:'user_closer',originalCloserName:'Original closer',currentBatch:'Keep batch',
    capturedAt:'2026-10-22T12:00:00Z',ageEvidenceDigest:'a'.repeat(64),protectionDigest:'b'.repeat(64),purpose:'recurring'})
  beforeAll(async () => {
    pool=localPool();await sharedFixture(pool)
    await pool.query('create schema if not exists crm_release')
    const ddl=(await readFile(new URL('../sql/004_staged_release_journal.sql',import.meta.url),'utf8')).replace(/^GRANT .*;$/gm,'')
    await pool.query(ddl);await pool.query(ddl)
  })
  beforeEach(async () => {await pool.query('truncate crm_release.staged_release_action');await resetHolds(pool)})
  afterAll(async () => {await pool?.end()})
  const setup=(p=plan()) => {
    const fresh={organizationId:RELEASE_ORG,leadId:p.leadId,fields:{...p.before},protectionsClear:true,ageStillEligible:true,
      targetMembershipVerified:true,assignersVerified:true}
    const write=vi.fn(async (next:StagedReleasePlan) => {fresh.fields={...next.after}})
    const journal=new PgStagedReleaseJournal(pool,configuration)
    return {p,fresh,write,journal,ports:journal.ports(async () => fresh,write)}
  }
  it('commits original closer and intent before the PUT, then replays with no PUT', async () => {
    const h=setup();h.write.mockImplementationOnce(async p => {
      const row=(await pool.query('select original_closer_id,state,plan from crm_release.staged_release_action')).rows[0]
      expect(row.original_closer_id).toBe('user_closer');expect(row.state).toBe('intent')
      expect(row.plan.tag).toBe('Released - Original closer');h.fresh.fields={...p.after}
    })
    expect(await applyStagedRelease(h.p,h.p.digest,h.ports)).toEqual({writes:1})
    expect(await applyStagedRelease(h.p,h.p.digest,h.ports)).toEqual({writes:0})
    const stored=(await pool.query('select plan from crm_release.staged_release_action')).rows[0].plan
    expect(await reconcileStagedRelease(stored,stored.digest,h.ports)).toEqual({writes:0})
    expect(h.write).toHaveBeenCalledOnce()
  })
  it('starts a fresh bounded run without resetting lifetime duplicate protection', async () => {
    const first=setup(plan('lead_first'))
    await applyStagedRelease(first.p,first.p.digest,first.ports)
    const second=setup(plan('lead_second'))
    const nextJournal=new PgStagedReleaseJournal(pool,{...configuration,automationId:'recurring-local-next-run'})
    const nextPorts=nextJournal.ports(async()=>second.fresh,second.write)
    expect(await applyStagedRelease(second.p,second.p.digest,nextPorts)).toEqual({writes:1})
    const replayPorts=nextJournal.ports(async()=>first.fresh,first.write)
    expect(await applyStagedRelease(first.p,first.p.digest,replayPorts)).toEqual({writes:0})
    expect(first.write).toHaveBeenCalledOnce();expect(second.write).toHaveBeenCalledOnce()
    expect((await pool.query('select count(*)::int as total from crm_release.staged_release_action')).rows[0].total).toBe(2)
  })
  it('serializes competing attempts through the common tenant and owner-worker fences', async () => {
    const h=setup();h.write.mockImplementationOnce(async p => {await new Promise(r => setTimeout(r,30));h.fresh.fields={...p.after}})
    const results=await Promise.allSettled([applyStagedRelease(h.p,h.p.digest,h.ports),applyStagedRelease(h.p,h.p.digest,h.ports)])
    expect(results.filter(r => r.status==='fulfilled')).toHaveLength(1)
    expect(h.write).toHaveBeenCalledOnce()
  })
  it('preserves an expired SMS-rest hold and refuses a staging write', async () => {
    const h=setup()
    await pool.query("insert into crm_workflow_control.sales_hold values($1,'sms_rest','keep','2026-01-01','2026-01-02','{}')",[h.p.leadId])
    await expect(applyStagedRelease(h.p,h.p.digest,h.ports)).rejects.toThrow('existing_shared_hold_or_uncertain_write')
    expect((await pool.query('select token from crm_workflow_control.sales_hold')).rows[0].token).toBe('keep')
    expect(h.write).not.toHaveBeenCalled()
  })
  it('requires reconciliation after an applied-but-timeout write and performs read-only recovery', async () => {
    const h=setup();h.write.mockImplementationOnce(async p => {h.fresh.fields={...p.after};throw Error('timeout')})
    await expect(applyStagedRelease(h.p,h.p.digest,h.ports)).rejects.toThrow('timeout')
    await expect(applyStagedRelease(h.p,h.p.digest,h.ports)).rejects.toThrow('staged_release_reconciliation_required')
    expect(await reconcileStagedRelease(h.p,h.p.digest,h.ports)).toEqual({writes:0})
    expect(h.write).toHaveBeenCalledOnce()
  })
  it('does not reset a stable pilot budget or permit a different plan to reuse a staged lead', async () => {
    const h=setup();await applyStagedRelease(h.p,h.p.digest,h.ports)
    const other=setup(plan('lead_other'))
    await expect(applyStagedRelease(other.p,other.p.digest,other.ports)).rejects.toThrow('staging_pilot_budget_exhausted')
    const changed=planStagedRelease({leadId:h.p.leadId,organizationId:RELEASE_ORG,originalCloserId:'user_closer',
      originalCloserName:'Original closer',currentBatch:'Keep batch',capturedAt:'2026-10-22T13:00:00Z',
      ageEvidenceDigest:'a'.repeat(64),protectionDigest:'b'.repeat(64),purpose:'recurring'})
    await expect(applyStagedRelease(changed,changed.digest,h.ports)).rejects.toThrow('prior_staging_plan_requires_reconciliation')
    expect(other.write).not.toHaveBeenCalled()
  })
  it('supports all eligible releases in one run while retaining durable original closers and replay protection', async () => {
    const journal=new PgStagedReleaseJournal(pool,{...configuration,maximumReleases:null})
    for(let i=0;i<8;i++){
      const h=setup(plan('lead_uncapped'+i)),ports=journal.ports(async()=>h.fresh,h.write)
      expect(await applyStagedRelease(h.p,h.p.digest,ports)).toEqual({writes:1})
      expect(await applyStagedRelease(h.p,h.p.digest,ports)).toEqual({writes:0})
      expect(h.write).toHaveBeenCalledOnce()
    }
    const rows=(await pool.query('select state,original_closer_id from crm_release.staged_release_action')).rows
    expect(rows).toHaveLength(8)
    expect(rows.every(r=>r.state==='verified'&&r.original_closer_id==='user_closer')).toBe(true)
  })
  it('installs only the mutable journal with forced tenant RLS in the local fixture', async () => {
    const row=(await pool.query("select relrowsecurity,relforcerowsecurity from pg_class where oid=to_regclass('crm_release.staged_release_action')")).rows[0]
    expect(row).toEqual({relrowsecurity:true,relforcerowsecurity:true})
    const readiness=await stagedReleaseStoragePreflight(pool,companyId,RELEASE_ORG)
    expect(readiness.ready).toBe(true);expect(readiness.identity.read_only).toBe('on');expect(readiness.dataWrites).toBe(0)
  })
})
