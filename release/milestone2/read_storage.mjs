/** Read-only installation/permission preflight using the existing credential file. */
import { parseArgs } from 'node:util'
import { mkdir,writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { config } from 'dotenv'
import pg from 'pg'
import { qaStoragePreflight } from '../dist/release/qaStoragePreflight.js'
const {values}=parseArgs({strict:true,options:{output:{type:'string'},'env-file':{type:'string'}}})
if(!values.output || !values['env-file']) throw new Error('output_and_existing_env_file_required')
config({path:values['env-file'],quiet:true})
if(process.env.LAKEBASE_DATABASE!=='databricks_postgres') throw new Error('existing_database_scope_mismatch')
const pool=new pg.Pool({host:process.env.LAKEBASE_HOST,database:process.env.LAKEBASE_DATABASE,
  user:process.env.LAKEBASE_USER,password:process.env.LAKEBASE_PASSWORD,port:Number(process.env.LAKEBASE_PORT??5432),
  ssl:{rejectUnauthorized:true},connectionTimeoutMillis:15000,
  options:'-c default_transaction_read_only=on -c statement_timeout=15000'})
try{
  const result=await qaStoragePreflight(pool,{database:'databricks_postgres',
    companyId:'88a28173-2a61-4cbb-92ea-f6b8be4592f3',organizationId:'orga_Qwbx9tyUrl7Jdjurg9xJ8N6w1MN4PD2NQOgIhd8r7rC'})
  const output=resolve(values.output);await mkdir(output,{recursive:false,mode:0o700})
  await writeFile(resolve(output,'storage.json'),JSON.stringify(result,null,2),{flag:'wx',mode:0o600})
  console.log(JSON.stringify({ready:result.ready,gates:result.gates,readOnly:result.identity.read_only,tls:result.identity.tls,dataWrites:0}))
}finally{await pool.end()}
