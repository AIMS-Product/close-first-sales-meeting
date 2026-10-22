import { describe, expect, it } from 'vitest'
import { resolveFirstCallClock, type FirstCallInput } from '../src/release/firstCallClockV1.js'

const at = '2026-10-21T18:30:00Z'
const scheduled = '2026-09-21T18:30:00Z'
const assigned = '2026-09-20T12:00:00Z'
const meeting = (patch: Record<string, unknown> = {}) => ({ id: 'acti_first', organization_id: 'orga_test',
  lead_id: 'lead_one', user_id: 'user_closer', users: ['user_closer'], attendees: [{ user_id: 'user_closer' }],
  starts_at: scheduled, date_created: '2026-09-19T12:00:00Z', date_updated: '2026-09-21T20:00:00Z',
  status: 'completed', source: 'calendar', salesCallTier: 'closer', title: 'Vendingpreneurs Consultation', ...patch })
const sample = (patch: Partial<FirstCallInput> = {}): FirstCallInput => ({ organizationId: 'orga_test',
  leadId: 'lead_one', ownerId: 'user_closer', ownershipEventId: 'ev_current', assignedAt: assigned,
  closerIds: ['user_closer', 'user_other'], meetings: [meeting()], complete: true, asOf: at, ...patch })
const pin = { ownershipEventId: 'ev_current', activityId: 'acti_first' }
const clock = (patch: Partial<FirstCallInput> = {}) => resolveFirstCallClock(sample(patch))

describe('scheduled first-call clock — date proposals only', () => {
  it('uses scheduled occurrence rather than assignment, booking creation or attendance', () => {
    expect(clock()).toMatchObject({ state: 'verified', scheduledAt: '2026-09-21T18:30:00.000Z',
      releaseAt: '2026-10-21T18:30:00.000Z', thirtyDaysReached: true, activityId: 'acti_first' })
  })
  it.each([
    ['2026-10-21T18:29:59.999Z', false], ['2026-10-21T18:30:00Z', true], ['2026-10-21T18:30:00.001Z', true],
  ])('honors the 30-day boundary at %s', (asOf, expected) => {
    expect(clock({ asOf }).thirtyDaysReached).toBe(expected)
  })
  it('allows a future scheduled anchor and equivalent offsets', () => {
    expect(clock({ meetings: [meeting({ starts_at: '2026-10-25T13:30:00-05:00', status: 'upcoming' })] }))
      .toMatchObject({ state: 'verified', scheduledAt: '2026-10-25T18:30:00.000Z', thirtyDaysReached: false })
  })
  it.each(['2026-09-21T15:00:00Z', '2026-10-12T18:00:00Z'])('moves the same pinned call to %s', starts_at => {
    expect(clock({ pinned: pin, meetings: [meeting({ starts_at, title: 'Rescheduled Call', salesCallTier: null })] }))
      .toMatchObject({ state: 'verified', activityId: 'acti_first', scheduledAt: new Date(starts_at).toISOString() })
  })
  it('does not switch a pinned first call to an earlier follow-up after a reschedule', () => {
    const followup = meeting({ id: 'acti_followup', starts_at: scheduled, salesCallTier: null, title: 'Follow-up call', status: 'canceled' })
    const moved = meeting({ starts_at: '2026-10-12T18:00:00Z', title: 'Rescheduled Call', salesCallTier: null })
    expect(clock({ pinned: pin, meetings: [followup, moved] }).scheduledAt).toBe('2026-10-12T18:00:00.000Z')
    expect(clock({ meetings: [meeting(), followup] }).scheduledAt).toBe('2026-09-21T18:30:00.000Z')
  })
  it.each([
    { status: 'canceled' }, { status: 'declined-by-org', title: 'Canceled: Vendingpreneurs Consultation' },
  ])('unsets the clock after cancellation without replacement %#', patch => {
    expect(clock({ meetings: [meeting(patch)] })).toMatchObject({ state: 'awaiting_replacement',
      scheduledAt: null, releaseAt: null, thirtyDaysReached: false, activityId: 'acti_first' })
  })
  it('does not infer cancellation from a declined status alone', () => {
    expect(clock({ meetings: [meeting({ status: 'declined-by-org' })] }).state).toBe('unknown')
  })
  it('resumes on the replacement scheduled date when the same native appointment is rebooked', () => {
    const pending = meeting({ status: 'canceled' })
    expect(clock({ pinned: pin, meetings: [pending] }).scheduledAt).toBeNull()
    expect(clock({ pinned: pin, meetings: [{ ...pending, status: 'upcoming', starts_at: '2026-10-25T18:00:00Z' }] }))
      .toMatchObject({ state: 'verified', scheduledAt: '2026-10-25T18:00:00.000Z', releaseAt: '2026-11-24T18:00:00.000Z' })
  })
  it('holds replacement IDs without a proved relationship', () => {
    const replacement = meeting({ id: 'acti_replacement', title: 'Rescheduled Call', salesCallTier: null })
    expect(clock({ meetings: [meeting({ status: 'canceled' }), replacement] }).reasons)
      .toContain('replacement_appointment_link_unverified')
    expect(clock({ pinned: pin, meetings: [meeting({ status: 'canceled' }), meeting({ id: 'acti_new' })] }).state).toBe('unknown')
  })
  it('does not choose among multiple unpinned first-call candidates', () => {
    expect(clock({ meetings: [meeting(), meeting({ id: 'acti_second' })] }).reasons)
      .toContain('multiple_first_call_candidates_require_review')
  })
  it('allows booking creation before assignment when scheduled in the current stint', () => {
    expect(clock({ meetings: [meeting({ date_created: '2026-08-01T00:00:00Z' })] }).state).toBe('verified')
  })
  it('never reuses a call or pin from an earlier stint when the same closer returns', () => {
    const returned = { assignedAt: '2026-10-20T12:00:00Z', ownershipEventId: 'ev_return' }
    expect(clock(returned)).toMatchObject({ state: 'awaiting_first_booking', scheduledAt: null, thirtyDaysReached: false })
    expect(clock({ ...returned, pinned: pin }).reasons).toContain('first_call_pin_belongs_to_another_ownership_stint')
    expect(clock({ ...returned, meetings: [meeting(), meeting({ id: 'acti_new', starts_at: '2026-10-25T12:00:00Z' })] }))
      .toMatchObject({ state: 'verified', activityId: 'acti_new' })
  })
  it('does not attribute another closer’s appointment to the current owner', () => {
    expect(clock({ meetings: [meeting({ user_id: 'user_other', users: ['user_other'], attendees: [] })] }).state)
      .toBe('awaiting_first_booking')
    expect(clock({ meetings: [meeting({ users: [], attendees: [] })] }).reasons)
      .toContain('closer_calendar_participation_unverified')
    expect(clock({ meetings: [meeting({ users: ['user_closer', 'user_other'] })] }).state).toBe('unknown')
  })
  it('does not clear a clock when an unclassified earlier call may be first', () => {
    const unclear = meeting({ id: 'acti_unclear', title: 'A call', salesCallTier: null, starts_at: '2026-09-21T15:00:00Z' })
    expect(clock({ meetings: [unclear, meeting()] }).state).toBe('unknown')
    expect(clock({ meetings: [unclear] }).state).toBe('unknown')
  })
  it.each([
    { complete: false }, { assignedAt: '2026-10-22T00:00:00Z' }, { ownershipEventId: 'snapshot_only' },
    { meetings: [meeting({ organization_id: 'orga_foreign' })] },
    { meetings: [meeting({ lead_id: 'lead_foreign' })] }, { meetings: [meeting(), meeting()] },
    { meetings: [meeting({ starts_at: '2026-09-31T00:00:00Z' })] },
    { meetings: [meeting({ date_updated: '2026-10-22T00:00:00Z' })] },
    { meetings: [meeting({ date_created: '2026-10-22T00:00:00Z' })] },
    { meetings: [meeting({ source: 'unknown-provider' })] },
  ])('holds incomplete, foreign or invalid evidence %#', patch => {
    expect(clock(patch).state).toBe('unknown')
    expect(clock(patch).thirtyDaysReached).toBe(false)
  })
  it('waits without assignment fallback if no first call exists', () => {
    expect(clock({ meetings: [] })).toMatchObject({ state: 'awaiting_first_booking', scheduledAt: null, releaseAt: null })
  })
  it('uses 720 elapsed hours across daylight saving changes', () => {
    expect(clock({ meetings: [meeting({ starts_at: '2026-10-16T15:00:00Z' })], asOf: '2026-11-15T15:00:00Z' }).releaseAt)
      .toBe('2026-11-15T15:00:00.000Z')
  })
  it('changes the evidence digest when a scheduled date or source revision changes', () => {
    expect(clock().evidenceSha256).not.toBe(clock({ meetings: [meeting({ starts_at: '2026-10-12T18:00:00Z' })] }).evidenceSha256)
    expect(clock().evidenceSha256).not.toBe(clock({ meetings: [meeting({ date_updated: '2026-10-20T12:00:00Z' })] }).evidenceSha256)
  })
})
