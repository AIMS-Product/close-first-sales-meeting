import { describe, expect, it, vi } from 'vitest'
import { evaluateRelease, type ReleasePolicy, type ReleaseSnapshot } from '../src/release/releasePolicy.js'
import { qaDeadline, type BusinessCalendar } from '../src/release/businessDays.js'
import { CloseReleaseReader } from '../src/release/closeReleaseReader.js'

const at = '2026-10-21T15:00:00Z'
const since = '2026-09-21T15:00:00Z'
const policy: ReleasePolicy = { organizationId: 'orga_test', closerIds: ['user_closer'],
  pipelineId: 'pipe_sales', lostStatusId: 'stat_lost', protectedStatusIds: ['stat_won'],
  exceptionPolicyConfirmed: true, pilotCutoff: at }
const sample = (): ReleaseSnapshot => ({ leadId: 'lead_one', ownerId: 'user_closer', sinceAt: since,
  createdAt: '2020-01-01T00:00:00Z', statusId: 'stat_open',
  ownershipProof: { ownerId: 'user_closer', sinceAt: since, eventId: 'ev_current', verifiedAt: at },
  deals: [{ id: 'oppo_target', ownerId: 'user_closer', leadId: 'lead_one', pipelineId: 'pipe_sales', statusType: 'active' }],
  meetings: [], dealsComplete: true, meetingsComplete: true, stable: true,
  manualLost: { state: 'none' }, exception: { state: 'none' }, existingOverride: false, readErrors: [] })
const evaluate = (patch: Partial<ReleaseSnapshot> = {}, config = policy, asOf = at) =>
  evaluateRelease({ ...sample(), ...patch }, config, asOf)

describe('milestone 1 additional clock/protection acceptance', () => {
  it('separates eligible policy results from new-release pilot candidates', () => {
    expect(evaluate()).toMatchObject({ decision: 'eligible', pilot: 'new_release', pilotCandidate: true })
    expect(evaluate({}, { ...policy, pilotCutoff: null })).toMatchObject({ decision: 'eligible', pilotCandidate: false })
    expect(evaluate({}, { ...policy, pilotCutoff: '2026-10-21T15:00:00.001Z' }))
      .toMatchObject({ decision: 'eligible', pilot: 'backlog_excluded', pilotCandidate: false })
    expect(evaluate({}, policy, '2026-10-21T14:59:59.999Z').pilotCandidate).toBe(false)
    expect(evaluate({}, policy, '2026-10-21T15:00:00.001Z').pilotCandidate).toBe(true)
    expect(evaluate({}, { ...policy, exceptionPolicyConfirmed: false }).pilotCandidate).toBe(false)
  })
  it('same-owner verification does not restart the interval', () => {
    const proof = sample().ownershipProof!
    expect(evaluate({ ownershipProof: { ...proof, verifiedAt: '2026-10-21T14:59:59Z' } }).triggerAt)
      .toBe('2026-10-21T15:00:00.000Z')
  })
  it('uses 720 elapsed hours across DST and accepts equivalent timestamp offsets', () => {
    expect(evaluate({ sinceAt: '2026-09-21T10:00:00-05:00' }).triggerAt).toBe('2026-10-21T15:00:00.000Z')
    const owned = '2026-10-16T15:00:00Z'
    const patch = { sinceAt: owned, ownershipProof: { ...sample().ownershipProof!, sinceAt: owned } }
    expect(evaluate(patch, policy, '2026-11-15T14:59:59Z').trigger).toBeNull()
    expect(evaluate(patch, policy, '2026-11-15T15:00:00Z').triggerAt).toBe('2026-11-15T15:00:00.000Z')
  })
  it('away-and-back ownership uses the new verified interval, never cumulative ownership', () => {
    const returned = '2026-10-20T15:00:00Z'
    expect(evaluate({ sinceAt: returned, ownershipProof: { ...sample().ownershipProof!, sinceAt: returned,
      eventId: 'ev_return' } })).toMatchObject({ trigger: null, decision: 'blocked', pilotCandidate: false })
    expect(evaluate({ sinceAt: returned }).unknownReasons).toContain('ownership_provenance_missing_or_mismatched')
  })
  it.each(['2026-09-31T15:00:00Z', '2026-10-21T25:00:00Z', '2026-10-22T15:00:00Z'])('holds invalid/future ownership %s', value => {
    expect(evaluate({ sinceAt: value }).pilotCandidate).toBe(false)
  })
  it('rejects future or pre-interval verification and invalid observation/cutoff', () => {
    for (const verifiedAt of ['2026-10-22T00:00:00Z', '2026-09-20T00:00:00Z'])
      expect(evaluate({ ownershipProof: { ...sample().ownershipProof!, verifiedAt } }).decision).toBe('unknown')
    expect(() => evaluate({}, policy, 'bad')).toThrow('invalid_as_of')
    expect(() => evaluate({}, { ...policy, pilotCutoff: 'bad' })).toThrow('invalid_pilot_cutoff')
  })
  it('does not silently discard duplicate object evidence', () => {
    expect(evaluate({ deals: [sample().deals[0], sample().deals[0]] }).unknownReasons).toContain('duplicate_or_missing_deal_identity')
    const meeting = { id: 'acti_old', leadId: 'lead_one', startsAt: since, endsAt: null, source: 'calendar', status: 'completed' }
    expect(evaluate({ meetings: [meeting, meeting] }).unknownReasons).toContain('duplicate_or_missing_meeting_identity')
  })
  it('holds invalid end times and unfamiliar native calendar statuses', () => {
    const meeting = { id: 'acti_old', leadId: 'lead_one', startsAt: since, endsAt: 'bad', source: 'calendar', status: 'completed' }
    expect(evaluate({ meetings: [meeting] }).unknownReasons).toContain('meeting_end_invalid')
    expect(evaluate({ meetings: [{ ...meeting, endsAt: '2026-09-21T14:00:00Z' }] }).decision).toBe('unknown')
    expect(evaluate({ meetings: [{ ...meeting, endsAt: null, status: 'declined-by-org' }] }).decision).toBe('unknown')
  })
  it('early verified manual Lost still obeys meetings, won deals, policy and backlog cutoff', () => {
    const owned = '2026-10-20T00:00:00Z'
    const early: Partial<ReleaseSnapshot> = { sinceAt: owned, statusId: 'stat_lost',
      ownershipProof: { ...sample().ownershipProof!, sinceAt: owned },
      manualLost: { state: 'verified', at, ownerId: 'user_closer', eventId: 'ev_manual' } }
    expect(evaluate(early)).toMatchObject({ trigger: 'manual_lost', pilotCandidate: true })
    expect(evaluate({ ...early, ownershipProof: null }).pilotCandidate).toBe(false)
    expect(evaluate({ ...early, meetings: [{ id: 'acti_future', leadId: 'lead_one', startsAt: at,
      endsAt: null, source: 'calendar', status: 'upcoming' }] }).pilotCandidate).toBe(false)
    expect(evaluate({ ...early, deals: [{ ...sample().deals[0], statusType: 'won' }] }).pilotCandidate).toBe(false)
    expect(evaluate(early, { ...policy, pilotCutoff: '2026-10-22T00:00:00Z' }).pilotCandidate).toBe(false)
    expect(evaluate(early, { ...policy, exceptionPolicyConfirmed: false }).pilotCandidate).toBe(false)
  })
  it('rejects manual Lost for another owner, future event, or absent human provenance', () => {
    for (const manualLost of [
      { state: 'verified' as const, at, eventId: 'ev_manual', ownerId: 'user_other' },
      { state: 'verified' as const, at: '2026-10-22T00:00:00Z', eventId: 'ev_manual', ownerId: 'user_closer' },
      { state: 'unverified' as const },
    ]) expect(evaluate({ statusId: 'stat_lost', sinceAt: '2026-10-20T00:00:00Z',
      ownershipProof: { ...sample().ownershipProof!, sinceAt: '2026-10-20T00:00:00Z' }, manualLost }).pilotCandidate).toBe(false)
  })
  it('requires explicit valid exception expiry; expiry at observation is no longer active', () => {
    expect(evaluate({ exception: { state: 'approved', until: 'bad' } }).decision).toBe('unknown')
    expect(evaluate({ exception: { state: 'approved', until: at } }).decision).toBe('eligible')
  })
})

describe('milestone 1 calendar boundary acceptance', () => {
  const calendar: BusinessCalendar = { timezone: 'America/Chicago', holidays: [], countEntryDay: true, cutoff: '17:00' }
  it('uses Central local date even when the UTC date differs', () => {
    expect(qaDeadline('2026-10-17T00:30:00Z', calendar)).toBe('2026-10-23T22:00:00.000Z')
    expect(qaDeadline('2026-10-17T12:00:00Z', calendar)).toBe('2026-10-23T22:00:00.000Z')
  })
  it('honors configured cutoff exactly and the next second', () => {
    expect(qaDeadline('2026-10-16T22:00:00Z', calendar)).toBe('2026-10-22T22:00:00.000Z')
    expect(qaDeadline('2026-10-16T22:00:01Z', calendar)).toBe('2026-10-23T22:00:00.000Z')
    expect(qaDeadline('2026-10-16T22:00:00.001Z', calendar)).toBe('2026-10-23T22:00:00.000Z')
  })
  it('skips consecutive explicit holidays including year boundaries', () => {
    expect(qaDeadline('2026-12-30T16:00:00Z', { ...calendar, countEntryDay: false,
      holidays: ['2026-12-31', '2027-01-01'] })).toBe('2027-01-08T23:00:00.000Z')
  })
})

describe('milestone 1 complete related-object reads', () => {
  const response = (data: unknown[], has_more: boolean) => new Response(JSON.stringify({ data, has_more }))
  const reader = (request: typeof fetch) => new CloseReleaseReader('test', 'orga_test', request, async () => {}, 0)
  it('finds a blocking future meeting on the last page, not just the first page', async () => {
    const meeting = { organization_id: 'orga_test', lead_id: 'lead_one', starts_at: since, status: 'completed' }
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(response([{ ...meeting, id: 'acti_old' }], true))
      .mockResolvedValueOnce(response([{ ...meeting, id: 'acti_future', starts_at: at }], false))
    expect(evaluate({ meetings: await reader(request).meetings('lead_one') }).blockedReasons).toContain('future_or_in_progress_meeting')
  })
  it('finds won and other-owner active deals beyond page one', async () => {
    const deal = { organization_id: 'orga_test', lead_id: 'lead_one', user_id: 'user_closer', pipeline_id: 'pipe_sales', status_type: 'active', status_id: 'stat_active' }
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(response([{ ...deal, id: 'oppo_target' }], true))
      .mockResolvedValueOnce(response([{ ...deal, id: 'oppo_other', user_id: 'user_other' },
        { ...deal, id: 'oppo_won', status_id: 'stat_won', status_type: 'won' }], false))
    const deals = await reader(request).deals('lead_one', new Map([['stat_active','active'], ['stat_won','won']]))
    expect(evaluate({ deals }).blockedReasons).toEqual(expect.arrayContaining(['other_active_deal', 'won_deal']))
  })
  it('does not trust a conflicting provider status type', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(response([{ id: 'oppo_target', organization_id: 'orga_test', lead_id: 'lead_one', status_id: 'stat_won', status_type: 'active' }], false))
    expect((await reader(request).deals('lead_one', new Map([['stat_won','won']])))[0].statusType).toBe('unknown')
  })
  it('fails closed on exhausted page bounds or a missing lead scope', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(response([{ id: 'acti_one', organization_id: 'orga_test' }], true))
    await expect(reader(request).pages('/api/v1/activity/meeting/', new URLSearchParams(), 1)).rejects.toThrow('page_limit_incomplete')
    const missing = vi.fn<typeof fetch>().mockResolvedValue(response([{ id: 'acti_one', organization_id: 'orga_test' }], false))
    await expect(reader(missing).meetings('lead_one')).rejects.toThrow('meeting_lead_mismatch')
  })
})
