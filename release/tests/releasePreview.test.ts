import { describe, expect, it, vi } from 'vitest'
import { evaluateRelease, type ReleaseSnapshot, type ReleasePolicy } from '../src/release/releasePolicy.js'
import { qaDeadline, type BusinessCalendar } from '../src/release/businessDays.js'
import { CloseReleaseReader } from '../src/release/closeReleaseReader.js'
import { validateConfiguration } from '../src/release/runReleasePreview.js'

const asOf = '2026-10-20T12:00:00Z'
const policy: ReleasePolicy = {
  organizationId: 'orga_test', closerIds: ['user_closer'], pipelineId: 'pipe_sales',
  lostStatusId: 'stat_lost', protectedStatusIds: ['stat_won', 'stat_dnc'],
  exceptionPolicyConfirmed: true, pilotCutoff: '2026-10-20T12:00:00Z',
}
function snapshot(patch: Partial<ReleaseSnapshot> = {}): ReleaseSnapshot {
  return {
    leadId: 'lead_one', ownerId: 'user_closer', sinceAt: '2026-09-20T12:00:00Z', createdAt: '2026-01-01T00:00:00Z',
    statusId: 'stat_open', ownershipProof: { ownerId: 'user_closer', sinceAt: '2026-09-20T12:00:00Z',
      eventId: 'ev_owner', verifiedAt: '2026-10-20T11:00:00Z' },
    deals: [{ id: 'oppo_target', leadId: 'lead_one', ownerId: 'user_closer', pipelineId: 'pipe_sales', statusType: 'active' }],
    meetings: [], dealsComplete: true, meetingsComplete: true, stable: true,
    manualLost: { state: 'none' }, exception: { state: 'none' }, existingOverride: false, readErrors: [], ...patch,
  }
}
const evaluate = (patch: Partial<ReleaseSnapshot> = {}, config = policy, at = asOf) => evaluateRelease(snapshot(patch), config, at)

describe('read-only release eligibility', () => {
  it('becomes due exactly at 30 continuous ownership days and excludes its own active deal', () => {
    expect(evaluate().decision).toBe('eligible')
    expect(evaluate().targetDealId).toBe('oppo_target')
    expect(evaluate({}, policy, '2026-10-20T11:59:59.999Z').blockedReasons).toContain('ownership_under_30_days')
  })
  it('does not use lead creation or recent CRM edits as the clock', () => {
    expect(evaluate({ createdAt: '2020-01-01T00:00:00Z' }).triggerAt).toBe('2026-10-20T12:00:00.000Z')
  })
  it.each([
    { ownershipProof: null }, { sinceAt: null }, { sinceAt: 'bad' },
    { sinceAt: '2026-12-01T00:00:00Z' }, { sinceAt: '2019-01-01T00:00:00Z' },
    { ownershipProof: { ...snapshot().ownershipProof!, ownerId: 'user_other' } },
    { ownershipProof: { ...snapshot().ownershipProof!, sinceAt: '2026-09-19T12:00:00Z' } },
    { ownershipProof: { ...snapshot().ownershipProof!, eventId: 'snapshot_only' } },
    { ownershipProof: { ...snapshot().ownershipProof!, verifiedAt: null } },
  ])('holds unknown ownership evidence %#', patch => {
    expect(evaluate(patch).decision).toBe('unknown')
    expect(evaluate(patch).unknownReasons).toContain('ownership_provenance_missing_or_mismatched')
  })
  it('blocks a missing or different owner, including an away-and-back unverified interval', () => {
    expect(evaluate({ ownerId: null }).blockedReasons).toContain('not_currently_owned_by_lane1_closer')
    expect(evaluate({ sinceAt: '2026-10-19T00:00:00Z' }).decision).toBe('unknown')
  })
  it.each(['stat_won', 'stat_dnc'])('protects existing terminal lead status %s', statusId => {
    expect(evaluate({ statusId }).blockedReasons).toContain('protected_lead_status')
  })
  it('requires complete, stable reads even if every observed record looks safe', () => {
    const result = evaluate({ stable: false, dealsComplete: false, meetingsComplete: false })
    expect(result.decision).toBe('unknown')
    expect(result.unknownReasons).toEqual(expect.arrayContaining(['lead_changed_during_read', 'incomplete_deal_read', 'incomplete_meeting_read']))
  })
  it('blocks actual future and in-progress meetings regardless of Lost status', () => {
    for (const startsAt of ['2026-10-21T00:00:00Z', '2026-10-20T11:30:00Z']) {
      expect(evaluate({ statusId: 'stat_lost', meetings: [{ id: 'acti_1', leadId: 'lead_one',
        startsAt, endsAt: '2026-10-21T01:00:00Z', status: 'upcoming', source: 'calendar' }] }).blockedReasons)
        .toContain('future_or_in_progress_meeting')
    }
  })
  it('ignores a canceled future meeting but not a future meeting labeled completed', () => {
    const meeting = { id: 'acti_1', leadId: 'lead_one', startsAt: '2026-10-21T00:00:00Z', endsAt: null, source: 'calendar', status: 'canceled' }
    expect(evaluate({ meetings: [meeting] }).decision).toBe('eligible')
    expect(evaluate({ meetings: [{ ...meeting, status: 'completed' }] }).decision).toBe('blocked')
  })
  it('holds malformed meeting times and scope gaps', () => {
    expect(evaluate({ meetings: [{ id: 'acti_1', leadId: 'lead_other', startsAt: null, endsAt: null, source: null, status: 'unknown' }] }).decision).toBe('unknown')
  })
  it('blocks other active deals even in another pipeline or owned by another rep', () => {
    const other = { id: 'oppo_other', leadId: 'lead_one', ownerId: 'user_other', pipelineId: 'pipe_other', statusType: 'active' as const }
    expect(evaluate({ deals: [...snapshot().deals, other] }).blockedReasons).toContain('other_active_deal')
  })
  it('protects won deals, including a single won target', () => {
    expect(evaluate({ deals: [{ ...snapshot().deals[0], statusType: 'won' }] }).blockedReasons).toContain('won_deal')
  })
  it('does not infer a target from the most recently edited opportunity', () => {
    const result = evaluate({ deals: [{ ...snapshot().deals[0], statusType: 'lost' }, { ...snapshot().deals[0], id: 'oppo_2', statusType: 'lost' }] })
    expect(result.unknownReasons).toContain('ambiguous_target_deal')
  })
  it('selects one current active target ahead of historic lost deals', () => {
    expect(evaluate({ deals: [...snapshot().deals, { ...snapshot().deals[0], id: 'oppo_old', statusType: 'lost' }] }).targetDealId).toBe('oppo_target')
  })
  it('holds missing targets and unknown status definitions', () => {
    expect(evaluate({ deals: [] }).decision).toBe('unknown')
    expect(evaluate({ deals: [{ ...snapshot().deals[0], statusType: 'unknown' }] }).unknownReasons).toContain('unknown_deal_status')
  })
  it('accepts an evidenced early manual Lost but does not infer it from current Lost status', () => {
    const ownedSince = '2026-10-15T00:00:00Z'
    const recent = { sinceAt: ownedSince, ownershipProof: { ...snapshot().ownershipProof!, sinceAt: ownedSince }, statusId: 'stat_lost' }
    expect(evaluate({ ...recent, manualLost: { state: 'verified', at: '2026-10-19T12:00:00Z', eventId: 'ev_lost', ownerId: 'user_closer' } }).trigger).toBe('manual_lost')
    expect(evaluate({ ...recent, manualLost: { state: 'unverified' } }).decision).toBe('unknown')
  })
  it('does not use a prior owner interval’s manual Lost event', () => {
    expect(evaluate({ statusId: 'stat_lost', manualLost: { state: 'verified', at: '2026-09-19T00:00:00Z', ownerId: 'user_closer', eventId: 'ev_old' } }, policy, '2026-09-21T00:00:00Z').trigger).toBeNull()
  })
  it('holds unapproved policy and existing overrides without inventing 14-day exceptions', () => {
    const result = evaluate({}, { ...policy, exceptionPolicyConfirmed: false })
    expect(result.decision).toBe('unknown')
    expect(result.wouldPassWithoutExceptionPolicy).toBe(true)
    expect(evaluate({ existingOverride: true }).decision).toBe('unknown')
    expect(evaluate({ exception: { state: 'approved', until: '2026-10-21T00:00:00Z' } }).blockedReasons).toContain('approved_exception_active')
    expect(evaluate({ exception: { state: 'approved', until: '2026-10-19T00:00:00Z' } }).decision).toBe('eligible')
  })
  it('keeps pre-cutoff backlog out of the pilot including exact-boundary coverage', () => {
    expect(evaluate().pilot).toBe('new_release')
    expect(evaluate({}, { ...policy, pilotCutoff: '2026-10-20T12:00:00.001Z' }).pilot).toBe('backlog_excluded')
    expect(evaluate({}, { ...policy, pilotCutoff: null }).pilot).toBe('cutoff_unset')
  })
})

describe('explicit Central business calendar', () => {
  const calendar: BusinessCalendar = { timezone: 'America/Chicago', holidays: [], countEntryDay: false, cutoff: '17:00' }
  it('does not invent a calendar', () => expect(qaDeadline(asOf)).toBeNull())
  it('skips weekends', () => expect(qaDeadline('2026-10-16T15:00:00Z', calendar)).toBe('2026-10-23T22:00:00.000Z'))
  it('uses an explicit holiday and entry-day convention', () => {
    expect(qaDeadline('2026-10-16T15:00:00Z', { ...calendar, countEntryDay: true })).toBe('2026-10-22T22:00:00.000Z')
    expect(qaDeadline('2026-10-16T23:00:00Z', { ...calendar, countEntryDay: true })).toBe('2026-10-23T22:00:00.000Z')
    expect(qaDeadline('2026-10-16T15:00:00Z', { ...calendar, holidays: ['2026-10-19'] })).toBe('2026-10-26T22:00:00.000Z')
  })
  it('keeps the local cutoff across both DST transitions', () => {
    expect(qaDeadline('2026-10-30T15:00:00Z', calendar)).toBe('2026-11-06T23:00:00.000Z')
    expect(qaDeadline('2026-03-06T15:00:00Z', calendar)).toBe('2026-03-13T22:00:00.000Z')
  })
  it('rejects malformed calendar input', () => {
    expect(() => qaDeadline(asOf, { ...calendar, cutoff: '25:00' })).toThrow()
    expect(() => qaDeadline(asOf, { ...calendar, holidays: ['2026-02-30'] })).toThrow()
  })
})

describe('Close transport is structurally read only', () => {
  const response = (value: unknown) => new Response(JSON.stringify(value), { status: 200 })
  const client = (request: typeof fetch) => new CloseReleaseReader('test', 'orga_test', request, async () => {}, 0)
  it('allows only GET resources and read-only advanced search POST', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(response({ data: [] }))
    const reader = client(request)
    await reader.read('/api/v1/data/search/', { query: { type: 'object_type', object_type: 'lead' } })
    expect(request.mock.calls[0][1]?.method).toBe('POST')
    for (const path of ['/api/v1/lead/lead_one/', '/api/v1/opportunity/', '/api/v1/activity/meeting/'])
      await expect(reader.read(path, { status_id: 'stat_lost' })).rejects.toThrow('read_only_endpoint_denied')
    await expect(reader.read('https://other.test/api/v1/lead/lead_one/')).rejects.toThrow()
    await expect(reader.read('/api/v1/user/')).rejects.toThrow()
    expect(reader.audit.mutationRequests).toBe(0)
    expect(request).toHaveBeenCalledTimes(1)
  })
  it('paginates all meetings and refuses duplicate or truncated pages', async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(response({ data: [{ id: 'acti_old', organization_id: 'orga_test', lead_id: 'lead_one', starts_at: '2020-01-01T00:00:00Z', status: 'completed' }], has_more: true }))
      .mockResolvedValueOnce(response({ data: [{ id: 'acti_future', organization_id: 'orga_test', lead_id: 'lead_one', starts_at: '2026-10-21T00:00:00Z', status: 'upcoming' }], has_more: false }))
    expect(await client(request).meetings('lead_one')).toHaveLength(2)
    expect(String(request.mock.calls[1][0])).toContain('_skip=100')
    const duplicate = vi.fn<typeof fetch>().mockImplementation(async () => response({ data: [{ id: 'acti_repeat', organization_id: 'orga_test' }], has_more: true }))
    await expect(client(duplicate).pages('/api/v1/activity/meeting/', new URLSearchParams(), 2)).rejects.toThrow('duplicate_or_invalid_page_identity')
    await expect(client(vi.fn<typeof fetch>().mockResolvedValue(response({ data: [], has_more: true }))).meetings('lead_one')).rejects.toThrow('empty_incomplete_page')
  })
  it('holds permission errors and foreign-tenant rows', async () => {
    await expect(client(vi.fn<typeof fetch>().mockResolvedValue(new Response('{}', { status: 403 }))).meetings('lead_one')).rejects.toThrow('close_read_http_403')
    await expect(client(vi.fn<typeof fetch>().mockResolvedValue(response({ data: [{ id: 'acti_1', organization_id: 'orga_other' }], has_more: false }))).meetings('lead_one')).rejects.toThrow('close_object_scope_mismatch')
  })
  it('fails if a claimed terminal page omits completeness metadata', async () => {
    await expect(client(vi.fn<typeof fetch>().mockResolvedValue(response({ data: [] }))).meetings('lead_one')).rejects.toThrow('pagination_completeness_unknown')
  })
  it('requires an explicit policy manifest and never accepts an apply flag', async () => {
    expect(() => validateConfiguration({})).toThrow()
    const { runPreview } = await import('../src/release/runReleasePreview.js')
    await expect(runPreview(['--apply'])).rejects.toThrow()
  })
})
