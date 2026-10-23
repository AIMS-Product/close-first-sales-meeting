import { describe, expect, it, vi } from 'vitest'
import { mkdtemp, writeFile, rm, access } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { runRecurringPilot, recurringConfigurationDigest, type RecurringPilotConfiguration } from '../src/release/runRecurringPilot.js'
import { releaseDigest, RELEASE_STAGING_OWNER } from '../src/release/stagedRelease.js'
import { activation, harness } from './ownedSinceFixtures.js'

function configuration(): RecurringPilotConfiguration {
  const h=harness(),{approvedPlanDigests:_digests,leadIds:_ids,pilotId:_pilot,...date}=activation(h.plan)
  const config:RecurringPilotConfiguration={policy:{companyId:h.plan.companyId,automationId:'fixture-pilot',
    eligibility:{organizationId:h.plan.organizationId,closerIds:['user_closer'],pipelineId:'pipe_test',lostStatusId:'stat_lost',
      protectedStatusIds:[],exceptionPolicyConfirmed:false,pilotCutoff:null},manualExclusionFieldId:'cf_exclusion',maximumOwnershipScanAgeMs:120000,
    manualExclusionPolicyReference:null,stagingOwnerId:RELEASE_STAGING_OWNER},python:'/fixture/.local-automation-venv/bin/python',
    activation:{enabled:false,approvalReference:null,policyDigest:'',configurationDigest:'',leadIds:['lead_one'],ownershipEventIds:{lead_one:'ev_current'},
      ownershipWorkerReceipt:null,stagingStorageReceipt:null},maximumReleases:1,date}
  config.activation.policyDigest=releaseDigest(config.policy)
  config.activation.configurationDigest=recurringConfigurationDigest(config)
  return config
}
describe('recurring pilot command approval boundary', () => {
  it.each(['disabled','scope_changed','date_budget_changed','cutoff_missing'])('rejects %s before filesystem outputs, credentials or network access', async mutation => {
    const config=configuration(),root=await mkdtemp(join(tmpdir(),'lane1-recurring-cli-test-'))
    const network=vi.spyOn(globalThis,'fetch')
    try {
      if(mutation==='scope_changed')config.activation.leadIds=['lead_unapproved']
      if(mutation==='date_budget_changed')config.date.maximumWrites=4
      if(mutation==='cutoff_missing'){
        config.activation.enabled=true;config.activation.approvalReference='fixture';
        config.activation.ownershipWorkerReceipt='fixture';config.activation.stagingStorageReceipt='fixture'
      }
      const path=join(root,'pilot.json'),output=join(root,'output')
      await writeFile(path,JSON.stringify(config))
      await expect(runRecurringPilot(['--config',path,'--output',output,'--mode','apply'])).rejects.toThrow()
      await expect(access(output)).rejects.toThrow();expect(network).not.toHaveBeenCalled()
    }finally{network.mockRestore();await rm(root,{recursive:true})}
  })
})
