import { beforeAll, beforeEach, afterAll, describe, expect, it, vi } from 'vitest'
import { readFile } from 'node:fs/promises'
import pg from 'pg'
import { localPool, sharedFixture, resetHolds, pgPlan } from './qaPgFixture.js'
import { activation, harness, at } from './ownedSinceFixtures.js'
import { historicalHarness } from './historicalOwnedSinceFixtures.js'
import { applyOwnedSince, planOwnedSinceUpdates, reconcileOwnedSince } from '../src/release/ownedSinceProjection.js'
import { PgOwnedSinceJournal, readOwnedSincePins } from '../src/release/ownedSinceJournal.js'
import { SharedHoldBridge, type SharedHoldConfiguration } from '../src/release/sharedHoldBridge.js'
import { runHistoricalDateBatch } from '../src/release/historicalOwnedSinceBatch.js'
import {correctDateOnlyChunk} from '../src/release/dateOnlyCorrection.js'
import {maintenanceHarness,runId as maintenanceRunId} from './closerCohortFixtures.js'
import {maintainOwnedSinceCohort} from '../src/release/ownedSinceMaintenance.js'

describe('durable owned-since pins, write intents and shared exclusion', () => {
  let pool: pg.Pool
  let holds: SharedHoldConfiguration
  beforeAll(async () => {
    pool = localPool()
    holds = await sharedFixture(pool)
    const ddl = (await readFile(new URL('../sql/003_owned_since_projection.sql', import.meta.url), 'utf8')).replace(/^GRANT .*;$/gm, '')
    await pool.query(ddl)
    await pool.query(ddl)
    await pool.query(`create schema if not exists app;
      create table if not exists app.close_owner_since_current(company_id uuid,lead_id text,owner_id text,event_id text,since_at timestamptz,verified_at timestamptz);`)
  })
  beforeEach(async () => {
    await pool.query('truncate crm_release.owned_since_action,crm_release.owned_since_pin')
    await resetHolds(pool)
  })
  afterAll(async () => { await pool?.end() })
  const create = () => {
    const h = harness()
    h.ports.journal = new PgOwnedSinceJournal(pool)
    return h
  }
  it('enforces the all-closer per-pass budget durably across process restart',async()=>{
    const h=maintenanceHarness(7);h.ports.date.journal=new PgOwnedSinceJournal(pool)
    await pool.query('alter schema crm_workflow_control rename to shared_store_fixture_paused')
    try{
      const first=await maintainOwnedSinceCohort({raw:h.raw,configuration:h.c,mode:'apply',runId:maintenanceRunId,ports:h.ports})
      expect(first).toMatchObject({dateWrites:5,dateWriteAttempts:5,releaseWrites:0,stopped:false})
      const rows=(await pool.query('select state,pilot_id,plan from crm_release.owned_since_action')).rows
      expect(rows).toHaveLength(5);expect(rows.every(row=>row.state==='verified'&&row.pilot_id===maintenanceRunId)).toBe(true)
      const restart=await maintainOwnedSinceCohort({raw:h.raw,configuration:h.c,mode:'apply',runId:maintenanceRunId,ports:h.ports})
      expect(restart).toMatchObject({dateWrites:0,dateWriteAttempts:0,releaseWrites:0,stopped:true})
      expect(restart.results[0].reason).toBe('date_pilot_write_budget_exhausted')
      expect(h.writeDate).toHaveBeenCalledTimes(5)
    }finally{await pool.query('alter schema shared_store_fixture_paused rename to crm_workflow_control')}
  })
  it('preserves an expired SMS hold under closer-wide date delegation',async()=>{
    const h=maintenanceHarness(1);h.ports.date.journal=new PgOwnedSinceJournal(pool)
    h.c.date.sharedControlMode='required'
    const {maintenanceConfigurationDigest}=await import('../src/release/ownedSinceMaintenance.js')
    h.c.activation.configurationDigest=maintenanceConfigurationDigest(h.c)
    await pool.query("insert into crm_workflow_control.sales_hold values($1,'sms_rest','keep-wide-date','2026-01-01','2026-01-02','{}')",[String(h.raw.rows[0].lead.id)])
    const result=await maintainOwnedSinceCohort({raw:h.raw,configuration:h.c,mode:'apply',runId:maintenanceRunId,ports:h.ports})
    expect(result.stopped).toBe(true);expect(result.dateWriteAttempts).toBe(0)
    expect(h.writeDate).not.toHaveBeenCalled()
    expect((await pool.query("select token from crm_workflow_control.sales_hold where token='keep-wide-date'")).rowCount).toBe(1)
  })
  it('journals historical correction through existing tables without changing genuine ownership evidence',async()=>{
    const h=historicalHarness();h.ports.journal=new PgOwnedSinceJournal(pool)
    const before=await pool.query('select * from app.close_owner_since_current order by company_id,lead_id')
    await pool.query('alter schema crm_workflow_control rename to shared_store_fixture_paused')
    try{
      expect(await applyOwnedSince(h.plan,h.activation,h.ports)).toEqual({state:'verified',writes:1})
      expect(await applyOwnedSince(h.plan,h.activation,h.ports)).toEqual({state:'verified',writes:0})
      expect((await pool.query('select state from crm_release.owned_since_action')).rows[0].state).toBe('verified')
      expect((await pool.query('select * from app.close_owner_since_current order by company_id,lead_id')).rows).toEqual(before.rows)
      expect(h.writeDate).toHaveBeenCalledOnce()
    }finally{await pool.query('alter schema shared_store_fixture_paused rename to crm_workflow_control')}
  })
  it('does not let historical mode bypass an installed shared store or expired SMS hold',async()=>{
    const h=historicalHarness();h.ports.journal=new PgOwnedSinceJournal(pool)
    await pool.query(`insert into crm_workflow_control.sales_hold values
      ($1,'sms_rest','keep-historical-test','2026-01-01','2026-01-02','{}')`,[h.plan.leadId])
    await expect(applyOwnedSince(h.plan,h.activation,h.ports)).rejects.toThrow('shared_control_installed_requires_integration')
    expect((await pool.query('select token from crm_workflow_control.sales_hold')).rows[0].token).toBe('keep-historical-test')
    expect(h.writeDate).not.toHaveBeenCalled()
  })
  it('reuses durable intent and zero-write replay for the explicitly approved field-only policy',async()=>{
    const h=historicalHarness(),journal=new PgOwnedSinceJournal(pool),p=h.plan
    await pool.query('alter schema crm_workflow_control rename to shared_store_fixture_paused')
    let date=p.before
    const ports={read:async()=>({leads:{[p.leadId]:{ownerId:p.ownerId,sinceAt:date}},proofs:{[p.leadId]:{ownerId:p.ownerId,eventId:p.ownerEventId,sinceAt:p.assignedAt,unfinished:false}}}),
      state:()=>journal.find(p),begin:()=>journal.begin(p,{maximumWrites:1,approvalReference:'Explicit date-only test'}),
      write:vi.fn(async()=>{expect((await pool.query('select state from crm_release.owned_since_action')).rows[0].state).toBe('intent');date=p.after}),
      verified:()=>journal.verified(p),recovery:(_plan:unknown,reason:string)=>journal.recovery(p,reason)}
    const approval={skipReleaseEligibilityChecks:true,approvalReference:'Explicit date-only test',approvedPlanDigests:[p.digest]}
    try{
      const first=await journal.withFence(p,()=>correctDateOnlyChunk([p],ports,approval),'absent_date_pilot')
      expect(first[0]).toMatchObject({state:'verified',writes:1})
      const replay=await journal.withFence(p,()=>correctDateOnlyChunk([p],ports,approval),'absent_date_pilot')
      expect(replay[0]).toMatchObject({state:'verified',writes:0});expect(ports.write).toHaveBeenCalledOnce()
    }finally{await pool.query('alter schema shared_store_fixture_paused rename to crm_workflow_control')}
  })
  it('replays and reconciles the actual JSONB plan readback without another PUT',async()=>{
    const h=historicalHarness();h.ports.journal=new PgOwnedSinceJournal(pool)
    await pool.query('alter schema crm_workflow_control rename to shared_store_fixture_paused')
    try{
      await applyOwnedSince(h.plan,h.activation,h.ports)
      const stored=(await pool.query('select plan from crm_release.owned_since_action')).rows[0].plan
      expect(JSON.stringify(stored)).not.toBe(JSON.stringify(h.plan))
      for(const mode of ['replay','reconcile'] as const){
        const result=await runHistoricalDateBatch(h.batch,h.approval,{ports:h.ports,mode,
          existingPlan:async()=>stored,record:async()=>{}})
        expect(result).toEqual([{leadId:h.plan.leadId,state:'verified',writes:0,providerWriteAttempted:false}])
      }
      expect(h.writeDate).toHaveBeenCalledOnce()
    }finally{await pool.query('alter schema shared_store_fixture_paused rename to crm_workflow_control')}
  })
  it('commits the pin and intent before the PUT and independently replays with zero writes', async () => {
    const h = create()
    const original = h.writeDate.getMockImplementation()!
    h.writeDate.mockImplementationOnce(async plan => {
      const intent = await pool.query('select state,plan from crm_release.owned_since_action where plan_digest=$1', [plan.digest])
      expect(intent.rows[0].state).toBe('intent')
      expect(intent.rows[0].plan.assignedAt).toBe(plan.assignedAt)
      const pin = await pool.query('select first_call_activity_id from crm_release.owned_since_pin')
      expect(pin.rows[0].first_call_activity_id).toBe('acti_first')
      await original(plan)
    })
    await applyOwnedSince(h.plan, h.activation, h.ports)
    h.ports.journal = new PgOwnedSinceJournal(pool)
    expect(await applyOwnedSince(h.plan, h.activation, h.ports)).toEqual({ state: 'verified', writes: 0 })
    expect(h.writeDate).toHaveBeenCalledOnce()
  })
  it('uses the shared tenant fence across independent sessions', async () => {
    const h = create()
    await SharedHoldBridge.locked(holds, pgPlan(holds), async () => {
      await expect(applyOwnedSince(h.plan, h.activation, h.ports)).rejects.toThrow('date_projection_writer_busy')
    })
    expect(h.writeDate).not.toHaveBeenCalled()
  })
  it('blocks absent-store mode even when the installed shared store is empty', async () => {
    const h = create()
    await expect(applyOwnedSince(h.plan,{...h.activation,sharedControlMode:'absent_date_pilot'},h.ports))
      .rejects.toThrow('shared_control_installed_requires_integration')
    expect(h.writeDate).not.toHaveBeenCalled()
  })
  it('allows only date writes before shared-store installation and replays with no PUT', async () => {
    const h = create()
    await pool.query('alter schema crm_workflow_control rename to shared_store_fixture_paused')
    try {
      const authorization = {...h.activation,sharedControlMode:'absent_date_pilot' as const}
      expect(await applyOwnedSince(h.plan,authorization,h.ports)).toEqual({state:'verified',writes:1})
      expect(await applyOwnedSince(h.plan,authorization,h.ports)).toEqual({state:'verified',writes:0})
      expect(h.writeDate).toHaveBeenCalledOnce()
      expect(h.raw.rows[0].lead['custom.cf_owner']).toBe('user_closer')
      expect(h.raw.rows[0].lead['custom.cf_batch']).toBe('Keep this text')
    } finally {
      await pool.query('alter schema shared_store_fixture_paused rename to crm_workflow_control')
    }
  })
  it('never uses absent-store mode to bypass an expired SMS hold', async () => {
    const h = create()
    await pool.query(`insert into crm_workflow_control.sales_hold values
      ($1,'sms_rest','keep-this-token','2026-01-01','2026-01-02','{}')`,[h.plan.leadId])
    await expect(applyOwnedSince(h.plan,{...h.activation,sharedControlMode:'absent_date_pilot'},h.ports))
      .rejects.toThrow('shared_control_installed_requires_integration')
    expect((await pool.query('select token from crm_workflow_control.sales_hold')).rows[0].token).toBe('keep-this-token')
    expect(h.writeDate).not.toHaveBeenCalled()
  })
  it('stops before intent if a shared store appears during the fresh read', async () => {
    const h = create(); let restored = false
    await pool.query('alter schema crm_workflow_control rename to shared_store_fixture_paused')
    try {
      h.ports.readFresh = vi.fn(async () => {
        await pool.query('alter schema shared_store_fixture_paused rename to crm_workflow_control')
        restored = true
        return structuredClone(h.raw)
      })
      await expect(applyOwnedSince(h.plan,{...h.activation,sharedControlMode:'absent_date_pilot'},h.ports))
        .rejects.toThrow('shared_control_installed_requires_integration')
      expect(h.writeDate).not.toHaveBeenCalled()
      expect((await pool.query('select * from crm_release.owned_since_action')).rowCount).toBe(0)
    } finally {
      if (!restored) await pool.query('alter schema shared_store_fixture_paused rename to crm_workflow_control')
    }
  })
  it('retains recovery if a shared store appears after the date PUT', async () => {
    const h = create(); let restored = false
    const original = h.writeDate.getMockImplementation()!
    await pool.query('alter schema crm_workflow_control rename to shared_store_fixture_paused')
    try {
      h.writeDate.mockImplementationOnce(async plan => {
        await original(plan)
        await pool.query('alter schema shared_store_fixture_paused rename to crm_workflow_control')
        restored = true
      })
      await expect(applyOwnedSince(h.plan,{...h.activation,sharedControlMode:'absent_date_pilot'},h.ports))
        .rejects.toThrow('shared_control_installed_requires_integration')
      expect(h.writeDate).toHaveBeenCalledOnce()
      expect((await pool.query('select state from crm_release.owned_since_action')).rows[0].state).toBe('recovery')
    } finally {
      if (!restored) await pool.query('alter schema shared_store_fixture_paused rename to crm_workflow_control')
    }
  })
  it('uses the genuine owner worker lead lock as well as the common fence', async () => {
    const h = create(); const client = await pool.connect()
    const key = `owner-since|${h.plan.companyId}|${h.plan.leadId}`
    try {
      await client.query('select pg_advisory_lock(hashtextextended($1,0))', [key])
      await expect(applyOwnedSince(h.plan, h.activation, h.ports)).rejects.toThrow('date_projection_writer_busy')
    } finally { await client.query('select pg_advisory_unlock(hashtextextended($1,0))', [key]); client.release() }
    expect(h.writeDate).not.toHaveBeenCalled()
  })
  it('does not clear an expired SMS-rest hold or write through it', async () => {
    const h = create()
    await pool.query(`insert into crm_workflow_control.sales_hold values
      ($1,'sms_rest','keep-this-token','2026-01-01','2026-01-02','{}')`, [h.plan.leadId])
    await expect(applyOwnedSince(h.plan, h.activation, h.ports)).rejects.toThrow('shared_hold_or_uncertain_write_blocks_date_projection')
    expect((await pool.query('select token from crm_workflow_control.sales_hold')).rows[0].token).toBe('keep-this-token')
    expect(h.writeDate).not.toHaveBeenCalled()
  })
  it('does not write through an uncertain shared assignment attempt', async () => {
    const h = create()
    await pool.query("insert into crm_workflow_control.workflow_write(lead_id,token,state,payload) values($1,'other','uncertain','{}')", [h.plan.leadId])
    await expect(applyOwnedSince(h.plan, h.activation, h.ports)).rejects.toThrow('shared_hold_or_uncertain_write_blocks_date_projection')
    expect(h.writeDate).not.toHaveBeenCalled()
  })
  it('retains an applied-but-timeout intent and reconciles only by independent reads', async () => {
    const h = create(); const original = h.writeDate.getMockImplementation()!
    h.writeDate.mockImplementationOnce(async plan => { await original(plan); throw new Error('timeout') })
    await expect(applyOwnedSince(h.plan, h.activation, h.ports)).rejects.toThrow('timeout')
    expect((await pool.query('select state from crm_release.owned_since_action')).rows[0].state).toBe('recovery')
    h.ports.journal = new PgOwnedSinceJournal(pool)
    await expect(applyOwnedSince(h.plan, h.activation, h.ports)).rejects.toThrow('date_projection_recovery_required')
    expect(await reconcileOwnedSince(h.plan, h.activation, h.ports)).toEqual({ state: 'verified', writes: 0 })
    expect(h.writeDate).toHaveBeenCalledOnce()
  })
  it('refuses a different first-call pin for the same genuine stint', async () => {
    const h = create(); await applyOwnedSince(h.plan, h.activation, h.ports)
    await expect(pool.query("update crm_release.owned_since_pin set first_call_activity_id='acti_other'")).rejects.toThrow('first_call_identity_is_pinned')
    await expect(pool.query("update crm_release.owned_since_pin set assigned_at=assigned_at+interval '1 day'")).rejects.toThrow('first_call_identity_is_pinned')
  })
  it('moves the date for the same pinned first call without changing assignment evidence', async () => {
    const h = create(); await applyOwnedSince(h.plan, h.activation, h.ports)
    h.raw.rows[0].meetings[0].starts_at = '2026-10-12T18:00:00Z'
    const pin = { lead_one: { ownershipEventId: h.plan.ownerEventId, activityId: 'acti_first' } }
    const plan = planOwnedSinceUpdates(h.raw, { pilotId: h.plan.pilotId, pins: pin })[0]
    await applyOwnedSince(plan, activation(plan), h.ports)
    expect(h.raw.rows[0].lead['custom.cf_since']).toBe('2026-10-12T18:00:00.000Z')
    expect((await pool.query('select assigned_at from crm_release.owned_since_pin')).rows[0].assigned_at.toISOString()).toBe(h.plan.assignedAt)
  })
  it('reads only the current genuine stint pin and never reuses it after away-and-back', async () => {
    const h = create(); await applyOwnedSince(h.plan, h.activation, h.ports)
    await pool.query('delete from app.close_owner_since_current where company_id=$1 and lead_id=$2', [h.plan.companyId,h.plan.leadId])
    await pool.query(`insert into app.close_owner_since_current(company_id,lead_id,owner_id,event_id,since_at,verified_at)
      values($1,$2,$3,$4,$5,$6)`, [h.plan.companyId,h.plan.leadId,h.plan.ownerId,h.plan.ownerEventId,h.plan.assignedAt,at])
    const scope = { companyId:h.plan.companyId,organizationId:h.plan.organizationId,leadIds:[h.plan.leadId] }
    expect(await readOwnedSincePins(pool,scope)).toEqual({ lead_one: { ownershipEventId:h.plan.ownerEventId,activityId:'acti_first' } })
    await pool.query("update app.close_owner_since_current set event_id='ev_return' where company_id=$1 and lead_id=$2", [h.plan.companyId,h.plan.leadId])
    expect(await readOwnedSincePins(pool,scope)).toEqual({})
  })
  it('enforces the pilot write budget across separate approved plans', async () => {
    const h = create(); await applyOwnedSince(h.plan, { ...h.activation, maximumWrites: 1 }, h.ports)
    h.raw.rows[0].meetings[0].starts_at = '2026-10-12T18:00:00Z'
    const plan = planOwnedSinceUpdates(h.raw, { pilotId: h.plan.pilotId,
      pins: { lead_one: { ownershipEventId: h.plan.ownerEventId, activityId: 'acti_first' } } })[0]
    await expect(applyOwnedSince(plan, { ...activation(plan), maximumWrites: 1 }, h.ports)).rejects.toThrow('date_pilot_write_budget_exhausted')
    expect(h.writeDate).toHaveBeenCalledOnce()
  })
  it('forces tenant RLS and denies mutation of plan evidence under a limited runtime role', async () => {
    const h = create(); await applyOwnedSince(h.plan, h.activation, h.ports)
    await pool.query(`do $$begin if not exists(select from pg_roles where rolname='owned_since_runtime_fixture') then
      create role owned_since_runtime_fixture nologin nobypassrls; end if; end$$;
      grant usage on schema crm_release to owned_since_runtime_fixture;
      grant select,insert on crm_release.owned_since_pin,crm_release.owned_since_action to owned_since_runtime_fixture;
      grant update(first_call_activity_id) on crm_release.owned_since_pin to owned_since_runtime_fixture;
      grant update(state,verified_at,recovery_reason) on crm_release.owned_since_action to owned_since_runtime_fixture;
      grant usage on schema crm_workflow_control to owned_since_runtime_fixture;
      grant select on crm_workflow_control.workflow_meta,crm_workflow_control.sales_hold,crm_workflow_control.workflow_write to owned_since_runtime_fixture;`)
    const client = await pool.connect()
    try {
      await client.query('set role owned_since_runtime_fixture')
      await client.query("select set_config('app.company_id',$1,false),set_config('app.close_organization_id',$2,false)", [h.plan.companyId, h.plan.organizationId])
      expect((await client.query('select * from crm_release.owned_since_action')).rowCount).toBe(1)
      await expect(client.query("update crm_release.owned_since_action set plan='{}'")).rejects.toThrow('permission denied')
      await client.query("select set_config('app.close_organization_id','orga_other',false)")
      expect((await client.query('select * from crm_release.owned_since_action')).rowCount).toBe(0)
      await client.query("select set_config('app.close_organization_id',$1,false),set_config('app.company_id','11111111-1111-4111-8111-111111111111',false)", [h.plan.organizationId])
      expect((await client.query('select * from crm_release.owned_since_pin')).rowCount).toBe(0)
    } finally { await client.query('reset role; reset app.company_id; reset app.close_organization_id'); client.release() }
    const forced = await pool.query("select relforcerowsecurity from pg_class where oid in ('crm_release.owned_since_pin'::regclass,'crm_release.owned_since_action'::regclass)")
    expect(forced.rows.every(row => row.relforcerowsecurity)).toBe(true)
    await pool.query('truncate crm_release.owned_since_action,crm_release.owned_since_pin')
    expect(String(pool.options.host)).toMatch(/^\/private\/tmp\/lane1-qa-pg-/)
    const limited = new pg.Pool({ ...pool.options, max:2, options:'-c role=owned_since_runtime_fixture' })
    try {
      const next = create(); next.ports.journal = new PgOwnedSinceJournal(limited)
      expect(await applyOwnedSince(next.plan,next.activation,next.ports)).toEqual({state:'verified',writes:1})
    } finally { await limited.end() }
  })
})
