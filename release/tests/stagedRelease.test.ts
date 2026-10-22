import { describe, expect, it, vi } from 'vitest'
import { applyStagedRelease, assertStagedReleasePlan, createStagedReleaseWriter, planStagedRelease,
  RELEASE_BATCH_FIELD, RELEASE_ORG, RELEASE_OWNER_FIELD, RELEASE_STAGING_OWNER,
  type StagedReleasePorts } from '../src/release/stagedRelease.js'

const input = () => ({leadId:'lead_one',organizationId:RELEASE_ORG,originalCloserId:'user_scott',
  originalCloserName:'Scott Seymour',currentBatch:'  Existing batch  ',capturedAt:'2026-10-22T22:52:00Z',
  ageEvidenceDigest:'a'.repeat(64),protectionDigest:'b'.repeat(64)})
const fixture = () => {
  const plan = planStagedRelease(input())
  let state: 'intent' | 'verified' | 'recovery' | null = null
  const fresh = {organizationId:RELEASE_ORG,leadId:plan.leadId,fields:{...plan.before},
    protectionsClear:true,ageStillEligible:true,targetMembershipVerified:true,assignersVerified:true}
  const ports: StagedReleasePorts = {
    withFence:vi.fn(async (_plan,run) => run()),readFresh:vi.fn(async () => fresh),
    journal:{find:vi.fn(async () => state),begin:vi.fn(async () => {state='intent'}),
      verified:vi.fn(async () => {state='verified'}),recovery:vi.fn(async () => {state='recovery'})},
    write:vi.fn(async p => {expect(state).toBe('intent');fresh.fields={...p.after}}),
  }
  return {plan,ports,fresh,state:() => state}
}
describe('initial release staged under Dom', () => {
  it('appends the approved tag while preserving every character of existing text', () => {
    const p=planStagedRelease(input())
    expect(p.tag).toBe('Released - Scott Seymour')
    expect(p.before[`custom.${RELEASE_BATCH_FIELD}`]).toBe('  Existing batch  ')
    expect(p.after).toEqual({[`custom.${RELEASE_OWNER_FIELD}`]:RELEASE_STAGING_OWNER,
      [`custom.${RELEASE_BATCH_FIELD}`]:'  Existing batch   | Released - Scott Seymour'})
    expect(p.originalCloserId).toBe('user_scott')
    expect(Object.keys(p.after)).toHaveLength(2)
  })
  it.each([null,undefined,''])('handles blank batch %s without losing the original closer', currentBatch => {
    const p=planStagedRelease({...input(),currentBatch})
    expect(p.after[`custom.${RELEASE_BATCH_FIELD}`]).toBe('Released - Scott Seymour')
    assertStagedReleasePlan(p)
  })
  it.each(['[STH1 sms_rest keep]','Released - Joe Vaughan','[STL1 lane1_release old]'])('preserves existing workflow markers by refusing replacement: %s', currentBatch => {
    expect(() => planStagedRelease({...input(),currentBatch})).toThrow('existing_release_or_hold_requires_review')
  })
  it.each([
    {organizationId:'orga_foreign'}, {leadId:'bad/id'}, {originalCloserId:RELEASE_STAGING_OWNER},
    {originalCloserName:''}, {originalCloserName:'Scott\nJoe'}, {currentBatch:[]}, {ageEvidenceDigest:''},
  ])('rejects invalid plan input %#', patch => expect(() => planStagedRelease({...input(),...patch})).toThrow())
  it('requires exact plan approval before reads or intent', async () => {
    const h=fixture()
    await expect(applyStagedRelease(h.plan,null,h.ports)).rejects.toThrow('exact_staged_release_approval_required')
    expect(h.ports.readFresh).not.toHaveBeenCalled()
  })
  it('rejects a modified payload even if its old digest is approved', async () => {
    const h=fixture();h.plan.after[`custom.${RELEASE_OWNER_FIELD}`]='user_other'
    await expect(applyStagedRelease(h.plan,h.plan.digest,h.ports)).rejects.toThrow('staged_release_plan_changed')
    expect(h.ports.write).not.toHaveBeenCalled()
  })
  it('captures original closer before a single write and replays with zero writes', async () => {
    const h=fixture()
    expect(await applyStagedRelease(h.plan,h.plan.digest,h.ports)).toEqual({writes:1})
    expect(h.state()).toBe('verified')
    expect(await applyStagedRelease(h.plan,h.plan.digest,h.ports)).toEqual({writes:0})
    expect(h.ports.write).toHaveBeenCalledOnce()
  })
  it.each(['protectionsClear','ageStillEligible','targetMembershipVerified','assignersVerified'] as const)('stops before intent when fresh %s fails', async key => {
    const h=fixture();h.fresh[key]=false
    await expect(applyStagedRelease(h.plan,h.plan.digest,h.ports)).rejects.toThrow('staged_release_fresh_read_mismatch')
    expect(h.ports.journal.begin).not.toHaveBeenCalled()
  })
  it('refuses a changed owner or changed batch without overwriting either', async () => {
    for (const key of [`custom.${RELEASE_OWNER_FIELD}`,`custom.${RELEASE_BATCH_FIELD}`]) {
      const h=fixture();h.fresh.fields[key]='changed'
      await expect(applyStagedRelease(h.plan,h.plan.digest,h.ports)).rejects.toThrow()
      expect(h.ports.write).not.toHaveBeenCalled()
    }
  })
  it('rechecks protections after committing intent and stops on a new appointment', async () => {
    const h=fixture();h.ports.journal.begin=vi.fn(async () => {h.fresh.protectionsClear=false})
    await expect(applyStagedRelease(h.plan,h.plan.digest,h.ports)).rejects.toThrow()
    expect(h.ports.write).not.toHaveBeenCalled();expect(h.state()).toBe('recovery')
  })
  it('does not retry an uncertain provider write', async () => {
    const h=fixture();h.ports.write=vi.fn(async () => {h.fresh.fields={...h.plan.after};throw Error('timeout')})
    await expect(applyStagedRelease(h.plan,h.plan.digest,h.ports)).rejects.toThrow('timeout')
    expect(h.state()).toBe('recovery')
    await expect(applyStagedRelease(h.plan,h.plan.digest,h.ports)).rejects.toThrow('staged_release_reconciliation_required')
    expect(h.ports.write).toHaveBeenCalledOnce()
  })
  it('records a failed independent readback for recovery', async () => {
    const h=fixture();h.ports.write=vi.fn(async () => {})
    await expect(applyStagedRelease(h.plan,h.plan.digest,h.ports)).rejects.toThrow('staged_release_fresh_read_mismatch')
    expect(h.state()).toBe('recovery')
  })
  it('sends only the two fields in one lead PUT with no transport retry', async () => {
    const h=fixture(),request=vi.fn<typeof fetch>().mockResolvedValue(new Response('{}'))
    const write=createStagedReleaseWriter('test-only',request)
    await write(h.plan)
    expect(request.mock.calls[0][0]).toBe(`https://api.close.com/api/v1/lead/${h.plan.leadId}/`)
    expect(request.mock.calls[0][1]?.method).toBe('PUT')
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toEqual(h.plan.after)
    request.mockResolvedValueOnce(new Response('{}',{status:503}))
    await expect(write(h.plan)).rejects.toThrow('staged_release_write_outcome_unverified')
    expect(request).toHaveBeenCalledTimes(2)
  })
})
