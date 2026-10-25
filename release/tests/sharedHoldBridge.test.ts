import { beforeAll, beforeEach, afterAll, describe, it, expect } from 'vitest'
import type pg from 'pg'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { SharedHoldBridge, type SharedHoldConfiguration } from '../src/release/sharedHoldBridge.js'
import { localPool, sharedFixture, resetHolds, pgPlan } from './qaPgFixture.js'

const exec = promisify(execFile)
describe('shared owner PostgreSQL integration', () => {
  let pool: pg.Pool, config: SharedHoldConfiguration
  beforeAll(async () => { pool = localPool(); config = await sharedFixture(pool) })
  beforeEach(async () => { await resetHolds(pool) })
  afterAll(async () => { await pool?.end() })
  it('persists the exact QA token and frozen metadata across separate processes', async () => {
    const proposal = pgPlan(config)
    await SharedHoldBridge.locked(config, proposal, async bridge => {
      await bridge.acquire(proposal)
      expect((await bridge.command({ operation: 'read' })).holds[0]).toMatchObject({ workflow: 'qa', token: proposal.releaseId })
    })
    const rows = (await pool.query('select workflow,token,payload from crm_workflow_control.sales_hold')).rows
    expect(rows[0]).toMatchObject({ workflow: 'qa', token: proposal.releaseId })
    expect(JSON.parse(rows[0].payload)).toMatchObject({ original_closer_id: 'user_closer', source: 'Facebook Ads', entry_source: 'Webinar', represented_person: 'Anthony' })
    await SharedHoldBridge.locked(config, proposal, async bridge => { await expect(bridge.acquire(proposal)).rejects.toThrow() })
  })
  it('preserves an expired SMS-rest hold and refuses any removal operation', async () => {
    const proposal = pgPlan(config)
    await pool.query(`insert into crm_workflow_control.sales_hold values('lead_one','sms_rest','sms_token','2020-01-01','2020-01-02','{}')`)
    await SharedHoldBridge.locked(config, proposal, async bridge => { await expect(bridge.acquire(proposal)).rejects.toThrow() })
    await SharedHoldBridge.locked(config, proposal, async bridge => {
      await expect(bridge.command({ operation: 'release', workflow: 'sms_rest', token: 'sms_token' })).rejects.toThrow()
    })
    expect((await pool.query('select workflow,token from crm_workflow_control.sales_hold')).rows)
      .toEqual([{ workflow: 'sms_rest', token: 'sms_token' }])
  })
  it('refuses changed implementation hashes and wrong tenant binding', async () => {
    const proposal = pgPlan(config)
    await expect(SharedHoldBridge.locked({ ...config, moduleSha256: '0'.repeat(64) }, proposal, async () => {})).rejects.toThrow()
    await expect(SharedHoldBridge.locked(config, { ...proposal, organizationId: 'orga_other' }, async () => {})).rejects.toThrow()
    await pool.query("update crm_workflow_control.workflow_meta set value='wrong' where key='tenant'")
    try { await expect(SharedHoldBridge.locked(config, proposal, async () => {})).rejects.toThrow() }
    finally { await pool.query("update crm_workflow_control.workflow_meta set value=$1 where key='tenant'", [`${proposal.companyId}/${proposal.organizationId}`]) }
  })
  it('serializes independent processes on the common PostgreSQL tenant fence', async () => {
    const proposal = pgPlan(config)
    let secondEntered = false; let second: Promise<void> | undefined
    await SharedHoldBridge.locked(config, proposal, async () => {
      second = SharedHoldBridge.locked(config, proposal, async () => { secondEntered = true })
      await new Promise(resolve => setTimeout(resolve, 150))
      expect(secondEntered).toBe(false)
    })
    await second
    expect(secondEntered).toBe(true)
  })
  it('blocks an actual shared guard in another process, then rejects its write on the durable QA hold', async () => {
    const proposal = pgPlan(config)
    let contender: ReturnType<typeof exec> | undefined
    let contenderFinished = false
    await SharedHoldBridge.locked(config, proposal, async bridge => {
      await bridge.acquire(proposal)
      contender = exec(config.python, ['-c', `import importlib.util,json,sys,psycopg
spec=importlib.util.spec_from_file_location('h',sys.argv[1]);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
def store():
 return m.PostgresStore(psycopg.connect(host=sys.argv[2],port=55439,dbname='postgres',autocommit=True,options='-c search_path=crm_workflow_control'))
m.configured_store=store
writes=[]
class Response:
 def json(self):return {'id':'lead_one','organization_id':'${proposal.organizationId}','custom.'+m.BATCH:'original [STL1 lane1_release permanent]'}
def request(method,url,**kwargs):
 if method=='PUT':writes.append(kwargs)
 return Response()
try:m.guard_request(request)('PUT','https://api.close.com/api/v1/lead/lead_one/',json={'status_id':'lost'})
except RuntimeError:print(json.dumps({'blocked':True,'writes':len(writes)}))`, config.modulePath, config.localTestSocket!], { timeout: 10000 })
      contender.then(() => { contenderFinished = true }, () => { contenderFinished = true })
      await new Promise(resolve => setTimeout(resolve, 150))
      expect(contenderFinished).toBe(false)
    })
    expect(JSON.parse((await contender!).stdout)).toEqual({ blocked: true, writes: 0 })
  })
  it('holds unknown shared-writer intents for reconciliation', async () => {
    await pool.query(`insert into crm_workflow_control.workflow_write(lead_id,token,state,payload) values('lead_one','other','uncertain','{}')`)
    await SharedHoldBridge.locked(config, pgPlan(config), async bridge => {
      await expect(bridge.command({ operation: 'read' })).rejects.toThrow('shared_writer_requires_reconciliation')
    })
  })
  it('retains the durable QA hold after the bridge process crashes', async () => {
    const proposal = pgPlan(config)
    await SharedHoldBridge.locked(config, proposal, async bridge => {
      await bridge.acquire(proposal)
      ;(bridge as unknown as { child: { kill: (signal: string) => void } }).child.kill('SIGKILL')
      await new Promise(resolve => setTimeout(resolve, 30))
      await expect(bridge.command({ operation: 'read' })).rejects.toThrow('shared_hold_bridge_closed')
    })
    await SharedHoldBridge.locked(config, proposal, async bridge => {
      expect((await bridge.command({ operation: 'read' })).holds[0].token).toBe(proposal.releaseId)
    })
  })
})
