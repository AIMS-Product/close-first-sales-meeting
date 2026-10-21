import { beforeAll, beforeEach, afterAll, describe, it, expect, vi } from 'vitest'
import { readFile } from 'node:fs/promises'
import pg from 'pg'
import { PgAdmissionJournal } from '../src/release/qaJournal.js'
import { admitQa, type AdmissionPort } from '../src/release/qaAdmission.js'
import { plan, at, policy, sample } from './qaFixtures.js'
import { SharedHoldBridge } from '../src/release/sharedHoldBridge.js'
import { sharedFixture, resetHolds, pgPlan, pgSample, pgActivation, TENANT_ORG } from './qaPgFixture.js'
import { admitQaCoordinated } from '../src/release/qaCoordinator.js'
import { planAdmission } from '../src/release/qaAdmission.js'
import { qaStoragePreflight } from '../src/release/qaStoragePreflight.js'
import { inspectQaEpisode,readQaWorklist } from '../src/release/qaRecovery.js'

// Explicit local-only database required; never fall back to credentials or production.
describe('transactional QA journal', () => {
  let pool: pg.Pool
  let journal: PgAdmissionJournal
  beforeAll(async () => {
    const host = process.env.QA_TEST_PG_SOCKET
    if (!host?.startsWith('/private/tmp/lane1-qa-pg-')) throw new Error('local_qa_test_database_required')
    pool = new pg.Pool({ host, database: 'postgres', port: 55439, user: process.env.USER, max: 5 })
    await pool.query('drop schema if exists crm_release cascade')
    await pool.query(await readFile(new URL('../sql/001_qa_journal.sql', import.meta.url), 'utf8'))
    journal = new PgAdmissionJournal(pool)
  })
  beforeEach(async () => { await pool.query('truncate crm_release.action,crm_release.episode,crm_release.pilot') })
  afterAll(async () => { await pool?.end() })
  function harness() {
    const writes: unknown[] = []
    const port: AdmissionPort = { acquireQaHold: async () => {}, revalidate: async () => true,
      verify: async () => true, write: async change => { writes.push(change) } }
    const proposal = plan()
    const authorization = { enabled: true, approvedPreviewDigest: proposal.digest, approvalReference: 'local-test-only' }
    return { port, writes, proposal, authorization }
  }
  it('persists original closer before the first provider action and replays with zero writes', async () => {
    const h = harness()
    h.port.acquireQaHold = async () => {
      const result = await pool.query('select original_closer_id,state from crm_release.episode')
      expect(result.rows).toEqual([{ original_closer_id: 'user_closer', state: 'pending' }])
    }
    expect(await admitQa(h.proposal, journal, h.port, h.authorization, () => Date.parse(at))).toBe('qa')
    expect(h.writes).toHaveLength(3)
    expect(await admitQa(h.proposal, journal, h.port, h.authorization, () => Date.parse(at))).toBe('qa')
    expect(h.writes).toHaveLength(3)
    expect((await pool.query('select state,completed from crm_release.episode')).rows).toEqual([{ state: 'qa', completed: 3 }])
    expect((await pool.query("select count(*)::int n from crm_release.action where status='verified'")).rows[0].n).toBe(3)
  })
  it('durably retains unknown writes and refuses automatic retries', async () => {
    const h = harness()
    h.port.write = async () => { throw new Error('transport_timeout') }
    await expect(admitQa(h.proposal, journal, h.port, h.authorization, () => Date.parse(at))).rejects.toThrow('transport_timeout')
    expect((await pool.query('select state,completed from crm_release.episode')).rows).toEqual([{ state: 'recovery', completed: 0 }])
    expect((await pool.query('select status from crm_release.action')).rows).toEqual([{ status: 'intent' }])
    await expect(admitQa(h.proposal, journal, h.port, h.authorization, () => Date.parse(at))).rejects.toThrow('release_requires_reconciliation')
  })
  it('stops when a meeting or owner changes between actions', async () => {
    const h = harness()
    h.port.revalidate = async (_plan, completed) => completed === 0
    await expect(admitQa(h.proposal, journal, h.port, h.authorization, () => Date.parse(at))).rejects.toThrow('protections_changed_during_admission')
    expect(h.writes).toHaveLength(1)
  })
  it('keeps recovery and hold when independent readback fails', async () => {
    const h = harness(); h.port.verify = async () => false
    await expect(admitQa(h.proposal, journal, h.port, h.authorization, () => Date.parse(at))).rejects.toThrow('provider_readback_mismatch')
    expect(h.writes).toHaveLength(1)
    expect((await pool.query('select state from crm_release.episode')).rows[0].state).toBe('recovery')
  })
  it('enforces one admission budget across leads, including recovery', async () => {
    const h = harness(); await admitQa(h.proposal, journal, h.port, h.authorization, () => Date.parse(at))
    const second = plan('lead_two')
    await expect(admitQa(second, journal, h.port, { ...h.authorization, approvedPreviewDigest: second.digest }, () => Date.parse(at))).rejects.toThrow('pilot_admission_budget_exhausted')
  })
  it('does not reset the pilot admission budget when policy version changes', async () => {
    const h=harness();await admitQa(h.proposal,journal,h.port,h.authorization,()=>Date.parse(at))
    const second=planAdmission(sample('lead_two'),{...policy,version:'new-policy-same-pilot'},at)
    await expect(admitQa(second,journal,h.port,{...h.authorization,approvedPreviewDigest:second.digest},()=>Date.parse(at)))
      .rejects.toThrow('pilot_admission_budget_exhausted')
  })
  it('enforces the total Close write budget independently of the lead limit', async () => {
    const h=harness();h.proposal=planAdmission(sample(),{...policy,maximumAdmissions:2},at)
    h.authorization.approvedPreviewDigest=h.proposal.digest
    await admitQa(h.proposal,journal,h.port,h.authorization,()=>Date.parse(at))
    const second=planAdmission(sample('lead_two'),{...policy,maximumAdmissions:2},at)
    await expect(admitQa(second,journal,h.port,{...h.authorization,approvedPreviewDigest:second.digest},()=>Date.parse(at)))
      .rejects.toThrow('pilot_close_write_budget_exhausted')
    expect(h.writes).toHaveLength(3)
  })
  it('journals actual admission entry and rejects a deadline boundary crossed after preview', async () => {
    const h=harness();const actual=Date.parse(at)+1000
    await admitQa(h.proposal,journal,h.port,h.authorization,()=>actual)
    const row=(await pool.query('select qa_entered_at,qa_deadline from crm_release.episode')).rows[0]
    expect(row.qa_entered_at.toISOString()).toBe(new Date(actual).toISOString())
    expect(row.qa_deadline.toISOString()).toBe(h.proposal.deadline)
    await pool.query('truncate crm_release.action,crm_release.episode,crm_release.pilot')
    const observed='2026-10-21T21:59:59.000Z'
    const snapshot={...sample(),capturedAt:observed,ownershipScanAt:observed}
    const proposal=planAdmission(snapshot,{...policy,calendar:{...policy.calendar!,countEntryDay:true}},observed)
    await expect(admitQa(proposal,journal,h.port,{...h.authorization,approvedPreviewDigest:proposal.digest},()=>Date.parse(observed)+2000))
      .rejects.toThrow('admission_deadline_changed_refresh_preview')
    expect((await pool.query('select count(*)::int n from crm_release.episode')).rows[0].n).toBe(0)
  })
  it('checks candidate storage readiness without performing DDL or data writes', async () => {
    const holds=await sharedFixture(pool)
    const readiness=await qaStoragePreflight(pool,{database:'postgres',companyId:policy.companyId,organizationId:TENANT_ORG,localFixture:true})
    expect(readiness).toMatchObject({ready:true,schemaVersion:'2',dataWrites:0})
    expect(holds.databaseName).toBe('postgres')
  })
  it('makes uncertain recovery inspection read-only, retains the hold and offers no automatic retry', async () => {
    const h=harness();h.port.write=async()=>{throw new Error('transport_timeout')}
    await expect(admitQa(h.proposal,journal,h.port,h.authorization,()=>Date.parse(at))).rejects.toThrow()
    const report=await inspectQaEpisode(pool,{companyId:policy.companyId,organizationId:policy.eligibility.organizationId,
      releaseId:h.proposal.releaseId,eligibility:policy.eligibility,readFresh:async()=>sample()})
    expect(report).toMatchObject({state:'recovery',recordedCompleted:0,requiresOperatorReview:true,holdClearAuthorized:false,
      providerWrites:0,databaseDataWrites:0,proposedChanges:[]})
    expect(report.actions[0].status).toBe('intent')
    const work=await readQaWorklist(pool,{companyId:policy.companyId,organizationId:policy.eligibility.organizationId,qaRepId:'user_qa',limit:10})
    expect(work[0]).toMatchObject({original_closer_id:'user_closer',state:'recovery',entry_source:'Webinar',represented_person:'Anthony'})
  })
  it('rejects concurrent claims using separate PostgreSQL sessions', async () => {
    const h = harness()
    await journal.withLeadLock(h.proposal, async () => {
      await expect(journal.withLeadLock(h.proposal, async () => {})).rejects.toThrow('release_writer_busy')
    })
    await journal.withLeadLock(h.proposal, async () => {})
  })
  it('requires approval, integrity and activation before any journal/provider writes', async () => {
    const h = harness()
    await expect(admitQa(h.proposal, journal, h.port, { ...h.authorization, enabled: false })).rejects.toThrow()
    await expect(admitQa({ ...h.proposal, qaRepId: 'user_changed' }, journal, h.port, h.authorization)).rejects.toThrow()
    expect(h.writes).toHaveLength(0)
    expect((await pool.query('select count(*)::int n from crm_release.episode')).rows[0].n).toBe(0)
  })
  it('expires an old preview before capturing or changing any lead', async () => {
    const h = harness()
    await expect(admitQa(h.proposal, journal, h.port, h.authorization,
      () => Date.parse(h.proposal.expiresAt!) + 1)).rejects.toThrow('admission_preview_expired')
    expect(h.writes).toHaveLength(0)
    expect((await pool.query('select count(*)::int n from crm_release.episode')).rows[0].n).toBe(0)
  })
  it.each(['none','future_meeting','won_deal','timeout_after_write'])
    ('composes PostgreSQL holds, journal and guarded Close transport with %s', async fault => {
    const holds = await sharedFixture(pool)
    await resetHolds(pool)
    const h = harness(); h.proposal = pgPlan(holds)
    h.authorization.approvedPreviewDigest = h.proposal.digest
    const current = pgSample()
    let putCount=0
    const request = vi.fn<typeof fetch>().mockImplementation(async (url, options) => {
      const path = new URL(url as string).pathname
      if (options?.method === 'PUT') {
        putCount++
        expect((await pool.query('select original_closer_id,state from crm_release.episode')).rows[0])
          .toEqual({original_closer_id:'user_closer',state:'pending'})
        const payload = JSON.parse(String(options.body))
        if (path.includes('/opportunity/')) {
          current.targetStatusId = payload.status_id; current.release.deals[0].statusType = 'lost'
          current.release.deals[0].ownerId = payload.user_id
        } else {
          if (payload['custom.cf_batch']) current.batchValue = payload['custom.cf_batch']
          if (payload.status_id) current.release.statusId = payload.status_id
          if (payload['custom.cf_owner']) { current.release.ownerId = payload['custom.cf_owner']; current.release.sinceAt = at }
          current.leadRevision = new Date(Date.parse(current.leadRevision) + 1).toISOString()
        }
        if(putCount===1 && fault==='future_meeting') current.release.meetings=[{id:'acti_new',leadId:'lead_one',startsAt:'2026-10-22T15:00:00Z',endsAt:null,status:'upcoming',source:'calendar'}]
        if(putCount===1 && fault==='won_deal') current.release.deals[0].statusType='won'
        if(putCount===1 && fault==='timeout_after_write') throw new Error('network_timeout')
        return new Response('{}')
      }
      if (path.includes('/custom_field/')) {
        const id = path.split('/').at(-2)!
        return new Response(JSON.stringify({ id, organization_id: TENANT_ORG, accepts_multiple_values: false,
          type: { cf_owner: 'user', cf_batch: 'text', cf_source: 'choices', cf_origin: 'choices' }[id] }))
      }
      return new Response(JSON.stringify({ data: path.includes('/status/opportunity/') ?
        [{ id: 'stat_opp_lost', organization_id: TENANT_ORG, type: 'lost', pipeline_id: 'pipe_sales' }] :
        [{ id: 'stat_lost', organization_id: TENANT_ORG, label: 'Lost' }] }))
    })
    const execute = () => admitQaCoordinated({plan:h.proposal,journal,holds,authorization:h.authorization,
      eligibility:{...policy.eligibility,organizationId:TENANT_ORG},activation:pgActivation(h.proposal),
      readFresh:async()=>structuredClone(current),apiKey:'test',request,clock:()=>Date.parse(at)})
    if(fault!=='none') {
      await expect(execute()).rejects.toThrow()
      expect((await pool.query('select original_closer_id,state,completed from crm_release.episode')).rows)
        .toEqual([{original_closer_id:'user_closer',state:'recovery',completed:0}])
      expect((await pool.query('select workflow,token from crm_workflow_control.sales_hold')).rows)
        .toEqual([{workflow:'qa',token:h.proposal.releaseId}])
      await expect(execute()).rejects.toThrow('release_requires_reconciliation')
      expect(putCount).toBe(1)
      return
    }
    expect(await Promise.all([execute(),execute()])).toEqual(['qa','qa'])
    expect(current.release.ownerId).toBe('user_qa')
    expect(current.release.deals[0].ownerId).toBe('user_qa')
    expect(current.batchValue).toContain('[STR1 sms_reactivation older]')
    expect(current.batchValue).toContain(h.proposal.persistentReleaseMarker)
    expect((await pool.query('select original_closer_id,state,completed from crm_release.episode')).rows)
      .toEqual([{ original_closer_id: 'user_closer', state: 'qa', completed: 3 }])
    await SharedHoldBridge.locked(holds, h.proposal, async bridge => {
      expect((await bridge.command({ operation: 'read' })).holds[0]).toMatchObject({ workflow: 'qa', token: h.proposal.releaseId })
    })
    expect(await execute()).toBe('qa')
    expect(request.mock.calls.filter(call => call[1]?.method === 'PUT')).toHaveLength(3)
  })
})
