import { beforeAll, beforeEach, afterAll, describe, it, expect, vi } from 'vitest'
import { readFile, mkdtemp } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import pg from 'pg'
import { PgAdmissionJournal } from '../src/release/qaJournal.js'
import { admitQa, type AdmissionPort } from '../src/release/qaAdmission.js'
import { plan, at, policy, sample } from './qaFixtures.js'
import { SharedHoldBridge } from '../src/release/sharedHoldBridge.js'
import { CoordinatedCloseAdmissionPort } from '../src/release/qaClosePort.js'

// Explicit local-only database required; never fall back to credentials or production.
describe('transactional QA journal', () => {
  let pool: pg.Pool
  let journal: PgAdmissionJournal
  beforeAll(async () => {
    const host = process.env.QA_TEST_PG_SOCKET
    if (!host?.startsWith('/private/tmp/lane1-qa-pg-')) throw new Error('local_qa_test_database_required')
    pool = new pg.Pool({ host, database: 'postgres', port: 55439, user: process.env.USER, max: 5 })
    await pool.query(await readFile(new URL('../sql/001_qa_journal.sql', import.meta.url), 'utf8'))
    journal = new PgAdmissionJournal(pool)
  })
  beforeEach(async () => { await pool.query('truncate crm_release.action,crm_release.episode') })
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
  it('composes the real shared lock/store, journal and guarded Close adapter through verified QA admission', async () => {
    const modulePath = process.env.QA_SHARED_HOLD_MODULE!
    if (!modulePath?.endsWith('/workflow_holds.py')) throw new Error('reviewed_shared_hold_module_required')
    const root = await mkdtemp('/private/tmp/lane1-qa-composed-')
    const holds = { python: '/usr/bin/python3', modulePath,
      moduleSha256: createHash('sha256').update(await readFile(modulePath)).digest('hex'), databasePath: root + '/holds.sqlite' }
    execFileSync(holds.python, ['-c', `import importlib.util,sys
spec=importlib.util.spec_from_file_location('h',sys.argv[1]);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
s=m.Store(sys.argv[2]);s.close()`, modulePath, holds.databasePath])
    const h = harness(); const current = sample()
    const request = vi.fn<typeof fetch>().mockImplementation(async (url, options) => {
      const path = new URL(url as string).pathname
      if (options?.method === 'PUT') {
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
        return new Response('{}')
      }
      if (path.includes('/custom_field/')) {
        const id = path.split('/').at(-2)!
        return new Response(JSON.stringify({ id, organization_id: 'orga_test', accepts_multiple_values: false,
          type: { cf_owner: 'user', cf_batch: 'text', cf_source: 'choices' }[id] }))
      }
      return new Response(JSON.stringify({ data: path.includes('/status/opportunity/') ?
        [{ id: 'stat_opp_lost', organization_id: 'orga_test', type: 'lost', pipeline_id: 'pipe_sales' }] :
        [{ id: 'stat_lost', organization_id: 'orga_test', label: 'Lost' }] }))
    })
    const execute = () => SharedHoldBridge.locked(holds, h.proposal, async bridge =>
      admitQa(h.proposal, journal, new CoordinatedCloseAdmissionPort(h.proposal, policy.eligibility, bridge,
        async () => structuredClone(current), 'test', request), h.authorization, () => Date.parse(at)))
    expect(await execute()).toBe('qa')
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
