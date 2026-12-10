import {readFile} from 'node:fs/promises'
import type pg from 'pg'

/** pg pool settings for STEELTRAP_DB_BACKEND: lakebase (default, verify-full) or neon (STEELTRAP_NEON_URL). */
export async function databasePoolConfig(env:NodeJS.ProcessEnv,options:pg.PoolConfig):Promise<pg.PoolConfig>{
  const backend=env.STEELTRAP_DB_BACKEND||'lakebase'
  if(backend==='neon'){
    if(!env.STEELTRAP_NEON_URL)throw new Error('steeltrap_neon_url_required')
    return {connectionString:env.STEELTRAP_NEON_URL,...options}
  }
  if(backend!=='lakebase')throw new Error('steeltrap_db_backend_invalid')
  const ca=env.LAKEBASE_SSLROOTCERT?await readFile(env.LAKEBASE_SSLROOTCERT,'utf8'):undefined
  return {host:env.LAKEBASE_HOST,database:env.LAKEBASE_DATABASE,user:env.LAKEBASE_USER,
    password:env.LAKEBASE_PASSWORD,ssl:{rejectUnauthorized:true,...(ca?{ca}:{})},...options}
}
