import {describe,it,expect,vi} from 'vitest'
import {mkdtemp,writeFile,access,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {maintenanceHarness,runId} from './closerCohortFixtures.js'
import {maintainOwnedSinceCohort,maintenanceConfigurationDigest,validateMaintenanceConfiguration} from '../src/release/ownedSinceMaintenance.js'
import {runOwnedSinceMaintenance} from '../src/release/runOwnedSinceMaintenance.js'
import {runOwnedSinceMaintenanceJob} from '../src/release/runOwnedSinceMaintenanceJob.js'
import {dateActivationGates} from '../src/release/ownedSinceProjection.js'

describe('all-closer date-only maintainer',()=>{
 it('observes every lead without reading for writes, changing dates, owners or tags',async()=>{
  const h=maintenanceHarness();h.c.activation.enabled=false
  const result=await maintainOwnedSinceCohort({raw:h.raw,configuration:h.c,mode:'observe',runId,ports:h.ports})
  expect(result.preview.summary.evaluated).toBe(12);expect(result.dateWrites).toBe(0)
  expect(h.ports.assertSettled).not.toHaveBeenCalled();expect(h.writeDate).not.toHaveBeenCalled()
 })
 it('updates at most five dates using durable intents and preserves every other field',async()=>{
  const h=maintenanceHarness(),before=structuredClone(h.raw.rows.map(r=>r.lead))
  const result=await maintainOwnedSinceCohort({raw:h.raw,configuration:h.c,mode:'apply',runId,ports:h.ports})
  expect(result).toMatchObject({dateWrites:5,dateWriteAttempts:5,releaseWrites:0,stopped:false})
  expect(h.stored.size).toBe(5);expect([...h.states.values()]).toEqual(Array(5).fill('verified'))
  for(let i=0;i<before.length;i++){
   const old={...before[i]},after={...h.raw.rows[i].lead};delete old['custom.cf_since'];delete after['custom.cf_since']
   expect(after).toEqual(old)
  }
 })
 it('does zero writes on replay when the cohort dates already match',async()=>{
  const h=maintenanceHarness(3)
  await maintainOwnedSinceCohort({raw:h.raw,configuration:h.c,mode:'apply',runId,ports:h.ports})
  const result=await maintainOwnedSinceCohort({raw:h.raw,configuration:h.c,mode:'apply',runId,ports:h.ports})
  expect(result.dateWrites).toBe(0);expect(result.dateWriteAttempts).toBe(0);expect(h.writeDate).toHaveBeenCalledTimes(3)
 })
 it('keeps pre-cutover historical date differences read-only',async()=>{
  const h=maintenanceHarness();h.raw.rows.forEach(row=>row.meetings[0].date_updated='2026-09-21T20:00:00Z')
  const result=await maintainOwnedSinceCohort({raw:h.raw,configuration:h.c,mode:'apply',runId,ports:h.ports})
  expect(result.preview.summary.baselineDateDifferences).toBe(12);expect(result.dateWrites).toBe(0)
  expect(h.ports.readFresh).not.toHaveBeenCalled();expect(h.writeDate).not.toHaveBeenCalled()
 })
 it('stops before any new write when a prior outcome is unresolved',async()=>{
  const h=maintenanceHarness();vi.mocked(h.ports.assertSettled).mockRejectedValue(new Error('prior_date_write_requires_reconciliation'))
  const result=await maintainOwnedSinceCohort({raw:h.raw,configuration:h.c,mode:'apply',runId,ports:h.ports})
  expect(result.stopped).toBe(true);expect(result.results).toHaveLength(1);expect(h.writeDate).not.toHaveBeenCalled()
 })
 it('records a possible applied-but-timeout write without retry or later lead writes',async()=>{
  const h=maintenanceHarness();h.writeDate.mockRejectedValueOnce(new Error('timeout'))
  const result=await maintainOwnedSinceCohort({raw:h.raw,configuration:h.c,mode:'apply',runId,ports:h.ports})
  expect(result).toMatchObject({dateWrites:0,dateWriteAttempts:1,releaseWrites:0,stopped:true})
  expect(h.writeDate).toHaveBeenCalledOnce();expect([...h.states.values()]).toEqual(['recovery'])
 })
 it('rejects fresh roster drift before a date intent',async()=>{
  const h=maintenanceHarness();vi.mocked(h.ports.readFresh).mockImplementation(async id=>{const raw=h.one(id);raw.closerIds.pop();return raw})
  const result=await maintainOwnedSinceCohort({raw:h.raw,configuration:h.c,mode:'apply',runId,ports:h.ports})
  expect(result.stopped).toBe(true);expect(h.stored.size).toBe(0);expect(h.writeDate).not.toHaveBeenCalled()
 })
 it.each(['disabled','receipt','closers','scope_digest','extra_leads','tampered_budget','historical_mode','freshness'])('rejects %s before applying',kind=>{
  const h=maintenanceHarness(),c=h.c
  if(kind==='disabled')c.activation.enabled=false
  if(kind==='receipt')c.date.ownershipWorker.coordinationReceipt=null
  if(kind==='closers')c.date.ownershipWorker.delegatedCloserIds=c.date.ownershipWorker.delegatedCloserIds.slice(1)
  if(kind==='scope_digest')c.date.ownershipWorker.closerScopeDigest='0'.repeat(64)
  if(kind==='extra_leads')c.date.ownershipWorker.delegatedLeadIds=['lead_other']
  if(kind==='historical_mode')c.date.ownershipWorker.mode='settled_historical'
  if(kind==='freshness')c.date.maximumSourceAgeMs=86400000
  c.activation.configurationDigest=maintenanceConfigurationDigest(c)
  if(kind==='tampered_budget')c.policy.maximumDateWrites=6
  expect(()=>validateMaintenanceConfiguration(c,'apply')).toThrow()
 })
 it('checks closer-wide source delegation in the underlying date coordinator',async()=>{
  const h=maintenanceHarness(1)
  await maintainOwnedSinceCohort({raw:h.raw,configuration:h.c,mode:'apply',runId,ports:h.ports})
  const plan=[...h.stored.values()][0]
  const activation={...h.c.date,companyId:plan.companyId,organizationId:plan.organizationId,pilotId:plan.pilotId,
   approvedPlanDigests:[plan.digest],leadIds:[plan.leadId],maximumWrites:5}
  expect(dateActivationGates(plan,activation,h.raw.population.capturedAt)).toEqual([])
  activation.ownershipWorker.closerScopeDigest='0'.repeat(64)
  expect(dateActivationGates(plan,activation,h.raw.population.capturedAt)).toContain('closer_wide_date_writer_not_delegated')
 })
 it('rejects a disabled apply command before output creation or provider access',async()=>{
  const h=maintenanceHarness();h.c.activation.enabled=false
  const root=await mkdtemp(join(tmpdir(),'all-closer-disabled-')),config=join(root,'config.json'),output=join(root,'output')
  const network=vi.spyOn(globalThis,'fetch')
  try{
   await writeFile(config,JSON.stringify(h.c))
   await expect(runOwnedSinceMaintenance(['--config',config,'--output',output,'--mode','apply'])).rejects.toThrow('closer_wide_maintenance_not_approved')
   await expect(access(output)).rejects.toThrow();expect(network).not.toHaveBeenCalled()
  }finally{network.mockRestore();await rm(root,{recursive:true})}
 })
})

describe('maintenance deployment entry point',()=>{
 it.each(['missing','tampered','invalid_mode'])('rejects %s job configuration before providers',async kind=>{
  const network=vi.spyOn(globalThis,'fetch')
  try{
   const env:NodeJS.ProcessEnv={}
   if(kind!=='missing'){
    env.OWNED_SINCE_MAINTENANCE_CONFIG='{}';env.OWNED_SINCE_MAINTENANCE_CONFIG_SHA256='0'.repeat(64)
    if(kind==='invalid_mode')env.OWNED_SINCE_MAINTENANCE_MODE='release_everyone'
   }
   await expect(runOwnedSinceMaintenanceJob(env)).rejects.toThrow('recurring_job_configuration_invalid')
   expect(network).not.toHaveBeenCalled()
  }finally{network.mockRestore()}
 })
})
