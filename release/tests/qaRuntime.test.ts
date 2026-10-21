import { beforeAll,beforeEach,afterAll,describe,it,expect,vi } from 'vitest'
import type pg from 'pg'
import {readFile} from 'node:fs/promises'
import { localPool,sharedFixture,resetHolds,TENANT_ORG } from './qaPgFixture.js'
import { policy } from './qaFixtures.js'
import { readQaControl } from '../src/release/qaControlReader.js'
import { CloseReleaseReader } from '../src/release/closeReleaseReader.js'
import { qaFreshReader,previewQaLeadCoordinated,applyQaWithRuntime } from '../src/release/qaRuntime.js'
import { qaStoragePreflight } from '../src/release/qaStoragePreflight.js'

const company=policy.companyId
describe('exact-lead runtime evidence composition',()=>{
  let pool:pg.Pool
  beforeAll(async()=>{
    pool=localPool()
    await pool.query(await readFile(new URL('../sql/001_qa_journal.sql',import.meta.url),'utf8'))
    await pool.query(`create schema if not exists app;
      create table if not exists app.company_users(company_id uuid,id text,display_name text,status text,sales_team_lane integer);
      create table if not exists app.company_user_provider_accounts(company_id uuid,company_user_id text,provider text,source_domain text,provider_user_id text);
      create table if not exists app.close_owner_since_current(company_id uuid,lead_id text,owner_id text,event_id text,since_at timestamptz,verified_at timestamptz);
      create table if not exists app.close_owner_since_queue(company_id uuid,lead_id text,event_id text,completed_at timestamptz,error_code text);
      create table if not exists app.close_owner_since_scan(company_id uuid,scanned_through timestamptz);`)
  })
  beforeEach(async()=>{
    await pool.query('truncate app.close_owner_since_queue,app.company_users,app.company_user_provider_accounts,app.close_owner_since_current,app.close_owner_since_scan')
    await pool.query(`insert into app.company_users values($1,'closer','Closer','active',1),($1,'qa','QA','active',2)`,[company])
    await pool.query(`insert into app.company_user_provider_accounts values($1,'closer','close','crm','user_closer'),($1,'qa','close','crm','user_qa')`,[company])
    await pool.query(`insert into app.close_owner_since_current values($1,'lead_one','user_closer','ev_lead_one','2026-09-21T15:00:00Z',clock_timestamp())`,[company])
    await pool.query(`insert into app.close_owner_since_scan values($1,clock_timestamp())`,[company])
  })
  afterAll(async()=>{await pool?.end()})
  function reader(org=TENANT_ORG){
    const request=vi.fn<typeof fetch>().mockImplementation(async url=>{
      const path=new URL(url as string).pathname
      let result:unknown
      if(path.includes('/status/')) result={data:[{id:'stat_opp_open',organization_id:org,type:'active'}]}
      else if(path.includes('/lead/')) result={id:'lead_one',organization_id:org,date_created:'2026-01-01T00:00:00Z',date_updated:'2026-10-21T15:00:00Z',
        status_id:'stat_open','custom.cf_owner':'user_closer','custom.cf_since':'2026-09-21T15:00:00.000Z',
        'custom.cf_source':null,'custom.cf_origin':'Webinar','custom.cf_batch':null}
      else if(path.includes('/meeting/'))result={data:[],has_more:false}
      else result={data:[{id:'oppo_lead_one',lead_id:'lead_one',organization_id:org,user_id:'user_closer',pipeline_id:'pipe_sales',status_id:'stat_opp_open',status_type:'active'}],has_more:false}
      return new Response(JSON.stringify(result))
    })
    return {close:new CloseReleaseReader('test',org,request,async()=>{},0),request}
  }
  it('reads only the exact ownership proof, current roster and checkpoint in a read-only transaction',async()=>{
    const control=await readQaControl(pool,company,'lead_one','user_qa')
    expect(control).toMatchObject({proof:{eventId:'ev_lead_one',ownerId:'user_closer'},closerIds:['user_closer'],qaRepVerified:true,
      identity:{read_only:'on',isolation:'repeatable read'}})
    expect((await readQaControl(pool,company,'lead_missing','user_qa')).proof).toBeNull()
  })
  it('builds complete current snapshots and retains blank acquisition independently of verified webinar origin',async()=>{
    const {close,request}=reader()
    const read=qaFreshReader(pool,close,{policy:{...policy,eligibility:{...policy.eligibility,organizationId:TENANT_ORG}},sinceFieldId:'cf_since',overrideFieldId:'cf_override'},async()=>({state:'none'}))
    const fresh=await read('lead_one')
    expect(fresh).toMatchObject({sourceValue:null,originValue:'Webinar',sourceEvidenceIssues:[],holds:null,
      release:{stable:true,dealsComplete:true,meetingsComplete:true,readErrors:[]}})
    expect(request.mock.calls.every(call=>call[1]?.method==='GET')).toBe(true)
    expect(request.mock.calls).toHaveLength(5)
  })
  it('holds a changed closer roster and inactive QA rep before admission',async()=>{
    await pool.query("update app.company_users set status='inactive' where id='qa'")
    const {close}=reader()
    const read=qaFreshReader(pool,close,{policy:{...policy,eligibility:{...policy.eligibility,organizationId:TENANT_ORG,closerIds:['user_stale']}},sinceFieldId:'cf_since',overrideFieldId:'cf_override'})
    expect((await read('lead_one')).release.readErrors).toEqual(['closer_roster_changed_refresh_preview','qa_assignee_not_verified_active'])
  })
  it('can build an exact coordinated preview with zero persisted holds or journal writes',async()=>{
    const holds=await sharedFixture(pool);await resetHolds(pool)
    const p={...policy,sharedHoldRevision:holds.moduleSha256,eligibility:{...policy.eligibility,organizationId:TENANT_ORG}}
    const {close}=reader()
    const read=qaFreshReader(pool,close,{policy:p,sinceFieldId:'cf_since',overrideFieldId:'cf_override'},async()=>({state:'none'}))
    const proposal=await previewQaLeadCoordinated(read,p,holds,'lead_one')
    expect(proposal).toMatchObject({executable:true,originValue:'Webinar',representedPerson:'Anthony',sourceValue:null})
    expect((await pool.query('select count(*)::int n from crm_workflow_control.sales_hold')).rows[0].n).toBe(0)
  })
  it('holds a lead while its ownership worker has unfinished or failed work',async()=>{
    await pool.query("insert into app.close_owner_since_queue values($1,'lead_one','ev_pending',null,null)",[company])
    const {close}=reader()
    const read=qaFreshReader(pool,close,{policy:{...policy,eligibility:{...policy.eligibility,organizationId:TENANT_ORG}},sinceFieldId:'cf_since',overrideFieldId:'cf_override'})
    expect((await read('lead_one')).release.readErrors).toContain('ownership_worker_pending_or_error')
  })
  it('holds wrong tenant, unverified TLS, and schema-version mismatches in storage preflight',async()=>{
    await sharedFixture(pool)
    expect((await qaStoragePreflight(pool,{database:'postgres',companyId:company,organizationId:'orga_wrong',localFixture:true})).gates).toContain('shared_store_tenant_mismatch')
    expect((await qaStoragePreflight(pool,{database:'postgres',companyId:company,organizationId:TENANT_ORG})).gates).toContain('storage_tls_unverified')
    await pool.query("update crm_release.schema_meta set value='old' where key='version'")
    try{expect((await qaStoragePreflight(pool,{database:'postgres',companyId:company,organizationId:TENANT_ORG,localFixture:true})).gates).toContain('journal_schema_version_mismatch')}
    finally{await pool.query("update crm_release.schema_meta set value='2' where key='version'")}
  })
  it('rejects disabled production composition before touching any service',async()=>{
    await expect(applyQaWithRuntime({authorization:{enabled:false}} as any)).rejects.toThrow('qa_admission_disabled_or_unapproved')
  })
})
