import { describe, expect, it, vi } from 'vitest'
import { activation, harness, at } from './ownedSinceFixtures.js'
import { applyOwnedSince, dateActivationGates, planOwnedSinceUpdates, reconcileOwnedSince,
  type DateActivation, type OwnedSincePlan } from '../src/release/ownedSinceProjection.js'
import { createOwnedSinceDateWriter, OWNED_SINCE_FIELD, OWNED_SINCE_ORG } from '../src/release/ownedSinceRuntime.js'

describe('V1 owned-since date coordinator', () => {
  it('journals intent and stable first-call identity before a single date write; replay is zero-write', async () => {
    const h = harness()
    h.writeDate.mockImplementationOnce(async plan => {
      expect(h.state()).toBe('intent')
      expect(await h.journal.pin(plan)).toEqual({ ownershipEventId: plan.ownerEventId, activityId: 'acti_first' })
      h.raw.rows[0].lead['custom.cf_since'] = plan.after
      h.raw.rows[0].fresh['custom.cf_since'] = plan.after
    })
    expect(await applyOwnedSince(h.plan, h.activation, h.ports)).toEqual({ state: 'verified', writes: 1 })
    expect(await applyOwnedSince(h.plan, h.activation, h.ports)).toEqual({ state: 'verified', writes: 0 })
    expect(h.writeDate).toHaveBeenCalledOnce()
    expect(h.raw.rows[0].proof.since_at).toBe('2026-09-20T12:00:00Z')
  })
  it('keeps the scheduled canceled-booking clock without releasing the lead', async () => {
    const h = harness(); h.raw.rows[0].meetings[0].status = 'canceled'
    const plan = planOwnedSinceUpdates(h.raw, { pilotId: 'date-test' })[0]
    expect(plan.after).toBe('2026-09-21T18:30:00.000Z')
    await applyOwnedSince(plan, activation(plan), h.ports)
    expect(h.raw.rows[0].lead['custom.cf_since']).toBe(plan.after)
    expect(h.raw.rows[0].lead['custom.cf_owner']).toBe('user_closer')
  })
  it('retains the first-call pin when its date moves and the existing projection differs from assignment', async () => {
    const h = harness(); await applyOwnedSince(h.plan, h.activation, h.ports)
    h.raw.rows[0].meetings[0].starts_at = '2026-10-12T18:00:00Z'
    const pins = { lead_one: { ownershipEventId: h.plan.ownerEventId, activityId: 'acti_first' } }
    const plan = planOwnedSinceUpdates(h.raw, { pilotId: 'date-test', pins })[0]
    expect(plan.before).toBe(h.plan.after)
    expect(plan.after).toBe('2026-10-12T18:00:00.000Z')
    expect(plan.firstCallActivityId).toBe('acti_first')
  })
  it('does not reset the date for an unrelated future follow-up and performs no release', async () => {
    const h = harness()
    h.raw.rows[0].meetings.push({ ...h.raw.rows[0].meetings[0], id:'acti_followup', title:'Follow-up',
      salesCallTier:null, starts_at:'2026-10-22T18:00:00Z', status:'upcoming' })
    expect(await applyOwnedSince(h.plan,h.activation,h.ports)).toEqual({state:'verified',writes:1})
    expect(h.raw.rows[0].lead['custom.cf_since']).toBe(h.plan.after)
    expect(h.raw.rows[0].lead['custom.cf_owner']).toBe('user_closer')
    expect(h.raw.rows[0].lead['custom.cf_batch']).toBe('Keep this text')
  })
  it.each([
    (a: DateActivation) => { a.approvalReference = null },
    (a: DateActivation) => { a.sharedAssignmentFenceReceipt = null },
    (a: DateActivation) => { a.ownershipWorker.revision = null },
    (a: DateActivation) => { a.ownershipWorker.coordinationReceipt = null },
    (a: DateActivation) => { a.ownershipWorker.delegatedLeadIds = [] },
    (a: DateActivation) => { a.ownershipWorker.delegatedCloserIds = [] },
    (a: DateActivation) => { a.approvedPlanDigests = [] },
    (a: DateActivation) => { a.maximumWrites = 0 },
    (a: DateActivation) => { a.leadIds = ['lead_other'] },
    (a: DateActivation) => { a.maximumPlanAgeMs = 0 },
    (a: DateActivation) => { a.maximumOwnershipScanAgeMs = 0 },
    (a: DateActivation) => { a.maximumSourceAgeMs = 0 },
    (a: DateActivation) => { a.sharedControlMode = 'skip' as DateActivation['sharedControlMode'] },
  ])('does not start writes with missing approval/cutover/scope/budget %#', async mutate => {
    const h = harness(); mutate(h.activation)
    await expect(applyOwnedSince(h.plan, h.activation, h.ports)).rejects.toThrow()
    expect(h.journal.begin).not.toHaveBeenCalled(); expect(h.writeDate).not.toHaveBeenCalled()
  })
  it('reconciles reordered JSONB receipts without changing their digest or repeating the PUT',async()=>{
    const h=harness()
    h.writeDate.mockImplementationOnce(async plan=>{
      h.raw.rows[0].lead['custom.cf_since']=plan.after;h.raw.rows[0].fresh['custom.cf_since']=plan.after
      throw new Error('timeout')
    })
    await expect(applyOwnedSince(h.plan,h.activation,h.ports)).rejects.toThrow('timeout')
    const stored=Object.fromEntries(Object.entries(h.plan).reverse()) as unknown as OwnedSincePlan
    expect(dateActivationGates(stored,h.activation,at)).toEqual([])
    expect(await reconcileOwnedSince(stored,h.activation,h.ports)).toEqual({state:'verified',writes:0})
    expect(h.writeDate).toHaveBeenCalledOnce()
  })
  it('rejects additional receipt properties',()=>{
    const h=harness()
    expect(dateActivationGates({...h.plan,unexpected:'extra'} as OwnedSincePlan,h.activation,at)).toContain('date_plan_not_approved')
  })
  it('rejects tampered plan values even if the old digest is allowlisted', async () => {
    const h = harness(); const changed = { ...h.plan, after: '2026-10-01T00:00:00Z' }
    expect(dateActivationGates(changed, h.activation, at)).toContain('date_plan_not_approved')
  })
  it.each([
    (h: ReturnType<typeof harness>) => { h.raw.rows[0].meetings[0].starts_at = '2026-10-12T18:00:00Z' },
    (h: ReturnType<typeof harness>) => { h.raw.rows[0].proof.event_id = 'ev_return' },
    (h: ReturnType<typeof harness>) => { h.raw.rows[0].proof.ownership_unfinished = true },
    (h: ReturnType<typeof harness>) => { h.raw.rows[0].lead['custom.cf_batch'] = '[STH1 sms_rest keep]'; h.raw.rows[0].fresh = { ...h.raw.rows[0].lead } },
    (h: ReturnType<typeof harness>) => { h.raw.ownershipScanAt = '2026-10-20T18:30:00Z' },
    (h: ReturnType<typeof harness>) => { h.raw.definitions.since.type = 'user' },
    (h: ReturnType<typeof harness>) => { h.raw.rows[0].deals[0].status_type = 'won'; h.raw.statuses.opportunity[0].type = 'won' },
  ])('rejects changed/unverified sources before a date intent %#', async mutate => {
    const h = harness(); mutate(h)
    await expect(applyOwnedSince(h.plan, h.activation, h.ports)).rejects.toThrow()
    expect(h.journal.begin).not.toHaveBeenCalled(); expect(h.writeDate).not.toHaveBeenCalled()
  })
  it('records an applied-but-timeout write for recovery; replay never repeats the PUT', async () => {
    const h = harness()
    h.writeDate.mockImplementationOnce(async plan => {
      h.raw.rows[0].lead['custom.cf_since'] = plan.after; h.raw.rows[0].fresh['custom.cf_since'] = plan.after
      throw new Error('timeout')
    })
    await expect(applyOwnedSince(h.plan, h.activation, h.ports)).rejects.toThrow('timeout')
    expect(h.state()).toBe('recovery')
    await expect(applyOwnedSince(h.plan, h.activation, h.ports)).rejects.toThrow('date_projection_recovery_required')
    expect(await reconcileOwnedSince(h.plan, h.activation, h.ports)).toEqual({ state: 'verified', writes: 0 })
    expect(h.writeDate).toHaveBeenCalledOnce()
  })
  it('holds recovery when readback observes a changed owner or calendar after the write', async () => {
    const h = harness()
    h.writeDate.mockImplementationOnce(async plan => {
      h.raw.rows[0].lead['custom.cf_since'] = plan.after; h.raw.rows[0].fresh['custom.cf_since'] = plan.after
      h.raw.rows[0].meetings[0].starts_at = '2026-10-12T18:00:00Z'
    })
    await expect(applyOwnedSince(h.plan, h.activation, h.ports)).rejects.toThrow()
    expect(h.state()).toBe('recovery')
    await expect(reconcileOwnedSince(h.plan, h.activation, h.ports)).rejects.toThrow()
    expect(h.writeDate).toHaveBeenCalledOnce()
  })
  it('keeps the date field contract and body narrow with no transport retry', async () => {
    const h = harness(); const request = vi.fn<typeof fetch>().mockResolvedValue(new Response('{}'))
    const write = createOwnedSinceDateWriter('test', request)
    const plan = { ...h.plan, organizationId: OWNED_SINCE_ORG, fieldId: OWNED_SINCE_FIELD }
    await write(plan)
    const [url, options] = request.mock.calls[0]
    expect(url).toBe(`https://api.close.com/api/v1/lead/${plan.leadId}/`)
    expect(JSON.parse(String(options?.body))).toEqual({ [`custom.${OWNED_SINCE_FIELD}`]: plan.after })
    expect(options?.method).toBe('PUT')
    await expect(write({ ...plan, fieldId: 'cf_owner' })).rejects.toThrow('date_write_scope_mismatch')
    request.mockRejectedValueOnce(new Error('timeout'))
    await expect(write(plan)).rejects.toThrow('timeout')
    expect(request).toHaveBeenCalledTimes(2)
  })
})
