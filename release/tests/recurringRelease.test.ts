import { describe, expect, it, vi } from 'vitest'
import { evidence, harness, activation } from './ownedSinceFixtures.js'
import { planRecurringRelease, applyRecurringRelease, type RecurringReleasePolicy } from '../src/release/recurringRelease.js'
import { releaseDigest, RELEASE_STAGING_OWNER, assertStagedReleasePlan } from '../src/release/stagedRelease.js'

const policy = (): RecurringReleasePolicy => ({companyId:'88a28173-2a61-4cbb-92ea-f6b8be4592f3',automationId:'recurring-test',
  eligibility:{organizationId:'orga_Qwbx9tyUrl7Jdjurg9xJ8N6w1MN4PD2NQOgIhd8r7rC',closerIds:['user_closer'],
    pipelineId:'pipe_78hyBUVS7IKikGEmstObu1',lostStatusId:'stat_lost',protectedStatusIds:['stat_dnc'],
    exceptionPolicyConfirmed:false,pilotCutoff:'2026-10-21T00:00:00Z'},
  manualExclusionFieldId:'cf_exclusion',maximumOwnershipScanAgeMs:120000,manualExclusionPolicyReference:'test fixture only',stagingOwnerId:RELEASE_STAGING_OWNER})
const raw = () => {
  const r=evidence()
  r.rows[0].meetings[0].starts_at='2026-09-21T18:00:00Z'
  r.rows[0].lead['custom.cf_since']='2026-09-21T18:00:00Z';r.rows[0].fresh={...r.rows[0].lead}
  return r
}
describe('recurring first-meeting release under temporary Dom staging', () => {
  it('reuses verified genuine ownership, selects explicit target and plans only owner/tag', () => {
    const row=planRecurringRelease(raw(),policy())[0]
    expect(row.release.decision).toBe('eligible');expect(row.release.targetDealId).toBe('oppo_target')
    expect(row.release.triggerAt).toBe('2026-10-21T18:00:00.000Z')
    expect(row.releasePlan?.version).toBe('recurring_release_dom.v1')
    expect(row.releasePlan?.tag).toBe('Released - Original closer')
    expect(Object.keys(row.releasePlan!.after)).toHaveLength(2)
    assertStagedReleasePlan(row.releasePlan!)
  })
  it('does not release based on older assignment when first meeting is under thirty days', () => {
    const r=raw();r.rows[0].meetings[0].starts_at='2026-10-01T18:00:00Z'
    const row=planRecurringRelease(r,policy())[0]
    expect(row.gates).toContain('first_meeting_under_30_days');expect(row.releasePlan).toBeNull()
    expect(row.datePlan?.after).toBe('2026-10-01T18:00:00.000Z')
  })
  it('never imports the initial cleanup ownership fallback when no booking exists', () => {
    const r=raw();r.rows[0].meetings=[]
    const row=planRecurringRelease(r,policy())[0]
    expect(row.gates).toContain('no_first_meeting_clock');expect(row.releasePlan).toBeNull()
    expect(row.datePlan?.after).toBeNull()
  })
  it('counts canceled bookings toward the first-meeting clock', () => {
    const r=raw();r.rows[0].meetings[0].status='canceled'
    expect(planRecurringRelease(r,policy())[0].releasePlan).not.toBeNull()
  })
  it('accepts known past declined states under V2 while protecting their future dates', () => {
    const r=raw();r.rows[0].meetings[0].status='declined-by-org'
    expect(planRecurringRelease(r,policy())[0].releasePlan).not.toBeNull()
    r.rows[0].meetings.push({...r.rows[0].meetings[0],id:'acti_declined_future',starts_at:'2026-11-01T12:00:00Z'})
    expect(planRecurringRelease(r,policy())[0].gates).toContain('future_or_in_progress_meeting')
  })
  it('updates a same-ID reschedule date and uses a new clock for each ownership stint', () => {
    const r=raw();r.rows[0].proof.event_id='ev_return';r.rows[0].proof.since_at='2026-10-10T12:00:00Z'
    const row=planRecurringRelease(r,policy())[0]
    expect(row.clock.state).toBe('awaiting_first_booking');expect(row.releasePlan).toBeNull()
  })
  it('excludes backlog and requires an explicit new-release cutoff', () => {
    const p=policy();p.eligibility.pilotCutoff='2026-10-21T18:15:00Z'
    expect(planRecurringRelease(raw(),p)[0].gates).toContain('recurring_backlog_excluded')
    p.eligibility.pilotCutoff=null
    expect(planRecurringRelease(raw(),p)[0].gates).toContain('recurring_cutoff_unset')
  })
  it('protects every future calendar meeting regardless of owner or stale status', () => {
    const r=raw();r.rows[0].meetings.push({...r.rows[0].meetings[0],id:'acti_other',users:['user_other'],
      user_id:'user_other',starts_at:'2026-11-01T12:00:00Z',status:'completed'})
    expect(planRecurringRelease(r,policy())[0].gates).toContain('future_or_in_progress_meeting')
  })
  it.each(['active','won'])('protects another %s deal', status => {
    const r=raw();r.statuses.opportunity.push({id:'stat_other',organization_id:r.organizationId,type:status})
    r.rows[0].deals.push({...r.rows[0].deals[0],id:'oppo_other',user_id:'user_other',status_id:'stat_other',status_type:status})
    const row=planRecurringRelease(r,policy())[0]
    expect(row.releasePlan).toBeNull();expect(row.gates).toContain(status==='active'?'other_active_deal':'won_deal')
  })
  it('does not invent a target when there are multiple eligible target deals', () => {
    const r=raw();r.rows[0].deals.push({...r.rows[0].deals[0],id:'oppo_second'})
    expect(planRecurringRelease(r,policy())[0].gates).toContain('ambiguous_target_deal')
  })
  it('blocks manual Yes without inventing an expiry or extension policy', () => {
    const r=raw();r.rows[0].lead['custom.cf_exclusion']='Yes';r.rows[0].fresh={...r.rows[0].lead}
    expect(planRecurringRelease(r,policy())[0].gates).toContain('approved_release_exclusion')
    const p=policy();p.manualExclusionPolicyReference=null
    expect(planRecurringRelease(raw(),p)[0].gates).toContain('exception_policy_or_evidence_unconfirmed')
  })
  it('accepts earlier Lost only with explicitly supplied trusted event evidence', () => {
    const r=raw();r.rows[0].lead.status_id='stat_lost';r.rows[0].fresh={...r.rows[0].lead}
    r.rows[0].meetings[0].starts_at='2026-10-10T12:00:00Z'
    expect(planRecurringRelease(r,policy())[0].releasePlan).toBeNull()
    const row=planRecurringRelease(r,policy(),{trustedManualLost:{lead_one:{evidenceReference:'fixture:human-manual-event',
      event:{state:'verified',at:'2026-10-21T15:00:00Z',eventId:'ev_lost',ownerId:'user_closer'}}}})[0]
    expect(row.release.trigger).toBe('manual_lost');expect(row.releasePlan).not.toBeNull()
  })
  it('ignores a claimed Lost event with missing evidence, wrong owner or previous-stint time', () => {
    for (const patch of [{evidenceReference:''},{ownerId:'user_previous'},{at:'2026-01-01T00:00:00Z'}]) {
      const r=raw();r.rows[0].lead.status_id='stat_lost';r.rows[0].fresh={...r.rows[0].lead};r.rows[0].meetings=[]
      const event={state:'verified' as const,at:'2026-10-21T15:00:00Z',eventId:'ev_lost',ownerId:'user_closer',...patch}
      expect(planRecurringRelease(r,policy(),{trustedManualLost:{lead_one:{evidenceReference:('evidenceReference' in patch?patch.evidenceReference:'fixture')!,event}}})[0].releasePlan).toBeNull()
    }
  })
  it('retains shared/SMS and prior release markers by refusing a competing staging plan', () => {
    const r=raw();r.rows[0].lead['custom.cf_batch']='[STH1 sms_rest keep]';r.rows[0].fresh={...r.rows[0].lead}
    expect(planRecurringRelease(r,policy())[0].gates).toContain('existing_release_or_hold_requires_review')
  })
  it('keeps pin conflicts and unfinished ownership evidence unresolved', () => {
    const r=raw();r.rows[0].proof.ownership_unfinished=true
    expect(planRecurringRelease(r,policy())[0].gates).toContain('ownership_worker_pending_or_unknown')
    expect(planRecurringRelease(raw(),policy(),{pins:{lead_one:{ownershipEventId:'ev_prior',activityId:'acti_old'}}})[0].gates)
      .toContain('first_call_pin_belongs_to_another_ownership_stint')
  })
  it('does not trust matching current owners when the ownership scan is stale', () => {
    const r=raw();r.ownershipScanAt='2026-10-20T18:00:00Z'
    const candidate=planRecurringRelease(r,policy())[0]
    expect(candidate.gates).toContain('ownership_scan_stale_or_unverified');expect(candidate.releasePlan).toBeNull()
  })
  it('does not write without separate recurring cutover approval', async () => {
    const h=harness(),p=policy(),readFresh=vi.fn(async () => h.raw)
    await expect(applyRecurringRelease({leadId:'lead_one',policy:p,
      activation:{enabled:false,approvalReference:null,policyDigest:releaseDigest(p),leadIds:['lead_one'],
        ownershipWorkerReceipt:null,stagingStorageReceipt:null},readFresh,readClockOptions:async () => ({}),dateActivation:activation,datePorts:h.ports,
      stagePorts:vi.fn()})).rejects.toThrow('recurring_cutover_not_approved')
    expect(readFresh).not.toHaveBeenCalled();expect(h.writeDate).not.toHaveBeenCalled()
  })
  it('coordinates date maintenance before a freshly replanned temporary-owner release', async () => {
    const h=harness(),p=policy(),order:string[]=[]
    const writeDate=h.writeDate.getMockImplementation()!
    h.writeDate.mockImplementationOnce(async plan => {order.push('date');await writeDate(plan)})
    let journalState:'intent'|'verified'|'recovery'|null=null
    const stagePorts=vi.fn((candidate:ReturnType<typeof planRecurringRelease>[number]) => {
      const plan=candidate.releasePlan!,fresh={organizationId:plan.organizationId,leadId:plan.leadId,
        fields:{...plan.before},protectionsClear:true,ageStillEligible:true,targetMembershipVerified:true,assignersVerified:true}
      return {withFence:async<T>(_plan:unknown,run:()=>Promise<T>) => run(),readFresh:async()=>fresh,
        journal:{find:async()=>journalState,begin:async()=>{journalState='intent'},verified:async()=>{journalState='verified'},recovery:async()=>{journalState='recovery'}},
        write:vi.fn(async()=>{expect(h.state()).toBe('verified');order.push('stage');fresh.fields={...plan.after}})}
    })
    const result=await applyRecurringRelease({leadId:'lead_one',policy:p,
      activation:{enabled:true,approvalReference:'fixture',policyDigest:releaseDigest(p),leadIds:['lead_one'],ownershipWorkerReceipt:'fixture',stagingStorageReceipt:'fixture'},
      readFresh:async()=>h.raw,readClockOptions:async()=>({}),dateActivation:activation,datePorts:h.ports,stagePorts})
    expect(result).toEqual({dateWrites:1,releaseWrites:1,gates:[]});expect(order).toEqual(['date','stage'])
  })
  it('replans after date maintenance and does not release when a new meeting appears', async () => {
    const h=harness(),p=policy(),writeDate=h.writeDate.getMockImplementation()!,stagePorts=vi.fn()
    h.writeDate.mockImplementationOnce(async plan => {await writeDate(plan);h.raw.rows[0].meetings.push({
      ...h.raw.rows[0].meetings[0],id:'acti_new',starts_at:'2026-11-01T12:00:00Z',status:'upcoming'})})
    const result=await applyRecurringRelease({leadId:'lead_one',policy:p,
      activation:{enabled:true,approvalReference:'fixture',policyDigest:releaseDigest(p),leadIds:['lead_one'],ownershipWorkerReceipt:'fixture',stagingStorageReceipt:'fixture'},
      readFresh:async()=>h.raw,readClockOptions:async()=>({}),dateActivation:activation,datePorts:h.ports,stagePorts})
    expect(result.dateWrites).toBe(1);expect(result.releaseWrites).toBe(0)
    expect(result.gates).toContain('future_or_in_progress_meeting');expect(stagePorts).not.toHaveBeenCalled()
  })
})
