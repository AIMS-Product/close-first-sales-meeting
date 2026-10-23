/** Operator recovery: native reads and journal acknowledgment only; Close PUT is disabled. */
import 'dotenv/config'
import pg from 'pg'
import {readFile,mkdir,writeFile} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {createOwnedSinceRuntime} from '../src/release/ownedSinceRuntime.js'
import {reconcileOwnedSince,type OwnedSincePlan} from '../src/release/ownedSinceProjection.js'
import type {RecurringPilotConfiguration} from '../src/release/runRecurringPilot.js'

const [configuration,leadId,outputPath]=process.argv.slice(2)
if(!configuration||!leadId||!outputPath)throw new Error('exact_recovery_arguments_required')
const c=JSON.parse(await readFile(configuration,'utf8')) as RecurringPilotConfiguration
if(!c.activation.enabled||!c.activation.approvalReference||!c.activation.leadIds.includes(leadId))throw new Error('recovery_scope_not_approved')
const out=resolve(outputPath);process.umask(0o077);await mkdir(out,{recursive:false,mode:0o700})
const ca=process.env.LAKEBASE_SSLROOTCERT?await readFile(process.env.LAKEBASE_SSLROOTCERT,'utf8'):undefined
const pool=new pg.Pool({host:process.env.LAKEBASE_HOST,database:process.env.LAKEBASE_DATABASE,
  user:process.env.LAKEBASE_USER,password:process.env.LAKEBASE_PASSWORD,
  ssl:{rejectUnauthorized:true,...(ca?{ca}:{})},max:2})
try{
 const client=await pool.connect();let plan:OwnedSincePlan
 try{
  await client.query('begin isolation level repeatable read read only')
  await client.query("select set_config('app.company_id',$1,true),set_config('app.close_organization_id',$2,true)",[c.policy.companyId,c.policy.eligibility.organizationId])
  const rows=await client.query(`select plan from crm_release.owned_since_action where company_id=$1
    and organization_id=$2 and lead_id=$3 and pilot_id=$4 and state in ('intent','recovery')`,
    [c.policy.companyId,c.policy.eligibility.organizationId,leadId,c.policy.automationId])
  if(rows.rowCount!==1)throw new Error('one_existing_date_intent_required')
  plan=rows.rows[0].plan
 }finally{try{await client.query('rollback')}finally{client.release()}}
 if(plan.ownerEventId!==c.activation.ownershipEventIds[leadId]||Date.now()-Date.parse(plan.capturedAt)>86400000)
  throw new Error('recovery_stint_or_age_unapproved')
 const ports=createOwnedSinceRuntime({pool,apiKey:process.env.CLOSE_API_KEY??'',python:c.python,evidenceDirectory:out})
 ports.writeDate=async()=>{throw new Error('recovery_close_writes_forbidden')}
 // Extends only the old receipt's inspection window. Fresh source/scan limits stay unchanged;
 // reconcileOwnedSince has no writeDate call and independently verifies the approved after-value.
 const activation={...c.date,pilotId:plan.pilotId,leadIds:c.activation.leadIds,approvedPlanDigests:[plan.digest],maximumPlanAgeMs:86400000}
 const result=await reconcileOwnedSince(plan,activation,ports)
 await writeFile(join(out,'result.json'),JSON.stringify({leadId,planDigest:plan.digest,...result,
   closeWrites:0,maximumSourceAgeMs:activation.maximumSourceAgeMs,maximumOwnershipScanAgeMs:activation.maximumOwnershipScanAgeMs},null,2)+'\n',{flag:'wx',mode:0o600})
 console.log(JSON.stringify({reconciled:true,leadId,...result,closeWrites:0}))
}finally{await pool.end()}
