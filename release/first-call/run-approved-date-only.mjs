// Explicitly requested one-field correction of the previously approved batch.
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {parseArgs} from 'node:util';
import {createHash} from 'node:crypto';
import pg from 'pg';
import {assertHistoricalBatchApproved} from '../src/release/historicalOwnedSinceBatch.ts';
import {correctDateOnlyChunk,dateOnlyOwnerMatches} from '../src/release/dateOnlyCorrection.ts';
import {PgOwnedSinceJournal} from '../src/release/ownedSinceJournal.ts';
import {createOwnedSinceDateWriter,OWNED_SINCE_FIELD,OWNED_SINCE_ORG} from '../src/release/ownedSinceRuntime.ts';
import {HISTORICAL_OWNER_WORKER as scope} from '../src/release/historicalOwnedSincePolicy.ts';
import {fieldValue,utcTimestamp} from '../src/ownership/ownerSincePolicy.ts';
const {values}=parseArgs({options:{batch:{type:'string'},approval:{type:'string'},'field-only-approval':{type:'string'},output:{type:'string'},mode:{type:'string'},limit:{type:'string'}}});
if(!values.batch||!values.approval||!values['field-only-approval']||!values.output||!['preview','apply'].includes(values.mode))throw Error('explicit_date_only_arguments_required');
const batch=JSON.parse(await readFile(resolve(values.batch),'utf8'));
const approval=JSON.parse(await readFile(resolve(values.approval),'utf8'));
const fieldApproval=JSON.parse(await readFile(resolve(values['field-only-approval']),'utf8'));
assertHistoricalBatchApproved(batch,approval);
if(fieldApproval.approvedBatchDigest!==batch.digest||!fieldApproval.skipReleaseEligibilityChecks||!fieldApproval.approvalReference)throw Error('explicit_field_only_approval_required');
const limit=Number(values.limit??batch.corrections.length);
if(!Number.isInteger(limit)||limit<1||limit>batch.corrections.length)throw Error('date_only_limit_invalid');
process.umask(0o077);const output=resolve(values.output);await mkdir(output,{mode:0o700});
const save=(name,value)=>writeFile(join(output,name),JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600});
const trace=[];const key=process.env.CLOSE_API_KEY;if(!key)throw Error('existing_close_key_required');
const headers={Authorization:`Basic ${Buffer.from(key+':').toString('base64')}`,'Content-Type':'application/json'};
async function nativeRead(path,body){
 if(path!==`/custom_field/lead/${OWNED_SINCE_FIELD}/`&&path!=='/data/search/')throw Error('date_only_read_endpoint_denied');
 for(let attempt=0;attempt<7;attempt++){
  const response=await fetch('https://api.close.com/api/v1'+path,{method:body?'POST':'GET',headers,...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(30000)});
  const bytes=await response.arrayBuffer();trace.push({at:new Date().toISOString(),method:body?'POST_SEARCH':'GET',path,status:response.status,sha256:createHash('sha256').update(Buffer.from(bytes)).digest('hex')});
  if(response.status===429||response.status>=500){await new Promise(r=>setTimeout(r,Math.min(30000,Math.max(1000,Number(response.headers.get('retry-after')??2)*1000))));continue}
  if(!response.ok)throw Error('date_only_native_read_failed');
  return JSON.parse(Buffer.from(bytes).toString('utf8'));
 }
 throw Error('date_only_read_retries_exhausted');
}
const ca=process.env.LAKEBASE_SSLROOTCERT;
const pool=new pg.Pool({host:process.env.LAKEBASE_HOST,database:process.env.LAKEBASE_DATABASE,user:process.env.LAKEBASE_USER,password:process.env.LAKEBASE_PASSWORD,port:Number(process.env.LAKEBASE_PORT??5432),ssl:{rejectUnauthorized:true,...(ca?{ca:await readFile(ca,'utf8')}:{})},max:2,connectionTimeoutMillis:20000});
const control=await pool.connect();const journal=new PgOwnedSinceJournal(pool);
const writer=createOwnedSinceDateWriter(key);
let attempts=0;const results=[];
async function readMany(plans){
 const ids=plans.map(p=>p.leadId);
 const data=await nativeRead('/data/search/',{query:{type:'and',queries:[{type:'object_type',object_type:'lead'},{type:'or',queries:ids.map(value=>({type:'id',value}))}]},_fields:{lead:['id','organization_id',`custom.${scope.ownerFieldId}`,`custom.${OWNED_SINCE_FIELD}`]},_limit:5});
 if(!Array.isArray(data.data)||data.cursor!==null)throw Error('date_only_read_completeness_unknown');
 const leads={};
 for(const row of data.data){
  if(!ids.includes(row.id)||row.organization_id!==OWNED_SINCE_ORG||leads[row.id])throw Error('date_only_native_scope_mismatch');
  const owner=fieldValue(row,scope.ownerFieldId)??null,since=fieldValue(row,OWNED_SINCE_FIELD)??null;
  if(owner!==null&&typeof owner!=='string'||since!==null&&typeof since!=='string')throw Error('date_only_native_value_invalid');
  leads[row.id]={ownerId:owner,sinceAt:since===null?null:utcTimestamp(since)};
 }
 const {rows}=await control.query(`select o.lead_id,o.owner_id,o.event_id,o.since_at,
  exists(select 1 from app.close_owner_since_queue q where q.company_id=o.company_id and q.lead_id=o.lead_id
  and (q.completed_at is null or q.error_code is not null)) unfinished
  from app.close_owner_since_current o where o.company_id=$1 and o.lead_id=any($2::text[])`,[scope.companyId,ids]);
 return {leads,proofs:Object.fromEntries(rows.map(r=>[r.lead_id,{ownerId:r.owner_id,eventId:r.event_id,sinceAt:new Date(r.since_at).toISOString(),unfinished:r.unfinished}]))};
}
try{
 const {rows:[identity]}=await control.query('select current_user role,current_database() database');
 if(identity.role!=='st_gateway_writer'||identity.database!=='databricks_postgres')throw Error('date_only_runtime_identity_mismatch');
 await control.query("select set_config('app.company_id',$1,false),set_config('app.close_organization_id',$2,false)",[scope.companyId,scope.organizationId]);
 const definition=await nativeRead(`/custom_field/lead/${OWNED_SINCE_FIELD}/`);
 if(definition.id!==OWNED_SINCE_FIELD||definition.organization_id!==OWNED_SINCE_ORG||definition.name!=='Current Owner Since'||definition.type!=='datetime'||definition.accepts_multiple_values!==false)throw Error('date_only_datetime_contract_changed');
 const {rows:existing}=await control.query('select lead_id,pilot_id,state from crm_release.owned_since_action where company_id=$1 and organization_id=$2',[scope.companyId,scope.organizationId]);
 const pilots=new Map(batch.corrections.map(c=>[c.plan.pilotId,c.plan.leadId]));
 const ours=existing.filter(r=>pilots.get(r.pilot_id)===r.lead_id);
 if(ours.some(r=>r.state!=='verified'))throw Error('existing_date_recovery_requires_read_only_reconciliation');
 const completed=new Set(ours.map(r=>r.lead_id));
 const remaining=batch.corrections.map(c=>c.plan).filter(p=>!completed.has(p.leadId)).slice(0,limit);
 await save('execution-authority.json',{batchDigest:batch.digest,fieldApproval,identity,existingVerified:completed.size,selected:remaining.length,oneFieldOnly:OWNED_SINCE_FIELD});
 for(let index=0;index<remaining.length;index+=5){
  const plans=remaining.slice(index,index+5),name=String(index).padStart(5,'0');
  if(values.mode==='preview'){
   const snapshot=await readMany(plans);
   await save(`preview-${name}.json`,plans.map(p=>({leadId:p.leadId,ownerMatches:dateOnlyOwnerMatches(p,snapshot),fieldId:p.fieldId,current:snapshot.leads[p.leadId]?.sinceAt,approvedBefore:p.before,after:p.after})));
   continue;
  }
  const extra=plans.slice(1).map(p=>`owner-since|${scope.companyId}|${p.leadId}`).sort(),acquired=[];
  try{
   await journal.withFence(plans[0],async()=>{
    if(extra.length){const {rows}=await control.query('select key,pg_try_advisory_lock(hashtextextended(key,0)) locked from unnest($1::text[]) x(key)',[extra]);for(const r of rows)if(r.locked)acquired.push(r.key);if(acquired.length!==extra.length)throw Error('date_only_owner_worker_busy')}
    let writeIndex=0;
    const ports={read:readMany,state:p=>journal.find(p),begin:p=>journal.begin(p,{maximumWrites:1,approvalReference:fieldApproval.approvalReference}),
     async write(p){
      const order=writeIndex++;await new Promise(r=>setTimeout(r,order*200));
      if(attempts>=approval.maximumWrites)throw Error('date_only_write_budget_exhausted');
      await save(`attempt-${p.leadId}.json`,{leadId:p.leadId,fieldId:p.fieldId,after:p.after,planDigest:p.digest,at:new Date().toISOString()});attempts++;await writer(p);
     },verified:p=>journal.verified(p),recovery:(p,reason)=>journal.recovery(p,reason)};
    const outcome=await correctDateOnlyChunk(plans,ports,{...fieldApproval,approvedPlanDigests:plans.map(p=>p.digest)});
    results.push(...outcome);await save(`chunk-${name}.json`,{at:new Date().toISOString(),batchDigest:batch.digest,outcome,attempts});
   },'absent_date_pilot');
  }finally{for(const key of acquired)await control.query('select pg_advisory_unlock(hashtextextended($1,0))',[key])}
  console.log(JSON.stringify({at:new Date().toISOString(),processed:results.length,verified:completed.size+results.filter(r=>['verified','already_correct'].includes(r.state)).length,held:results.filter(r=>r.state==='held').length,recovery:results.filter(r=>r.state==='recovery').length,attempts}));
  if(results.some(r=>r.state==='recovery'))throw Error('date_only_recovery_stops_continuation');
 }
 await save('results.json',{at:new Date().toISOString(),mode:values.mode,batchDigest:batch.digest,priorVerified:completed.size,attempts,results});
}finally{await save('http-trace.json',trace);control.release();await pool.end();}
