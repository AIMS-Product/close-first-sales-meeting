import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import pg from 'pg'
import { assertHistoricalBatchApproved, runHistoricalDateBatch, type HistoricalDateBatch,
  type HistoricalDateApproval, type HistoricalOutcome } from './historicalOwnedSinceBatch.js'
import { createHistoricalOwnedSinceRuntime } from './ownedSinceRuntime.js'
import type { OwnedSincePlan } from './ownedSinceProjection.js'

export async function runHistoricalCorrections(args:string[]){
  const {values}=parseArgs({args,strict:true,options:{batch:{type:'string'},approval:{type:'string'},output:{type:'string'},mode:{type:'string'},offset:{type:'string'},limit:{type:'string'}}})
  if(!values.batch||!values.approval||!values.output||!['apply','replay','reconcile'].includes(values.mode??''))
    throw new Error('explicit_historical_batch_approval_output_and_mode_required')
  const batch=JSON.parse(await readFile(resolve(values.batch),'utf8')) as HistoricalDateBatch
  const approval=JSON.parse(await readFile(resolve(values.approval),'utf8')) as HistoricalDateApproval
  assertHistoricalBatchApproved(batch,approval) // No DB connection or provider request before authorization.
  const offset=Number(values.offset??0),limit=Number(values.limit??5)
  if(!Number.isSafeInteger(offset)||offset<0||offset>=batch.corrections.length||!Number.isSafeInteger(limit)||limit<1||limit>5)
    throw new Error('historical_batch_range_invalid')
  process.umask(0o077)
  const output=resolve(values.output)
  await mkdir(output,{mode:0o700})
  const ca=process.env.LAKEBASE_SSLROOTCERT
  const pool=new pg.Pool({host:process.env.LAKEBASE_HOST,database:process.env.LAKEBASE_DATABASE,
    user:process.env.LAKEBASE_USER,password:process.env.LAKEBASE_PASSWORD,port:Number(process.env.LAKEBASE_PORT??5432),
    ssl:{rejectUnauthorized:true,...(ca?{ca:await readFile(ca,'utf8')}:{})},max:2,
    connectionTimeoutMillis:20_000,application_name:'lane1_settled_date_corrections'})
  const outcomes:HistoricalOutcome[]=[]
  let attempts=0
  try{
    const {rows:[identity]}=await pool.query('select current_user as role,current_database() as database')
    if(identity.role!=='st_gateway_writer'||identity.database!=='databricks_postgres')throw new Error('historical_runtime_identity_mismatch')
    const ports=createHistoricalOwnedSinceRuntime({pool,apiKey:process.env.CLOSE_API_KEY??'',
      python:'/Users/dellis2/Desktop/Repos/Stephen Close/.local-automation-venv/bin/python',evidenceDirectory:output})
    const nativeWrite=ports.writeDate
    ports.writeDate=async plan=>{
      if(values.mode!=='apply')throw new Error('historical_read_only_mode_forbids_put')
      if(attempts>=approval.maximumWrites)throw new Error('historical_batch_write_budget_exhausted')
      attempts++
      await writeFile(join(output,'write-attempts.json'),JSON.stringify({attempts,leadId:plan.leadId,digest:plan.digest},null,2)+'\n',{mode:0o600})
      await nativeWrite(plan)
    }
    await runHistoricalDateBatch(batch,approval,{ports,mode:values.mode as 'apply'|'replay'|'reconcile',offset,limit,
      async existingPlan(plan){
        const client=await pool.connect()
        try{
          await client.query('begin read only')
          await client.query("select set_config('app.company_id',$1,true),set_config('app.close_organization_id',$2,true)",[batch.companyId,batch.organizationId])
          const result=await client.query(`select plan from crm_release.owned_since_action
            where company_id=$1 and organization_id=$2 and lead_id=$3 and pilot_id=$4`,
            [batch.companyId,batch.organizationId,plan.leadId,plan.pilotId])
          await client.query('commit')
          if(result.rows.length>1)throw new Error('historical_multiple_intents_require_review')
          return (result.rows[0]?.plan??null) as OwnedSincePlan|null
        }catch(error){await client.query('rollback');throw error}finally{client.release()}
      },
      async record(result){
        outcomes.push(result)
        await writeFile(join(output,'results.json'),JSON.stringify({mode:values.mode,offset,limit,at:new Date().toISOString(),batchDigest:batch.digest,
          identity,attempts,outcomes},null,2)+'\n',{mode:0o600})
      }})
    if(outcomes.some(row=>row.state==='stopped'))process.exitCode=1
    console.log(JSON.stringify({mode:values.mode,attempts,verified:outcomes.filter(row=>row.state==='verified').length,
      stopped:outcomes.filter(row=>row.state==='stopped').length}))
  }finally{await pool.end()}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  runHistoricalCorrections(process.argv.slice(2)).catch(error=>{
    console.error(error instanceof Error&&/^[a-z_]+$/.test(error.message)?error.message:'historical_date_run_failed');process.exitCode=1
  })
