import {mkdtemp,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {describe,expect,it} from 'vitest'
import {databasePoolConfig} from '../src/release/databasePoolConfig.js'

const lakebase={LAKEBASE_HOST:'h',LAKEBASE_DATABASE:'d',LAKEBASE_USER:'u',LAKEBASE_PASSWORD:'p'}
describe('databasePoolConfig',()=>{
  it('defaults to the unchanged Lakebase verify-full settings',async()=>{
    const ca=join(await mkdtemp(join(tmpdir(),'ca-')),'ca.pem');await writeFile(ca,'PEM')
    expect(await databasePoolConfig({...lakebase,LAKEBASE_SSLROOTCERT:ca},{max:1,connectionTimeoutMillis:20000})).toEqual({
      host:'h',database:'d',user:'u',password:'p',ssl:{rejectUnauthorized:true,ca:'PEM'},max:1,connectionTimeoutMillis:20000})
    expect(await databasePoolConfig({...lakebase,STEELTRAP_DB_BACKEND:'lakebase'},{max:4})).toEqual({
      host:'h',database:'d',user:'u',password:'p',ssl:{rejectUnauthorized:true},max:4})
  })
  it('uses only the Neon URL on neon',async()=>{
    expect(await databasePoolConfig({...lakebase,STEELTRAP_DB_BACKEND:'neon',STEELTRAP_NEON_URL:'postgresql://n/db?sslmode=require'},{max:3}))
      .toEqual({connectionString:'postgresql://n/db?sslmode=require',max:3})
  })
  it('fails loudly on a bad flag or a missing Neon URL',async()=>{
    await expect(databasePoolConfig({...lakebase,STEELTRAP_DB_BACKEND:'databricks'},{})).rejects.toThrow('steeltrap_db_backend_invalid')
    await expect(databasePoolConfig({STEELTRAP_DB_BACKEND:'neon'},{})).rejects.toThrow('steeltrap_neon_url_required')
  })
})
