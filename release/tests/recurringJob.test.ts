import {createHash} from 'node:crypto'
import {describe,it,expect} from 'vitest'
import {recurringJobConfiguration} from '../src/release/runRecurringJob.js'

describe('scheduled recurring pilot configuration',()=>{
  const source='{"activation":{"enabled":false}}'
  const valid={RECURRING_PILOT_CONFIG:source,RECURRING_PILOT_CONFIG_SHA256:createHash('sha256').update(source).digest('hex')}
  it('defaults to observe with an exact configuration hash',()=>{
    expect(recurringJobConfiguration(valid)).toEqual({source,mode:'observe'})
  })
  it('allows explicit apply without changing the inner pilot approval gates',()=>{
    expect(recurringJobConfiguration({...valid,RECURRING_PILOT_MODE:'apply'}).mode).toBe('apply')
  })
  it.each(['missing','hash_changed','source_changed','invalid_mode'])('rejects %s before output or providers',mutation=>{
    const env:NodeJS.ProcessEnv={...valid}
    if(mutation==='missing')delete env.RECURRING_PILOT_CONFIG
    if(mutation==='hash_changed')env.RECURRING_PILOT_CONFIG_SHA256='0'.repeat(64)
    if(mutation==='source_changed')env.RECURRING_PILOT_CONFIG=source+' '
    if(mutation==='invalid_mode')env.RECURRING_PILOT_MODE='activate_everything'
    expect(()=>recurringJobConfiguration(env)).toThrow('recurring_job_configuration_invalid')
  })
})
